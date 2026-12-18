# KIKOA's managed browser-to-backend router

An arbitrary root router.js is only an asset on static KIKOA hosting. It does not create an endpoint. Don't copy a Node handler into browser source or use /api/ paths that belong to the platform. New static Supabase projects can import the managed module with the correct relative path:

```js
import { backendConnected, callRpc, callEdgeFunction } from "./kikoa.router.js";
// SQL migrations must define this exact function, including argument names and permissions.
const result = await callRpc("submit_booking", { p_room: "garden" });
// For private RPCs or deployed Edge Functions, use a real Supabase Auth session for this project.
const quote = await callEdgeFunction("quote-order", { orderId }, { accessToken: session.access_token });
```

The module is paired with KIKOA's environment-specific browser configuration in previews and static artifacts. It accepts only exact action names and sends traffic to the verified project DB origin with a browser-safe publishable/anon key. For private actions, the Supabase backend verifies the session and enforces RLS/role checks. It does not publish privileged credentials, forward cookies or follow redirects. Missing binding, denied access, missing action and backend errors are distinct. The app must verify the returned payload for its own business success and handle errors without pretending to have saved.

An Edge Function must already be deployed in the matching Supabase environment and validate the user's session and authorization server-side. Third-party keys or service credentials must be configured only in that runtime. This does not extend the currently supported automated deployment of Payline to arbitrary Edge Functions. No generic proxy is introduced. For GitHub export of a project using the managed router, exported config is disconnected by design; connect the owning environment after export. Existing custom router.js files are not overwritten.

Verification: isolated browser/real PostgreSQL checks for durable booking, role denial, and missing binding, static checks for unserved routes and browser secrets, and an offline approved-prompt replay. These are not hosted Supabase Auth or a secret-provider call. [Supabase key guidance](https://supabase.com/docs/guides/getting-started/api-keys).
