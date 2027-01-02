export type Severity = "info" | "warning" | "critical";
export type DestinationType =
  | "discord"
  | "telegram"
  | "ntfy"
  | "pushover"
  | "slack"
  | "email"
  | "signal"
  | "gotify"
  | "matrix"
  | "home-assistant"
  | "bark"
  | "pushbullet"
  | "webhook"
  | "teams"
  | "google-chat"
  | "mattermost"
  | "rocket-chat"
  | "nextcloud-talk"
  | "apprise"
  | "pagerduty"
  | "goalert"
  | "alerta"
  | "twilio"
  | "resend";

export interface Me {
  email: string;
  name?: string;
  via: "access" | "oidc" | "dev";
  authMode: "access" | "oidc";
}

export interface Source {
  id: number;
  slug: string;
  name: string;
  adapter_type: string;
  config: Record<string, unknown>;
  store_raw: boolean;
  enabled: boolean;
  webhook_url: string;
  heartbeat?: { state: "waiting" | "online" | "offline"; last_seen_at?: number };
  created_at: number;
  updated_at: number;
}

export interface TokenResult {
  token: string;
  webhook_url: string;
  webhook_url_with_token: string;
}

export interface Destination {
  id: number;
  name: string;
  type: DestinationType;
  enabled: boolean;
  config: Record<string, unknown>;
  config_error?: string;
}

export interface Rule {
  id: number;
  name: string;
  priority: number;
  match_source: string | null;
  match_min_severity: Severity;
  match_tags: Record<string, string>;
  cooldown_seconds: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  quiet_hours_action: "drop" | "digest";
  quiet_hours_allow_critical: boolean;
  stop_on_match: boolean;
  destination_ids: number[];
  enabled: boolean;
}

export interface Settings {
  timezone: string;
  log_retention_days: number;
}

export interface LogEntry {
  id: number;
  fingerprint: string;
  source_slug: string;
  status: "firing" | "resolved" | "info";
  severity: Severity;
  title: string;
  message: string;
  action_taken: string;
  destinations: {
    id: number;
    name?: string;
    type?: string;
    ok?: boolean;
    error?: string;
    queued?: boolean;
    retrying?: boolean;
    attempts?: number;
  }[];
  has_raw: boolean;
  created_at: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    login?: string;
  };
  if (res.status === 401 && data.login) {
    window.location.assign(data.login);
    throw new ApiError("Redirecting to sign in", 401);
  }
  if (!res.ok) {
    throw new ApiError(data.message ?? data.error ?? `Request failed (${res.status})`, res.status);
  }
  return data as T;
}
