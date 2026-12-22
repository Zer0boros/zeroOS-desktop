# Opt-in browser qualification fixture

This directory is **test-only**. Neither shipping Vite entry nor the closed Personal bundle imports it. It is deliberately outside routine `*.test.ts` discovery: running it launches installed Chrome and a disposable loopback fixture, requiring explicit authorization. It does not launch zeroOS, native apps, models, or a production test issuer.

## Reproduce the recorded Users01 run

Use a clean recovered candidate, Node **26.8.1**, the existing lock-matched `node_modules` (lock SHA256 `69ec042f9adad3839bfbe3eb4af0db85ed0357ec977843e284f9d0fc8f7d5d76`), and installed Google Chrome **156.0.8078.49** at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. This task does not authorize dependency/browser downloads. Set `candidate` to the absolute isolated checkout, `deps` to an existing verified dependency directory, and `design` to the extracted package's `design` directory. The source bundle intentionally excludes dependencies and binaries.

```sh
candidate='/absolute/path/to/recovered/candidate'
deps='/absolute/path/to/verified/node_modules'
design='/absolute/path/to/extracted/design'
cd "$candidate"
ln -s "$deps" node_modules  # only in a fresh checkout without node_modules
run_dir="$(mktemp -d /private/tmp/zero-users-browser-replay-XXXXXX)"
/opt/homebrew/bin/node scripts/build-personal.mjs "$run_dir/personal"
/opt/homebrew/bin/node node_modules/vite/bin/vite.js build --outDir "$run_dir/desktop" > "$run_dir/vite.log" 2>&1
ZEROOS_BROWSER_EVIDENCE="$run_dir/browser" \
ZEROOS_BROWSER_DESKTOP_ASSETS="$run_dir/desktop/assets" \
ZEROOS_BROWSER_DESIGN="$design" \
/opt/homebrew/bin/node --import tsx --experimental-test-module-mocks --test --test-reporter=tap scripts/browser-qualification/run.ts > "$run_dir/browser.tap" 2>&1
/opt/homebrew/bin/node --test --test-reporter=tap scripts/build-personal.test.mjs
/opt/homebrew/bin/node node_modules/typescript/bin/tsc --noEmit -p scripts/browser-qualification/tsconfig.json
/opt/homebrew/bin/node node_modules/typescript/bin/tsc --noEmit -p tsconfig.personal.json
/opt/homebrew/bin/node node_modules/eslint/bin/eslint.js scripts/build-personal.mjs scripts/build-personal.test.mjs scripts/browser-qualification
```

The optional `ZEROOS_BROWSER_DESIGN` must be under `/private/tmp` (copy only the supplied synthetic reference HTML there if needed). `ZEROOS_BROWSER_EVIDENCE` and built assets must also be under `/private/tmp`. The current sandbox requires an approved escalated browser execution; the ordinary sandbox terminated Chrome before DevTools. Never add `--no-sandbox`, ignored certificate errors, disabled web security, a personal profile, or a real backend to work around restrictions.

## What is real and what is controlled

- `desktop.tsx` mounts actual Sidebar/TopBar/ChatPane/UsersAccessWorkspace components and production-built CSS. It injects scoped reply/store fixture states. This is not the full desktop AppShell bootstrap, native wrapper, or separate ZER0 Coding workflow.
- `personal-bridge.ts` loads actual `personal/main.ts` and `browserIdentity`. Chrome performs actual layout, keyboard, accessibility-tree, IndexedDB, nonexportable CryptoKey, history/BFCache, tab and process persistence work.
- `run.ts` reuses the actual synthetic private handler, Identity and canonical conversation owner with scripted providers. It supplies synthetic enrolled credentials and cryptographic authenticator responses. There is no native/browser WebAuthn ceremony.
- Personal's approved origin/RP is fixed to HTTPS. DevTools interception fulfils that origin from the task-owned `127.0.0.1` fixture. No DNS/TLS/certificate qualification occurs. The HttpOnly bearer cookie is held **only by the Node fixture**, not Chrome; actual cookie expiry/persistence and delayed HTTP `Set-Cookie` ordering remain unqualified. Delayed logout here delays JavaScript delivery after fixture cookie processing.
- The public resume descriptor and proof key are real Chrome IndexedDB state; neither is bearer authority. Private content returns only after actual signed `/context` admission to the synthetic handler.
- `showPower` is exposed only by the fixture build wrapper for an explicitly synthetic authoritative stopped observation. No production stopped-signal source is added. The unexercised PDF worker URL is fixture-stubbed; PDF behavior is not qualified.

## Cleanup and evidence

`finally` releases controlled gates, closes owned Chrome processes, closes all fixture connections/server and removes only the profile created by that run. `RESULTS.json` records explicit assertions, request paths/statuses and cleanup; screenshots are synthetic. Do not distribute profiles, browser cookies/keys, compiled assets/fonts, dependencies or binaries. A process-killed test requires checking its exact recorded PID/profile/port before manually cleaning only those owned resources. The supplied archive includes the exact test source through its recoverable bundle, plus final receipts and screenshots.

## Users05 management qualification

`users-run.ts` is the same explicit opt-in environment, using actual `personal/main.ts` and the shared UsersAccess DOM renderer at 1440×960 and 390×844. Run the commands above with `users-run.ts` instead of `run.ts`; `ZEROOS_BROWSER_DESIGN` is not needed. Use a new evidence directory. This is the desktop **Personal page**, not the full desktop React AppShell; Users01's unchanged React/Chat screenshots are retained separately. Personal desktop CSS is dark-only; phone light/dark follow the emulated preference. Screenshots scroll the management rows into view.

The Owner clicks actual Invite/Approve/Block controls. Two distinct Node synthetic authenticators claim/register/sign in through the real guarded handler and verifier; they are not two browser profiles and are not OS passkey ceremonies. Owner request proofs, IndexedDB and navigation are real Chrome. `registeredAdmission.fixture.ts` exposes only test transport-cookie custody; the browser's proof is forwarded unchanged and actual Identity/PE decides every effect. No authorization result is stubbed. The final fixture tests two distinct sign-ins, blocked-target refusal/unrelated access, visible name cue, drawer focus/Tab, same-key signed reload, delayed JavaScript logout and tab reopen. Actual HTTP Set-Cookie ordering and production TLS remain OPEN.

The final `RESULTS.json` contains per-assertion names and owned process/server/profile cleanup. Only final screenshots/results/identity receipts belong in the review artifact; no profile, cookie jar, compiled font/assets or browser executable is distributed.
