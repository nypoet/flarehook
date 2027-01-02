import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { getAdapter } from "../adapters";
import { checkIn } from "../engine/heartbeat";
import { processAlert } from "../engine/pipeline";
import { logRejected } from "../engine/rejected";
import { type IngestVariables, ingestAuth } from "../middleware/ingestAuth";
import { AdapterError, type Env, IgnoredEvent } from "../types";

export const MAX_BODY_BYTES = 256 * 1024;

export const ingest = new Hono<{ Bindings: Env; Variables: IngestVariables }>();

/**
 * Limits requests per source and client address, before the token check, so
 * a flood of bad requests is turned away cheaply. Keying on the address as
 * well keeps someone else's flood from blocking a real sender. Skipped when
 * the INGEST_LIMITER binding is not configured.
 */
const rateLimit = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const limiter = c.env.INGEST_LIMITER;
  if (limiter) {
    const ip = c.req.header("cf-connecting-ip") ?? "unknown";
    const { success } = await limiter.limit({ key: `${c.req.param("sourceSlug")}:${ip}` });
    if (!success) {
      return c.json({ error: "rate limit exceeded" }, 429, { "retry-after": "60" });
    }
  }
  await next();
});

/**
 * Answers the dashboard's reachability check. The dashboard calls it without
 * cookies, like an outside service; if Cloudflare Access redirects it, webhooks
 * are being blocked. It reveals nothing and needs no token.
 */
ingest.get("/check", (c) => c.body(null, 204));

type IngestContext = Context<{ Bindings: Env; Variables: IngestVariables }>;

async function acceptCheckIn(c: IngestContext) {
  const delivery = await checkIn(c.env, c.get("source"));
  if (delivery) c.executionCtx.waitUntil(delivery);
  return c.json({ status: "ok" }, 200, { "cache-control": "no-store" });
}

/** Heartbeats can check in with GET, for monitors that only open an address. */
ingest.get("/:sourceSlug", rateLimit, ingestAuth, async (c) => {
  if (c.get("source").adapter_type === "heartbeat") return acceptCheckIn(c);
  return c.json({ error: "send alerts to this source with POST" }, 405, { allow: "POST" });
});

ingest.post("/:sourceSlug", rateLimit, ingestAuth, async (c) => {
  const source = c.get("source");
  if (source.adapter_type === "heartbeat") return acceptCheckIn(c);
  const adapter = getAdapter(source.adapter_type);
  if (!adapter) return c.json({ error: "source has an unknown adapter type" }, 500);

  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return c.json({ error: "payload too large" }, 413);

  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) return c.json({ error: "payload too large" }, 413);

  if (adapter.ignoresEmptyBody && text.trim() === "") {
    return c.json({ status: "ignored", reason: "empty body" }, 202);
  }

  const reject = (reason: string) => {
    c.executionCtx.waitUntil(logRejected(c.env, source, reason, text));
    return c.json({ error: reason }, 400);
  };

  const payload = await parseBody(text, c.req.header("content-type") ?? "");
  if (payload === undefined) {
    const problem =
      text.trim() === "" ? "The request body is empty." : "The request body is not valid JSON.";
    return reject(adapter.bodyHint ? `${problem} ${adapter.bodyHint}` : problem);
  }

  let alert: ReturnType<typeof adapter.parse>;
  try {
    alert = adapter.parse(payload, { source, headers: c.req.raw.headers, now: new Date() });
  } catch (err) {
    if (err instanceof AdapterError) return reject(err.message);
    if (err instanceof IgnoredEvent) return c.json({ status: "ignored", reason: err.message }, 202);
    throw err;
  }

  const result = await processAlert(c.env, source, alert);
  if (result.background) c.executionCtx.waitUntil(result.background);
  return c.json(
    { status: "accepted", action: result.action, fingerprint: result.fingerprint },
    202,
  );
});

/** Parses JSON bodies, and form bodies whose `payload` or `data` field holds JSON. */
export async function parseBody(text: string, contentType: string): Promise<unknown> {
  if (contentType.includes("multipart/form-data")) {
    try {
      const form = await new Response(text, {
        headers: { "content-type": contentType },
      }).formData();
      const field = form.get("payload") ?? form.get("data");
      return typeof field === "string" ? tryJson(field) : undefined;
    } catch {
      return undefined;
    }
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(text);
    const field = form.get("payload") ?? form.get("data");
    return field ? tryJson(field) : undefined;
  }
  return tryJson(text);
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
