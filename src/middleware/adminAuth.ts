import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { verifyToken } from "../lib/session";
import type { AdminUser, Env } from "../types";

export type AdminVariables = { user: AdminUser };

export const SESSION_COOKIE = "fh_session";
export const SESSION_AUDIENCE = "flarehook:session";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function authMode(env: Env): "access" | "oidc" {
  return env.AUTH_MODE === "oidc" ? "oidc" : "access";
}

export function isDevBypass(env: Env, url: string): boolean {
  if (env.DEV_BYPASS_AUTH !== "true") return false;
  // Only honoured for local requests, so a stray production variable cannot open the API.
  return LOCAL_HOSTS.has(new URL(url).hostname);
}

const jwksByTeam = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export function normalizeTeamDomain(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
}

/** Verifies the Cloudflare Access JWT on the request. */
export async function verifyAccess(
  req: Request,
  env: Env,
  cookie: string | undefined,
): Promise<AdminUser | undefined> {
  const team = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN ?? "");
  const aud = env.ACCESS_AUD?.trim();
  if (!team || !aud) throw new ConfigError("ACCESS_TEAM_DOMAIN and ACCESS_AUD must be set");
  const token = req.headers.get("cf-access-jwt-assertion") ?? cookie;
  if (!token) return undefined;

  let jwks = jwksByTeam.get(team);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwksByTeam.set(team, jwks);
  }
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://${team}`,
      audience: aud,
    });
    const email =
      typeof payload.email === "string"
        ? payload.email
        : typeof payload.common_name === "string"
          ? payload.common_name
          : undefined;
    if (!email) return undefined;
    return { email, via: "access" };
  } catch {
    return undefined;
  }
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * Authenticates admin API requests according to AUTH_MODE, and rejects
 * cross-origin state-changing requests.
 */
export const adminAuth = createMiddleware<{ Bindings: Env; Variables: AdminVariables }>(
  async (c, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin && origin !== new URL(c.req.url).origin) {
        return c.json({ error: "cross-origin request rejected" }, 403);
      }
    }

    if (isDevBypass(c.env, c.req.url)) {
      c.set("user", { email: "dev@localhost", name: "Local development", via: "dev" });
      return next();
    }

    let user: AdminUser | undefined;
    let accessTokenPresent = false;
    try {
      if (authMode(c.env) === "oidc") {
        const secret = c.env.SESSION_SECRET ?? "";
        const claims = await verifyToken<{ email?: string; name?: string }>(
          getCookie(c, SESSION_COOKIE),
          secret,
          SESSION_AUDIENCE,
        );
        if (claims?.email) user = { email: claims.email, name: claims.name, via: "oidc" };
      } else {
        const cookie = getCookie(c, "CF_Authorization");
        accessTokenPresent = Boolean(c.req.header("cf-access-jwt-assertion") ?? cookie);
        user = await verifyAccess(c.req.raw, c.env, cookie);
      }
    } catch (err) {
      console.error("admin auth misconfigured:", err instanceof Error ? err.message : err);
      return c.json({ error: "authentication is not configured correctly" }, 500);
    }

    if (!user) {
      return c.json(
        {
          error: "unauthorized",
          message: unauthorizedMessage(authMode(c.env), accessTokenPresent),
          login: authMode(c.env) === "oidc" ? "/auth/login" : undefined,
        },
        401,
      );
    }
    c.set("user", user);
    return next();
  },
);

function unauthorizedMessage(mode: "access" | "oidc", accessTokenPresent: boolean): string {
  if (mode === "oidc") return "Sign in to continue.";
  return accessTokenPresent
    ? "The Cloudflare Access token was rejected. Check that ACCESS_TEAM_DOMAIN and ACCESS_AUD match the Access application."
    : "No Cloudflare Access token reached Flarehook. Check that an Access application covers this hostname.";
}
