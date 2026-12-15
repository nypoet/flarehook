import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { isAllowed } from "../src/routes/auth";
import type { Env } from "../src/types";

const TEAM = "homelab.cloudflareaccess.com";
const AUD = "test-aud-tag";
const ISSUER = "https://idp.example.com/application/o/flarehook";
const SESSION_SECRET = "s".repeat(40);

let privateKey: CryptoKey;
let jwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
});

function sign(claims: Record<string, unknown>, issuer: string, audience: string) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}

async function call(e: Env, path: string, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(`https://flarehook.example.com${path}`, init), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

afterEach(() => vi.restoreAllMocks());

describe("Cloudflare Access mode", () => {
  const accessEnv: Env = { ...env, ACCESS_TEAM_DOMAIN: `https://${TEAM}/`, ACCESS_AUD: AUD };

  it("accepts a valid Access JWT and rejects others", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      expect(String(input instanceof Request ? input.url : input)).toBe(
        `https://${TEAM}/cdn-cgi/access/certs`,
      );
      return Response.json({ keys: [jwk] });
    });

    const good = await sign({ email: "admin@example.com" }, `https://${TEAM}`, AUD);
    const ok = await call(accessEnv, "/api/admin/me", {
      headers: { "cf-access-jwt-assertion": good },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ email: "admin@example.com", via: "access" });

    const wrongAud = await sign({ email: "admin@example.com" }, `https://${TEAM}`, "other");
    const denied = await call(accessEnv, "/api/admin/me", {
      headers: { cookie: `CF_Authorization=${wrongAud}` },
    });
    expect(denied.status).toBe(401);
    expect(await denied.json()).toMatchObject({ message: expect.stringContaining("rejected") });

    const missing = await call(accessEnv, "/api/admin/me");
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({
      message: expect.stringContaining("No Cloudflare Access token"),
    });
  });

  it("does not expose OIDC routes", async () => {
    expect((await call(accessEnv, "/auth/login")).status).toBe(404);
  });
});

describe("OIDC mode", () => {
  const oidcEnv: Env = {
    ...env,
    AUTH_MODE: "oidc",
    OIDC_ISSUER: ISSUER,
    OIDC_CLIENT_ID: "flarehook",
    OIDC_CLIENT_SECRET: "client-secret",
    SESSION_SECRET,
    ALLOWED_EMAILS: "Admin@Example.com",
  };

  function mockIdp(claims: Record<string, unknown>) {
    let nonce = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: "https://idp.example.com/authorize",
          token_endpoint: "https://idp.example.com/token",
          jwks_uri: "https://idp.example.com/jwks",
        });
      }
      if (url === "https://idp.example.com/jwks") return Response.json({ keys: [jwk] });
      if (url === "https://idp.example.com/token") {
        const form = new URLSearchParams(String(init?.body));
        expect(form.get("code_verifier")).toBeTruthy();
        return Response.json({
          id_token: await sign({ ...claims, nonce }, ISSUER, "flarehook"),
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    return { setNonce: (n: string) => (nonce = n) };
  }

  async function login(claims: Record<string, unknown>) {
    const idp = mockIdp(claims);
    const start = await call(oidcEnv, "/auth/login");
    expect(start.status).toBe(302);
    const location = new URL(start.headers.get("location") ?? "");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    idp.setNonce(location.searchParams.get("nonce") ?? "");
    const stateCookie = (start.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    return call(oidcEnv, `/auth/callback?code=abc&state=${location.searchParams.get("state")}`, {
      headers: { cookie: stateCookie },
    });
  }

  it("signs in an allowed user and issues a session cookie", async () => {
    const res = await login({ email: "admin@example.com", name: "Admin" });
    expect(res.status).toBe(302);
    const session = (res.headers.get("set-cookie") ?? "").match(/fh_session=[^;]+/)?.[0];
    expect(session).toBeTruthy();
    const me = await call(oidcEnv, "/api/admin/me", { headers: { cookie: session ?? "" } });
    expect(await me.json()).toMatchObject({ email: "admin@example.com", via: "oidc" });
  });

  it("refuses users that are not allowed", async () => {
    const res = await login({ email: "someone@example.com" });
    expect(res.status).toBe(403);
  });

  it("rejects a callback without the matching state cookie", async () => {
    const res = await call(oidcEnv, "/auth/callback?code=abc&state=forged");
    expect(res.status).toBe(400);
  });

  it("tells the dashboard where to log in", async () => {
    const res = await call(oidcEnv, "/api/admin/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ login: "/auth/login" });
  });
});

describe("isAllowed", () => {
  it("checks emails, groups and the allow-any switch", () => {
    const e = { ...env, ALLOWED_EMAILS: "a@x.com", ALLOWED_GROUPS: "Admins, ops" } as Env;
    expect(isAllowed(e, "A@X.com", [])).toBe(true);
    expect(isAllowed(e, "b@x.com", ["ops"])).toBe(true);
    expect(isAllowed(e, "b@x.com", ["users"])).toBe(false);
    expect(isAllowed({ ...env, OIDC_ALLOW_ANY_USER: "true" } as Env, "b@x.com", [])).toBe(true);
    expect(isAllowed({ ...env } as Env, "b@x.com", [])).toBe(false);
  });
});
