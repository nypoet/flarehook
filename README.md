<img src="public/logo.svg" alt="" width="96" height="96">

# Flarehook

Homelab alert router and notification gateway that runs on Cloudflare Workers.

Flarehook receives webhooks from the services in your homelab, turns them into
one common alert format, drops repeats, and sends what is left to Discord,
Telegram, Signal, ntfy, Pushover, Slack or email. It runs entirely on the
Cloudflare Workers free tier, using D1 for state.

[![CI](https://github.com/nypoet/flarehook/actions/workflows/ci.yml/badge.svg)](https://github.com/nypoet/flarehook/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nypoet/flarehook)](https://github.com/nypoet/flarehook/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

![The alert log in the Flarehook dashboard](docs/images/alert-log.png)

## Why Flarehook

Most webhook routers and notification relays are services you host yourself,
or general-purpose tools that pass a payload from one URL to another.
Flarehook takes a narrower approach, aimed at homelab monitoring:

- **It does not go down with your homelab.** Flarehook runs on Cloudflare's
  network, not on your hardware. A failed host, a full disk or a broken
  reverse proxy does not stop alerts from the services that are still
  running, and an off-site monitor can still tell you when the whole lab is
  offline.
- **Nothing to host or expose.** There is no server, container or database to
  maintain, and no port to open. Your services make outgoing HTTPS requests,
  and the dashboard sits behind Cloudflare Access or your own identity
  provider.
- **It understands alerts, not just payloads.** Adapters turn each service's
  format into one alert model with a status, a severity and a stable
  fingerprint. That is what makes deduplication, recoveries that report how
  many repeats were held back, flap damping, quiet hours and digests work the
  same way for every source.
- **It costs nothing to run.** A typical homelab stays well within the free
  Workers and D1 plans, and the daily cleanup keeps the database small.

It is not a good fit if your services cannot reach the internet, if you need
everything to stay on your own network, or if you route a high volume of
events that would exceed the free plan.

## Features

- **Built-in adapters** for Uptime Kuma, Proxmox VE, UniFi Alarm Manager,
  Home Assistant, Incus, Cloudflare account notifications and the *arr apps
  (Sonarr, Radarr, Lidarr, Readarr, Prowlarr), plus a generic mapper for
  anything else that sends JSON.
- **Deduplication** with a cooldown per routing rule. Recoveries are always
  delivered and include how many repeats were held back. A service that flaps
  between up and down is damped instead of flooding your phone.
- **Routing rules** that match on source, minimum severity and tags, with quiet
  hours that either drop alerts or collect them into a digest sent when the
  quiet window ends. Critical alerts can be allowed through.
- **Reliable delivery**: failed deliveries are retried with backoff when the
  destination may recover, such as on timeouts, rate limits and server errors.
- **Destinations**: Discord, Telegram, Signal, Matrix, Slack, Microsoft Teams,
  Google Chat, Mattermost, Rocket.Chat, Nextcloud Talk, ntfy, Gotify, Pushover,
  Pushbullet, Bark, Apprise, Home Assistant, PagerDuty, GoAlert, Alerta, SMS
  through Twilio, email through Cloudflare or Resend, and a webhook for
  anything else. Credentials are encrypted at rest with AES-GCM.
- **Dashboard** for managing sources, destinations and rules, with a live
  alert log. Sign in through Cloudflare Access or any OpenID Connect provider
  (Authentik, Authelia, Keycloak, Pocket ID, Google and others).
- **Free plan friendly**: no KV, a small D1 footprint with daily cleanup, a few
  milliseconds of CPU time per request, and a per-source rate limit on the
  ingest endpoint.

## How it works

```
service ──webhook──▶ /ingest/:source ──▶ adapter ──▶ routing ──▶ dedup ──▶ destinations
                         (token)          (normalize)  (rules)    (D1)      (fan out)
```

Each source gets its own URL and token. The adapter for that source converts
the payload into a unified alert with a stable fingerprint. Routing rules decide
which destinations should hear about it, deduplication decides whether now is
the right time, and delivery happens after the webhook has already been
answered with `202 Accepted`. A scheduled job runs every five minutes to send
quiet-hours digests, retry failed deliveries and release alerts held back by
flap damping.

## Getting started

You need a Cloudflare account and Node.js 22 or newer.

```sh
git clone https://github.com/nypoet/flarehook.git
cd flarehook
pnpm install
```

### Run locally

```sh
cp .dev.vars.example .dev.vars    # set CHANNEL_SECRET_KEY, uncomment DEV_BYPASS_AUTH
pnpm db:migrate:local
pnpm dev
```

### Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nypoet/flarehook)

The button copies the repository to your GitHub account, creates the D1
database, asks for `CHANNEL_SECRET_KEY` and deploys with Workers Builds.

To deploy from your machine instead:

```sh
pnpm exec wrangler login
pnpm run deploy
openssl rand -base64 32 | pnpm exec wrangler secret put CHANNEL_SECRET_KEY
```

`pnpm run deploy` builds the project, creates the D1 database if it does not
exist, applies migrations and deploys.

Either way, then configure how you sign in to the dashboard: put the hostname
behind Cloudflare Access and set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, or set
`AUTH_MODE` to `oidc` and configure your identity provider. The wiki covers
both. Keep `CHANNEL_SECRET_KEY` somewhere safe: destination credentials cannot
be decrypted without it.

Detailed setup guides for each adapter and destination are in the
[wiki](https://github.com/nypoet/flarehook/wiki).

## Documentation

The [wiki](https://github.com/nypoet/flarehook/wiki) has the full
documentation, including:

- [Installation](https://github.com/nypoet/flarehook/wiki/Installation) and
  [Authentication](https://github.com/nypoet/flarehook/wiki/Authentication)
- [Sending webhooks](https://github.com/nypoet/flarehook/wiki/Sending-Webhooks)
  and a setup guide for each adapter
- [Routing rules](https://github.com/nypoet/flarehook/wiki/Routing-Rules) and
  [Deduplication](https://github.com/nypoet/flarehook/wiki/Deduplication)
- [Limits and hardening](https://github.com/nypoet/flarehook/wiki/Limits-and-Hardening)
- [Troubleshooting](https://github.com/nypoet/flarehook/wiki/Troubleshooting) and the
  [FAQ](https://github.com/nypoet/flarehook/wiki/FAQ)

![Routing rules in the Flarehook dashboard](docs/images/routing-rules.png)

## Sending alerts

```sh
curl -X POST "https://flarehook.example.workers.dev/ingest/my-source" \
  -H "Authorization: Bearer <source token>" \
  -H "Content-Type: application/json" \
  -d @payload.json
```

The token can also be sent as an `X-Webhook-Token` header, as the password of
HTTP Basic auth (useful for the *arr apps), or as a `token` query parameter for
services that cannot set headers.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues should be reported
privately as described in [SECURITY.md](SECURITY.md).

## AI assistance

Parts of this project were written with the help of AI coding tools. All code
is reviewed and tested by the maintainer.

## License

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for
attribution requirements.
