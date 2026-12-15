import { useEffect, useMemo, useState } from "react";
import { api, type Settings } from "../api";
import { Button, Card, ErrorBanner, Field, Input, PageHeader } from "../components/ui";
import { useLoad } from "../hooks";

export function SettingsPage() {
  const { data, error } = useLoad(() => api<Settings>("GET", "/settings"));
  const [timezone, setTimezone] = useState("");
  const [retention, setRetention] = useState("");
  const [saveError, setSaveError] = useState<unknown>();
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data) {
      setTimezone(data.timezone);
      setRetention(String(data.log_retention_days));
    }
  }, [data]);

  const zones = useMemo(() => {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch {
      return [];
    }
  }, []);

  const save = async () => {
    setSaved(false);
    try {
      await api("PUT", "/settings", { timezone, log_retention_days: Number(retention) });
      setSaveError(undefined);
      setSaved(true);
    } catch (err) {
      setSaveError(err);
    }
  };

  return (
    <>
      <PageHeader title="Settings" />
      <ErrorBanner error={error ?? saveError} />
      <Card className="max-w-lg space-y-4 p-5">
        <Field label="Time zone" help="Quiet hours in routing rules use this time zone.">
          {(id) => (
            <>
              <Input
                id={id}
                list="timezones"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Europe/Berlin"
              />
              <datalist id="timezones">
                {zones.map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label="Keep alert log for (days)" help="How many days of alert history to keep.">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={365}
              value={retention}
              onChange={(e) => setRetention(e.target.value)}
            />
          )}
        </Field>
        <div className="flex items-center gap-3">
          <Button variant="primary" onClick={save} disabled={!data}>
            Save
          </Button>
          {saved && <span className="text-sm text-emerald-700 dark:text-emerald-300">Saved.</span>}
        </div>
      </Card>
    </>
  );
}
