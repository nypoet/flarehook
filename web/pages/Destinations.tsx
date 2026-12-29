import { useState } from "react";
import { api, type Destination, type DestinationType } from "../api";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  ErrorBanner,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Textarea,
} from "../components/ui";
import { useLoad } from "../hooks";

interface FieldDef {
  key: string;
  label: string;
  kind?: "text" | "secret" | "checkbox";
  /** Shows a multi-line text box. */
  multiline?: boolean;
  placeholder?: string;
  help?: string;
  /** Values offered as suggestions; any other value can still be typed. */
  suggestions?: string[];
}

const PUSHOVER_SOUNDS = [
  "pushover",
  "bike",
  "bugle",
  "cashregister",
  "classical",
  "cosmic",
  "falling",
  "gamelan",
  "incoming",
  "intermission",
  "magic",
  "mechanical",
  "pianobar",
  "siren",
  "spacealarm",
  "tugboat",
  "alien",
  "climb",
  "persistent",
  "echo",
  "updown",
  "vibrate",
  "none",
];

const soundField = (key: string, label: string): FieldDef => ({
  key: `sounds.${key}`,
  label,
  suggestions: PUSHOVER_SOUNDS,
  placeholder: "Default sound",
});

/** For destinations on a server you run yourself. See src/destinations/server.ts. */
const basicAuthFields: FieldDef[] = [
  { key: "username", label: "Username", help: "Optional. For a server behind basic auth." },
  { key: "password", label: "Password", kind: "secret", help: "Optional. For basic auth." },
];

const accessFields: FieldDef[] = [
  {
    key: "accessClientId",
    label: "Access service token client ID",
    help: "Optional. For a server behind Cloudflare Access.",
  },
  {
    key: "accessClientSecret",
    label: "Access service token client secret",
    kind: "secret",
    help: "Optional. Set together with the client ID.",
  },
];

/** Nested config objects (one level) are edited as "parent.child" fields. */
function flattenConfig(config: Record<string, unknown>): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value)) flat[`${key}.${k}`] = v;
    } else {
      flat[key] = Array.isArray(value) ? value.join(", ") : value;
    }
  }
  return flat;
}

function nestConfig(flat: Record<string, unknown>): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    const dot = key.indexOf(".");
    if (dot === -1) {
      config[key] = value;
      continue;
    }
    const parent = key.slice(0, dot);
    const group = (config[parent] ?? {}) as Record<string, unknown>;
    group[key.slice(dot + 1)] = value;
    config[parent] = group;
  }
  return config;
}

const TYPES: Record<DestinationType, { label: string; fields: FieldDef[] }> = {
  discord: {
    label: "Discord",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        kind: "secret",
        placeholder: "https://discord.com/api/webhooks/...",
        help: "Channel settings → Integrations → Webhooks.",
      },
      { key: "username", label: "Display name", placeholder: "Flarehook" },
    ],
  },
  telegram: {
    label: "Telegram",
    fields: [
      { key: "botToken", label: "Bot token", kind: "secret", help: "From @BotFather." },
      { key: "chatId", label: "Chat ID", placeholder: "-1001234567890" },
      { key: "threadId", label: "Topic ID", help: "Optional. For forum topics in groups." },
    ],
  },
  ntfy: {
    label: "ntfy",
    fields: [
      { key: "serverUrl", label: "Server URL", placeholder: "https://ntfy.sh" },
      { key: "topic", label: "Topic", placeholder: "homelab-alerts" },
      {
        key: "token",
        label: "Access token",
        kind: "secret",
        help: "Optional. For protected topics.",
      },
      ...accessFields,
    ],
  },
  pushover: {
    label: "Pushover",
    fields: [
      { key: "appToken", label: "Application token", kind: "secret" },
      { key: "userKey", label: "User or group key", kind: "secret" },
      { key: "device", label: "Device", help: "Optional. Leave empty to notify all devices." },
      {
        key: "emergencyForCritical",
        label: "Use emergency priority for critical alerts",
        kind: "checkbox",
        help: "Repeats every minute until acknowledged, for up to an hour.",
      },
      soundField("critical", "Sound for critical alerts"),
      soundField("warning", "Sound for warnings"),
      soundField("info", "Sound for info alerts"),
      soundField("resolved", "Sound for recoveries"),
    ],
  },
  slack: {
    label: "Slack",
    fields: [
      {
        key: "webhookUrl",
        label: "Incoming webhook URL",
        kind: "secret",
        placeholder: "https://hooks.slack.com/services/...",
      },
    ],
  },
  email: {
    label: "Email (Cloudflare)",
    fields: [
      {
        key: "to",
        label: "Recipient",
        placeholder: "you@example.com",
        help: "Must be a verified destination address in Cloudflare Email Routing.",
      },
      { key: "from", label: "Sender", help: "Optional. Defaults to the EMAIL_FROM variable." },
    ],
  },
  signal: {
    label: "Signal",
    fields: [
      {
        key: "serverUrl",
        label: "signal-cli-rest-api URL",
        placeholder: "https://signal.example.com",
        help: "Your signal-cli-rest-api server. It must be reachable from the internet, for example through a Cloudflare Tunnel.",
      },
      {
        key: "number",
        label: "Sender number",
        placeholder: "+15551234567",
        help: "The number registered or linked in signal-cli-rest-api.",
      },
      {
        key: "recipients",
        label: "Recipients",
        placeholder: "+15557654321, group.abc123=",
        help: "Phone numbers or group IDs, separated by commas.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  gotify: {
    label: "Gotify",
    fields: [
      {
        key: "serverUrl",
        label: "Server URL",
        placeholder: "https://gotify.example.com",
        help: "It must be reachable from the internet, for example through a Cloudflare Tunnel.",
      },
      {
        key: "appToken",
        label: "Application token",
        kind: "secret",
        help: "In Gotify: Apps → Create application.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  matrix: {
    label: "Matrix",
    fields: [
      { key: "homeserverUrl", label: "Homeserver URL", placeholder: "https://matrix.example.org" },
      {
        key: "accessToken",
        label: "Access token",
        kind: "secret",
        help: "The access token of the account that posts the alerts. A separate bot account is best.",
      },
      {
        key: "room",
        label: "Room",
        placeholder: "!abc123:example.org",
        help: "A room ID or an alias like #alerts:example.org. The account must have joined the room, and the room must not be encrypted.",
      },
      ...accessFields,
    ],
  },
  "home-assistant": {
    label: "Home Assistant",
    fields: [
      {
        key: "serverUrl",
        label: "Home Assistant URL",
        placeholder: "https://ha.example.com",
        help: "It must be reachable from the internet.",
      },
      {
        key: "token",
        label: "Long-lived access token",
        kind: "secret",
        help: "In Home Assistant: your profile → Security → Long-lived access tokens.",
      },
      { key: "service", label: "Notify action", placeholder: "notify.mobile_app_phone" },
      ...accessFields,
    ],
  },
  bark: {
    label: "Bark",
    fields: [
      {
        key: "serverUrl",
        label: "Server URL",
        placeholder: "https://api.day.app",
        help: "Optional. Leave empty for the public Bark server.",
      },
      {
        key: "deviceKey",
        label: "Device key",
        kind: "secret",
        help: "The part after the server address in the URL the Bark app shows.",
      },
      { key: "group", label: "Group", placeholder: "Flarehook", help: "Optional." },
      {
        key: "criticalBypass",
        label: "Critical alerts sound in silent mode",
        kind: "checkbox",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  pushbullet: {
    label: "Pushbullet",
    fields: [
      {
        key: "accessToken",
        label: "Access token",
        kind: "secret",
        help: "In Pushbullet: Settings → Account → Create Access Token.",
      },
      {
        key: "deviceIden",
        label: "Device ID",
        help: "Optional. Leave empty to send to all your devices.",
      },
    ],
  },
  teams: {
    label: "Microsoft Teams",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        kind: "secret",
        placeholder: "https://...",
        help: "In Teams: Workflows app → a template that posts when a webhook request is received.",
      },
    ],
  },
  "google-chat": {
    label: "Google Chat",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        kind: "secret",
        placeholder: "https://chat.googleapis.com/v1/spaces/...",
        help: "Space menu → Apps & integrations → Webhooks. Needs a Google Workspace account.",
      },
    ],
  },
  mattermost: {
    label: "Mattermost",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        kind: "secret",
        placeholder: "https://mattermost.example.com/hooks/...",
        help: "Integrations → Incoming Webhooks.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  "rocket-chat": {
    label: "Rocket.Chat",
    fields: [
      {
        key: "webhookUrl",
        label: "Webhook URL",
        kind: "secret",
        placeholder: "https://chat.example.com/hooks/...",
        help: "Workspace → Integrations → New → Incoming.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  "nextcloud-talk": {
    label: "Nextcloud Talk",
    fields: [
      { key: "serverUrl", label: "Nextcloud URL", placeholder: "https://cloud.example.com" },
      {
        key: "conversation",
        label: "Conversation",
        placeholder: "abc12345",
        help: "The conversation's link, or the token at the end of it.",
      },
      {
        key: "secret",
        label: "Bot secret",
        kind: "secret",
        help: "The secret used with occ talk:bot:install. The bot must be enabled in the conversation.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  apprise: {
    label: "Apprise",
    fields: [
      {
        key: "serverUrl",
        label: "Apprise API URL",
        placeholder: "https://apprise.example.com",
        help: "Your Apprise API server. It must be reachable from the internet, for example through a Cloudflare Tunnel.",
      },
      {
        key: "key",
        label: "Configuration key",
        placeholder: "apprise",
        help: "Uses the services saved under this key on the Apprise server.",
      },
      {
        key: "tag",
        label: "Tags",
        help: "Optional. Only services with these tags, or all of them when empty. A comma means or, a space means and.",
      },
      {
        key: "urls",
        label: "Apprise URLs",
        kind: "secret",
        multiline: true,
        placeholder: "ntfys://ntfy.example.com/alerts",
        help: "Instead of a key: one Apprise URL per line, kept in Flarehook.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  pagerduty: {
    label: "PagerDuty",
    fields: [
      {
        key: "routingKey",
        label: "Integration key",
        kind: "secret",
        help: "In PagerDuty: Service → Integrations → Add integration → Events API v2.",
      },
      { key: "eu", label: "Account in the EU service region", kind: "checkbox" },
    ],
  },
  goalert: {
    label: "GoAlert",
    fields: [
      {
        key: "webhookUrl",
        label: "Integration key URL",
        kind: "secret",
        placeholder: "https://goalert.example.com/api/v2/generic/incoming?token=...",
        help: "In GoAlert: Service → Integration Keys → Create, with the type Generic API.",
      },
      ...basicAuthFields,
      ...accessFields,
    ],
  },
  alerta: {
    label: "Alerta",
    fields: [
      {
        key: "serverUrl",
        label: "API URL",
        placeholder: "https://alerta.example.com/api",
        help: "It must be reachable from the internet, for example through a Cloudflare Tunnel.",
      },
      { key: "apiKey", label: "API key", kind: "secret", help: "Needs the write:alerts scope." },
      { key: "environment", label: "Environment", placeholder: "Production" },
      ...accessFields,
    ],
  },
  twilio: {
    label: "SMS (Twilio)",
    fields: [
      { key: "accountSid", label: "Account SID", placeholder: "AC..." },
      {
        key: "apiKeySid",
        label: "API key SID",
        placeholder: "SK...",
        help: "Optional. An API key can be revoked without affecting the rest of the account.",
      },
      {
        key: "secret",
        label: "Secret",
        kind: "secret",
        help: "The API key's secret, or the account's auth token when there is no API key.",
      },
      {
        key: "from",
        label: "Sender",
        placeholder: "+15551234567",
        help: "A Twilio number, sender ID or messaging service SID.",
      },
      { key: "to", label: "Recipient", placeholder: "+15557654321" },
    ],
  },
  resend: {
    label: "Email (Resend)",
    fields: [
      { key: "apiKey", label: "API key", kind: "secret", help: "Sending access is enough." },
      {
        key: "from",
        label: "Sender",
        placeholder: "alerts@example.com",
        help: "An address on a domain verified in Resend.",
      },
      {
        key: "to",
        label: "Recipients",
        placeholder: "you@example.com",
        help: "Separate several addresses with commas.",
      },
    ],
  },
  webhook: {
    label: "Webhook",
    fields: [
      {
        key: "url",
        label: "URL",
        kind: "secret",
        placeholder: "https://example.com/hook",
        help: "Receives each alert as a JSON POST.",
      },
      {
        key: "headers",
        label: "Headers",
        kind: "secret",
        multiline: true,
        placeholder: "Authorization: Bearer my-token",
        help: "Optional. One Name: value per line.",
      },
      ...accessFields,
    ],
  },
};

const SORTED_TYPES = Object.entries(TYPES).sort(([, a], [, b]) => a.label.localeCompare(b.label));

const MASK = "••••••••";

export function DestinationsPage() {
  const { data, error, reload } = useLoad(() =>
    api<{ items: Destination[] }>("GET", "/destinations"),
  );
  const [editing, setEditing] = useState<Destination | "new" | null>(null);
  const [results, setResults] = useState<
    Record<number, { ok: boolean; error?: string } | "pending">
  >({});
  const [actionError, setActionError] = useState<unknown>();

  const test = async (d: Destination) => {
    setResults((r) => ({ ...r, [d.id]: "pending" }));
    try {
      const res = await api<{ ok: boolean; error?: string }>("POST", `/destinations/${d.id}/test`);
      setResults((r) => ({ ...r, [d.id]: res }));
    } catch (err) {
      setResults((r) => ({ ...r, [d.id]: { ok: false, error: String(err) } }));
    }
  };

  const remove = async (d: Destination) => {
    if (!confirm(`Delete "${d.name}"? It will be removed from every routing rule.`)) return;
    try {
      await api("DELETE", `/destinations/${d.id}`);
      await reload();
    } catch (err) {
      setActionError(err);
    }
  };

  return (
    <>
      <PageHeader
        title="Destinations"
        description="Where notifications are sent. Credentials are encrypted before they are stored."
        action={
          <Button variant="primary" onClick={() => setEditing("new")}>
            Add destination
          </Button>
        }
      />
      <ErrorBanner error={error ?? actionError} />
      {data && data.items.length === 0 && <Empty>No destinations yet.</Empty>}
      <div className="space-y-3">
        {data?.items.map((d) => {
          const result = results[d.id];
          return (
            <Card key={d.id} className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">{d.name}</h2>
                  <Badge>{TYPES[d.type]?.label ?? d.type}</Badge>
                  {!d.enabled && <Badge color="amber">disabled</Badge>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => test(d)} disabled={result === "pending"}>
                    {result === "pending" ? "Sending…" : "Send test alert"}
                  </Button>
                  <Button size="sm" onClick={() => setEditing(d)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => remove(d)}>
                    Delete
                  </Button>
                </div>
              </div>
              {d.config_error && (
                <p className="mt-2 text-sm text-red-700 dark:text-red-300">{d.config_error}</p>
              )}
              {result && result !== "pending" && (
                <p
                  className={`mt-2 text-sm ${result.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}
                >
                  {result.ok ? "Test alert delivered." : `Test failed: ${result.error}`}
                </p>
              )}
            </Card>
          );
        })}
      </div>
      {editing && (
        <DestinationForm
          destination={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
    </>
  );
}

function DestinationForm({
  destination,
  onClose,
  onSaved,
}: {
  destination?: Destination;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(destination?.name ?? "");
  const [type, setType] = useState<DestinationType>(destination?.type ?? "discord");
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const [config, setConfig] = useState<Record<string, unknown>>(() =>
    flattenConfig(destination?.config ?? {}),
  );
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const cleaned: Record<string, unknown> = {};
      for (const f of TYPES[type].fields) {
        const v = config[f.key];
        if (f.kind === "checkbox") cleaned[f.key] = v === true;
        // Empty strings are sent so optional fields can be cleared.
        else if (typeof v === "string") cleaned[f.key] = v.trim();
      }
      const body = nestConfig(cleaned);
      if (destination) {
        await api("PATCH", `/destinations/${destination.id}`, { name, enabled, config: body });
      } else {
        await api("POST", "/destinations", { name, type, enabled, config: body });
      }
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={destination ? `Edit ${destination.name}` : "Add destination"}
      onClose={onClose}
      error={error}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving || !name.trim()}>
            {destination ? "Save" : "Create"}
          </Button>
        </>
      }
    >
      <Field label="Name">
        {(id) => (
          <Input
            id={id}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Phone"
          />
        )}
      </Field>
      {!destination && (
        <Field label="Type">
          {(id) => (
            <Select
              id={id}
              value={type}
              onChange={(e) => {
                setType(e.target.value as DestinationType);
                setConfig({});
              }}
            >
              {SORTED_TYPES.map(([value, t]) => (
                <option key={value} value={value}>
                  {t.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {TYPES[type].fields.map((f) =>
        f.kind === "checkbox" ? (
          <Checkbox
            key={f.key}
            label={f.label}
            help={f.help}
            checked={config[f.key] === true}
            onChange={(v) => setConfig((c) => ({ ...c, [f.key]: v }))}
          />
        ) : (
          <Field
            key={f.key}
            label={f.label}
            help={
              f.kind === "secret" && config[f.key] === MASK
                ? "Saved. Leave as is to keep the current value, or replace it."
                : f.help
            }
          >
            {(id) => (
              <>
                {f.multiline ? (
                  <Textarea
                    id={id}
                    rows={3}
                    autoComplete="off"
                    spellCheck={false}
                    value={String(config[f.key] ?? "")}
                    placeholder={f.placeholder}
                    onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
                  />
                ) : (
                  <Input
                    id={id}
                    type={f.kind === "secret" ? "password" : "text"}
                    autoComplete="off"
                    value={String(config[f.key] ?? "")}
                    placeholder={f.placeholder}
                    list={f.suggestions ? `${id}-suggestions` : undefined}
                    onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
                  />
                )}
                {f.suggestions && (
                  <datalist id={`${id}-suggestions`}>
                    {f.suggestions.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                )}
              </>
            )}
          </Field>
        ),
      )}
      <Checkbox label="Enabled" checked={enabled} onChange={setEnabled} />
    </Modal>
  );
}
