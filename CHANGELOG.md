# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/nypoet/flarehook/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/nypoet/flarehook/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/nypoet/flarehook/releases/tag/v0.2.0
