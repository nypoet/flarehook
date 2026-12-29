import { createMiddleware } from "hono/factory";
import { getConfig } from "../engine/config";
import { sha256Hex, timingSafeEqual } from "../lib/crypto";
import type { Env, SourceRow } from "../types";

export type IngestVariables = { source: SourceRow };

/**
 * Extracts the ingest token. Accepted, in order of preference:
 * `Authorization: Bearer`, the password of `Authorization: Basic`,
 * `X-Webhook-Token`, `cf-webhook-auth` (the secret of a Cloudflare
 * notification webhook), and the `token` query parameter.
 */
export function extractToken(req: Request): string | undefined {
  const auth = req.headers.get("authorization");
  if (auth) {
    const [scheme, value] = auth.split(/\s+/, 2);
    if (value && scheme?.toLowerCase() === "bearer") return value.trim();
    if (value && scheme?.toLowerCase() === "basic") {
      try {
        const decoded = atob(value.trim());
        const idx = decoded.indexOf(":");
        const password = idx >= 0 ? decoded.slice(idx + 1) : decoded;
        if (password) return password;
      } catch {
        // Malformed Basic header; fall through to other methods.
      }
    }
  }
  const header = req.headers.get("x-webhook-token") ?? req.headers.get("cf-webhook-auth");
  if (header) return header.trim();
  return new URL(req.url).searchParams.get("token") ?? undefined;
}

const unauthorized = () =>
  new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });

/**
 * Resolves the source from the cached config and checks its token before any
 * database write. Unknown slugs and bad tokens get the same response.
 */
export const ingestAuth = createMiddleware<{ Bindings: Env; Variables: IngestVariables }>(
  async (c, next) => {
    const slug = c.req.param("sourceSlug") ?? "";
    const token = extractToken(c.req.raw);
    const config = await getConfig(c.env);
    const source = config.sources.get(slug);
    const presented = await sha256Hex(token ?? "");
    if (!token || !source?.enabled || !timingSafeEqual(presented, source.token_hash)) {
      return unauthorized();
    }
    c.set("source", source);
    await next();
  },
);
