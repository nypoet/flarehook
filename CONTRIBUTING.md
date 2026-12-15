# Contributing

Thanks for taking an interest in Flarehook. Bug reports, adapter requests and
pull requests are all welcome.

## Development setup

Requirements: Node.js 22 or newer and pnpm.

```sh
pnpm install
cp .dev.vars.example .dev.vars   # then set CHANNEL_SECRET_KEY to a random value
pnpm db:migrate:local
pnpm dev
```

`pnpm dev` starts Vite with the Worker running in the local Workers runtime and
a local D1 database under `.wrangler/`.

## Checks

Run these before opening a pull request. CI runs the same commands.

```sh
pnpm typecheck
pnpm lint        # pnpm lint:fix to apply formatting
pnpm test
pnpm build
```

Tests run inside the Workers runtime with a real local D1 database. Outbound
HTTP calls are mocked.

## Adding an adapter

1. Add `src/adapters/<name>.ts` exporting an `Adapter`.
2. Register it in `src/adapters/index.ts` and add the type to `AdapterType` in
   `src/types.ts`.
3. Add real (anonymized) sample payloads under `test/fixtures/` and tests in
   `test/adapters.test.ts`.
4. Pick fingerprints carefully: a firing alert and its recovery must share a
   fingerprint, and unrelated events must not.

## Adding a destination

1. Add `src/destinations/<name>.ts` exporting a `DestinationDriver`.
2. Register it in `src/destinations/index.ts`, add the type to
   `DestinationType`, and extend the `CHECK` constraint with a new migration.
3. Escape user-controlled text for the target format and cover it with tests.

## Commits and pull requests

- Keep commits focused and write messages in the imperative mood
  ("Add ntfy priority mapping").
- Reference the issue a change addresses (`Fixes #12`).
- Update `CHANGELOG.md` under "Unreleased" for user-visible changes.

## License

By contributing, you agree that your contributions are licensed under the
Apache License 2.0.
