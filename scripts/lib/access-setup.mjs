// Configures Cloudflare Access for a Flarehook Worker through the Cloudflare
// API. Used by scripts/setup-access.mjs; kept free of Node APIs so it can be
// tested with a mocked API.

export const OWNER_POLICY = "Flarehook owner";
export const WEBHOOK_POLICY = "Flarehook webhooks";
export const DASHBOARD_APP = "Flarehook";
export const WEBHOOK_APP = "Flarehook webhooks";

/** Fields of an Access application that the API sets and that are not sent back. */
const READ_ONLY_APP_FIELDS = ["id", "aud", "created_at", "updated_at", "uid", "scim_config"];

/**
 * @typedef {(method: string, path: string, body?: unknown) => Promise<any>} Api
 *   Calls the Cloudflare API with a path relative to /accounts/{account_id} and
 *   returns the `result` of the response.
 */

/** Strips the scheme, path and trailing dot from a hostname or URL. */
export function normalizeHostname(value) {
  const host = value
    .trim()
    .replace(/^https?:\/\//i, "")
    .split("/")[0]
    .replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/i.test(host) || !host.includes(".")) {
    throw new Error(`"${value}" is not a hostname, for example flarehook.example.workers.dev`);
  }
  return host.toLowerCase();
}

/** Every hostname and path an application covers. */
function appTargets(app) {
  const targets = [];
  if (app.domain) targets.push(app.domain);
  for (const d of app.destinations ?? []) if (d.uri) targets.push(d.uri);
  for (const d of app.self_hosted_domains ?? []) targets.push(d);
  return targets.map(normalizeTarget);
}

/** Compares "host/ingest", "host/ingest/" and "host/ingest/*" as the same target. */
function normalizeTarget(target) {
  return target.toLowerCase().replace(/\*$/, "").replace(/\/$/, "");
}

/** Finds the existing application for a target such as "host" or "host/ingest". */
export function findApp(apps, target) {
  const wanted = normalizeTarget(target);
  return apps.find((app) => app.type === "self_hosted" && appTargets(app).includes(wanted));
}

async function listAll(api, path) {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const result = await api("GET", `${path}?page=${page}&per_page=100`);
    if (!Array.isArray(result) || result.length === 0) break;
    all.push(...result);
    if (result.length < 100) break;
  }
  return all;
}

/** Creates the named reusable policy, or updates it to the wanted rules. */
async function upsertPolicy(api, policies, policy, log) {
  const existing = policies.find((p) => p.name === policy.name);
  if (existing) {
    const updated = await api("PUT", `/access/policies/${existing.id}`, policy);
    log(`Updated policy "${policy.name}"`);
    return updated.id ?? existing.id;
  }
  const created = await api("POST", "/access/policies", policy);
  log(`Created policy "${policy.name}"`);
  return created.id;
}

/**
 * Creates the application for a target, or attaches the policy to the existing
 * one. Other policies on an existing application are kept. Returns the
 * application as the API returned it.
 */
async function upsertApp(api, apps, { name, target, policyId }, log) {
  const existing = findApp(apps, target);
  if (!existing) {
    const app = await api("POST", "/access/apps", {
      name,
      type: "self_hosted",
      domain: target,
      destinations: [{ type: "public", uri: target }],
      session_duration: "24h",
      policies: [{ id: policyId, precedence: 1 }],
    });
    log(`Created application "${name}" for ${target}`);
    return app;
  }

  const current = await api("GET", `/access/apps/${existing.id}`);
  const attached = (current.policies ?? []).map((p, i) => ({
    id: p.id,
    precedence: p.precedence ?? i + 1,
  }));
  if (attached.some((p) => p.id === policyId)) {
    log(`Application "${current.name}" for ${target} already has its policy`);
    return current;
  }
  const next = Math.max(0, ...attached.map((p) => p.precedence)) + 1;
  const body = { ...current, policies: [...attached, { id: policyId, precedence: next }] };
  for (const field of READ_ONLY_APP_FIELDS) delete body[field];
  const app = await api("PUT", `/access/apps/${existing.id}`, body);
  log(`Added policy to application "${current.name}" for ${target}`);
  return { ...app, aud: app.aud ?? current.aud, policies: app.policies ?? current.policies };
}

/**
 * Sets up Access for a Flarehook hostname:
 * - a reusable Allow policy for the given emails, and a Bypass policy for everyone;
 * - an application for the hostname with the Allow policy;
 * - an application for hostname/ingest with the Bypass policy, so webhooks are
 *   not sent to a login page;
 * - AUTH_MODE, ACCESS_TEAM_DOMAIN and ACCESS_AUD as secrets on the Worker.
 *
 * Running it again updates what it created instead of adding duplicates.
 */
export async function setupAccess({
  api,
  hostname,
  worker,
  emails,
  dryRun = false,
  log = () => {},
}) {
  if (emails.length === 0) throw new Error("Give at least one email address with --email.");
  for (const email of emails) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new Error(`"${email}" is not an email address`);
  }
  const host = normalizeHostname(hostname);
  // Matches the path "ingest/" entered in the dashboard; covers /ingest/<slug>.
  const ingest = `${host}/ingest/`;

  const org = await api("GET", "/access/organizations");
  const teamDomain = org?.auth_domain;
  if (!teamDomain) {
    throw new Error(
      "Zero Trust is not set up for this account. Open Zero Trust in the Cloudflare dashboard once to create your team, then run this again.",
    );
  }
  log(`Team domain: ${teamDomain}`);

  const [policies, apps] = await Promise.all([
    listAll(api, "/access/policies"),
    listAll(api, "/access/apps"),
  ]);

  if (dryRun) {
    const plan = [
      `${policies.some((p) => p.name === OWNER_POLICY) ? "Update" : "Create"} policy "${OWNER_POLICY}" (Allow: ${emails.join(", ")})`,
      `${policies.some((p) => p.name === WEBHOOK_POLICY) ? "Update" : "Create"} policy "${WEBHOOK_POLICY}" (Bypass: everyone)`,
      `${findApp(apps, host) ? "Attach the owner policy to the existing" : "Create"} application for ${host}`,
      `${findApp(apps, ingest) ? "Attach the webhook policy to the existing" : "Create"} application for ${ingest}`,
      `Set AUTH_MODE, ACCESS_TEAM_DOMAIN and ACCESS_AUD on the Worker "${worker}"`,
    ];
    for (const line of plan) log(`Would: ${line}`);
    return { teamDomain, aud: undefined, warnings: [] };
  }

  const ownerId = await upsertPolicy(
    api,
    policies,
    {
      name: OWNER_POLICY,
      decision: "allow",
      include: emails.map((email) => ({ email: { email } })),
    },
    log,
  );
  const webhookId = await upsertPolicy(
    api,
    policies,
    { name: WEBHOOK_POLICY, decision: "bypass", include: [{ everyone: {} }] },
    log,
  );

  const dashboard = await upsertApp(
    api,
    apps,
    { name: DASHBOARD_APP, target: host, policyId: ownerId },
    log,
  );
  await upsertApp(api, apps, { name: WEBHOOK_APP, target: ingest, policyId: webhookId }, log);

  if (!dashboard.aud) throw new Error("Cloudflare did not return the application's AUD tag.");

  const warnings = [];
  const others = (dashboard.policies ?? []).filter((p) => p.id !== ownerId);
  if (others.some((p) => p.decision === "bypass")) {
    warnings.push(
      `The application for ${host} also has a Bypass policy. Bypass skips the Access sign-in, so Flarehook gets no Access token and refuses everyone. Remove that policy from the application under Zero Trust > Access controls > Applications.`,
    );
  } else if (others.length > 0) {
    warnings.push(
      `The application for ${host} has other policies besides "${OWNER_POLICY}". Check that they only let in people you trust.`,
    );
  }

  const secretsPath = `/workers/scripts/${encodeURIComponent(worker)}/secrets-bulk`;
  try {
    await api("PATCH", secretsPath, {
      secrets: Object.fromEntries(
        [
          ["AUTH_MODE", "access"],
          ["ACCESS_TEAM_DOMAIN", teamDomain],
          ["ACCESS_AUD", dashboard.aud],
        ].map(([name, text]) => [name, { name, text, type: "secret_text" }]),
      ),
    });
  } catch (err) {
    throw new Error(
      `Access is set up, but the Worker settings could not be changed: ${err.message}\n` +
        `If the Worker "${worker}" has Text variables named AUTH_MODE, ACCESS_TEAM_DOMAIN or ACCESS_AUD, ` +
        "delete them under Workers & Pages > your Worker > Settings > Variables and Secrets, click Deploy, and run this again.",
    );
  }
  log(`Set AUTH_MODE, ACCESS_TEAM_DOMAIN and ACCESS_AUD on the Worker "${worker}"`);

  return { teamDomain, aud: dashboard.aud, warnings };
}
