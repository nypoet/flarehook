import { useState } from "react";
import { api, type Source, type TokenResult } from "../api";
import { IngestBlockedBanner } from "../components/IngestCheck";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  CopyField,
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
import { setupFor, TOKEN_PLACEHOLDER } from "../sourceSetup";

const ADAPTER_LABELS: Record<string, string> = {
  "uptime-kuma": "Uptime Kuma",
  proxmox: "Proxmox VE / Datacenter Manager",
  unifi: "UniFi",
  "home-assistant": "Home Assistant",
  arr: "Sonarr / Radarr / *arr",
  incus: "Incus / IncusOS",
  cloudflare: "Cloudflare notifications",
  heartbeat: "Heartbeat",
  generic: "Generic JSON",
};

const GENERIC_EXAMPLE = `{
  "title": "monitor.name",
  "message": "msg",
  "status": "state",
  "fingerprint": "my-app:{{monitor.id}}",
  "statusMap": { "down": "firing", "up": "resolved" }
}`;

interface HeartbeatFields {
  timeoutMinutes: string;
  severity: string;
  reminderHours: string;
}

function heartbeatFields(config: Record<string, unknown> = {}): HeartbeatFields {
  return {
    timeoutMinutes: String(config.timeoutMinutes ?? 10),
    severity: String(config.severity ?? "critical"),
    reminderHours: String(config.reminderHours || ""),
  };
}

const HEARTBEAT_STATES = {
  waiting: { color: "gray", label: "waiting for first check-in" },
  online: { color: "green", label: "online" },
  offline: { color: "red", label: "offline" },
} as const;

export function SourcesPage() {
  const { data, error, reload } = useLoad(() =>
    api<{ items: Source[]; adapterTypes: string[] }>("GET", "/sources"),
  );
  const [editing, setEditing] = useState<Source | "new" | null>(null);
  const [setup, setSetup] = useState<{ source: Source; result?: TokenResult }>();
  const [actionError, setActionError] = useState<unknown>();

  const rotate = async (s: Source) => {
    if (
      !confirm(`Generate a new token for "${s.name}"? The current token stops working immediately.`)
    )
      return;
    try {
      setSetup({ source: s, result: await api<TokenResult>("POST", `/sources/${s.id}/token`) });
    } catch (err) {
      setActionError(err);
    }
  };

  const remove = async (s: Source) => {
    if (
      !confirm(
        `Delete "${s.name}"? Webhooks sent to it will be rejected, and alerts it has waiting for a digest or held back as flapping are discarded.`,
      )
    )
      return;
    try {
      await api("DELETE", `/sources/${s.id}`);
      await reload();
    } catch (err) {
      setActionError(err);
    }
  };

  const toggle = async (s: Source) => {
    try {
      await api("PATCH", `/sources/${s.id}`, { enabled: !s.enabled });
      await reload();
    } catch (err) {
      setActionError(err);
    }
  };

  return (
    <>
      <PageHeader
        title="Sources"
        description="Each source is a service that sends webhooks to Flarehook, with its own URL and token."
        action={
          <Button variant="primary" onClick={() => setEditing("new")}>
            Add source
          </Button>
        }
      />
      <IngestBlockedBanner />
      <ErrorBanner error={error ?? actionError} />
      {data && data.items.length === 0 && (
        <Empty>No sources yet. Add one to get a webhook URL for your service.</Empty>
      )}
      <div className="space-y-3">
        {data?.items.map((s) => (
          <Card key={s.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">{s.name}</h2>
                  <Badge>{ADAPTER_LABELS[s.adapter_type] ?? s.adapter_type}</Badge>
                  {!s.enabled && <Badge color="amber">disabled</Badge>}
                  {s.store_raw && <Badge color="blue">storing payloads</Badge>}
                  {s.enabled && s.heartbeat && (
                    <Badge color={HEARTBEAT_STATES[s.heartbeat.state].color}>
                      {HEARTBEAT_STATES[s.heartbeat.state].label}
                    </Badge>
                  )}
                </div>
                {s.enabled && s.heartbeat?.last_seen_at && (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Last check-in: {new Date(s.heartbeat.last_seen_at).toLocaleString()}
                  </p>
                )}
                <code className="mt-1 block truncate text-xs text-slate-500 dark:text-slate-400">
                  {s.webhook_url}
                </code>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setSetup({ source: s })}>
                  Setup
                </Button>
                <Button size="sm" onClick={() => setEditing(s)}>
                  Edit
                </Button>
                <Button size="sm" onClick={() => toggle(s)}>
                  {s.enabled ? "Disable" : "Enable"}
                </Button>
                <Button size="sm" onClick={() => rotate(s)}>
                  New token
                </Button>
                <Button size="sm" variant="ghost" onClick={() => remove(s)}>
                  Delete
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {editing && (
        <SourceForm
          source={editing === "new" ? undefined : editing}
          adapterTypes={data?.adapterTypes ?? Object.keys(ADAPTER_LABELS)}
          onClose={() => setEditing(null)}
          onSaved={async (created) => {
            setEditing(null);
            if (created) setSetup(created);
            await reload();
          }}
        />
      )}
      {setup && <SetupModal {...setup} onClose={() => setSetup(undefined)} />}
    </>
  );
}

function SourceForm({
  source,
  adapterTypes,
  onClose,
  onSaved,
}: {
  source?: Source;
  adapterTypes: string[];
  onClose: () => void;
  onSaved: (created?: { source: Source; result: TokenResult }) => void;
}) {
  const [name, setName] = useState(source?.name ?? "");
  const [slug, setSlug] = useState(source?.slug ?? "");
  const [adapterType, setAdapterType] = useState(source?.adapter_type ?? "uptime-kuma");
  const [storeRaw, setStoreRaw] = useState(source?.store_raw ?? false);
  const [config, setConfig] = useState(
    source && Object.keys(source.config).length ? JSON.stringify(source.config, null, 2) : "",
  );
  const [beat, setBeat] = useState(heartbeatFields(source?.config));
  const isHeartbeat = adapterType === "heartbeat";
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      let parsedConfig: unknown;
      if (adapterType === "generic") {
        try {
          parsedConfig = config.trim() ? JSON.parse(config) : {};
        } catch {
          throw new Error("Mapping config is not valid JSON");
        }
      } else if (isHeartbeat) {
        parsedConfig = {
          timeoutMinutes: Number(beat.timeoutMinutes),
          severity: beat.severity,
          reminderHours: Number(beat.reminderHours),
        };
      }
      if (source) {
        await api("PATCH", `/sources/${source.id}`, {
          name,
          store_raw: storeRaw,
          ...(parsedConfig !== undefined ? { config: parsedConfig } : {}),
        });
        onSaved();
      } else {
        const r = await api<{ source: Source } & TokenResult>("POST", "/sources", {
          name,
          slug: slug || undefined,
          adapter_type: adapterType,
          store_raw: storeRaw,
          config: parsedConfig,
        });
        onSaved({ source: r.source, result: r });
      }
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={source ? `Edit ${source.name}` : "Add source"}
      onClose={onClose}
      error={error}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving || !name.trim()}>
            {source ? "Save" : "Create"}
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
            placeholder="Main Proxmox"
          />
        )}
      </Field>
      {!source && (
        <>
          <Field
            label="Slug"
            help="Used in the webhook URL. Leave empty to generate it from the name."
          >
            {(id) => (
              <Input
                id={id}
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="main-pve"
              />
            )}
          </Field>
          <Field label="Type">
            {(id) => (
              <Select id={id} value={adapterType} onChange={(e) => setAdapterType(e.target.value)}>
                {adapterTypes.map((t) => (
                  <option key={t} value={t}>
                    {ADAPTER_LABELS[t] ?? t}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </>
      )}
      {adapterType === "generic" && (
        <Field
          label="Field mapping (JSON)"
          help="Paths into the payload for each alert field. See the Generic Adapter page in the wiki."
        >
          {(id) => (
            <Textarea
              id={id}
              rows={9}
              value={config}
              placeholder={GENERIC_EXAMPLE}
              onChange={(e) => setConfig(e.target.value)}
            />
          )}
        </Field>
      )}
      {isHeartbeat ? (
        <>
          <Field
            label="Offline after (minutes)"
            help="How long without a check-in before you get an alert. At least 5. Checked every five minutes."
          >
            {(id) => (
              <Input
                id={id}
                type="number"
                min={5}
                value={beat.timeoutMinutes}
                onChange={(e) => setBeat({ ...beat, timeoutMinutes: e.target.value })}
              />
            )}
          </Field>
          <Field label="Severity">
            {(id) => (
              <Select
                id={id}
                value={beat.severity}
                onChange={(e) => setBeat({ ...beat, severity: e.target.value })}
              >
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </Select>
            )}
          </Field>
          <Field
            label="Remind every (hours)"
            help="Repeats the alert while it is still offline. Leave empty for no reminders."
          >
            {(id) => (
              <Input
                id={id}
                type="number"
                min={0}
                value={beat.reminderHours}
                onChange={(e) => setBeat({ ...beat, reminderHours: e.target.value })}
              />
            )}
          </Field>
        </>
      ) : (
        <Checkbox
          label="Store raw payloads"
          help="Keeps the original webhook body in the alert log. Useful while setting up a source."
          checked={storeRaw}
          onChange={setStoreRaw}
        />
      )}
    </Modal>
  );
}

/** Shows what to paste into the service. The token is only known right after it was made. */
function SetupModal({
  source,
  result,
  onClose,
}: {
  source: Source;
  result?: TokenResult;
  onClose: () => void;
}) {
  const guide = setupFor(source.adapter_type);
  const values = result ?? {
    token: TOKEN_PLACEHOLDER,
    webhook_url: source.webhook_url,
    webhook_url_with_token: `${source.webhook_url}?token=${TOKEN_PLACEHOLDER}`,
  };
  const fields = guide.fields(values);
  return (
    <Modal
      title={`Set up ${source.name}`}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <p className="text-sm text-slate-600 dark:text-slate-400">{guide.intro}</p>
      <p className="text-sm text-amber-800 dark:text-amber-300">
        {result
          ? "Copy these now. The token is not shown again; generate a new one if you lose it."
          : `Replace ${TOKEN_PLACEHOLDER} with the source's token. If you no longer have it, use New token.`}
      </p>
      {fields.map((f) => (
        <CopyField key={f.label} {...f} />
      ))}
      {result && !fields.some((f) => f.value === result.token) && (
        <CopyField label="Token" value={result.token} />
      )}
    </Modal>
  );
}
