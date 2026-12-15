import { Hono } from "hono";
import { getAdapter } from "../adapters";
import { processAlert } from "../engine/pipeline";
import { type IngestVariables, ingestAuth } from "../middleware/ingestAuth";
import { AdapterError, type Env } from "../types";

export const MAX_BODY_BYTES = 256 * 1024;

export const ingest = new Hono<{ Bindings: Env; Variables: IngestVariables }>();

ingest.post("/:sourceSlug", ingestAuth, async (c) => {
  const source = c.get("source");
  const adapter = getAdapter(source.adapter_type);
  if (!adapter) return c.json({ error: "source has an unknown adapter type" }, 500);

  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return c.json({ error: "payload too large" }, 413);

  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) return c.json({ error: "payload too large" }, 413);

  const payload = parseBody(text, c.req.header("content-type") ?? "");
  if (payload === undefined) return c.json({ error: "body must be JSON" }, 400);

  let alert: ReturnType<typeof adapter.parse>;
  try {
    alert = adapter.parse(payload, { source, headers: c.req.raw.headers, now: new Date() });
  } catch (err) {
    if (err instanceof AdapterError) return c.json({ error: err.message }, 400);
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
export function parseBody(text: string, contentType: string): unknown {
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
