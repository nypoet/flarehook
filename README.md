<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img src="docs/images/banner.png" alt="Flarehook: homelab alert router and notification gateway" width="640">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/nypoet/flarehook/actions/workflows/ci.yml"><img src="https://github.com/nypoet/flarehook/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/nypoet/flarehook/releases"><img src="https://img.shields.io/github/v/release/nypoet/flarehook" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="#getting-started">Getting started</a> ·
  <a href="https://github.com/nypoet/flarehook/wiki">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/nypoet/flarehook/issues">Issues</a>
</p>

Flarehook receives webhooks from the services in your homelab, turns them into
one common alert format, drops repeats, and sends what is left to the apps you
already use. It runs on the Cloudflare Workers free plan, so there is no server
of yours that has to stay up for alerts to go out.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hub-dark.svg">
  <img src="docs/images/hub.svg" alt="Services such as Uptime Kuma and Proxmox VE send webhooks to Flarehook, which passes alerts on to apps such as Discord and Telegram">
</picture>

## Features

- **Deduplication.** Repeats are held back for a cooldown you choose.
  Recoveries always get through and say how many repeats were held back, and a
  service that flaps between up and down does not flood your phone.
- **Heartbeat.** Your homelab checks in every minute. When it goes silent,
  because the internet, the power or a host is down, you get an alert.
- **Routing rules.** Match on source, severity and tags. Quiet hours drop
  alerts or collect them into a digest, and can let critical ones through.
- **Reliable delivery.** Deliveries that fail because of a timeout, a rate
  limit or a server error are retried.
- **Dashboard.** Manage everything in the browser and watch alerts arrive. Sign
  in through Cloudflare Access or any OpenID Connect provider, such as
  Authentik, Authelia, Keycloak or Pocket ID.
- **Encrypted credentials.** Destination tokens and URLs are stored with
  AES-GCM encryption.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/alert-log-dark.png">
  <img src="docs/images/alert-log.png" alt="The alert log in the Flarehook dashboard">
</picture>

## Integrations

Each one has a setup guide in the
[wiki](https://github.com/nypoet/flarehook/wiki).

| Sources             | Services                                                  |
| ------------------- | --------------------------------------------------------- |
| Monitoring          | Uptime Kuma, Cloudflare account notifications             |
| Servers and network | Proxmox VE, Incus, UniFi Alarm Manager                    |
| Home and media      | Home Assistant, Sonarr, Radarr, Lidarr, Readarr, Prowlarr |
| Anything else       | Any service that sends JSON, through the generic adapter  |

| Destinations  | Services                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| Chat          | Discord, Telegram, Signal, Matrix, Slack, Microsoft Teams, Google Chat, Mattermost, Rocket.Chat, Nextcloud Talk |
| Push          | ntfy, Gotify, Pushover, Pushbullet, Bark, Home Assistant                                                        |
| On call       | PagerDuty, GoAlert, Alerta                                                                                      |
| Email and SMS | Cloudflare Email Routing, Resend, Twilio                                                                        |
| Anything else | Apprise, or a webhook to any URL                                                                                |

## Getting started

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nypoet/flarehook)

The button copies the repository to your GitHub account, creates the D1
database, asks for a `CHANNEL_SECRET_KEY` and deploys. Keep that key somewhere
safe: destination credentials cannot be decrypted without it.

Then set up how you sign in to the dashboard, with Cloudflare Access or your own
identity provider. [Authentication](https://github.com/nypoet/flarehook/wiki/Authentication)
walks through both, and
[Getting started](https://github.com/nypoet/flarehook/wiki/Getting-Started)
covers your first source, destination and rule.

<details>
<summary><b>Deploy from your machine</b></summary>

You need a Cloudflare account, Node.js 22 or newer, and pnpm.

```sh
git clone https://github.com/nypoet/flarehook.git
cd flarehook
pnpm install
pnpm exec wrangler login
pnpm run deploy
openssl rand -base64 32 | pnpm exec wrangler secret put CHANNEL_SECRET_KEY
```

`pnpm run deploy` builds the project, creates the D1 database if it does not
exist, applies migrations and deploys.

</details>

<details>
<summary><b>Run locally</b></summary>

After cloning and running `pnpm install`:

```sh
cp .dev.vars.example .dev.vars    # set CHANNEL_SECRET_KEY, uncomment DEV_BYPASS_AUTH
pnpm db:migrate:local
pnpm dev
```

</details>

## Sending alerts

Every source has its own URL and token. The dashboard shows what to paste into
each service. To send something yourself:

```sh
curl -X POST "https://flarehook.example.workers.dev/ingest/my-source" \
  -H "Authorization: Bearer <source token>" \
  -H "Content-Type: application/json" \
  -d @payload.json
```

See [Sending webhooks](https://github.com/nypoet/flarehook/wiki/Sending-Webhooks)
for services that cannot set headers.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.svg">
  <img src="docs/images/how-it-works.svg" alt="During one outage, five alerts come in: a new problem, three repeats that are held back, and a recovery. Two messages reach your phone.">
</picture>

The adapter for each source converts its payload into an alert with a status, a
severity and a stable fingerprint. That is what makes deduplication, recoveries
and quiet hours work the same way for every service. The webhook is answered
before anything is delivered, and a job every five minutes sends digests and
retries failed deliveries.

## Is it a good fit?

Flarehook has no server, container or database for you to maintain, and no port
to open. A failed host or a full disk does not stop alerts from the services
that are still running, and a typical homelab stays well within the free plan.

Alerts leave your homelab over the internet, so while your connection is down
they cannot reach Flarehook. Add a heartbeat to hear about the outage itself.

It is not a good fit if your services cannot reach the internet, if everything
has to stay on your own network, or if you route more events than the
[free plan allows](https://github.com/nypoet/flarehook/wiki/Limits-and-Hardening).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately, as
described in [SECURITY.md](SECURITY.md).

Parts of this project were written with the help of AI coding tools. All code is
reviewed and tested by the maintainer.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution
requirements.
