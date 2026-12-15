import { useState } from "react";
import { api, type Destination, type Rule, type Severity, type Source } from "../api";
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
  severityColor,
  Textarea,
} from "../components/ui";
import { useLoad } from "../hooks";

interface Lookups {
  sources: Source[];
  destinations: Destination[];
}

export function RulesPage() {
  const rules = useLoad(() => api<{ items: Rule[] }>("GET", "/rules"));
  const lookups = useLoad<Lookups>(async () => {
    const [s, d] = await Promise.all([
      api<{ items: Source[] }>("GET", "/sources"),
      api<{ items: Destination[] }>("GET", "/destinations"),
    ]);
    return { sources: s.items, destinations: d.items };
  });
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [actionError, setActionError] = useState<unknown>();

  const items = rules.data?.items ?? [];
  const destName = (id: number) =>
    lookups.data?.destinations.find((d) => d.id === id)?.name ?? `#${id}`;

  const move = async (index: number, delta: number) => {
    const next = [...items];
    const [rule] = next.splice(index, 1);
    if (!rule) return;
    next.splice(index + delta, 0, rule);
    try {
      await api("POST", "/rules/order", { ids: next.map((r) => r.id) });
      await rules.reload();
    } catch (err) {
      setActionError(err);
    }
  };

  const remove = async (r: Rule) => {
    if (!confirm(`Delete rule "${r.name}"?`)) return;
    try {
      await api("DELETE", `/rules/${r.id}`);
      await rules.reload();
    } catch (err) {
      setActionError(err);
    }
  };

  return (
    <>
      <PageHeader
        title="Routing rules"
        description="Rules are checked from top to bottom. Every matching rule applies until one marked “stop” matches."
        action={
          <Button variant="primary" onClick={() => setEditing("new")}>
            Add rule
          </Button>
        }
      />
      <ErrorBanner error={rules.error ?? lookups.error ?? actionError} />
      {rules.data && items.length === 0 && (
        <Empty>No rules yet. Alerts are logged but not sent until a rule matches them.</Empty>
      )}
      <div className="space-y-3">
        {items.map((r, i) => (
          <Card key={r.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-medium">{r.name}</h2>
                  {!r.enabled && <Badge color="amber">disabled</Badge>}
                  {r.stop_on_match && <Badge>stop</Badge>}
                </div>
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                  <span>{r.match_source ?? "Any source"}</span>
                  <span>·</span>
                  <Badge color={severityColor(r.match_min_severity)}>{r.match_min_severity}+</Badge>
                  {Object.entries(r.match_tags).map(([k, v]) => (
                    <Badge key={k}>
                      {k}={v}
                    </Badge>
                  ))}
                  <span>·</span>
                  <span>cooldown {formatDuration(r.cooldown_seconds)}</span>
                  {r.quiet_hours_start && (
                    <>
                      <span>·</span>
                      <span>
                        quiet {r.quiet_hours_start}–{r.quiet_hours_end} ({r.quiet_hours_action}
                        {r.quiet_hours_allow_critical ? ", critical allowed" : ""})
                      </span>
                    </>
                  )}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  →{" "}
                  {r.destination_ids.length
                    ? r.destination_ids.map(destName).join(", ")
                    : "no destinations"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                  aria-label="Move up"
                >
                  ↑
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={i === items.length - 1}
                  onClick={() => move(i, 1)}
                  aria-label="Move down"
                >
                  ↓
                </Button>
                <Button size="sm" onClick={() => setEditing(r)}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" onClick={() => remove(r)}>
                  Delete
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>
      {editing && lookups.data && (
        <RuleForm
          rule={editing === "new" ? undefined : editing}
          lookups={lookups.data}
          nextPriority={(items.at(-1)?.priority ?? 0) + 10}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await rules.reload();
          }}
        />
      )}
    </>
  );
}

function formatDuration(seconds: number): string {
  if (seconds === 0) return "none";
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function tagsToText(tags: Record<string, string>): string {
  return Object.entries(tags)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function textToTags(text: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) tags[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return tags;
}

function RuleForm({
  rule,
  lookups,
  nextPriority,
  onClose,
  onSaved,
}: {
  rule?: Rule;
  lookups: Lookups;
  nextPriority: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(rule?.name ?? "");
  const [source, setSource] = useState(rule?.match_source ?? "");
  const [severity, setSeverity] = useState<Severity>(rule?.match_min_severity ?? "info");
  const [tags, setTags] = useState(tagsToText(rule?.match_tags ?? {}));
  const [cooldown, setCooldown] = useState(String(rule?.cooldown_seconds ?? 300));
  const [quiet, setQuiet] = useState(Boolean(rule?.quiet_hours_start));
  const [quietStart, setQuietStart] = useState(rule?.quiet_hours_start ?? "22:00");
  const [quietEnd, setQuietEnd] = useState(rule?.quiet_hours_end ?? "07:00");
  const [quietAction, setQuietAction] = useState(rule?.quiet_hours_action ?? "digest");
  const [allowCritical, setAllowCritical] = useState(rule?.quiet_hours_allow_critical ?? true);
  const [stop, setStop] = useState(rule?.stop_on_match ?? false);
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [destinations, setDestinations] = useState<number[]>(rule?.destination_ids ?? []);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const body = {
        name,
        match_source: source || null,
        match_min_severity: severity,
        match_tags: textToTags(tags),
        cooldown_seconds: Number(cooldown),
        quiet_hours_start: quiet ? quietStart : null,
        quiet_hours_end: quiet ? quietEnd : null,
        quiet_hours_action: quietAction,
        quiet_hours_allow_critical: allowCritical,
        stop_on_match: stop,
        destination_ids: destinations,
        enabled,
        ...(rule ? {} : { priority: nextPriority }),
      };
      await api(rule ? "PATCH" : "POST", rule ? `/rules/${rule.id}` : "/rules", body);
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={rule ? `Edit ${rule.name}` : "Add rule"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving || !name.trim()}>
            {rule ? "Save" : "Create"}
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
            placeholder="Critical to phone"
          />
        )}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Source">
          {(id) => (
            <Select id={id} value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">Any source</option>
              {lookups.sources.map((s) => (
                <option key={s.id} value={s.slug}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Minimum severity">
          {(id) => (
            <Select
              id={id}
              value={severity}
              onChange={(e) => setSeverity(e.target.value as Severity)}
            >
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </Select>
          )}
        </Field>
      </div>
      <Field
        label="Required tags"
        help="One key=value per line. All must match. Leave empty to match any tags."
      >
        {(id) => (
          <Textarea
            id={id}
            rows={2}
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="hostname=pve1"
          />
        )}
      </Field>
      <Field
        label="Cooldown (seconds)"
        help="Repeats of the same alert inside this window are not sent again."
      >
        {(id) => (
          <Input
            id={id}
            type="number"
            min={0}
            value={cooldown}
            onChange={(e) => setCooldown(e.target.value)}
          />
        )}
      </Field>
      <fieldset className="space-y-3 rounded-md border border-slate-200 p-3 dark:border-slate-700">
        <Checkbox
          label="Quiet hours"
          checked={quiet}
          onChange={setQuiet}
          help="Uses the time zone from Settings."
        />
        {quiet && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="From">
                {(id) => (
                  <Input
                    id={id}
                    type="time"
                    value={quietStart}
                    onChange={(e) => setQuietStart(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Until">
                {(id) => (
                  <Input
                    id={id}
                    type="time"
                    value={quietEnd}
                    onChange={(e) => setQuietEnd(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <Field label="During quiet hours">
              {(id) => (
                <Select
                  id={id}
                  value={quietAction}
                  onChange={(e) => setQuietAction(e.target.value as "drop" | "digest")}
                >
                  <option value="digest">Hold for a digest when quiet hours end</option>
                  <option value="drop">Drop the notification</option>
                </Select>
              )}
            </Field>
            <Checkbox
              label="Send critical alerts anyway"
              checked={allowCritical}
              onChange={setAllowCritical}
            />
          </>
        )}
      </fieldset>
      <div className="space-y-1">
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Destinations</p>
        {lookups.destinations.length === 0 && (
          <p className="text-xs text-slate-500">Add a destination first.</p>
        )}
        {lookups.destinations.map((d) => (
          <Checkbox
            key={d.id}
            label={d.name}
            checked={destinations.includes(d.id)}
            onChange={(on) =>
              setDestinations((ids) => (on ? [...ids, d.id] : ids.filter((x) => x !== d.id)))
            }
          />
        ))}
      </div>
      <Checkbox
        label="Stop after this rule"
        help="Rules below this one are skipped when it matches."
        checked={stop}
        onChange={setStop}
      />
      <Checkbox label="Enabled" checked={enabled} onChange={setEnabled} />
    </Modal>
  );
}
