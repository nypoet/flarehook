# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/nypoet/flarehook/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/nypoet/flarehook/releases/tag/v0.2.0
