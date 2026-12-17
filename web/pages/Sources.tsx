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

const ADAPTER_LABELS: Record<string, string> = {
  "uptime-kuma": "Uptime Kuma",
  proxmox: "Proxmox VE",
  unifi: "UniFi",
  "home-assistant": "Home Assistant",
  arr: "Sonarr / Radarr / *arr",
  incus: "Incus / IncusOS",
  generic: "Generic JSON",
};

const AUTH_HINTS: Record<string, string> = {
  "uptime-kuma":
    'In the webhook notification, add a custom header: {"Authorization": "Bearer <token>"}.',
  proxmox: "Add a header to the webhook target: Authorization = Bearer <token>.",
  unifi: "UniFi alarm webhooks cannot set headers. Use the URL that includes the token.",
  "home-assistant": "Add an Authorization: Bearer <token> header to the rest_command.",
  arr: "In the Webhook connection, leave Username empty and paste the token as Password.",
  incus:
    "Incus webhook targets cannot send credentials. Use the URL that includes the token as logging.NAME.target.address.",
  generic: "Send the token as Authorization: Bearer <token>, or use the URL with the token.",
};

const GENERIC_EXAMPLE = `{
  "title": "monitor.name",
  "message": "msg",
  "status": "state",
  "fingerprint": "my-app:{{monitor.id}}",
  "statusMap": { "down": "firing", "up": "resolved" }
}`;

export function SourcesPage() {
  const { data, error, reload } = useLoad(() =>
    api<{ items: Source[]; adapterTypes: string[] }>("GET", "/sources"),
  );
  const [editing, setEditing] = useState<Source | "new" | null>(null);
  const [token, setToken] = useState<{
    source: Source | { name: string; adapter_type: string };
    result: TokenResult;
  }>();
  const [actionError, setActionError] = useState<unknown>();

  const rotate = async (s: Source) => {
    if (
      !confirm(`Generate a new token for "${s.name}"? The current token stops working immediately.`)
    )
      return;
    try {
      setToken({ source: s, result: await api<TokenResult>("POST", `/sources/${s.id}/token`) });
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
                </div>
                <code className="mt-1 block truncate text-xs text-slate-500 dark:text-slate-400">
                  {s.webhook_url}
                </code>
              </div>
              <div className="flex flex-wrap gap-2">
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
            if (created) setToken(created);
            await reload();
          }}
        />
      )}
      {token && <TokenModal {...token} onClose={() => setToken(undefined)} />}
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
      <Checkbox
        label="Store raw payloads"
        help="Keeps the original webhook body in the alert log. Useful while setting up a source."
        checked={storeRaw}
        onChange={setStoreRaw}
      />
    </Modal>
  );
}

function TokenModal({
  source,
  result,
  onClose,
}: {
  source: { name: string; adapter_type: string };
  result: TokenResult;
  onClose: () => void;
}) {
  return (
    <Modal
      title={`Webhook for ${source.name}`}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <p className="text-sm text-amber-800 dark:text-amber-300">
        Copy the token now. It is not shown again; generate a new one if you lose it.
      </p>
      <CopyField label="Webhook URL" value={result.webhook_url} />
      <CopyField label="Token" value={result.token} />
      <CopyField
        label="URL with token (for services that cannot set headers)"
        value={result.webhook_url_with_token}
      />
      {AUTH_HINTS[source.adapter_type] && (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {AUTH_HINTS[source.adapter_type]}
        </p>
      )}
    </Modal>
  );
}
