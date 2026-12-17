import { type Adapter, IgnoredEvent, type Severity } from "../types";
import { asObject, type JsonObject, makeAlert, optObject, slugPart, str, toIso } from "./util";

/**
 * Incus and IncusOS, through a logging target of type webhook. Incus POSTs
 * each event as the JSON of api.Event:
 *
 * ```
 * { "type": "lifecycle", "timestamp": "...", "location": "node1", "project": "default",
 *   "metadata": { "action": "instance-shutdown", "source": "/1.0/instances/web",
 *                 "name": "web", "project": "default", "requestor": {...} } }
 * ```
 *
 * Lifecycle events:
 * - An instance that stops without anyone asking for it fires: a stop from
 *   inside the guest or a crashed container as `instance-shutdown`, a VM whose
 *   process exited as `instance-stopped`. Stops requested through the API
 *   carry a requestor and are ignored.
 * - Starting, restarting, resuming or deleting the instance resolves it.
 * - A cluster member going offline fires; restoring it resolves it. Healing
 *   (instances moved off an offline member) is reported as information.
 *
 * Logging events at warning level and above are reported as information,
 * errors as warnings and fatal errors as critical. Everything else is
 * ignored; the target's `lifecycle.types` and `logging.level` settings keep
 * Incus from sending most of it.
 */
export const incus: Adapter = {
  type: "incus",
  // Incus sends each event `target.retry` times, and repeats can arrive empty.
  ignoresEmptyBody: true,
  parse(payload, ctx) {
    const event = asObject(payload);
    const type = str(event.type);
    const meta = optObject(event.metadata);
    if (!type || !meta) throw new IgnoredEvent("not an Incus event");

    const location = str(event.location);
    const member = location && location !== "none" ? location : undefined;
    const timestamp = toIso(event.timestamp, ctx.now);

    if (type === "logging") {
      const level = (str(meta.level) ?? "").toLowerCase();
      const severity = LOG_SEVERITY[level];
      const message = str(meta.message);
      if (!severity || !message) throw new IgnoredEvent(`log level ${level || "unknown"}`);

      const context = optObject(meta.context) ?? {};
      const details = Object.entries(context)
        .map(([k, v]) => [k, str(v)] as const)
        .filter((e): e is readonly [string, string] => e[1] !== undefined);
      const where = member ? ` on ${member}` : "";
      return makeAlert("incus", ctx, payload, {
        fingerprint: ["incus", ctx.source.slug, "log", slugPart(member), slugPart(message)].join(
          ":",
        ),
        status: "info",
        severity,
        title: `Incus ${LEVEL_WORD[severity]}${where}: ${message}`,
        message: [message, ...details.map(([k, v]) => `${k}: ${v}`)].join("\n"),
        tags: {
          event: "logging",
          level,
          location: member,
          ...Object.fromEntries(details.map(([k, v]) => [tagKey(k), v])),
        },
        timestamp,
      });
    }

    if (type !== "lifecycle") throw new IgnoredEvent(`${type} events are not alerts`);

    const action = str(meta.action) ?? "";
    const project = str(meta.project) ?? str(event.project) ?? "default";
    const name = str(meta.name) ?? lastSegment(str(meta.source));
    const requested = hasRequestor(meta.requestor);
    const tags = {
      event: "lifecycle",
      action,
      project,
      location: member,
      requestor: requested ? requestorName(meta.requestor) : undefined,
    };

    if (action.startsWith("instance-")) {
      if (!name) throw new IgnoredEvent("instance event without a name");
      const label = project === "default" ? name : `${project}/${name}`;
      const base = {
        fingerprint: ["incus", ctx.source.slug, "instance", slugPart(project), slugPart(name)].join(
          ":",
        ),
        tags: { ...tags, instance: name },
        timestamp,
      };
      const on = member ? ` on ${member}` : "";
      switch (action) {
        case "instance-shutdown":
        case "instance-stopped": {
          if (requested) throw new IgnoredEvent("stop requested through the API");
          const fromGuest = action === "instance-shutdown";
          return makeAlert("incus", ctx, payload, {
            ...base,
            status: "firing",
            severity: fromGuest ? "warning" : "critical",
            title: fromGuest
              ? `Instance ${label} shut down${on}`
              : `Instance ${label} stopped unexpectedly${on}`,
            message: fromGuest
              ? "The instance stopped from inside: the guest powered off, or the container's init process exited."
              : "The instance stopped without a request through Incus. The VM process may have exited or been killed.",
          });
        }
        case "instance-started":
        case "instance-restarted":
        case "instance-resumed":
        case "instance-deleted": {
          const verb = RECOVERY_VERBS[action];
          return makeAlert("incus", ctx, payload, {
            ...base,
            status: "resolved",
            severity: "warning",
            title: `Instance ${label} ${verb}${on}`,
            message: `The instance was ${verb}.`,
          });
        }
        default:
          throw new IgnoredEvent(`${action} is not an alert`);
      }
    }

    if (action.startsWith("cluster-member-") && name) {
      const fingerprint = ["incus", ctx.source.slug, "member", slugPart(name)].join(":");
      const memberTags = { ...tags, member: name };
      switch (action) {
        case "cluster-member-offline":
          return makeAlert("incus", ctx, payload, {
            fingerprint,
            status: "firing",
            severity: "critical",
            title: `Cluster member ${name} is offline`,
            message: `Incus marked cluster member ${name} as offline.`,
            tags: memberTags,
            timestamp,
          });
        case "cluster-member-restored":
          return makeAlert("incus", ctx, payload, {
            fingerprint,
            status: "resolved",
            severity: "critical",
            title: `Cluster member ${name} is back in service`,
            message: `Cluster member ${name} was restored.`,
            tags: memberTags,
            timestamp,
          });
        case "cluster-member-healed":
          return makeAlert("incus", ctx, payload, {
            fingerprint: `${fingerprint}:healed`,
            status: "info",
            severity: "warning",
            title: `Instances moved off cluster member ${name}`,
            message: `Incus healed the cluster by moving instances off the offline member ${name}.`,
            tags: memberTags,
            timestamp,
          });
      }
    }

    throw new IgnoredEvent(`${action || "unknown action"} is not an alert`);
  },
};

const LOG_SEVERITY: Record<string, Severity> = {
  warn: "info",
  warning: "info",
  error: "warning",
  eror: "warning",
  crit: "critical",
  fatal: "critical",
  panic: "critical",
};

const LEVEL_WORD: Record<Severity, string> = {
  info: "warning",
  warning: "error",
  critical: "critical error",
};

const RECOVERY_VERBS: Record<string, string> = {
  "instance-started": "started",
  "instance-restarted": "restarted",
  "instance-resumed": "resumed",
  "instance-deleted": "deleted",
};

function hasRequestor(value: unknown): boolean {
  const r = optObject(value);
  return Boolean(r && (str(r.username) || str(r.protocol)));
}

function requestorName(value: unknown): string | undefined {
  const r = optObject(value) as JsonObject;
  return str(r.username) ?? str(r.protocol);
}

function lastSegment(source: string | undefined): string | undefined {
  if (!source) return undefined;
  const path = source.split("?")[0] ?? "";
  const last = path.split("/").filter(Boolean).pop();
  return last ? decodeURIComponent(last) : undefined;
}

function tagKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_]/g, "_").toLowerCase();
}
