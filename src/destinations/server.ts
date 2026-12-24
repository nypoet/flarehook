import { optionalString } from "./format";

/**
 * Settings shared by destinations that talk to a server you run yourself:
 * HTTP basic auth, and a Cloudflare Access service token for a server behind
 * Access (sent as the CF-Access-Client-Id and CF-Access-Client-Secret headers).
 */
export interface ServerAuth {
  username?: string;
  password?: string;
  accessClientId?: string;
  accessClientSecret?: string;
}

/** Config keys that hold secrets, for masking in the admin API. */
export const SERVER_AUTH_SECRETS = ["password", "accessClientSecret"];

/**
 * Reads the shared server settings from a destination's config. Pass
 * `basicAuth: false` for services that use the Authorization header for
 * their own token.
 */
export function parseServerAuth(
  c: Record<string, unknown>,
  { basicAuth = true }: { basicAuth?: boolean } = {},
): ServerAuth {
  const accessClientId = optionalString(c.accessClientId);
  const accessClientSecret = optionalString(c.accessClientSecret);
  if (Boolean(accessClientId) !== Boolean(accessClientSecret)) {
    throw new Error("accessClientId and accessClientSecret must be set together");
  }
  return {
    ...(basicAuth
      ? { username: optionalString(c.username), password: optionalString(c.password) }
      : {}),
    accessClientId,
    accessClientSecret,
  };
}

export function serverAuthHeaders(auth: ServerAuth): Record<string, string> {
  const headers: Record<string, string> = {};
  if (auth.username || auth.password) {
    headers.authorization = `Basic ${btoa(`${auth.username ?? ""}:${auth.password ?? ""}`)}`;
  }
  if (auth.accessClientId && auth.accessClientSecret) {
    headers["cf-access-client-id"] = auth.accessClientId;
    headers["cf-access-client-secret"] = auth.accessClientSecret;
  }
  return headers;
}
