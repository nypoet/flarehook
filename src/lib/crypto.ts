const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return toHex(new Uint8Array(digest));
}

/** Constant-time comparison of two equal-length strings. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Random URL-safe token with 256 bits of entropy. */
export function generateToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function deriveKey(secret: string): Promise<CryptoKey> {
  let key = keyCache.get(secret);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", encoder.encode(secret))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
    keyCache.set(secret, key);
  }
  return key;
}

const ENVELOPE_VERSION = "v1";

/** Shortest CHANNEL_SECRET_KEY accepted for encrypting new settings. */
export const MIN_CHANNEL_KEY_LENGTH = 32;

/** CHANNEL_SECRET_KEY is missing, or too weak to encrypt new settings with. */
export class ChannelKeyError extends Error {}

function checkChannelKey(secret: string): void {
  if (!secret) throw new ChannelKeyError("CHANNEL_SECRET_KEY is not set.");
  if (secret.length < MIN_CHANNEL_KEY_LENGTH || secret === "replace-me") {
    throw new ChannelKeyError(
      `CHANNEL_SECRET_KEY must be a random value of at least ${MIN_CHANNEL_KEY_LENGTH} characters. Generate one with: openssl rand -base64 32`,
    );
  }
}

/** Encrypts a JSON-serializable value into a versioned AES-GCM envelope. */
export async function encryptJson(value: unknown, secret: string): Promise<string> {
  checkChannelKey(secret);
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return `${ENVELOPE_VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptJson<T = unknown>(envelope: string, secret: string): Promise<T> {
  if (!secret) throw new ChannelKeyError("CHANNEL_SECRET_KEY is not set.");
  const [version, ivPart, dataPart] = envelope.split(".");
  if (version !== ENVELOPE_VERSION || !ivPart || !dataPart) {
    throw new Error("Unsupported encrypted config format");
  }
  const key = await deriveKey(secret);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(ivPart) },
    key,
    fromBase64Url(dataPart),
  );
  return JSON.parse(decoder.decode(plaintext)) as T;
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
