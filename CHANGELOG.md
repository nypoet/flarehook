# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Heartbeat source. Your homelab checks in every minute, and Flarehook alerts
  you when the check-ins stop, for example because the internet connection or
  the power is out. You also hear when it is back and how long it was gone.
- A logo, shown in the dashboard and the browser tab.

## [1.6.0] - 2026-12-29

### Added

- Apprise destination, through a self-hosted Apprise API server. It uses a
  configuration stored on the server or Apprise URLs kept in Flarehook, and
  reaches the many services Apprise supports.
- PagerDuty, GoAlert and Alerta destinations. A recovery closes the incident
  its alert opened.
- Cloudflare source for account notifications, such as tunnel health, DDoS
  attacks and expiring certificates. The token goes in the webhook's Secret
  field, which Cloudflare sends in the `cf-webhook-auth` header.
- SMS through Twilio, kept to three message segments, and email through Resend.

### Changed

- Destination types are listed alphabetically.

### Fixed

- Messages show the same severity as the alert log. A one-off alert was always
  labelled "Info", and an ongoing one with info severity was labelled "Warning".

## [1.5.1] - 2026-12-29

### Added

- After you create a source, the dashboard shows everything to paste into the
  service, in the order its form asks for it, with a copy button for each part.
  For Proxmox this includes the body template. A **Setup** button shows the
  same for sources you already have.
- Webhooks with a valid token that Flarehook cannot read, such as one with an
  empty body, now appear in the alert log as `failed` with the reason.
- The Proxmox source is confirmed to work with Proxmox Datacenter Manager.

## [1.5.0] - 2026-12-28

### Added

- Microsoft Teams (through a Workflows webhook), Google Chat, Mattermost,
  Rocket.Chat and Nextcloud Talk (as a bot) destinations. Formatting characters
  in alerts are shown as they were sent, and words like `@all` do not notify a
  whole channel in Mattermost, Rocket.Chat and Nextcloud Talk.

## [1.4.0] - 2026-12-28

### Added

- Incus and IncusOS source, through an Incus logging target of type webhook.
  Instances that stop without being asked to (a crash, or a shutdown from
  inside the guest) fire an alert that clears when the instance starts again.
  Cluster members going offline, and warning and error log messages, are
  reported too. Stops requested through Incus are ignored.
- Sources can ignore events that are not alerts. Flarehook answers them with
  `202` and `"status": "ignored"` and does not log them.
- Gotify, Matrix, Home Assistant notify, Bark and Pushbullet destinations.
- Webhook destination, which posts each alert as JSON to any URL with optional
  custom headers.
- Every destination on a server you run yourself accepts a Cloudflare Access
  service token.

## [1.2.1] - 2026-12-17

### Fixed

- Dialogs taller than the window, such as adding a Signal destination, were
  cut off at the top and could not be scrolled. Dialogs now fit the window,
  keep their title and buttons in view, and scroll only the form. Save errors
  stay visible above the form.

## [1.2.0] - 2026-12-16

### Added

- An "Update Flarehook" GitHub Actions workflow for copies made with the
  Deploy to Cloudflare button. Run from the Actions tab, or daily when the
  `FLAREHOOK_AUTO_UPDATE` repository variable is `true`, it replaces the
  copy's files with the latest release in one commit, keeps the Worker name,
  database settings and workflows, and pushes so Workers Builds redeploys.
- Signal destination, through a self-hosted signal-cli-rest-api server. It
  sends to phone numbers and groups, with optional basic auth or a Cloudflare
  Access service token for servers behind Access.

### Fixed

- A destination that answers with a redirect, such as a login page in front
  of a self-hosted service, is now reported as a failed delivery instead of
  being followed and logged as sent.

### Changed

- Destination types are no longer limited by a database constraint, so new
  destinations need no schema change. Migration `0002` rebuilds the
  `destinations` table and keeps every row.

## [1.1.1] - 2026-12-16

### Added

- The Sources and Alert log pages warn when Cloudflare Access blocks
  webhooks. Services then report success while nothing reaches Flarehook,
  because Access redirects them to its sign-in page. The dashboard checks this
  with a request to the new `GET /ingest/check` endpoint, which returns `204`.

## [1.1.0] - 2026-12-16

### Added

- `pnpm run setup:access` sets up Cloudflare Access through the Cloudflare
  API: an application for the dashboard that lets in the given email
  addresses, an application that lets webhooks through to `/ingest/`, and the
  `AUTH_MODE`, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` settings on the Worker.
  Running it again updates the same applications and policies.

## [1.0.0] - 2026-12-16

### Added

- `pnpm run deploy` creates the D1 database if needed, applies migrations and
  deploys in one step, and the README has a Deploy to Cloudflare button.

### Changed

- Destinations cannot be saved while `CHANNEL_SECRET_KEY` is missing, shorter
  than 32 characters or still the example placeholder. Existing destinations
  are still decrypted with the current key.

## [0.3.1] - 2026-12-16

### Fixed

- Deleting a source discards the alerts it has queued for a quiet-hours digest
  or held back by flap damping, along with its deduplication state. Before,
  they were still delivered after the source was gone.

## [0.3.0] - 2026-12-16

### Added

- Scheduled runs every five minutes send quiet-hours digests once a rule's
  quiet window ends, one message per rule and destination.
- Failed deliveries that may succeed later (timeouts, rate limits, server
  errors) are retried up to five attempts in total, 5, 10, 20 and 40 minutes
  apart. The alert log shows deliveries that are still being retried and the
  final result.
- A daily cleanup at 04:00 UTC removes alert logs older than the retention
  setting, stale alert state and abandoned queue rows.
- Pushover sounds per severity can be set in the dashboard.
- Ingest requests are rate limited per source and client address (120 per
  minute in each Cloudflare location) with the Workers rate limiting binding.
  Requests over the limit get `429 Too Many Requests`.

### Fixed

- Firing alerts held back by flap damping are now delivered once their cooldown
  passes without a recovery. Before, they were never sent.
- Telegram messages stay within Telegram's length limit even with long titles,
  tags or links.
- Uptime Kuma alerts show the target that belongs to the monitor's type. DNS,
  ping, port and group monitors no longer show a URL left over from an earlier
  monitor type or from the monitor they were cloned from.

## [0.2.1] - 2026-12-16

### Fixed

- Deploys no longer reset sign-in and email variables set in the Cloudflare
  dashboard. These settings are no longer declared in `wrangler.jsonc`, and
  `keep_vars` is enabled.
- The recovery of a queued or dropped warning followed the recovery's own
  severity, so it could bypass quiet hours. Recoveries now take the severity of
  the incident they resolve.

### Changed

- Failed Cloudflare Access sign-ins explain whether no Access token arrived or
  the token did not match `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
- Failed OpenID Connect sign-ins name the step that failed and the reason.

## [0.2.0] - 2026-12-15

### Added

- Web dashboard for sources, destinations, routing rules, settings and a live
  alert log, with test alerts for destinations.
- Admin API under `/api/admin`.
- Admin sign-in through Cloudflare Access or any OpenID Connect provider
  (`AUTH_MODE`), with email and group allowlists.
- Ingest accepts `multipart/form-data` bodies with a `payload` or `data` field.
- Ingest endpoint `POST /ingest/:sourceSlug` with per-source tokens, accepted as a
  bearer token, `X-Webhook-Token` header, HTTP Basic password or `token` query parameter.
- Adapters for Uptime Kuma, Proxmox VE, UniFi Alarm Manager, Home Assistant,
  Sonarr/Radarr/Lidarr/Readarr/Prowlarr, and a configurable generic JSON mapper.
- Deduplication with per-rule cooldowns, guaranteed recovery notifications and
  flap damping.
- Routing rules with source, severity and tag matching, quiet hours and
  stop-on-match.
- Destinations for Discord, Telegram, ntfy, Pushover, Slack and Cloudflare Email
  Routing, with credentials encrypted at rest.
- D1 schema, CI workflow and release deploy workflow.

[Unreleased]: https://github.com/nypoet/flarehook/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/nypoet/flarehook/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/nypoet/flarehook/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/nypoet/flarehook/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/nypoet/flarehook/compare/v1.2.1...v1.4.0
[1.2.1]: https://github.com/nypoet/flarehook/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/nypoet/flarehook/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/nypoet/flarehook/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/nypoet/flarehook/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/nypoet/flarehook/compare/v0.3.1...v1.0.0
[0.3.1]: https://github.com/nypoet/flarehook/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/nypoet/flarehook/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/nypoet/flarehook/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/nypoet/flarehook/releases/tag/v0.2.0
