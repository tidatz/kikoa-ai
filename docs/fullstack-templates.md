# Full-stack starter templates

This change extends the reviewed Zuri booking work to every entry template. The
copy route generates a complete checkpoint from a server-owned contract. Projects
with the database feature receive browser files and a Supabase migration. Projects
without that feature receive an explicitly described visual preview.

No database, function, scheduler, payment or deployment is created by copying a
template. Setup uses the customer's existing, separately verified environments.

## What each template does

| Template | Durable behavior | Boundaries |
| --- | --- | --- |
| Baraza | Member feed and private messages. Row permissions limit private messages to participants. | Requires Supabase Auth and two migrations. Falls back to periodic refresh when Realtime is offline. |
| Zuri Stays | Anonymous booking requests; validated dates, room and guest count; private contact information; idempotent retries | Requests do not reserve room inventory, confirm availability or collect payment |
| Soko Studio | Public product catalogue and cart; private order requests; database-calculated price snapshots; staff products and audited order status | Requests do not collect payment or imply fulfilment |
| Flowdesk | Staff contacts, companies, deals, stages, follow-up dates and history-preserving archives | Optimistic versions reject conflicting edits; this does not send email |
| Stockroom | Staff SKU catalogue, low-stock views and inventory valuation; atomic receipts/withdrawals and immutable movement history | Balances cannot be negative; movement UUIDs cannot be replayed with changed details |
| Relay | Saved workflows, tasks/events, persisted run snapshots/results, schedules and manual due execution | Supported actions are `create_task` and `append_event`; external messages/HTTP actions are not connected |
| Payline | Staff invoices and payment links; mobile money requests; private attempts; server-verified receipts | Requires the customer's Snippe credentials and verified Supabase Edge deployment; refunds are not automated |

Relay also includes a private optional `supabase/optional/relay_cron.sql` file. It
is excluded from automatic migrations and public assets. A database owner can
review and explicitly activate it only after the existing database has `pg_cron`
and confirmed owner setup. It creates a named job every five minutes, processing
at most ten due workflows per tick. The script includes verification and stop
commands. The default remains manual execution.

## Setup on existing infrastructure

1. Copy the template into a project with the database feature. This does not start
   an AI generation job or provision a provider resource.
2. In Databases, connect and verify an existing development Supabase project.
   Each full-stack starter uses its own Supabase project. Development and
   production references must differ, and another KIKOA project cannot reuse a
   reference already assigned to the starter.
3. Apply the exact generated migration through the existing migration flow.
   Review any requested migration approval. Applied migration files are immutable:
   subsequent schema changes belong in new migrations.
4. For staff-backed templates, create or sign in with a confirmed Supabase Auth
   account using the KIKOA project owner's email. A project administrator obtains
   the one-time setup code from the `PRIVATE OWNER SETUP CODE` comment in the
   private migration and enters it once in **Staff access → First owner setup**.
5. To grant another confirmed user staff access, a database administrator inserts
   that user's Supabase Auth UUID into `public.kikoa_staff` with `role='member'`.
   Deleting membership revokes access to future database operations. Browser
   sessions are memory-only and require sign-in after a page reload.
6. Connect a distinct production database, apply its exact checkpoint migrations
   and complete that environment's owner setup. For Payline, complete the backend
   steps below before publishing. Use the separate production publishing approval.

Zuri's booking requests are public submissions. Only database administrators read
the guest contact table; Zuri does not use the shared staff dashboard.

### Why owner setup needs a separate code

A matching email alone cannot safely grant ownership when an Auth installation
auto-confirms new signups. The generated code is random; only its SHA-256 hash is
stored in the private owner table. Claiming ownership requires the matching
confirmed Auth identity and code. Successful setup consumes the hash, and replaying
the migration cannot restore it. Staff membership is explicit and private.

The original code is visible only to KIKOA project administrators. Other source
readers, AI context, GitHub exports and build/custom-command workspaces receive
redacted source. Central file editing preserves the private setup comment while
protecting its initial owner identity and hash. Public serving and deployment QA
reject known setup material copied into browser assets, including client TSX.

GitHub exports retain the full-stack SQL and function source but omit the setup
code. Retrieve the original code from the private KIKOA project when setting up
that exported project; publishing a repository does not publish its bootstrap
credential.

## Payline backend

In the selected existing Supabase project's Edge Function secrets, configure:

- `SNIPPE_API_KEY`: that project's merchant account credential.
- `SNIPPE_WEBHOOK_SECRET`: the matching signing secret.

The function uses Supabase's standard `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY` and `DENO_DEPLOYMENT_ID`. These values are never placed
in browser configuration. KIKOA's own platform payment credentials are not reused.

In Databases, select the checkpoint and explicitly deploy the payment backend to
the selected environment. Deployment is queued as a durable zero-coin job so a
slow provider upload does not hold an HTTP request open. The worker rechecks
current project administration, feature access, the exact checkpoint, database
isolation and applied schema before upload and before recording its receipt.

The signed webhook endpoint is:

```text
https://YOUR_PROJECT_REF.supabase.co/functions/v1/payline/webhook
```

The generated function has `verify_jwt=false` because the payment provider's
webhook does not carry a Supabase user JWT. Each route has its own boundary:

| Route | Authorization and effect |
| --- | --- |
| `POST /checkout` | Requires a random invoice capability token, request UUID and valid payer details. The server obtains the immutable amount/currency from SQL and creates a mobile money request using its own provider credential |
| `POST /webhook` | Requires raw-body HMAC-SHA256 and a timestamp within five minutes, then independently fetches the provider payment and checks reference, amount and currency before reconciliation |
| `POST /status` | Requires the invoice token and matching request UUID. Looks up the stored provider reference and verifies the provider response; it cannot create a charge. This recovers a missed webhook on explicit customer refresh |
| `GET /health` | Uses a fresh probe and reports the deployment identity, schema availability and presence of required configuration. It does not validate merchant credentials or create a payment |

Invoice creation and administration require explicit confirmed staff. Anonymous
read RPCs expose only a token-scoped invoice or receipt projection. Payer details,
provider registration and reconciliation RPCs remain private or service-only.

### Retry and reconciliation behavior

- The browser's request UUID and salted payload fingerprint survive reload in
  the URL fragment. Contact details and passwords are not saved there. References
  are scoped to actions, so an unrelated staff edit cannot overwrite a pending
  order/payment reference.
- The database serializes invoice operations and permits one initiating/pending
  attempt per invoice. Identical retries preserve their original request.
- The provider key is at most 30 characters. Snippe documents a 24-hour key
  lifetime, so an uncertain initiating request is automatically retried only
  within a conservative 23-hour window. Older uncertain requests require merchant
  reconciliation. They are never silently recreated as new payments.
- Provider creation responses do not mark an invoice paid. A terminal webhook
  with a still-pending provider lookup receives a retryable response rather than
  a successful acknowledgment.
- Late failed/pending notifications cannot erase a verified paid receipt. A late
  completed attempt remains recorded even when another attempt has started.
  Multiple completed attempts remain visible for manual duplicate-payment review.
- A stored `initiating` attempt stays resumable after a provider response is lost.
  Customer details must be re-entered; the same normalized details reuse its UUID.

### What publishing verifies

All templates require their contract files, a verified dedicated database and
the complete exact migration manifest. An applied migration missing from the
checkpoint or with a different checksum blocks publishing.
Contract detection combines original starter identity with the current migration,
RPC and function files. Adding another starter's backend produces a conflicting
contract and blocks publishing; an existing non-payment identity cannot hide a
newly added Payline function from verification.

Payline additionally requires a trusted upload receipt binding the exact source
and configuration hashes to the Supabase function ID, version, bundle hash and
JWT setting. Read-only verification checks metadata, a fresh health probe, then
metadata again. Both development and production use this gate. Approval-time and
publication-time checks reject database, schema or runtime drift. Rollback checks
the historical checkpoint against current prerequisites before provider promotion.

SQL, optional setup scripts, server functions, hidden files and internal source
do not enter static hosting artifacts. GitHub source export uses a separate
sanitization path because it deliberately retains backend source.

An upload to Supabase and a KIKOA receipt transaction cannot be atomic. If access
or state changes after an upload, the function may exist remotely but no trusted
receipt is saved; publishing remains blocked. These checks do not serialize
changes a database administrator makes directly in another tool. Static artifacts
already published to an external provider also require a new deployment to change
their embedded public configuration.

## Local regression verification

Use Node.js 24+ on Linux x64. The optional tools have their own pinned package
and lockfile and do not change the application dependency tree:

```sh
npm ci --prefix tests/fixtures/zuri-tools --no-audit --no-fund
node scripts/with-zuri-postgres.mjs -- node --test --test-concurrency=1 --test-reporter=tap tests/*.test.ts
npx tsc --noEmit
npm run build
git diff --check
```

The runner creates a new PostgreSQL 16.16 cluster on loopback, checks its data
directory before setup and removes the cluster afterward. Integration tests
refuse remote database URLs. Chromium 158 exercises the actual public serving
helper, opaque-origin sandbox CSP and module CORS. All external browser requests
are blocked. Environments with preinstalled tools can set `ZURI_TEST_TOOLS_DIR`,
`ZURI_PLAYWRIGHT_MODULE`, `ZURI_CHROMIUM_MODULE` and `ZURI_TEST_TMP_DIR`; the legacy
Zuri environment variable names remain compatible.

Database migrations, functions, grants, RLS and concurrent requests run on real
PostgreSQL. Supabase Auth token issuance and PostgREST HTTP routing use a local
test adapter. Payline tests run the actual generated Edge handler and SQL with
simulated provider responses. Provider deployment tests use injected HTTP adapters.
The optional Relay worker runs on real PostgreSQL, but the actual `pg_cron`
registration and timed dispatch are not run because that extension is absent.

These results do not claim hosted Supabase Auth/PostgREST, a deployed Edge Function,
Netlify/Vercel publishing, real cron dispatch or a successful live payment. Those
remain separate controlled environment checks before production approval.

## Primary references

- [Snippe Payments: endpoints, status, currency and idempotency](https://docs.snippe.sh/docs/2026-01-25/payments)
- [Snippe mobile money request contract](https://docs.snippe.sh/docs/2026-01-25/payments/mobile-money)
- [Supabase function deployment API](https://supabase.com/docs/reference/api/v1-deploy-a-function)
- [Supabase multipart function deployment](https://supabase.com/changelog/33720-deploy-and-update-edge-functions-using-the-management-api)
- [Supabase Cron setup](https://supabase.com/docs/guides/cron/quickstart)
- [Netlify Server request handling](https://docs.netlify.com/build/server/)
