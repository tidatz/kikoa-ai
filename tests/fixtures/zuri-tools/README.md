# Optional full-stack template regression tools

These tools are separate from the application dependencies. They start a temporary
PostgreSQL database and a local Chromium browser for Zuri Stays, Soko Studio,
Flowdesk, Stockroom, Relay and Payline. They do not provision, modify or connect to
Supabase, Netlify, a payment provider or production. No paid service is required.

## Requirements and invocation

The supplied binary package targets Linux x64, with Node.js 24 or later. Install
the optional dependencies in this directory, then run the suites from the
repository root:

```sh
npm ci --prefix tests/fixtures/zuri-tools --no-audit --no-fund
node scripts/with-zuri-postgres.mjs -- node --test --test-concurrency=1 tests/*.test.ts
```

The PostgreSQL package needs its standard post-install step to create native
library symlinks. Do not install it with `--ignore-scripts` unless those symlinks
have already been prepared by your environment.

The direct tool versions used for the reviewed results are pinned in package.json,
with the dependency graph recorded in package-lock.json:
PostgreSQL binaries 16.16.0-beta.19 (server reports PostgreSQL 16.16), pg 8.23.1,
Playwright 1.62.1, and packaged Chromium 158.0.1 (browser reports 158.0.8127.0).

If an environment already supplies dependencies, point `ZURI_TEST_TOOLS_DIR` at
their package directory instead of installing another copy. Optional overrides
`ZURI_PLAYWRIGHT_MODULE` and `ZURI_CHROMIUM_MODULE` accept resolvable module paths.
`ZURI_TEST_TMP_DIR` controls temporary data storage and `ZURI_TEST_POSTGRES_PORT`
selects a loopback port (default 55414).

## Isolation and cleanup

The runner initializes a new PostgreSQL cluster, binds only to 127.0.0.1, disables
Unix sockets, verifies the server's data directory before issuing setup SQL, and
creates the dedicated `zuri_regression` test database. It exports only the
explicit `ZURI_TEST_DATABASE_URL` for these tests. The test files refuse remote
hosts, connection URL overrides and databases without a Zuri test prefix.
They never use the application's `DATABASE_URL` or cloud credentials.

Run the suites serially with `--test-concurrency=1`: they create separate test
databases but exercise the same cluster-level `anon`, `authenticated` and
`service_role` names. The Relay automation fixture temporarily enables
`BYPASSRLS` on the local `service_role` to test that object privileges still deny
access, then restores the role's original setting during cleanup. This change
is confined to the explicitly selected disposable loopback cluster.
The runner stops the database and removes its temporary data after the child
command exits. The test process and database must share one process tree in
execution environments that isolate networking per command.

Without `ZURI_TEST_DATABASE_URL`, the optional PostgreSQL and browser suites are
explicitly skipped. Unit tests and static checks continue to work independently.

## What the local suites prove

The browser loads the generated template files through the same pure
`serveProjectFiles` helper used by KIKOA public routes, including the opaque
origin CSP, module CORS headers and storage shim. Chromium's permissive
screenshot defaults are removed so normal web security checks remain active.
Only loopback fixture traffic is allowed; remote fonts, images and every other
external browser request are aborted.

A local HTTP adapter calls the real migrated PostgreSQL RPCs under the relevant
anonymous, authenticated or backend role. Auth endpoints issue synthetic local
tokens for fixture accounts; they do not call hosted Supabase Auth. Tests cover
booking and order receipts, losing responses after durable commits, replay after
reload, permission boundaries, private customer data, server-calculated totals,
workflow/task persistence, CRM and inventory operations, invoice/payment state
and signed webhook validation. Payment-provider responses are explicit local
fixtures; no real charge or message is sent.

The Relay automation tests verify the real PostgreSQL worker's privileges,
confirmed-owner delegation, claim restoration, concurrent execution and atomic
rollback. The optional `supabase/optional/relay_cron.sql` file is excluded from
automatic migrations and public assets. Its full installer must fail closed
when `pg_cron` is absent. These tools do not install that extension or activate
a background job, so actual `pg_cron` dispatch still needs a separate approved
environment.

The adapter is intentionally small and is not Supabase's hosted Data API,
PostgREST or a Netlify deployment. Passing these tests proves the local SQL,
browser, backend handler and serving-helper behavior. Hosted Supabase Auth/Data
API behavior, real payment-provider delivery, background scheduler dispatch and
deployment verification still require a separately authorized staging environment.
