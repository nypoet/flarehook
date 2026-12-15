import { jwtVerify, SignJWT } from "jose";

const encoder = new TextEncoder();

function key(secret: string): Uint8Array {
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must be set to at least 32 characters");
  }
  return encoder.encode(secret);
}

/** Signs a short-lived HS256 token for use in cookies. */
export async function signToken(
  claims: Record<string, unknown>,
  secret: string,
  ttlSeconds: number,
  audience: string,
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setAudience(audience)
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key(secret));
}

/** Verifies a token from signToken. Returns undefined when invalid or expired. */
export async function verifyToken<T extends Record<string, unknown>>(
  token: string | undefined,
  secret: string,
  audience: string,
): Promise<T | undefined> {
  if (!token) return undefined;
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ["HS256"],
      audience,
    });
    return payload as T;
  } catch {
    return undefined;
  }
}
