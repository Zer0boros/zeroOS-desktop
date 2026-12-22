# Users & Access preview (development/test only)

Synthetic preview of the real zeroOS source UI. It is **not** part of the production
build (Vite inputs are only `index.html` and `zer0.html`), uses no live API and has no
security effect. Keep installed zeroOS OFF while previewing.

- `apiGuard.ts` replaces `window.fetch` before any zeroOS module loads. Calls to the
  installed API origin (`127.0.0.1:8787`) are answered with synthetic JSON and never
  sent; any other cross-origin request is refused. `Math.random` is seeded so
  captures are repeatable.
- `fixtures.ts` holds synthetic people/sessions and failure injection for the
  `UsersAccessAdapter` interface. Every "confirmed" result is a read-back from that
  in-memory store and resets on reload.
- `main.tsx` renders the complete real `AppShell` and opens Users & Access. The adapter
  is fixed when the server starts (`USERS_ACCESS_PREVIEW_ADAPTER`), never by a query or
  browser storage:
  - `synthetic` (default, port 4517) — synthetic people/sessions/activity/delegations;
    the bottom-left “Synthetic preview” tray changes directory/hold/commit/expiry
    scenarios.
  - `unavailable` (port 4518) — the production adapter against a synthetic copy of the
    production Supervisor, which composes Identity disabled: what this build shows today.
  - `identity` (port 4519) — started only by `node --import tsx
    scripts/identity-preview/server.ts`. The unchanged production adapter talks to the REAL
    Identity route, runtime and store on a disposable folder (isolated HOME/config/data/
    cache are set before any import). Local Admin / registered-person contexts are issued
    inside that process; production has no issuance. The tray switches context, restarts
    the API cleanly or as a crash, injects one failed write, and signs a context in again.
  Own sessions are in the shell under Settings → Access (User seat). Mobile sign-in and
  Health-sync screens are not part of desktop zeroOS.
- `capture.mjs` drives the installed Chrome binary headless with a throwaway profile
  and HOME over CDP, blocks every request outside the preview origin, pauses and seeks
  animations to fixed times, and writes PNGs plus a JSON result. `featureScenarios.mjs`
  holds the integrated interaction checks.

```sh
# from the repository root, with dependencies already present
USERS_ACCESS_PREVIEW_ADAPTER=synthetic node_modules/.bin/vite --config scripts/users-access-preview/vite.config.ts
USERS_ACCESS_PREVIEW_ADAPTER=unavailable node_modules/.bin/vite --config scripts/users-access-preview/vite.config.ts
# open http://127.0.0.1:4517/scripts/users-access-preview/index.html (synthetic)
#  or  http://127.0.0.1:4518/scripts/users-access-preview/index.html (unavailable)
```

`capture.mjs`/`featureScenarios.mjs` were written for the Run1 layout. The scenarios for
the removed mobile sign-in/Health-sync surface were retired; the remaining `?surface=`
query is ignored by `main.tsx`. They were not re-run after Run3 and their captures are
not accepted visual evidence.

Port and cache can be changed with `USERS_ACCESS_PREVIEW_PORT` and
`USERS_ACCESS_PREVIEW_CACHE`. Safari, real phones, passkeys and native apps are not
exercised by this harness.
