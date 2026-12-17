# KIKOA Studio: one-image pilot

Studio's Files pane can generate an image from a text prompt, save it alongside a static HTML/Supabase project, show it in a private project preview and let the user download the original WebP. For a single-page project, copy the displayed asset path into an image element with an appropriate alt label. Nothing modifies the page or publishes it automatically. The portable project SVG wrapper holds the genuine raster without a binary database migration; it survives checkpoints and works as a normal image. The private download endpoint extracts WebP and never serves arbitrary SVG markup.

## Disabled by default

There are no release credentials or net-new account dependencies in the repository. The pilot permits only an explicit Netlify deploy-preview origin, one exact project owner, one static project and one durable request slot. It is off unless the required preview-scoped function variables are supplied:

- KIKOA_IMAGE_PILOT_ENABLED (true)
- KIKOA_IMAGE_PILOT_ORIGIN (exact HTTPS deploy-preview-N--SITE.netlify.app origin, no slash)
- KIKOA_IMAGE_PILOT_USER_ID and KIKOA_IMAGE_PILOT_PROJECT_ID
- KIKOA_IMAGE_PILOT_SLOT (random 8–50 URL-safe characters identifying this authorized attempt)
- KIKOA_IMAGE_OPENAI_KEY (dedicated scoped OpenAI project key; never paste into chat or source)

The slot records one attempt without debiting KIKOA Coins. Reposting the same authorized slot returns the same job. The SDK does not retry purchases; stale worker recovery does not send a second generation request. A timeout or invalid response may still cost the provider account despite no user coin debit. Treat slot rotation as an additional cost authorization, never an automatic workaround. Do not enable using production configuration. Preview and worker environment differences must be verified before any live test.

## Verification and rollout gates

Provider contract: GPT-Image-2.6 Flare via OpenAI Image API, low quality, moderation auto, one WebP, size from the three documented presets (https://developers.openai.com/api/docs/guides/image-generation). This is model and request-shape validation, not a confirmed entitlement or real API response. Review organization access, rate limits, per-size costs and privacy terms before enabling a real single test. Run public launch separately only after approval of the charge policy, usage caps, authorization, moderation and accounting. No public price is chosen here.

Local commands:
- npm run build
- npx tsc --noEmit
- node --test tests/project-image.test.ts tests/integration/project-image.mjs
- Install the pinned optional Chromium test tools described in tests/fixtures/zuri-tools/README.md; then node --test tests/integration/project-image-browser.mjs (requires a successful preceding build).

The browser fixture intercepts the backend and confirms mobile/desktop, real raster rendering, exact downloaded bytes, and no submit without confirmation. The worker fixture uses a disposable in-memory PostgreSQL database and a synthetic model result, enforces authorization and verifies job/checkpoint/coin records. No OpenAI or remote database traffic.
