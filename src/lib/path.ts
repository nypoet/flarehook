/**
 * Minimal path lookup for webhook payloads.
 *
 * Supports dot-separated keys and numeric indexes: `data.monitor.name`,
 * `alerts[0].status`, `items.0.id`. Returns undefined for missing segments.
 */
export function getPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const segment of parsePath(path)) {
    if (current === null || current === undefined) return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[segment];
    } else {
      if (typeof current !== "object") return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
  }
  return current;
}

const pathCache = new Map<string, (string | number)[]>();

function parsePath(path: string): (string | number)[] {
  const cached = pathCache.get(path);
  if (cached) return cached;
  const segments: (string | number)[] = [];
  for (const part of path.split(".")) {
    const re = /([^[\]]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null = re.exec(part);
    while (m !== null) {
      if (m[2] !== undefined) segments.push(Number(m[2]));
      else if (m[1] !== undefined) segments.push(/^\d+$/.test(m[1]) ? Number(m[1]) : m[1]);
      m = re.exec(part);
    }
  }
  if (pathCache.size > 500) pathCache.clear();
  pathCache.set(path, segments);
  return segments;
}

/** Replaces `{{path}}` placeholders with values from the payload. */
export function renderTemplate(template: string, value: unknown): string {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, p: string) =>
    stringify(getPath(value, p)),
  );
}

export function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}
