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
} from "../components/ui";
import { useLoad } from "../hooks";

interface FieldDef {
  key: string;
  label: string;
  kind?: "text" | "secret" | "checkbox";
  placeholder?: string;
  help?: string;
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
    label: "Email",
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
};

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
  const [config, setConfig] = useState<Record<string, unknown>>(destination?.config ?? {});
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
      if (destination) {
        await api("PATCH", `/destinations/${destination.id}`, { name, enabled, config: cleaned });
      } else {
        await api("POST", "/destinations", { name, type, enabled, config: cleaned });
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
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving || !name.trim()}>
            {destination ? "Save" : "Create"}
          </Button>
        </>
      }
    >
      <ErrorBanner error={error} />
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
              {Object.entries(TYPES).map(([value, t]) => (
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
              <Input
                id={id}
                type={f.kind === "secret" ? "password" : "text"}
                autoComplete="off"
                value={String(config[f.key] ?? "")}
                placeholder={f.placeholder}
                onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
              />
            )}
          </Field>
        ),
      )}
      <Checkbox label="Enabled" checked={enabled} onChange={setEnabled} />
    </Modal>
  );
}
