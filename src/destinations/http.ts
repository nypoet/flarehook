import { DeliveryError } from "../types";

const TIMEOUT_MS = 10_000;

export interface HttpRequest {
  /** Defaults to POST. */
  method?: "GET" | "POST" | "PUT";
  body?: string;
  headers?: Record<string, string>;
}

/**
 * Sends a request and throws a DeliveryError on network failure, a redirect
 * or a non-2xx response. Every destination that speaks HTTP uses it.
 */
export async function request(url: string, init: HttpRequest, service: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "POST",
      headers: {
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
      body: init.body,
      // A redirect usually means a login page (for example Cloudflare Access)
      // answered instead of the service, so it is reported, not followed.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new DeliveryError(
      `${service}: ${err instanceof Error ? err.message : "request failed"}`,
      true,
    );
  }
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    const target = location ? ` to ${location.split("?")[0]}` : "";
    throw new DeliveryError(
      `${service} redirected the request${target}. This usually means a login page answered instead of the service; check the URL and credentials.`,
      false,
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

/** POSTs a JSON body. See request(). */
export function post(
  url: string,
  init: { body: string; headers?: Record<string, string> },
  service: string,
): Promise<Response> {
  return request(url, { ...init, method: "POST" }, service);
}
