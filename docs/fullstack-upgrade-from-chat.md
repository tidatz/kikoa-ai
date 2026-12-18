# Upgrading a static project from workspace chat

A project description is not a runtime capability. The older path handled all
chat messages as read-only advice, a proposal or a direct file edit. Neither
advice nor a direct edit should silently turn a static site into a fake
booking system.

- In Auto or Edit, a clear request to connect a database, add sign-in, or
  make a real booking system on a static project opens a new, priced plan.
  The user sees the plan price before sending; the server verifies it and
  does not start a build or charge a second stage. Explicit Ask and Plan
  stay read-only; visual-only requests do not trigger an upgrade.
- A confirmed runtime requirement cannot be downgraded by the model to
  `static-web`. The managed profile must include database tables and SQL
  migration work. A malformed architecture gets at most one repair attempt.
- The existing brief and source stay intact while planning. The user reviews
  the plan, answers outstanding decisions and approves the code build
  separately. KIKOA stores the original source checkpoint before writing.
- A structured backend plan prompts for a Development connection. Choosing
  and authorizing a resource, running SQL on it and publishing are separate
  permissions. No keys in the chat or frontend, other than provider-issued
  publishable configuration intended for the frontend.
- A successful code build and static checks are not proof of hosted booking,
  production login, payments or provider deployment. Verify the saved
  booking in reception after reloading, reject a conflicting booking, and
  check that an unauthorized session cannot read reception data before
  publishing. Real provider verification requires an isolated authorized
  database and separate release approval.
