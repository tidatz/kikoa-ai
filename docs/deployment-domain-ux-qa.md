# KIKOA end-to-end readiness checks

## Deployment destinations
- KIKOA Hosting: test exact candidate URL before switching the stored live revision. A backend release also needs the approved plan, matching preview workflow review and separate checked production database.
- Netlify: explicitly select the exact existing production site which already has a rollback revision. Stage a draft, prove the exact immutable permalink serves the marked build, recheck approval, confirm production was not changed by someone else, then promote. Verify the provider's published deployment ID and artifact marker through its immutable permalink; do not let a custom alias redirect select the verification target. On failed post-promotion verification, restore the prior revision only while our candidate still owns the public target. Netlify does not expose compare-and-swap for manual promotion; do not use this to justify simultaneous changes from another dashboard/operator.
- Vercel: previews remain available. The KIKOA in-product production path is deliberately blocked until staged production promotion and protection/alias behavior can be verified in an isolated project. This does not alter already live Vercel sites.
- Preview/smoke HTTP checks prove reachability, not dynamic workflows. The platform site and KIKOA-built customer deployments are different releases.

## Domains and Cloudflare
- **Verify** reads DNS evidence and never attaches a new alias. Explicitly approve **Attach domain** after DNS is checked. The server repeats ownership and routing checks, then tests HTTPS against the known KIKOA address and checks the returned project identity.
- Reject extra IPv4/IPv6 destinations and unmatched flattened records. A transient resolver error preserves the previous status so an existing correct domain is not turned off on timeout. Removal keeps the local mapping if the provider does not confirm the alias was removed.
- Cloudflare plan flags conflicting records and proxy status. A reviewed, unchanged set of compatible changes is applied through one supplier batch. Provider-side changes may propagate at different times; recheck DNS/HTTPS afterward. No unrelated records are deleted.
- KIKOA's own robots and sitemap list only verified public builder entry points. Unpublished KIKOA-generated preview links and private account routes are excluded. Netlify Deploy Previews also set noindex per Netlify.
- External Netlify/Vercel domains are managed at that provider. KIKOA-native alias configuration does not buy or transfer a domain.

## UI and AI decisions
- Shared dialogs receive focus, contain keyboard navigation, close with Escape, and restore focus. Exercises include the public template gallery and workspace settings, plus multi-choice planning, Supabase consent, and release review screens.
- Validate landing/booking, commerce, CRM, stock, workflow, payments interface and community layouts at phone/tablet/desktop sizes. Different UI forms are not evidence of equal design quality or arbitrary prompt success.
- Planner questions can provide several independent choices, with reasons and a custom answer. Every question needs a deliberate user response; a recommended default is not consent. Changed answers require a new plan before a build. The UI displays the price before requesting that plan and does not approve the new plan automatically.

## Scope of evidence
Browser and database fixtures exercise these journeys with synthetic data. Netlify/Cloudflare API responses are simulated in automated regressions. Real production changes, checkout/payment, DNS writes, hosted OAuth consent and spending AI credits are not part of this QA. A real isolated test domain, a candidate which can be restored on each intended external host, and an authorized workspace for the same-prompt benchmark are separate acceptance gates.
