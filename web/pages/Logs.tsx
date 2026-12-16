import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LogEntry, type Source } from "../api";
import { IngestBlockedBanner } from "../components/IngestCheck";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorBanner,
  formatTime,
  PageHeader,
  Select,
  severityColor,
} from "../components/ui";

const POLL_MS = 5000;

const ACTION_COLORS: Record<string, "green" | "amber" | "red" | "gray" | "blue"> = {
  sent: "green",
  partial: "amber",
  failed: "red",
  deduplicated: "gray",
  queued_digest: "blue",
  dropped: "gray",
  no_route: "gray",
};

interface Filters {
  source: string;
  severity: string;
  action: string;
}

function query(filters: Filters, extra: Record<string, string | number>) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...filters, ...extra }))
    if (v !== "") params.set(k, String(v));
  return `/logs?${params}`;
}

export function LogsPage() {
  const [filters, setFilters] = useState<Filters>({ source: "", severity: "", action: "" });
  const [items, setItems] = useState<LogEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [error, setError] = useState<unknown>();
  const [expanded, setExpanded] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const newest = useRef(0);

  useEffect(() => {
    api<{ items: Source[] }>("GET", "/sources")
      .then((r) => setSources(r.items))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    newest.current = 0;
    api<{ items: LogEntry[]; next_before: number | null }>("GET", query(filters, { limit: 50 }))
      .then((r) => {
        if (cancelled) return;
        setItems(r.items);
        setNextBefore(r.next_before);
        newest.current = r.items[0]?.id ?? 0;
        setError(undefined);
        setLoaded(true);
      })
      .catch((err) => !cancelled && setError(err));
    return () => {
      cancelled = true;
    };
  }, [filters]);

  const poll = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const r = await api<{ items: LogEntry[] }>(
        "GET",
        query(filters, { since: newest.current, limit: 100 }),
      );
      if (r.items.length) {
        newest.current = r.items[0]?.id ?? newest.current;
        setItems((prev) => [...r.items, ...prev].slice(0, 500));
      }
    } catch {
      // Transient errors are retried on the next tick.
    }
  }, [filters]);

  useEffect(() => {
    const timer = setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [poll]);

  const loadOlder = async () => {
    if (!nextBefore) return;
    const r = await api<{ items: LogEntry[]; next_before: number | null }>(
      "GET",
      query(filters, { before: nextBefore, limit: 50 }),
    );
    setItems((prev) => [...prev, ...r.items]);
    setNextBefore(r.next_before);
  };

  const set = (key: keyof Filters) => (e: React.ChangeEvent<HTMLSelectElement>) =>
    setFilters((f) => ({ ...f, [key]: e.target.value }));

  return (
    <>
      <PageHeader
        title="Alert log"
        description="Every alert Flarehook received and what it did with it. Updates every few seconds."
      />
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Select value={filters.source} onChange={set("source")} aria-label="Filter by source">
          <option value="">All sources</option>
          {sources.map((s) => (
            <option key={s.id} value={s.slug}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select value={filters.severity} onChange={set("severity")} aria-label="Filter by severity">
          <option value="">All severities</option>
          <option value="critical">Critical</option>
          <option value="warning">Warning</option>
          <option value="info">Info</option>
        </Select>
        <Select value={filters.action} onChange={set("action")} aria-label="Filter by result">
          <option value="">All results</option>
          {Object.keys(ACTION_COLORS).map((a) => (
            <option key={a} value={a}>
              {a.replace("_", " ")}
            </option>
          ))}
        </Select>
      </div>
      <IngestBlockedBanner />
      <ErrorBanner error={error} />
      {!loaded ? null : items.length === 0 ? (
        <Empty>
          No alerts yet. Send a webhook to one of your sources and it will show up here.
        </Empty>
      ) : (
        <Card className="divide-y divide-slate-200 dark:divide-slate-700">
          {items.map((log) => (
            <div key={log.id} className="px-4 py-3">
              <button
                type="button"
                className="flex w-full flex-wrap items-center gap-2 text-left"
                onClick={() => setExpanded(expanded === log.id ? null : log.id)}
                aria-expanded={expanded === log.id}
              >
                <span className="w-36 shrink-0 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {formatTime(log.created_at)}
                </span>
                <Badge color={log.status === "resolved" ? "green" : severityColor(log.severity)}>
                  {log.status === "resolved" ? "resolved" : log.severity}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{log.title}</span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {log.source_slug}
                </span>
                <Badge color={ACTION_COLORS[log.action_taken] ?? "gray"}>
                  {log.action_taken.replace("_", " ")}
                </Badge>
              </button>
              {expanded === log.id && <LogDetail log={log} />}
            </div>
          ))}
        </Card>
      )}
      {nextBefore && (
        <div className="mt-4 text-center">
          <Button onClick={loadOlder}>Load older</Button>
        </div>
      )}
    </>
  );
}

function LogDetail({ log }: { log: LogEntry }) {
  const [raw, setRaw] = useState<string>();
  return (
    <div className="mt-3 space-y-3 pl-0 text-sm sm:pl-38">
      {log.message && (
        <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 font-sans text-slate-700 dark:bg-slate-900 dark:text-slate-300">
          {log.message}
        </pre>
      )}
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Fingerprint: <code>{log.fingerprint}</code>
      </p>
      {log.destinations.length > 0 && (
        <ul className="space-y-1 text-xs">
          {log.destinations.map((d) => (
            <li key={d.id}>
              <Badge color={d.queued ? "blue" : d.ok ? "green" : d.retrying ? "amber" : "red"}>
                {d.queued ? "queued" : d.ok ? "delivered" : d.retrying ? "retrying" : "failed"}
              </Badge>{" "}
              {d.name ?? `Destination ${d.id}`}
              {d.attempts && d.attempts > 1 && (
                <span className="text-zinc-500"> after {d.attempts} attempts</span>
              )}
              {d.error && <span className="text-red-700 dark:text-red-300"> {d.error}</span>}
            </li>
          ))}
        </ul>
      )}
      {log.has_raw && !raw && (
        <Button
          size="sm"
          onClick={async () => {
            const res = await fetch(`/api/admin/logs/${log.id}/raw`);
            setRaw(JSON.stringify(await res.json(), null, 2));
          }}
        >
          Show raw payload
        </Button>
      )}
      {raw && (
        <pre className="max-h-96 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">
          {raw}
        </pre>
      )}
    </div>
  );
}
