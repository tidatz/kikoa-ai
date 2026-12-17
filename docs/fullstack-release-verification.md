# KIKOA full-stack release verification

## Prompt and plan
The router separates “edit the project” from “do not publish”. An explicit instruction not to edit still prevents file edits. Planner output is validated before a plan can be approved. A malformed model response is retried once; provider errors are not treated as malformed output. Changed answers to clarifications require a newly reviewed plan; only its displayed plan cost is reserved and no build runs automatically. The old brief and owned references are retained.

Static web + Supabase is the supported release path for login, stored data and policy-enforced backend workflows. React/Vite remains a frontend build profile. Unsupported backend runtimes are identified without silently substituting a static mock. Supabase project connections and migration commands still require their separate approval.

## Preview → production
1. Approve the current plan, or use a trusted initially copied system template. Apply the exact checkpoint migrations to a verified, isolated development database.
2. Create a preview on the hosting provider you intend to use. The worker checks the exact checkpoint and planned pages/backend wiring. For a full-stack preview it records the plan/files fingerprint and the verified development binding only after the preview URL responds.
3. An owner/admin opens the preview and verifies all workflow cases shown in the release dialog. They confirm only checks they actually performed. KIKOA does **not** claim to run these per-project browser checks automatically.
4. The worker requires a distinct verified production database and matching migration checksums. It rechecks the reviewed preview, its binding, and the current plan/checkpoint against the manual review. The final production approval is separate. If the verified production binding changes after checks, the approval cannot release it.
5. Arbitrary Edge Functions cannot pass the production gate through this path. Payline has its own runtime/configuration verification; payment plans cannot publish through a button-only mock. Ordinary static sites do not need the backend checklist.

These controls establish traceability and block drift in KIKOA's recorded configuration. They do not prove hosted database permissions or detect all changes made directly at the provider outside the migration history. The repair was verified with synthetic roles, local database fixtures and browser tests; no real payment or hosted production write is part of the tests.
