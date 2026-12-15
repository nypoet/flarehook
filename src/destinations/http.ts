import { DeliveryError } from "../types";

const TIMEOUT_MS = 10_000;

/** POSTs and throws a DeliveryError on network failure or a non-2xx response. */
export async function post(
  url: string,
  init: { body: string; headers?: Record<string, string> },
  service: string,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...init.headers },
      body: init.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new DeliveryError(
      `${service}: ${err instanceof Error ? err.message : "request failed"}`,
      true,
    );
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    const retryable = res.status === 429 || res.status >= 500;
    throw new DeliveryError(
      `${service} returned ${res.status}${detail ? `: ${detail}` : ""}`,
      retryable,
    );
  }
  return res;
}
