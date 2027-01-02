export type AlertStatus = "firing" | "resolved" | "info";
export type Severity = "critical" | "warning" | "info";

export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

export interface UnifiedAlert {
  /** Adapter that produced the alert, e.g. "uptime-kuma". */
  source: string;
  /** Slug of the configured source, e.g. "main-pve". */
  sourceInstance: string;
  /** Stable, human-readable key used for deduplication. */
  fingerprint: string;
  status: AlertStatus;
  severity: Severity;
  title: string;
  message: string;
  url?: string;
  tags: Record<string, string>;
  /** ISO-8601 timestamp. */
  timestamp: string;
  /** Original payload. Only persisted when the source has raw storage enabled. */
  raw: unknown;
}

/** An alert as handed to a destination. */
export interface Notification {
  alert: UnifiedAlert;
  /** Notifications held back for this fingerprint since the previous delivery. */
  suppressedCount: number;
}

export interface Env {
  DB: D1Database;
  EMAIL?: SendEmail;
  /** Optional Workers rate limiting binding for the ingest endpoint. */
  INGEST_LIMITER?: RateLimit;
  ASSETS?: Fetcher;
  CHANNEL_SECRET_KEY: string;
  EMAIL_FROM?: string;
  /** "access" (Cloudflare Access) or "oidc" (built-in OpenID Connect login). */
  AUTH_MODE?: string;
  /** Skips admin authentication for requests to localhost. For local development only. */
  DEV_BYPASS_AUTH?: string;
  /** Cloudflare Access team domain, e.g. "myteam.cloudflareaccess.com". */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application. */
  ACCESS_AUD?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  /** Space-separated scopes. Defaults to "openid email profile". */
  OIDC_SCOPES?: string;
  /** Claim holding group names. Defaults to "groups". */
  OIDC_GROUPS_CLAIM?: string;
  /** Comma-separated email addresses allowed to sign in. */
  ALLOWED_EMAILS?: string;
  /** Comma-separated groups allowed to sign in. */
  ALLOWED_GROUPS?: string;
  /** "true" lets any user the identity provider authenticates sign in. */
  OIDC_ALLOW_ANY_USER?: string;
  /** Secret used to sign session cookies in OIDC mode. */
  SESSION_SECRET?: string;
}

export interface AdminUser {
  email: string;
  name?: string;
  via: "access" | "oidc" | "dev";
}

export type AdapterType =
  | "uptime-kuma"
  | "proxmox"
  | "unifi"
  | "home-assistant"
  | "arr"
  | "incus"
  | "cloudflare"
  | "heartbeat"
  | "generic";

export interface SourceRow {
  id: number;
  slug: string;
  name: string;
  adapter_type: AdapterType;
  token_hash: string;
  config_json: string;
  store_raw: number;
  enabled: number;
  created_at: number;
  updated_at: number;
}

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

export interface DestinationRow {
  id: number;
  name: string;
  type: DestinationType;
  encrypted_config: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface RoutingRuleRow {
  id: number;
  name: string;
  priority: number;
  match_source: string | null;
  match_min_severity: Severity;
  match_tags_json: string;
  cooldown_seconds: number;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  quiet_hours_action: "drop" | "digest";
  quiet_hours_allow_critical: number;
  stop_on_match: number;
  destination_ids_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface AlertStateRow {
  fingerprint_hash: string;
  fingerprint: string;
  source_slug: string;
  last_status: AlertStatus;
  last_severity: Severity;
  last_notified_at: number;
  suppressed_count: number;
  pending_json: string | null;
  pending_due_at: number | null;
  updated_at: number;
}

export type ActionTaken =
  "sent" | "partial" | "failed" | "deduplicated" | "queued_digest" | "dropped" | "no_route";

export interface AdapterContext {
  source: SourceRow;
  headers: Headers;
  now: Date;
}

export interface Adapter {
  type: AdapterType;
  parse(payload: unknown, ctx: AdapterContext): UnifiedAlert;
  /**
   * Accept an empty body as an event to ignore instead of rejecting it, for
   * senders that repeat a request without its body.
   */
  ignoresEmptyBody?: boolean;
  /** How to fix the sender when a body is empty or is not JSON. */
  bodyHint?: string;
}

/** Thrown by adapters when a payload cannot be understood. Maps to HTTP 400. */
export class AdapterError extends Error {
  override name = "AdapterError";
}

/**
 * Thrown by adapters for a valid event that is not an alert, such as an
 * instance being created. The sender gets 202 and nothing is logged.
 */
export class IgnoredEvent extends Error {
  override name = "IgnoredEvent";
}

export interface DestinationDriver<C> {
  type: DestinationType;
  /** Validates and normalizes user-supplied config. Throws on invalid input. */
  parseConfig(input: unknown): C;
  send(notification: Notification, config: C, env: Env): Promise<void>;
}

/** Thrown by destinations on a failed delivery. */
export class DeliveryError extends Error {
  override name = "DeliveryError";
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}
