import { describe, expect, it } from "vitest";
import {
  type Api,
  findApp,
  normalizeHostname,
  OWNER_POLICY,
  setupAccess,
  WEBHOOK_POLICY,
} from "../scripts/lib/access-setup.mjs";

type Policy = { id: string; name: string; decision: string; include: unknown[] };
type App = {
  id: string;
  aud: string;
  name: string;
  type: string;
  domain: string;
  destinations?: { type: string; uri: string }[];
  policies?: { id: string; precedence: number; decision?: string }[];
};

/** An in-memory stand-in for the parts of the Cloudflare API the setup uses. */
function fakeCloudflare(initial: { policies?: Policy[]; apps?: App[]; authDomain?: string } = {}) {
  const policies = [...(initial.policies ?? [])];
  const apps = [...(initial.apps ?? [])];
  const secrets: Record<string, string> = {};
  const calls: string[] = [];
  let next = 1;

  const withDecisions = (app: App): App => ({
    ...app,
    policies: (app.policies ?? []).map((p) => ({
      ...p,
      decision: policies.find((x) => x.id === p.id)?.decision ?? p.decision,
    })),
  });

  const api: Api = async (method, path, body) => {
    calls.push(`${method} ${path.split("?")[0]}`);
    const b = body as Record<string, unknown>;
    if (path === "/access/organizations") {
      return initial.authDomain === ""
        ? {}
        : { auth_domain: initial.authDomain ?? "team.cloudflareaccess.com" };
    }
    if (path.startsWith("/access/policies?")) return path.includes("page=1") ? policies : [];
    if (path.startsWith("/access/apps?")) return path.includes("page=1") ? apps : [];
    if (method === "POST" && path === "/access/policies") {
      const p = { id: `pol-${next++}`, ...b } as Policy;
      policies.push(p);
      return p;
    }
    if (method === "PUT" && path.startsWith("/access/policies/")) {
      const p = policies.find((x) => x.id === path.split("/")[3]);
      Object.assign(p as Policy, b);
      return p;
    }
    if (method === "POST" && path === "/access/apps") {
      const app = { id: `app-${next++}`, aud: `aud-${next++}`, ...b } as App;
      apps.push(app);
      return withDecisions(app);
    }
    const appId = path.split("/")[3];
    const app = apps.find((x) => x.id === appId);
    if (method === "GET" && app) return withDecisions(app);
    if (method === "PUT" && app) {
      expect(b.aud).toBeUndefined();
      Object.assign(app, b);
      return withDecisions(app);
    }
    if (method === "PATCH" && path === "/workers/scripts/flarehook/secrets-bulk") {
      for (const [name, s] of Object.entries(
        b.secrets as Record<string, { text: string; type: string }>,
      )) {
        expect(s.type).toBe("secret_text");
        secrets[name] = s.text;
      }
      return {};
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, policies, apps, secrets, calls };
}

const run = (api: Api, extra: Partial<Parameters<typeof setupAccess>[0]> = {}) =>
  setupAccess({
    api,
    hostname: "https://flarehook.example.workers.dev/",
    worker: "flarehook",
    emails: ["owner@example.com"],
    ...extra,
  });

describe("Access setup", () => {
  it("creates both policies and applications and sets the Worker secrets", async () => {
    const cf = fakeCloudflare();
    const result = await run(cf.api);

    const owner = cf.policies.find((p) => p.name === OWNER_POLICY);
    const webhooks = cf.policies.find((p) => p.name === WEBHOOK_POLICY);
    expect(owner).toMatchObject({
      decision: "allow",
      include: [{ email: { email: "owner@example.com" } }],
    });
    expect(webhooks).toMatchObject({ decision: "bypass", include: [{ everyone: {} }] });

    const dashboard = findApp(cf.apps, "flarehook.example.workers.dev");
    const ingest = findApp(cf.apps, "flarehook.example.workers.dev/ingest/");
    expect(dashboard?.destinations).toEqual([
      { type: "public", uri: "flarehook.example.workers.dev" },
    ]);
    expect(dashboard?.policies).toEqual([{ id: owner?.id, precedence: 1 }]);
    expect(ingest?.destinations).toEqual([
      { type: "public", uri: "flarehook.example.workers.dev/ingest/" },
    ]);
    expect(ingest?.policies).toEqual([{ id: webhooks?.id, precedence: 1 }]);

    expect(cf.secrets).toEqual({
      AUTH_MODE: "access",
      ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      ACCESS_AUD: dashboard?.aud,
    });
    expect(result).toEqual({
      teamDomain: "team.cloudflareaccess.com",
      aud: dashboard?.aud,
      warnings: [],
    });
  });

  it("does not create duplicates when run again", async () => {
    const cf = fakeCloudflare();
    await run(cf.api);
    await run(cf.api, { emails: ["owner@example.com", "friend@example.com"] });

    expect(cf.policies).toHaveLength(2);
    expect(cf.apps).toHaveLength(2);
    expect(cf.policies.find((p) => p.name === OWNER_POLICY)?.include).toEqual([
      { email: { email: "owner@example.com" } },
      { email: { email: "friend@example.com" } },
    ]);
  });

  it("adds its policy to existing applications, keeps theirs and warns about a bypass", async () => {
    const cf = fakeCloudflare({
      policies: [{ id: "old", name: "Owner", decision: "bypass", include: [{ everyone: {} }] }],
      apps: [
        {
          id: "existing",
          aud: "existing-aud",
          name: "flarehook",
          type: "self_hosted",
          domain: "flarehook.example.workers.dev",
          policies: [{ id: "old", precedence: 1 }],
        },
        {
          id: "existing-ingest",
          aud: "ingest-aud",
          name: "flarehook",
          type: "self_hosted",
          domain: "flarehook.example.workers.dev/ingest/*",
        },
      ],
    });
    const result = await run(cf.api);

    expect(cf.apps).toHaveLength(2);
    const owner = cf.policies.find((p) => p.name === OWNER_POLICY);
    expect(cf.apps[0]?.policies?.map((p) => [p.id, p.precedence])).toEqual([
      ["old", 1],
      [owner?.id, 2],
    ]);
    expect(cf.apps[0]?.name).toBe("flarehook");
    expect(cf.secrets.ACCESS_AUD).toBe("existing-aud");
    expect(result.warnings[0]).toContain("also has a Bypass policy");
  });

  it("changes nothing on a dry run", async () => {
    const cf = fakeCloudflare();
    const lines: string[] = [];
    await run(cf.api, { dryRun: true, log: (l) => lines.push(l) });

    expect(cf.calls.every((c) => c.startsWith("GET"))).toBe(true);
    expect(lines.filter((l) => l.startsWith("Would:"))).toHaveLength(5);
  });

  it("explains when Zero Trust has not been set up", async () => {
    await expect(run(fakeCloudflare({ authDomain: "" }).api)).rejects.toThrow(
      "Zero Trust is not set up",
    );
  });

  it("rejects bad input before calling the API", async () => {
    const cf = fakeCloudflare();
    await expect(run(cf.api, { emails: [] })).rejects.toThrow("--email");
    await expect(run(cf.api, { emails: ["nope"] })).rejects.toThrow("not an email");
    expect(() => normalizeHostname("not a host")).toThrow("not a hostname");
    expect(cf.calls).toEqual([]);
  });
});
