# Optional Zuri local regression tools

These tools are separate from the application dependencies. They start a temporary
PostgreSQL database and a local Chromium browser. They do not provision, modify or
connect to Supabase, Netlify or production. No paid service is required.

## Requirements and invocation

The supplied binary package targets Linux x64, with Node.js 24 or later. Install
the optional dependencies in this directory, then run the suites from the
repository root:

```sh
npm install --prefix tests/fixtures/zuri-tools --no-audit --no-fund
node scripts/with-zuri-postgres.mjs -- node --test --test-concurrency=1 tests/zuri-booking-postgres.test.ts tests/zuri-booking-browser.test.ts
```

The PostgreSQL package needs its standard post-install step to create native
library symlinks. Do not install it with `--ignore-scripts` unless those symlinks
have already been prepared by your environment.

The direct tool versions used for the reviewed results are pinned in package.json:
PostgreSQL binaries 16.16.0-beta.19 (server reports PostgreSQL 16.16), pg 8.23.1,
Playwright 1.62.1, and packaged Chromium 158.0.1 (browser reports 158.0.8127.0).
There is currently no generated dependency lockfile for these optional tools.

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

Run both files serially with `--test-concurrency=1`: each creates its own test
database, but both exercise the same cluster-level `anon` and `authenticated`
role names. The runner stops the database and removes its temporary data after
the child command exits. The test process and database must share one process
tree in execution environments that isolate networking per command.

Without `ZURI_TEST_DATABASE_URL`, these two optional integration suites are
explicitly skipped. Unit tests and static checks continue to work independently.

## What the browser suite proves

The browser loads the exact generated Zuri files through the same pure
`serveProjectFiles` helper used by KIKOA public routes, including the opaque
origin CSP, module CORS headers and storage shim. Chromium's permissive
screenshot defaults are removed so normal web security checks remain active.
Only loopback fixture traffic is allowed; remote fonts, images and every other
external browser request are aborted.

A local HTTP adapter calls the real migrated PostgreSQL RPC under `SET LOCAL
ROLE anon` and returns the actual UUID. Tests cover unavailable configuration,
rapid double submits, normalized email, losing the success response after a
durable commit, reload, Back/Forward, malformed and mismatched receipts, a 503,
changed details, and an explicit new request after success.

The adapter is intentionally small and is not Supabase's hosted Data API,
PostgREST or a Netlify deployment. Passing these tests proves the local SQL,
browser and serving-helper behavior. A hosted Supabase smoke test and deployment
verification still require a separately authorized staging environment.
