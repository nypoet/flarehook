import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { checkIngest } from "../web/components/IngestCheck";

describe("dashboard webhook reachability check", () => {
  it("reports reachable when the request gets to Flarehook", async () => {
    const viaApp = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const ctx = createExecutionContext();
      const res = await app.fetch(
        new Request(new URL(String(input), "https://fh.example"), init),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    }) as typeof fetch;
    expect(await checkIngest(viaApp)).toBe("reachable");
  });

  it("reports blocked when Cloudflare Access redirects the request", async () => {
    const redirect = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login" },
      })) as unknown as typeof fetch;
    expect(await checkIngest(redirect)).toBe("blocked");

    const page = (async () =>
      new Response("<html>Forbidden</html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    expect(await checkIngest(page)).toBe("blocked");
  });

  it("stays quiet when the result is unclear", async () => {
    const offline = (async () => {
      throw new TypeError("network error");
    }) as unknown as typeof fetch;
    expect(await checkIngest(offline)).toBe("unknown");
  });
});
