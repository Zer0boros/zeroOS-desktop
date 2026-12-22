# ZER0 development host

Build only (does not open a GUI, install, download or start services):

```sh
python3 native/zer0/build-dev.py --frontend-manifest /external/matched-frontend/manifest.json --output-parent /private/tmp
```

The current Run24 command prints a fresh unsigned attach-only `ZER0.app` path for macOS 13 or later and the current Mac architecture. It embeds the external matched frontend's expected digest, with no checkout, launcher or static-serving runtime dependency. The independently owned zeroOS frontend/backend must already exist. See the authoritative Run24 section below; earlier numbered run sections preserve superseded engineering history.

Manually open the printed app in Finder, or run `open '/printed/path/ZER0.app'` yourself. Automation in this run does not open it.

## Services and custody

The trusted UI entry is exactly `http://127.0.0.1:8080/zer0.html`; API is `http://127.0.0.1:8787`. An existing trusted Vite UI server must include the ZER0 entry and native read-revalidation hook. A running zeroOS API is attached as a client, never adopted. Quit leaves shared services running.

If services are absent, **Start local services…** explicitly invokes `/usr/bin/python3 -E <checkout>/scripts/launcher.py --no-browser`. This is the existing launcher with only browser handoff suppressed. Its lock, strict ports, manifest-bound runtime, private credential, exact child groups and graceful cleanup remain unchanged. No automatic model loading occurs. Occupied or mismatched ports are not replaced or killed.

Cold start requires the release-owned Node executable named by `runtime-manifest.json`, with its exact hash, plus existing `node_modules`, Python and local compiler. Missing runtime is an explicit provisioning failure; nothing is downloaded. Start the accepted installation separately to attach, or provision the accepted runtime offline through the existing process. This host does not copy or modify the installation and does not replace `run-zeroos.command`.

Quit of an app-owned launcher asks first, sends SIGINT only to its retained Process handle, then waits for that launcher's existing graceful cleanup. Nonzero exit or timeout is not proof of clean OFF. The app displays uncertainty and never force-kills a port/name or creates a replacement Supervisor. Close Window only hides presentation and retains the draft/document; tasks continue. Show ZER0/reopen requests existing canonical reads and invalidates stale selections/reviews; it never replays Send or recovery.

## Web session boundary

WKWebView uses an ephemeral data store and the original frontend credentialed `/session` bootstrap. HttpOnly cookies remain WebKit-managed; native code neither reads nor injects tokens. Navigation/redirects/popups/download responses outside the exact UI entry are refused. The only native message bridge is closed local dictation: capability, begin, finish and cancel, bound to the trusted main frame and capture identity. It exposes no backend, task, file, tool, grant, process or model operation. A fixed one-way `zer0:revalidate` event invokes the existing read-only reconnect method. App transport configuration permits existing loopback HTTP web content; it changes no server origin or Host rule.

First-load/offline failures remain visible in the native strip. Reconnect reloads the trusted UI only if its document was lost; otherwise it revalidates in place. Lost WebKit documents may lose unsent in-memory drafts. There is no persistence or task reconstruction in the host. The microphone remains reserved in React; dictation, themes, model switching and packaging are later slices.

## Validation boundary

The build and Foundation custody/policy harness can run without AppKit windows. Python tests use synthetic launcher dependencies; client tests use isolated request guards and the real read-only callback. Actual WK cookie/CORS behavior, focus, menu/responder behavior, GUI close/reopen/Quit and installed launcher execution require manual Owner review. Compilation and source fit do not claim those interactive checks passed.

## Run11 local dictation and manual microphone test

The native bundle now includes microphone and speech-recognition purpose strings and one Apple Speech/AVAudioEngine adapter. It supports only English `en-US`, rechecking installed `supportsOnDeviceRecognition` and requiring `requiresOnDeviceRecognition = true` for every recognition request. No cloud recognition, Web Speech fallback, model acquisition or speech server. Availability and current microphone/speech permission states appear in Settings. A web-only entry has no native provider and remains unavailable.

Manually open the newly printed app, then use Settings to inspect/refresh dictation capability. Hold the composer microphone to request normal macOS consent. A system permission prompt may cancel that hold; approve if desired, return to the composer and hold again (microphone and speech may each need consent). Speak English, release, edit the final draft, and use Send only by your own explicit action. Test Escape, blank-area focus loss, window close, Project/chat switching and editing/moving selection during processing. Cancelled or late results must not enter another draft. A completed displaced transcript offers explicit placement or discard. `Option-Space` works only with the composer focused.

Capture is bounded to 60 seconds and local final-result processing to 12 seconds. Audio is not written by ZER0, nor are transcripts saved as canonical history by dictation. Audio capture is retired on release/cancel/focus/window/navigation loss; the existing backend/task custody rules remain unchanged. The narrow native-ended event carries only capture identity and cannot invoke Send. No unrestricted WebKit microphone permission is enabled.

The no-GUI automated run uses synthetic provider/policy/custody fixtures and native compilation, plus read-only capability queries. It never requests actual permissions or records audio. Real microphone operation, system consent, speech accuracy and WK event delivery require the Owner's manual test; none is claimed PASS. Other locales/devices/assets may be unavailable. Development source/server and missing verified Node cold-start limitations still apply.

## Run14 native menus

The AppKit menu bar now contains ZER0, File, Edit, Task, View, Window and Help. Native text editing remains in the responder chain, including Shift-Command-Z Redo. Command-N, Command-O and Command-comma are reserved for native menu delivery in the hosted UI; browser shortcuts retain their existing handlers. Close still hides the retained window, while Quit follows unchanged launcher custody. An explicit web menu command brings the retained window forward without reconnecting or starting services.

Task, Project and presentation commands are a closed enum. Availability is derived from existing frontend subscriptions and modal state, invalidated on navigation/load failure/web-process loss, and republished through a fixed document-ready event. The native bridge accepts state only from the exact trusted current main frame and same WKWebView. The frontend rechecks eligibility at click, then invokes the existing handler. Projectless New Chat creates only an in-memory draft; Project-bound New Chat retains accepted empty-thread provisioning. Coding admission still requires explicit Send. Open Project retains its chooser and separate review; Stop/Continue retain existing exact-target and admission checks.

View appearances derive IDs and display names from the real shared APPEARANCES collection during bundle construction. Menu selection uses the existing ThemeController → zer0Theme → ThemePreferences pipeline; Settings and native menu checks share that preference, with no second storage key or automatic zeroOS synchronization. Help opens the actual Settings shortcuts or connection diagnostics section. This development bundle still needs its source checkout and local services. Hidden component/policy tests do not qualify live WK menu delivery, focus, keyboard editing or Owner interaction.

## Run18 standalone service contract (implementation, no installed qualification)

Development builds still set `ZER0DevelopmentRoot` and use the existing API + Vite
launcher. Opening the app does not start the backend. Bundled builds omit that key
and read `Contents/Resources/zer0-release.json`. They first ensure the manifested
frontend independently of backend health, load the same trusted
`http://127.0.0.1:8080/zer0.html`, and use the existing web connection timer to
rebootstrap health/session/lifecycle when offline or after auth rejection.
Reconnect coalesces with an in-flight handshake. No draft is automatically sent.

`FrontendServer.swift` + `FrontendServiceMain.swift` compile one
`zeroos-frontend` executable. The app resource directory contains that binary and
`frontend/manifest.json` plus the unchanged Vite dual-entry build output. The
helper binds only 127.0.0.1:8080, serves GET/HEAD from verified immutable bytes,
and exposes `/__zeroos_frontend` with service `zeroos-static-frontend`, protocol
1 and the resource digest. It performs no API proxy or backend control. An
occupied incompatible service is refused; a compatible external helper can be
used without acquiring termination authority. Close retains the document; actual
Quit stops only the exact app-created helper. Reconnect may restore a disappeared
helper without replacing an already-loaded document or its draft.

Run19 may create the resource manifest from an already-built frontend with
`python3 -B scripts/frontend_resources.py --frontend <built-frontend-directory>`.
This command inventories files only. The digest is SHA-256 over sorted UTF-8 lines
`<sha256> <size> <mime> <relative-path>\n`; the manifest has exactly `schema:1`,
`protocol:1`, `digest`, and `files` keyed by relative path, each with `sha256`,
`size`, and `mime`. Both index.html and zer0.html are required. Unknown MIME,
symlinks, extra files and changed resource bytes are refused.

The app manifest has exactly `schema:1`, `releaseID`, `frontendDigest`,
`frontendHelperSha256`, and `backendManifestSha256`. The selected external backend
lives in the native user's Application Support directory under
`zeroOS/releases/<releaseID>`. Its `backend-release.json` has exactly `schema:1`,
`releaseID`, `pythonVersion:"3.9.6"`, `pythonSha256`, and `launcherSha256`. The app
binds its exact bytes and verifies the existing admitted Python framework native
binary hashes from `scripts/rollback_python.py`. It directly invokes
`runtime/python/Python3.framework/Versions/3.9/bin/python3.9 -E -s -B
scripts/launcher.py --no-browser --profile packaged-backend`, after removing the
admitted closure's Python/dynamic-loader environment injection variables. It
never extracts, installs, searches other releases or falls back to host Python in
bundled mode. The existing launcher continues to admit the exact Node runtime.
Full Python/dependency/notices/provenance qualification remains Run19 work.

The existing launcher has only three profiles: default `development` (API+Vite,
free 8787+8080); `packaged-backend` (API only, free 8787); `packaged-desktop` (API+
the same helper, free 8787+8080). Packaged desktop expects
`native/frontend/zeroos-frontend`, `frontend/manifest.json`, and
`frontend-service.json` with exactly `schema:1`, `digest`, `helperSha256`. Both
launcher and app verify the helper and exact resource identity. Timing remains
unarmed by default; native helper progress uses `swift.uptime:<pid>` with
`native_entry`, `resources_verified`, `static_listening`, while development keeps
its Node stages. Schema-3 raw-attempt metadata adds only the closed `profile`,
instantiates only expected collectors, and keeps the prior segmented physical
slots/pointer/quotas. Historical schema1/2 readers retain two-role semantics.

Pure checks: `native/zer0/tests/standalone_test.py`, `tests/FrontendTests.swift`
(with FrontendServer/FrontendHost/ReleaseLocation), and
`client/zer0StandaloneConnection.test.ts`. Compile the shared helper without
executing it during isolated implementation checks. Native host tests also need
these three Foundation library files now. Installed/offline WKWebView rendering,
real fixed-port resource serving/cookie interaction, release relocation and
runtime execution are not qualified by these pure tests; no Owner services,
private data, microphone or GUI were accessed in Run18. No release app, icon,
installer or Run19 assembly is produced here.

## Run19 frontend release candidate

Build the dual-entry production frontend into an external directory using the
existing isolated engineering build workflow, then assemble without launching:

```sh
/usr/bin/python3 -B native/zer0/build-release.py \
  --frontend /external/built-frontend \
  --output-parent /private/tmp \
  --release-id zer0-run19-20261008
```

The builder creates a fresh external `ZER0.app` (arm64, macOS 13+, version 0.2.0,
build 19), preserving `local.zeroos.zer0.development`, appearance/menu metadata,
dictation purpose strings and loopback transport policy. It compiles the exact
accepted native app and shared helper, manifests all immutable frontend files,
and embeds the corrected icon. There is no development-root key, runtime Vite,
source-checkout dependency, backend runtime copy, download, install or app launch.
The system compiler's local linker signature is not Developer ID signing or
notarization. This command requires local build tooling, not an admitted backend
runtime; engineering Node/Python are never bundled or used as runtime fallbacks.

`expected-backend-release.json` outside the app records **expected metadata only**
for the explicit release ID: approved Python 3.9.6 identity and the accepted
launcher source hash. Its exact JSON bytes determine the app's existing
`backendManifestSha256` binding. It is not `backend-release.json`, is not staged
under Application Support, and does not provision or qualify any interpreter,
Node executable, dependencies, notices, provenance or recovery observer. Missing
backend inputs retain the existing truthful Start error; the frontend RC remains
independently inspectable. Backend cold Start is **NOT QUALIFIED** until the exact
admitted closure is supplied, staged and qualified through the accepted contract.

The external root also contains `frontend-manifest.json`, `icon-proof/` and
`release-build-manifest.json` with app/resource/source/icon hashes and explicit
qualification limits. To inspect a copied bundle without starting it or a server:

```sh
/usr/bin/python3 -B native/zer0/build-release.py --verify-app /copied/ZER0.app
```

Pure release tests are in `tests/release_test.py`; `tests/ReleaseBundleTests.swift`
checks actual native resource parsing and absent-backend behavior without creating
listeners or windows. Copy/manifest inspection does not qualify live WKWebView,
fixed-port/session behavior, installed menus/dictation, Finder/Dock icon appearance
or backend Start.


## Run22 presentation diagnostics

`ConnectionDiagnostics.swift` supplies closed memory-only stage/error facts and
monotonic elapsed startup presentation. SessionHost still retains only its own
existing launcher handle; Process creation is not API/authentication/Supervisor
readiness. Start pending persists after creation. Public native health checks remain
explicit reads, not a new poller. The existing web lifecycle/reconnect loop remains
the only periodic backend observer.

WindowHost's `zer0ConnectionStatus` notification accepts only the exact current
trusted main frame/webview/origin and a fixed finite schema (version, attempt,
status, stage, backend, session, lifecycle, model, product, code, HTTP status,
elapsed seconds). It can update decoration only; it has no commands, paths,
credentials, file access or process/lifecycle authority. Native `zer0:services`
projects the current native operation/elapsed/frontend facts back to that document;
it does not invoke a backend action. Navigation/process loss invalidates the bridge.
Fresh web attempt numbers prevent cached prior status completing a new native Start.
Copy Sanitized Diagnostics serializes only those closed facts and retained custody;
raw exception/backend text, cookies, logs and canonical paths are excluded.

Local services remains open after confirmed Start, clocks keep running if it closes,
and the existing web topbar shows pending/terminal status. Settings includes the
same safe connection stage/error projection. API availability, session proof,
Supervisor OFF/STARTING/READY/ACTIVE, Project activation and model qualification
remain separate. Native/Settings Reconnect requests accepted reads only; starting
Supervisor continues through the existing zeroOS browser lifecycle interface.


Run22.1 Local services uses an application-defined popover with an explicit Close
control and button toggle, so progress cannot disappear through transient dismissal.
Its default content is a compact current connection/Supervisor summary and real
pending stage/time. Advanced facts/codes and sanitized copying remain behind Details;
frontend-failure body text is compact too. A local common-mode timer refreshes elapsed
presentation only. Opening the panel does not run a read/reset the latest attempt;
Reconnect remains the existing explicit reader. Connected OFF/Project409 does not
become backend failure. A genuine native Start error remains actionable over prior
generic offline facts, while later protected-session loss removes stale Connected.
Native attempt history stores at most eight actually observed phase/time records.
The existing closed native-to-web status notification adds only optional finite
`stages` decoration; the web-to-native projection and exact origin guard are unchanged.
No poller, service authority, launcher adoption or Supervisor Start is introduced.


Run22.2 contains Local services in a rounded native material panel inside the
existing window body. The titlebar service control, explicit Close/Escape and
outside-click dismissal are retained. Layout follows actual arranged content below
the native chrome; expansion uses a bounded internal Details scroller and resizes
with the host window. Normal content never reserves the expanded height. The
existing session clock drives both compact and advanced durations; the pending
indicator remains static under Reduce Motion. No additional window, read loop or
service authority is introduced. Advanced groups retain the connection, Supervisor,
Coding/model, last read, independent native observation and observed-stage facts;
Copy Sanitized Diagnostics still uses the existing fixed-field serializer.

The composer retains the existing textarea, action/model/microphone/Send controls,
with one primary contextual outcome or blocker. Idle guidance lives in tooltips
and the existing model menu; simultaneous outcomes and prior Stop confirmation
are accessible in a disclosure. All Project, explicit Send, permissions, dictation
and canonical submission controllers are unchanged.

## Run24 attach-only viewer

ZER0 never starts/stops zeroOS. Both development and release targets exclude the static server/helper and all launcher Process factories. `FrontendServer.swift` / `FrontendServiceMain.swift` remain shared zeroOS infrastructure and are not ZER0 target inputs.

Fresh offline launch shows a native waiting window. A 2.5-second single-flight frontend identity read runs only while visible without a usable document, then hands backend/session revalidation to the existing React loop. Reconnect/reopen may check compatibility of a retained document; mismatch overlays a compatibility explanation and preserves its unsent draft. No service replacement or automatic task replay.

Connected requires authenticated protected READY/ACTIVE; OFF/STARTING/RECOVERY remain accurate separate states. The native Quit projection is six versioned boolean flags and uses the existing current-WebView/main-frame exact-origin guard. Idle Quit is immediate; active/pending/local-loss warning confirmation exits only ZER0. Presentation loss cannot prove old task completion.

`build-release.py --frontend <external-built-dual-entry-dir> --output-parent <external-dir> --release-id <engineering-label>` exports `ZER0.app` and `matched-frontend/` separately. Viewer manifest schema2 contains only release label and exact frontend digest. The app has no backend/runtime dependency selection or frontend-serving resources. `build-dev.py --frontend-manifest <external-matched-manifest> --output-parent <external-dir>` builds an equally attach-only development target.

This engineering viewer awaits a matching independently owned zeroOS release. Do not install or hot-swap it over the existing ZER0-owned session. All live Quit, force-quit, multi-viewer, cookie, frontend handoff and Owner visual qualification remain separate until paired release/cutover authorization.


## Click-toggle local dictation (Run31 candidate)

Click the existing microphone once to begin and again to finish. Option-Space
performs the same toggle with the composer focused; releasing either input does
not stop capture. Apple Speech reports partial results through an identity- and
sequence-scoped, one-way text event. No new native command or authority exists.
Every request still requires installed on-device English recognition and
`requiresOnDeviceRecognition = true`; there is no cloud fallback.

Live text is provisional in the existing textarea. The saved draft stays intact
until final recognition succeeds. Dictation inserts at the captured caret and
preserves selected pre-existing text too. Editing and composer Send pause while
capturing/processing; final text is editable and Send remains explicit. Escape,
focus/window/navigation loss, failure or timeout discard the preview. If another
existing action edits the saved draft, final speech is retained for explicit
placement. A second click before microphone readiness cancels; pending system
consent must settle before retry. Capture stays limited to 60 seconds and final
processing to 12 seconds. Real microphone/consent and WK event delivery remain
Owner qualification; automated tests do not request permissions or record audio.
