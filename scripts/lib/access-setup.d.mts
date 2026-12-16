export type Api = (method: string, path: string, body?: unknown) => Promise<unknown>;

export const OWNER_POLICY: string;
export const WEBHOOK_POLICY: string;
export const DASHBOARD_APP: string;
export const WEBHOOK_APP: string;

export function normalizeHostname(value: string): string;
export function findApp<T extends { type?: string }>(apps: T[], target: string): T | undefined;
export function setupAccess(options: {
  api: Api;
  hostname: string;
  worker: string;
  emails: string[];
  dryRun?: boolean;
  log?: (line: string) => void;
}): Promise<{ teamDomain: string; aud: string | undefined; warnings: string[] }>;
