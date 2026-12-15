import type { Adapter, AlertStatus, Severity } from "../types";
import { asObject, makeAlert, optObject, slugPart, str, toIso } from "./util";

/** Notification types where an "info" result means the job succeeded. */
const JOB_TYPES = new Set(["vzdump", "replication"]);

/**
 * Proxmox VE webhook notification target (PVE 8.3+). Expects the body
 * template documented in the wiki:
 *
 * ```
 * {
 *   "title": "{{ escape title }}",
 *   "message": "{{ escape message }}",
 *   "severity": "{{ severity }}",
 *   "timestamp": {{ timestamp }},
 *   "fields": {{ json fields }}
 * }
 * ```
 */
export const proxmox: Adapter = {
  type: "proxmox",
  parse(payload, ctx) {
    const body = asObject(payload);
    const fields = optObject(body.fields) ?? {};
    const pveSeverity = (str(body.severity) ?? "info").toLowerCase();
    const type = str(fields.type) ?? "notification";
    const hostname = str(fields.hostname);
    const jobId = str(fields["job-id"]);
    const title = str(body.title) ?? `Proxmox ${type} notification`;

    let severity: Severity;
    switch (pveSeverity) {
      case "error":
        severity = "critical";
        break;
      case "warning":
        severity = "warning";
        break;
      default:
        severity = "info";
    }

    let status: AlertStatus;
    if (severity === "info") {
      // A successful backup or replication run clears an earlier failure for the same job.
      status = JOB_TYPES.has(type) ? "resolved" : "info";
    } else {
      status = "firing";
    }

    // Job results share a fingerprint so a success resolves the previous failure.
    const subject = jobId ?? (JOB_TYPES.has(type) ? "manual" : slugPart(title));
    const fingerprint = ["proxmox", ctx.source.slug, type, slugPart(hostname), subject].join(":");

    const tags: Record<string, string | undefined> = {
      type,
      hostname,
      job_id: jobId,
      pve_severity: pveSeverity,
    };
    for (const [k, v] of Object.entries(fields)) {
      if (k in tags || k === "job-id") continue;
      const s = str(v);
      if (s) tags[k.replace(/-/g, "_")] = s;
    }

    return makeAlert("proxmox", ctx, payload, {
      fingerprint,
      status,
      // A resolved job keeps the failure severity so it follows the same routes.
      severity: status === "resolved" ? "critical" : severity,
      title,
      message: str(body.message) ?? "",
      tags,
      timestamp: toIso(body.timestamp, ctx.now),
    });
  },
};
