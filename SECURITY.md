# Security Policy

## Supported versions

Security fixes are made on the latest release only.

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report vulnerabilities privately through GitHub:
**Security → Report a vulnerability** on this repository
([direct link](https://github.com/nypoet/flarehook/security/advisories/new)).

Include the affected version, steps to reproduce, and the impact you observed.
You should get an initial response within a week. Once a fix is released, the
advisory will be published with credit to the reporter unless you prefer
otherwise.

## Scope

Things that are in scope:

- Bypassing ingest token checks or admin authentication
- Reading or decrypting stored destination credentials
- Injection through webhook payloads into outbound messages or the dashboard

Problems in your own Cloudflare account configuration (for example, an Access
policy that allows everyone) are out of scope, but documentation improvements
are welcome.
