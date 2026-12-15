# KIKOA 2.0 | PR 20 acceptance, 15 December 2026

Release scope is the builder, visual edits and recovery. Baseline for rollback is 631d24ea65c8840e9b0144cd8fa2521caa61a811. On a regression restore the prior published Netlify deploy and revert the merge through a PR. Keep project files, checkpoints and user data intact. No new migration is needed for this release. Existing account allowances apply.

|Decision|Evidence and remaining work|
|---|---|
|D001 Product|Builder supports plan, build, inspect, ask and edit. Open-ended product completeness is unverified.|
|D002 Architecture|Orchestrator checks instruction counts and file freshness and checkpoints edits transactionally.|
|D003 Intelligence|Configured model routing exists. Live generation quality, latency and cross-provider comparisons are open.|
|D004 Language|English and Swahili entry, project filters and intent fixtures. Some workspace controls and examples are English only.|
|D005 Autonomy|Approval before build, bounded retry, no edits for advice. Real model reliability remains open.|
|D006 Design|Builder and project discovery updated. Static HTML editor has limited styling and text selection.|
|D007 Themes|Builder theme persists in the browser. Other screens need a separate consistency review.|
|D008 Devices|Browser fixtures at 360, 390 and 1366. Layout checks at 360, 768 and 1280 exclude live scripts and remote assets.|
|D009 Backend|Local PostgreSQL template workflows and role checks. No new live Supabase provisioning tested.|
|D010 Project types|Web builder plus source examples. No complete native build or store submission verified.|
|D011 Templates|Seven starters. Thirteen in-memory examples are separate and do not have persistent backends.|
|D012 End to end|Local browser, database, and model fixture tests. A fresh provider-backed prompt through deployment is outstanding.|
|D013 Hosting|Netlify is the KIKOA site target. Independent Vercel runtime verification remains open.|
|D014 GitHub|Separate branch and PR. Branch protection settings not independently confirmed.|
|D015 Budget|Local fixture testing, no paid generation, real SMS or payment. Deploys use the existing hosting allowance.|
|D016 Evidence|See reproducible checks below, GitHub commit checks and Netlify deployment history.|
|D017 Release|Verify the deployed revision and public builder after preview and after merge. Rollback above.|
|D018 Data|Local migrations, tenant isolation, stale writes, checkpoint restore. No production test records.|
|D019 Execution|Incremental work under existing approval.|
|D020 Benchmark|No measured competitive superiority. Compare identical prompts for working workflows, data isolation, successful edits, time and cost before claiming parity.|

## Repeatable checks

Use the repository dependencies, template browser tools and a local PostgreSQL installation. Run from the repository root.

```sh
node_modules/.bin/tsc --noEmit
npm run build
node scripts/with-zuri-postgres.mjs -- node --test --test-concurrency=1 tests/*.test.ts tests/*.test.mjs
CHROMIUM_PATH=/path/to/chromium node --test --test-concurrency=1 tests/integration/*.mjs
```

The engine integration supplies deterministic model replies using Zuri files. It exercises the real orchestrator, migrations, file operations and restore. It does not measure model comprehension. The smart browser test uses isolated account and project fixtures. The 100 intent cases are classifier tests.

A live acceptance run must use an isolated test account and a confirmed no-extra-cost allocation. Request a booking app in Swahili, inspect the proposed plan, verify a persisted booking after reload and isolation between two accounts, ask a read-only question, edit one heading, restore, publish and repeat the booking check. Retain redacted job IDs, versions, request durations, cost and published commit. A provider HTTP success is insufficient.
