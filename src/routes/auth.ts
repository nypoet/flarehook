import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { generateToken } from "../lib/crypto";
import { signToken, verifyToken } from "../lib/session";
import { authMode, SESSION_AUDIENCE, SESSION_COOKIE } from "../middleware/adminAuth";
import type { Env } from "../types";

const STATE_COOKIE = "fh_oidc";
const STATE_AUDIENCE = "flarehook:oidc-state";
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const STATE_TTL_SECONDS = 600;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

const discoveryCache = new Map<string, { doc: Discovery; at: number }>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function discover(issuer: string): Promise<Discovery> {
  const base = issuer.replace(/\/+$/, "");
  const hit = discoveryCache.get(base);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.doc;
  const res = await fetch(`${base}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`OIDC discovery failed with ${res.status}`);
  const doc = (await res.json()) as Discovery;
  if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new Error("OIDC discovery document is missing required endpoints");
  }
  discoveryCache.set(base, { doc, at: Date.now() });
  return doc;
}

function requireOidc(env: Env) {
  const issuer = env.OIDC_ISSUER?.trim();
  const clientId = env.OIDC_CLIENT_ID?.trim();
  const clientSecret = env.OIDC_CLIENT_SECRET ?? "";
  const sessionSecret = env.SESSION_SECRET ?? "";
  if (!issuer || !clientId || !clientSecret || sessionSecret.length < 32) {
    throw new Error(
      "OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and SESSION_SECRET (32+ characters) must be set",
    );
  }
  return { issuer, clientId, clientSecret, sessionSecret };
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** Applies ALLOWED_EMAILS, ALLOWED_GROUPS and OIDC_ALLOW_ANY_USER. */
export function isAllowed(env: Env, email: string, groups: string[]): boolean {
  if (env.OIDC_ALLOW_ANY_USER === "true") return true;
  const emails = list(env.ALLOWED_EMAILS);
  const allowedGroups = list(env.ALLOWED_GROUPS);
  if (emails.includes(email.toLowerCase())) return true;
  const mine = groups.map((g) => g.toLowerCase());
  return allowedGroups.some((g) => mine.includes(g));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let bin = "";
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function cookieOptions(url: string, path: string, maxAge: number) {
  const secure = new URL(url).protocol === "https:";
  return { path, httpOnly: true, secure, sameSite: "Lax" as const, maxAge };
}

/** A sign-in failure whose message is safe to show to the user. */
class SignInError extends Error {}

function idTokenProblem(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  switch (code) {
    case "ERR_JWKS_NO_MATCHING_KEY":
    case "ERR_JOSE_ALG_NOT_ALLOWED":
    case "ERR_JOSE_NOT_SUPPORTED":
      return "it is not signed with a published asymmetric key (set a signing key on the provider)";
    case "ERR_JWS_SIGNATURE_VERIFICATION_FAILED":
      return "the signature is invalid";
    case "ERR_JWT_EXPIRED":
      return "it has expired (check the clocks)";
    case "ERR_JWT_CLAIM_VALIDATION_FAILED": {
      const claim = (err as { claim?: unknown }).claim;
      if (claim === "iss") return "the issuer does not match OIDC_ISSUER";
      if (claim === "aud") return "the audience does not match OIDC_CLIENT_ID";
      return `the ${String(claim)} claim is invalid`;
    }
    case "ERR_JWKS_TIMEOUT":
    case "ERR_JWKS_INVALID":
      return "the signing keys (jwks_uri) could not be loaded";
    default:
      return "the signing keys could not be loaded or the token is malformed";
  }
}

function htmlError(message: string, status: 400 | 403 | 500) {
  const safe = message.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><title>Sign-in failed</title><body style="font-family:system-ui;padding:2rem"><h1>Sign-in failed</h1><p>${safe}</p><p><a href="/auth/login">Try again</a></p></body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export const auth = new Hono<{ Bindings: Env }>();

auth.use("*", async (c, next) => {
  if (authMode(c.env) !== "oidc") return c.json({ error: "not found" }, 404);
  return next();
});

auth.get("/login", async (c) => {
  let cfg: ReturnType<typeof requireOidc>;
  let doc: Discovery;
  try {
    cfg = requireOidc(c.env);
    doc = await discover(cfg.issuer);
  } catch (err) {
    console.error("OIDC login failed:", err);
    return htmlError("Single sign-on is not configured correctly.", 500);
  }
  const state = generateToken();
  const nonce = generateToken();
  const verifier = generateToken();
  const redirectUri = new URL("/auth/callback", c.req.url).toString();

  setCookie(
    c,
    STATE_COOKIE,
    await signToken(
      { state, nonce, verifier },
      cfg.sessionSecret,
      STATE_TTL_SECONDS,
      STATE_AUDIENCE,
    ),
    cookieOptions(c.req.url, "/auth", STATE_TTL_SECONDS),
  );

  const url = new URL(doc.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    scope: c.env.OIDC_SCOPES?.trim() || "openid email profile",
    state,
    nonce,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  return c.redirect(url.toString(), 302);
});

auth.get("/callback", async (c) => {
  let cfg: ReturnType<typeof requireOidc>;
  try {
    cfg = requireOidc(c.env);
  } catch (err) {
    console.error(err);
    return htmlError("Single sign-on is not configured correctly.", 500);
  }
  const error = c.req.query("error");
  if (error) return htmlError(c.req.query("error_description") ?? error, 400);

  const saved = await verifyToken<{ state: string; nonce: string; verifier: string }>(
    getCookie(c, STATE_COOKIE),
    cfg.sessionSecret,
    STATE_AUDIENCE,
  );
  deleteCookie(c, STATE_COOKIE, { path: "/auth" });
  const code = c.req.query("code");
  if (!saved || !code || c.req.query("state") !== saved.state) {
    return htmlError("The sign-in request expired or was not started here.", 400);
  }

  let email: string | undefined;
  let name: string | undefined;
  let groups: string[] = [];
  try {
    const doc = await discover(cfg.issuer);
    const res = await fetch(doc.token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${btoa(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`)}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: new URL("/auth/callback", c.req.url).toString(),
        code_verifier: saved.verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      const code = typeof body.error === "string" ? ` (${body.error.slice(0, 60)})` : "";
      throw new SignInError(`the token endpoint returned ${res.status}${code}`);
    }
    const tokens = (await res.json()) as { id_token?: string };
    if (!tokens.id_token) throw new SignInError("the token response has no id_token");

    let jwks = jwksCache.get(doc.jwks_uri);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(doc.jwks_uri));
      jwksCache.set(doc.jwks_uri, jwks);
    }
    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      issuer: doc.issuer,
      audience: cfg.clientId,
    }).catch((err: unknown) => {
      throw new SignInError(`the ID token could not be verified: ${idTokenProblem(err)}`);
    });
    if (payload.nonce !== saved.nonce) throw new SignInError("the nonce does not match");
    if (payload.email_verified === false) {
      throw new SignInError("the identity provider reports the email address as not verified");
    }
    email = typeof payload.email === "string" ? payload.email : undefined;
    name = typeof payload.name === "string" ? payload.name : undefined;
    const claim = payload[c.env.OIDC_GROUPS_CLAIM?.trim() || "groups"];
    if (Array.isArray(claim)) groups = claim.filter((g): g is string => typeof g === "string");
  } catch (err) {
    console.error("OIDC callback failed:", err);
    const reason =
      err instanceof SignInError
        ? err.message
        : "the identity provider could not be reached from Cloudflare";
    return htmlError(`Could not complete sign-in with the identity provider: ${reason}.`, 500);
  }

  if (!email) return htmlError("The identity provider did not return an email address.", 403);
  if (!isAllowed(c.env, email, groups)) {
    return htmlError(`${email} is not allowed to use this Flarehook instance.`, 403);
  }

  setCookie(
    c,
    SESSION_COOKIE,
    await signToken({ email, name }, cfg.sessionSecret, SESSION_TTL_SECONDS, SESSION_AUDIENCE),
    cookieOptions(c.req.url, "/", SESSION_TTL_SECONDS),
  );
  return c.redirect("/", 302);
});

auth.post("/logout", (c) => {
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "forbidden" }, 403);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ status: "signed out" });
});
