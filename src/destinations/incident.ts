import { sha256Hex } from "../lib/crypto";

const MAX_KEY = 255;

/**
 * The fingerprint as a deduplication key, so a recovery closes the incident its
 * alert opened. Long ones are shortened with a hash, which keeps them distinct.
 */
export async function incidentKey(fingerprint: string): Promise<string> {
  if (fingerprint.length <= MAX_KEY) return fingerprint;
  return `${fingerprint.slice(0, 180)}:${await sha256Hex(fingerprint)}`;
}
