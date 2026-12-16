import { useEffect, useState } from "react";

export type IngestStatus = "reachable" | "blocked" | "unknown";

const TROUBLESHOOTING =
  "https://github.com/nypoet/flarehook/wiki/Troubleshooting#the-service-says-the-test-succeeded-but-nothing-is-in-the-alert-log";

/**
 * Requests /ingest/check without the browser's cookies, the way an outside service
 * would. Flarehook answers with 204. When Cloudflare Access intercepts
 * /ingest/, the request is redirected to the Access sign-in page instead,
 * which services follow and report as success.
 */
export async function checkIngest(fetchImpl: typeof fetch = fetch): Promise<IngestStatus> {
  let res: Response;
  try {
    res = await fetchImpl("/ingest/check", { credentials: "omit", redirect: "manual" });
  } catch {
    return "unknown";
  }
  if (res.status === 204) return "reachable";
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return "blocked";
  if (res.status === 401 || res.status === 403) return "blocked";
  return "unknown";
}

let cached: Promise<IngestStatus> | undefined;

/** Runs the check once per page load and shares the result. */
export function useIngestStatus(): IngestStatus | undefined {
  const [status, setStatus] = useState<IngestStatus>();
  useEffect(() => {
    let active = true;
    cached ??= checkIngest();
    cached.then((s) => active && setStatus(s));
    return () => {
      active = false;
    };
  }, []);
  return status;
}

/** Warns when Cloudflare Access keeps webhooks from reaching Flarehook. */
export function IngestBlockedBanner() {
  const status = useIngestStatus();
  if (status !== "blocked") return null;
  return (
    <div
      role="alert"
      className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
    >
      <p className="font-medium">Cloudflare Access is blocking webhooks.</p>
      <p className="mt-1">
        Requests to <code>/ingest/</code> are sent to the Access sign-in page, so services may
        report success while nothing reaches Flarehook. Add an Access application for this hostname
        with the path <code>ingest/</code> and a <strong>Bypass</strong> policy for{" "}
        <strong>Everyone</strong>, or run <code>pnpm run setup:access</code>.{" "}
        <a className="underline" href={TROUBLESHOOTING} target="_blank" rel="noreferrer">
          How to fix this
        </a>
      </p>
    </div>
  );
}
