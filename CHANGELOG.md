## v0.1 · Desktop build 224 · Public preview

- Startup handles a changed Applications folder after verifying the original volume, both apps and workspace. Installer writes still use the original checks.
- Imagine recognizes three additional experimental Klein packages and some local fine-tunes of the original 4-bit layouts. Check [formats and memory estimates](docs/MODELS.md).
- The local Admin badge drops a redundant line after sign-in.
- Installer assembly excludes internal papers, test-only records and browser build metadata. Fresh installation reuses measurements when it can verify that the source is still unchanged.
- [Known issues](KNOWN_ISSUES.md) lists the installed results and remaining gaps for 224.

## Earlier engineering history

Older entries refer to development plans, incident reports and test records kept outside this desktop source snapshot. For the current build, see [the preview guide](README.md).

## 2026-12-07 — Recall's built-in model: multilingual-e5-small on MLX (205 S6, engineering candidate)

Semantic Recall could not start on 205: its worker imported `torch`, which the 205 MLX runtime does not ship (RECALL-TORCH-ABSENT-01 (internal record)). S6 replaces the old all-MiniLM-L6-v2 model with `intfloat/multilingual-e5-small` (revision `614241f622f53c4eeff9890bdc4f31cfecc418b3`, MIT, notice in `THIRD-PARTY-NOTICES.md`) on a new MLX-only encoder (`server/semanticRecallEncoder.py`). A mapped release carries the nine model files and checks each against a pin in signed source, with no approval file (a regular `.DS_Store` is ignored); development keeps the approval route with the new pin. Queries and passages carry `query: ` / `passage: ` prefixes; old indexes are rebuilt. Gate: `docs/architecture-gates/2026-12-07-205-recall-e5.md`. Parity with the official stack: minimum cosine 0.9999985 over 14 gold texts (M1). Relevance floor: not calibrated; both the section 9 rule and lead 26 option A ended in STOP (option A: Rmin 0.8246, Imax 0.8680, gap −0.0434), so no floor is recorded. Not run: independent review, release packaging, installed check, full safe suite.

2026-12-07 (later the same day, lead 26 option E): Recall relevance floor set to 0.811 for e5 (`server/fixtures/recall-e5/floor-result.json`). This is a rule change made after the two sets above were measured and ended in STOP: lead 26 fixed 0.811 and accepted it on a third, held-out set frozen before it was measured (`floor-heldout-set.json`, commit `49131aa`, 81 pairs): relevant pass 26/27 = 96.3 % (needs at least 90 %), unrelated leak 1/54 = 1.9 % (needs at most 10 %). Known limit: short Chinese and Japanese texts score high (the one leak is Chinese); a ranking-based margin is a 206 candidate. Not run: independent review, full safe suite, installed check.

## 2026-10-06 — ZER0 Run35 real backend caller (engineering candidate)

Approved Route B now has a backend-owned, strict JSON coding loop using Coding V5, Runtime V2, PE3 current/frozen authority, the existing native writer and accepted D-JOB CHECK owner. Approved files and TXT/MD/JSON/CSV/HTML/PDF/DOCX text produce bounded, source-bound evidence; authenticated submit/status/poll/Stop/Continue/access decisions have no UI or client-owned execution state. Public answers follow Coding proposal → Runtime terminal → Coding ACK/release.

Scripted-provider native qualification covers READ/LIST, EDIT/CREATE, CHECK pass/fail/repair, access Accept/Decline, basic Stop, same-thread follow-up, paging/document locators, and adjacent completion after CHECK recovery with whole source objects unchanged and no replay. Failed setup/outer-sandbox attempts remain preserved in the external Run35 report/ZIP. Run34.2 review26 is PASS_FOR_RUN35; Run35 independent review, deeper integrated Run36 qualification, real-model Run37 compliance and Owner activation remain pending. No merge/tag/push, installation, acquisition, model inference or automatic next run.


<!-- zeroOS-implementation-history-2026-09-06 -->

## 2026-10-02 — Agent Runtime v0.1 — owner-accepted dormant baseline

- Completed the frozen eight-item Agent Runtime v0.1 foundation: AgentSession, Tool Broker, default-deny frozen grants, append-only execution events, cancellation/interruption, parent→child authority narrowing, isolated read-only Reviewer child sessions, and recovery to a consistent canonical state.
- Runtime qualification passed focused/integrated coverage, affected regressions, typechecks, lint, build, and one final AutoQA run with commit identity proven. Owner installed smoke acceptance passed.
- Runtime remains deliberately dormant. The only admitted Runtime capability is the read-only `coding.project.tree/list/version 1`; there is no owner-facing Runtime activation path yet.
- Activation is now gated on proving and accepting a matched pre-activation **code + canonical-data rollback checkpoint**. Once real Runtime records exist, code-only rollback to the dormant reader is not treated as supported.

## 2026-10-02 — Composer appearance theming — owner acceptance

- Corrected Composer Reasoning-selected and idle Send styling so they consume shared appearance/theme tokens instead of fixed neutral/silver styling.
- Qualified the shared behavior across the current appearance/mode combinations while preserving existing Composer interaction and motion behavior.
- Owner installed visual acceptance passed.

## 2026-10-02 — Conversational Coding retired from Chat

- Retired the owner-facing conversational Coding selector from Chat. Ordinary Chat continues to answer coding questions naturally; Reasoning remains an explicit, independent per-chat mode.
- Prevented new conversational-Coding activation through the UI, stale browser state, in-memory request construction, and new public Chat/Reasoning admission.
- Preserved historical `capability="coding"` records without migration or rewriting, including reload/rejoin/cancel compatibility for already-owned historical requests.
- Preserved Coding Agent as the separate repository-writing workflow, including its internal provider `coding` support, repository/worktree boundaries, validation, permissions, review, and human Merge Gate.
- Owner installed acceptance passed.

## 2026-09-27 — Project lifecycle, Library-first work, and Imagine continuity

- Completed the accepted Project lifecycle flow around Active → Archive → Delete/Recently Deleted → bounded purge, with recovery/clock behavior preserved and the later Approach-B deletion redesign frozen rather than extended.
- Integrated the first Library-first/reference-aware asset work while keeping owner data and canonical ownership boundaries separate.
- Added Imagine same-conversation **textual prompt continuity** so follow-up image requests can carry forward the prior textual subject/context. This does not claim visual identity conditioning on the previous generated image.
- Added the Architecture Change Gate so future changes to persistence, destructive semantics, authority, recovery/replay, or ownership boundaries require explicit architecture review before implementation.

## 2026-09-25 — AutoQA and sanitized private-GitHub publication

- Established the reviewed routine-safe AutoQA workflow with clean-tree commit identity evidence and bounded opt-in qualification outside the default gate.
- Built a separate privacy-screened publication repository rather than connecting the canonical historical repository directly to GitHub.
- The publication lineage uses neutral Git identity and excludes owner data, private canonical history, credentials, runtime state, models/caches, backup payloads, and other local-only material.

## 2026-09-18 — Semantic Recall A-04 identity gate

- Closed the A-04 Semantic Recall identity work with manifest identity validation and fail-closed behavior.
- Semantic identity mismatch no longer publishes a replacement index; lexical Conversation Recall remains the safe fallback, and semantic indexes remain derived/rebuildable from canonical conversations.
- A-04 is no longer tracked as an unresolved baseline blocker.



## 2026-09-11 — Project Knowledge Grounding v0.1

- Added a small, read-only project Knowledge grounding path over an explicit approved manifest containing `README.md`, the security invariants and threat-model documents, `docs/INCIDENTS.md`, and `CHANGELOG.md`. The existing local lexical Knowledge index now records stable project source IDs, relative paths, canonical content hashes, modified/index timestamps, workspace identity, Markdown headings, and bounded source excerpts.
- Added owner-invoked project-document sync with deterministic hash refresh, canonical-file authority, traversal/symlink escape rejection, and no repository crawl. Chat/Reasoning receives explicit `SOURCE TYPE: KNOWLEDGE` evidence and compact `Knowledge · docs/...` citations; Knowledge remains separate from durable Memory, Conversation Recall, current-chat context, startup, and E3 semantic indexes.

## 2026-09-11 — Conversation Recall E3 v0.1 / Hybrid lexical + semantic retrieval

- Added optional local semantic Conversation Recall beside the existing E2.3 lexical/evidence path. The approved `sentence-transformers/all-MiniLM-L6-v2` model is pinned to revision `1110a243fdf4706b3f48f1d95db1a4f5529b4d41` with safetensors SHA-256 `53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db` under `~/ZeroOS/models/recall/all-MiniLM-L6-v2-1110a243fdf4706b3f48f1d95db1a4f5529b4d41`. Inference is local-only and lazy through the existing Python runtime; no new package or startup/model-loading path was added.
- Semantic indexes are derived, rebuildable per-access workspace files with canonical source IDs, roles, timestamps, project/continuation linkage, model metadata, schema version, and 384-dimensional vectors. Embeddings use max sequence length 256, last hidden state, attention-mask mean pooling, and L2 normalization for both queries and passages without prefixes. Changed canonical fingerprints invalidate only affected vectors; lexical Recall remains the fallback when semantic assets/runtime are unavailable.
- Hybrid ranking uses deterministic reciprocal-rank fusion, preserves exact lexical identifiers such as `8787`, applies a conservative `0.67` semantic similarity floor, and retains E2.3 owner-role, historical-question, active-conversation, scope, provenance, and deterministic Purple NAS miss protections. Memory, canonical conversations, startup/READY, and Main Assistant residency are separate and unchanged.

## 2026-09-11 — Memory / Recall provenance boundary v0.1

- Durable Memory context now uses explicit `SOURCE TYPE: DURABLE_MEMORY` records and supplies deterministic active-memory absence grounding. Conversation Recall uses separate `SOURCE TYPE: CONVERSATION_RECALL` passage metadata and is explicitly described as previous-chat evidence; Knowledge and current-chat context remain separate. Archived/inactive Memory stays out of active context, and Recall ranking/evidence behavior is unchanged.

## 2026-09-11 — BioVault Weight History Consistency v0.2

- Legacy Body profiles are backfilled once into durable manual weight history using their persisted mutation timestamp, with stable `profile-backfill` provenance and no duplicate points on refresh or restart. Add Record → Weight now uses a dedicated validated weight path that stores date/time and advances the current Body profile only for a newer observation; older entries remain history.

## 2026-09-11 — BioVault Weight History Consistency v0.1

- Manual Body weight updates now persist a manual body-mass observation through the Supervisor, so Body, Recent Changes, Timeline, and Weight Trends share the same latest value while Apple Health provenance and timestamps remain intact.

## 2026-09-11 — Owner-content Read Session Boundary v0.1

- Protected owner-content and private runtime GETs with the existing launcher session; only `/health` and `/session` remain unauthenticated bootstrap reads. Removed the local config-file path from public health output and added focused session-boundary coverage.

## 2026-09-11 — Data Root Move Safety v0.1

- Data-root relocation now runs only while the Supervisor is `OFF` after a clean drain, serializes data-root-backed API writes, rejects nested roots, validates the copied root, switches the atomic config authority before removing the old root, and reports copy/config/cleanup failures truthfully. The existing Storage move confirmation remains in place and now explains the OFF requirement.

## 2026-09-11 — Context & Recall E2.3 / Structural owner-evidence boundary

- Owner-statement Recall now passes only accepted role=user messages, excludes persisted historical Recall questions from owner-fact evidence, and omits assistant neighbors from model-visible passages. Historical all/project searches exclude the active conversation while current-conversation scope remains explicit; all-scope workspace merging prefers complete same-owner views over empty convenience arguments. General discussion Recall keeps its bounded neighboring context. No canonical conversations, Memory, E1 context policy, startup instrumentation, or model behavior changed.

## 2026-09-11 — Permanent incident and regression log

- Added the canonical `docs/INCIDENTS.md` history for significant zeroOS regressions, including evidence, root-cause status, fixes, checkpoints, remaining risk, durable lessons, and a going-forward incident rule. Linked it from the main README; no runtime, API, UI, or owner-data behavior changed.

## 2026-09-11 — Startup regression investigation v0.3

- Recorded a new failed launch that timed out before lifecycle/AI startup: API process spawn was immediate but the first listening marker appeared about 55 seconds later, Vite produced no output, and the launcher correctly verified `OFF`. Added diagnostic-only child boundaries for Node/tsx, server module/composition/listen, and Vite config/server/listen phases. Fresh isolated Node, tsx, esbuild, Vite, API-import, and Vite-listen probes were fast and did not prove a common root cause; readiness timeout and model-loading behavior are unchanged.

## 2026-09-11 — Startup regression investigation v0.4

- Correlated the new real launch where Node/Vite and lifecycle were healthy but `mlx_lm` import took about 151 seconds while local model resolution stayed in milliseconds and Qwen weight loading took about 5.58 seconds. Inspected the installed eager `convert`/`generate`/`utils` → Transformers/tokenizer path, measured normal fresh-process boundaries, and added zeroOS-owned observational sub-import markers. Bootstrap timing now distinguishes stage duration from process elapsed time. No import-path optimization or model/runtime behavior changed; the incident remains investigating.

## 2026-09-10 — Startup regression investigation v0.2

- The latest owner launch was fast through the launcher/UI/API path but spent about 67.9 seconds in the MLX AI stage: a 6.46-second `mlx.core` interval and a 46.43-second `mlx_lm` import were the largest recorded sections before the local model loaded in 4.43 seconds. Fresh exact-runtime probes later returned in roughly 0.1 seconds for `mlx.core` and 3.9–4.9 seconds for `mlx_lm`, so no deterministic behavioral root cause or safe startup optimization was proven. Worker startup events now include a wall-clock epoch sample alongside the existing monotonic interval so future cold launches can be correlated directly with parent receipt timestamps. Model behavior, offline/local-only resolution, and startup gates are unchanged.

## 2026-09-10 — Context & Recall E2.2 / Grounding and relevance qualification

- Recall now uses normalized exact lexical tokens, ignores historical-intent scaffolding words, and applies a deterministic evidence gate: a multi-term match needs at least two body terms and 50% coverage, a multi-term exact phrase is accepted, and a single term must be a distinctive body anchor (length five or an identifier). Owner-statement queries keep accepted role=user evidence primary; rejected candidates are not sources. Recalled passages now include explicit role-preserving, non-authoritative grounding rules and mark the matched message. Chat source disclosures render canonical ISO timestamps, conversation IDs, roles, and access metadata without relying on model-generated dates.

## 2026-09-10 — Startup regression investigation v0.1

- The latest completed real launch recorded an isolated ~29.3-second worker-spawn-to-first-Python-event gap and a ~148.4-second `mlx_lm` import; repeated fresh-process probes with the exact MLX runtime showed variable cold-ish imports (~12.4–41.4 seconds) followed by ~4.0-second warm imports, but did not reproduce the historical 148-second class. No behavioral root cause was proven, so no speculative startup optimization was made. Added low-noise parent and worker monotonic timing markers for interpreter entry, bootstrap imports, health/load request boundaries, worker exit, and existing model stages. Offline/local-only model behavior is unchanged.

## 2026-09-10 — Context & Recall E2.1 / Intent and single-owner scope qualification

- Broadened explicit historical-recall detection with bounded deterministic phrasing and a truthful no-evidence constraint. In the current single local-owner session, `all` recall now searches the separate user/advanced/admin view workspaces while conversation and project scopes remain narrow; results retain their source access provenance. Lexical ranking, canonical conversation files, index location, Memory, and E3 semantic recall remain unchanged.

## 2026-09-10 — Context & Recall E2 v0.1 / Historical Conversation Recall

- Added local, exact textual recall over canonical conversation files with bounded all/conversation/project scopes, source-chat/message provenance, fetchable original passages, incremental derived indexes, explicit rebuild/status routes, and collapsed Chat source disclosure. Recall remains non-authoritative evidence; Memory, embeddings, and MemPalace are unchanged.

## 2026-09-10 — Context & Recall E1 v0.1

- Added model-aware active-context budgeting, truthful pressure metrics, safe derived compaction, and owner-invoked continuation packets; source conversation messages remain API-owned and authoritative, while Conversation Recall/embeddings remain unimplemented.

## 2026-09-10 — Codebase Consolidation D2 v0.1

- Added focused client regression checks, TypeScript-aware ESLint, and a complete `npm run verify` safety net; removed three confirmed stale artifacts without changing product behavior.

## 2026-09-10 — Codebase Consolidation D1 v0.1

- Added small shared Memory and Knowledge API contracts consumed by both client and Supervisor/server TypeScript while keeping persistence envelopes, provenance enforcement, UI state, and API JSON behavior unchanged.

## 2026-09-10 — Codebase Consolidation C2 v0.1

- Mechanically split the existing BioVault view into focused tab, dialog, chart, and type modules while keeping `src/components/zeroos/BioVault.tsx` as the stable public entrypoint; UI behavior, durable state, API calls, authority rules, and Apple Health semantics are unchanged.

## 2026-09-10 — Codebase Consolidation C v0.1

- Mechanically split the existing System/Admin views from `admin.tsx` into focused `system/` components, keeping `admin.tsx` as the compatibility export layer; navigation, Supervisor APIs, polling, state ownership, and authority boundaries are unchanged.

## 2026-09-10 — Codebase Consolidation B2 v0.1

- Mechanically split raw Node HTTP route handlers into thin domain modules while preserving the central request/security boundary, route precedence, API contracts, and startup wiring; `server/index.ts` remains the composition root. Added focused dispatch precedence and not-found regression coverage.

## 2026-09-10 — Codebase Consolidation B v0.1

- Mechanically split the single Zustand store into typed domain slices plus shared persistence helpers; `src/lib/zeroos/store.ts` remains a compatibility re-export and public state/actions, selectors, and persistence semantics are unchanged.

## 2026-09-10 — Codebase Consolidation A v0.1

- Validation now covers client and Supervisor/server TypeScript through `npm run verify`; production browser defaults are empty, and a versioned migration removes known synthetic identity rows while retaining unknown legacy rows inertly and preserving legitimate preferences.

## 2026-09-10 — Main Assistant load performance root-cause v0.1

The cold-start delay was remote Hugging Face revision resolution: the configured Qwen3.5 cache was complete, but the worker passed a repository ID without offline mode. The worker now resolves the existing local snapshot with `local_files_only` and runs with Hub/Transformers offline flags; real worker and Supervisor stage markers expose the remaining local load duration without changing automatic Main Assistant loading.

## 2026-09-10 — Real startup delay root-cause fix v0.2

**Finding:** The latest owner timing trace shows launcher start at 09:19:50.302Z, API/UI process starts at 09:19:50.309Z/09:19:50.314Z, UI available and browser request at 09:19:50.754Z, and the authenticated API health marker at 09:19:52.906Z. The prior change therefore did not leave a measured 20–30 second launcher/API/Vite wait; it still called macOS `open` synchronously and did not record its return, so browser handoff remained an unmeasured blocking boundary. Session bootstrap was also not timestamped.

**Implemented:** The launcher now detaches the fixed `open http://127.0.0.1:8080` request from its control loop and records issued, returned, and failed outcomes asynchronously. Lock and port-check boundaries are timestamped. The Supervisor API now timestamps control-plane listening and the first authenticated session bootstrap. Existing lifecycle, recovery, authentication, Permission Engine, model, and readiness gates remain unchanged; smartmontools/NVMe work is out of scope for this correction.

**Validation:** 89 isolated server tests, TypeScript, production build, shell/Python syntax, and `git diff --check` passed. No live Supervisor restart, model operation, external-volume operation, or `~/ZeroOS` mutation was performed.

## 2026-09-10 — Startup UX + NVMe temperature completion v0.1

**Implemented:** The launcher now starts the API and Vite UI together and opens the browser as soon as the UI endpoint is available; AppShell shows a truthful `STARTING` state and retries the authenticated Supervisor connection while boot/model readiness continues. Supervisor keeps the Main Assistant model and all existing readiness/recovery gates intact, while optional storage telemetry starts asynchronously after `READY` so it cannot delay launch. Startup timing markers are written to `.zeroos-runtime/startup-timing.log` and API logs record model/readiness milestones. Storage telemetry now carries exposed NVMe SMART health counters (critical warning, available spare, percentage used, media/data errors, unsafe shutdowns, and power-on hours) with explicit unavailable states and the existing 30-second cache. The fixed-path provider remains passive/read-only; this environment has no installed smartmontools executable, so the exact requirement remains `NVMe temperature provider requires smartmontools.`

**Validation:** 88 isolated server tests, TypeScript, production build, shell/Python syntax, and `git diff --check` passed. No live Supervisor, model operation, install, external-volume operation, or `~/ZeroOS` mutation was performed.

## 2026-09-10 — System telemetry + residency clarity v0.2

**Purpose:** Make model capability state, macOS memory attribution, external storage, and passive disk temperature reporting explicit without changing startup policy or adding disk-management authority.

**Implemented:** Overview now polls Supervisor/runtime and mounted external-volume inventory, separates `HOT/WARM/OFF` residency from `Available/Unavailable` capability state, counts physical resident models once, and exposes an honest memory-details disclosure. Storage telemetry optionally reads fixed-path read-only smartctl JSON when installed, preserves sensor and session min/max data, records observed backup temperature/I/O metrics, and distinguishes provider-unavailable, unavailable, and not-exposed states. Rich SMART polling is cached for 30 seconds; ioreg remains 15 seconds and UI storage polling remains 5 seconds.

**Validation:** Isolated smartctl and telemetry fixtures passed alongside the complete server suite, TypeScript, production build, shell syntax, and `git diff --check`. On this Mac no fixed smartctl-compatible executable was installed, so ACASIS/TBU401 richer temperature remained provider-unavailable; no installation, write, self-test, benchmark, eject, live Supervisor operation, or live data change was performed.

## 2026-09-10 — Startup memory + storage regression fix

- Startup residency now follows Supervisor loaded flags (one resident Main Assistant model; optional Vision/Image remain off until loaded), Overview counts model processes rather than the shared Reasoning capability, RAM labels identify the system-wide macOS sample, and Storage keeps mounted external inventory visible when optional telemetry fails. Added isolated residency and telemetry regression coverage.

## 2026-09-10 — Storage telemetry v0.1

- System → Storage now shows passive macOS read/write throughput, exposed temperature and SMART health, bounded per-volume history, and observed backup markers for mounted external user volumes. Counters come from `ioreg`; health/temperature come from `diskutil` when available. Unsupported values stay explicit, no monitored external volume receives telemetry writes, and no benchmark or force-eject operation was added.

## 2026-09-10 — External volume UX + safe eject v0.1

- Storage now presents mounted external user volumes only and exposes an owner-confirmed safe Eject action through the authenticated Supervisor. Internal/pseudo entries, the configured data-root volume, arbitrary identifiers, force-eject, and unsupported dependency assumptions remain blocked; inventory refreshes after a successful OS eject.

## 2026-09-10 — Admin / System Clarity v0.1

- Added read-only macOS volume inventory, truthful local owner/session and security posture panels, and an owner-confirmed Supervisor Restart action. Safe/Debug remain documented proposals; no external volume or live data is changed.

## 2026-09-09 — UX Clarity v0.1

- Knowledge source provenance remains attached to responses while source details are collapsed by default. BioVault Timeline now shows event dates/times and Recent Changes shows persisted mutation times without inventing precision; current Body-profile weight authority is unchanged.

## 2026-09-09 — Owner Data Lifecycle + Coding Agent UI Cleanup v0.1

- Projects, Memory, and Assets now expose explicit Supervisor-backed owner actions with safe chat detachment/deletion, distinct Memory archive/delete, reference-aware asset deletion, and downloads; Coding Agent history is collapsed by default and candidate detail stays readable without horizontal overflow.

## 2026-09-09 — Conversational Coding Profile v0.1

- Coding now has an explicit implementation-first conversational instruction layer; its Reasoning toggle routes the same Coding profile through the existing private-reasoning path, while Coding Agent, permissions, and filesystem authority remain separate.

## 2026-09-09 — Coding product separation + UI clarity v0.1

- Chat → Coding now uses the existing local ModelProvider for conversational code help and keeps normal multi-turn history; it does not create repository tasks, worktrees, approvals, or Merge Gate entries.
- Coding Agent is the separate repository-writing surface with compact Running / Needs review / History groups, stable candidate selection, repository terminology, and Markdown/code rendering with copy controls in Chat.
- The approval trace was audited without changing `permissions.ts`: Workspace Project IDs stay context links, while Coding Agent repository IDs are the existing explicit approval references reused for task authorization.

## 2026-09-09 — Coding UX Simplification v0.1

- Chat is now the primary Coding entry point: submitted requests stay visible, approved projects can be selected inline, and first-time approval can browse and inspect a Git repository before explicit root-scoped approval and automatic continuation of the saved request.
- Coding management is labeled `Coding Agent` and groups authoritative tasks into Running, Needs review, and History while preserving stable task selection by ID. Existing Permission Engine, worktree, validation, and human Merge Gate boundaries remain unchanged.

## 2026-09-09 — Coding Agent UX bugfix v0.2

- Fixed Browse project inspection against the authenticated Supervisor route and made the Coding task prompt a clearly editable multiline control; browsing still validates without approving, and candidate selection remains stable by task ID.

## 2026-09-09 — Coding approval + candidate selection UX

- Added an authenticated native directory picker that inspects clean Git repositories and suggests explicit in-repository roots before owner approval; candidate detail selection now remains stable by task ID across refreshes and status changes.

## 2026-09-09 — Coding project-selection UX fix

- Coding requests now show an inline chooser for existing approved Coding Agent projects, continue the already-saved request after explicit selection, and offer the existing Agents approval surface when none are available.

## 2026-09-09 — Manual-use bugfix pass v0.1

- Coding submissions now remain in the conversation and report either the real Coding Agent task state or a truthful missing-project error; BioVault current weight/BMI and summaries use the persisted Body profile consistently; Backup & Recovery exposes the newest verifier-passed receipt and preselects it for restore.

## 2026-09-09 — Local Model End-to-End Qualification v0.1

- Qualified the installed Qwen3.5 9B MLX 4-bit model through Supervisor → `local-mlx` for Chat, Reasoning, and an isolated provider-backed Coding Agent task, including real load/unload telemetry and truthful missing-model failure handling; no model or user data changed.

## 2026-09-09 — Model Provider Boundary v0.1

- Added a thin `local-mlx` provider contract around the existing MLX runtime and routed server Chat, Reasoning, Coding, Vision, Image, lifecycle, and telemetry calls through it; unsupported capabilities remain explicit and no content-moderation or authority layer was added.

## 2026-09-09 — Memory trust boundary v0.1

- Memory creation now assigns `manual` / `user` provenance server-side and rejects caller-supplied provenance; model output and retrieved Knowledge have no automatic Memory write path.

## 2026-09-09 — Library / Knowledge ownership v0.1

- Library and Knowledge now use the existing Supervisor-owned import/index service end to end; the Composer picker reads real indexed sources, seeded browser Knowledge state was removed, and source provenance/state remains distinct from verified facts.

## 2026-09-09 — [RESTORE ORCHESTRATION V0.1]

- System → Backup & Recovery now selects verifier-passed Desktop receipts and, after explicit owner confirmation, re-verifies and runs the existing temporary-only restore script through the authenticated Supervisor; arbitrary paths/commands, concurrent operations, and live overwrite remain blocked.

## 2026-09-09 — [BACKUP ORCHESTRATION V0.1]

- System → Backup & Recovery now runs the existing fixed backup and verification scripts through the authenticated Supervisor, reports real idle/running/succeeded/failed state and receipts, rejects concurrent starts, and keeps Restore temporary CLI-only.

## 2026-09-09 — Functional UI pass v0.1

- Storage location previews now read the configured Supervisor data-root API, and Diagnostics image retry now invokes the existing authenticated Supervisor model-control route instead of changing browser state alone.

## 2026-09-09 — [UI↔API SESSION AUTHENTICATION V0.1]

- Added a launcher-issued, cryptographically random runtime credential established as an HttpOnly session cookie; centralized Supervisor mutation checks now require it while existing loopback, Origin, Fetch Metadata, and JSON protections remain in place.

## 2026-09-09 — [TRUTHFUL UI CLEANUP]

- Removed seeded Activity rows and the browser-only Users & Access controls; project file, memory, and agent counts now say `Not available yet`, Tailscale diagnostics remain local-only, and the nonfunctional log-export button is gone. Supervisor/API-backed surfaces are unchanged.

## 2026-09-09 — [SECURITY DOCS V0.1 REVIEW]

- Tightened the v0.1 invariant register and threat model with explicit Memory hallucination persistence, BioVault authorization, unsafe model loading, and accidental Tailscale exposure risks; current controls are marked as source/test verified or open.

## 2026-09-09 — [SECURITY DOCS V0.1]

- Added the v6.4 security invariant register and threat model; this documentation-only slice records Supervisor authority, the interim loopback request boundary, untrusted model/import inputs, bounded Coding Agent roots, Memory provenance, and the session-auth gap.

## 2026-09-09 — [MASTER PLAN CURRENT UPDATE]

- Reconciled the supplied v0.1–v6.4 plan and installation documents with source checkpoint `889e020`; added the preserved v6.4 current implementation update in `docs/master-project-plan-current.md`, DOCX, and PDF form.

## 2026-09-09 — [BACKUP/RESTORE HARDENING]

- Added portable backup metadata, safe manifest-path validation, temporary-restore receipts, and an isolated backup/restore drill; live roots and model/runtime caches remain protected.

## 2026-09-08 — [PROJECT CARD DENSITY]

- Project cards now size to their content instead of stretching to the height of the active-project panel.

## 2026-09-08 — [PROJECT RENAME RELIABILITY]

- Project rename now reports a visible Supervisor error instead of silently closing when the local API is stale or unavailable; the current launcher serves the PATCH route.

## 2026-09-08 — [PROJECT SEARCH + SORT]

- Added Projects-only search across project metadata and linked conversation content, plus sorting by name or latest project activity.

## 2026-09-08 — [PROJECT CHAT LINKAGE]

- Projects now use the existing Conversation Service `projectId`: project chats persist, empty project chats stay out of Recents, Recents can be dragged onto a project, and project names save through the Supervisor PATCH API.

## 2026-09-08 — [PROJECTS SERVICE]

- Moved project metadata to the Supervisor-backed `~/ZeroOS/projects/index.json`; Projects now hydrate from disk and empty project chats remain absent from Recents.

## 2026-09-08 — [SYSTEM OVERVIEW TRUTHFULNESS]

- Removed remaining seeded user, uptime, task, and Tailscale summaries from System → Overview; unavailable services are stated explicitly.

## 2026-09-08 — [SYSTEM STORAGE BOUNDARY]

- Removed the client-only external-volume disconnect simulation; Storage now reports the missing Supervisor unmount service explicitly.

## 2026-09-08 — [DATA-ROOT CONFIRMATION]

- Data-root moves now require an explicit confirmation value at the Supervisor boundary; the existing UI confirmation dialog supplies it.

## 2026-09-08 — [CONTROL-PLANE SECURITY]

- Added a centralized loopback Host/Origin/Sec-Fetch-Site guard for every API request and JSON content-type enforcement for body-bearing mutations; added `npm test` for the server suite.

## 2026-09-08 — [SYSTEM LOGS]

- System → Logs and Diagnostics now read persisted Supervisor recovery events; seeded browser log rows were removed.

## 2026-09-08 — [SYSTEM STORAGE]

- System → Storage now shows the configured zeroOS root and live filesystem usage from the Supervisor data-root service instead of fictional volume totals.

## 2026-09-08 — [SYSTEM OVERVIEW]

- System → Overview now uses live RAM history, measured throughput, data-root usage, and Supervisor events instead of synthetic curves and seeded activity.

## 2026-09-08 — [SYSTEM DIAGNOSTICS]

- System → Diagnostics now reports Supervisor boot stages, runtime capability state, live data-root usage, and measured throughput; unavailable Tailscale/Video capabilities remain explicit.

## 2026-09-08 — [SYSTEM BACKUP]

- System → Backup & Recovery now presents the verified local backup/temporary-restore workflow and removes simulated vaults, progress, speeds, and timestamps.

## 2026-09-08 — [SYSTEM SECURITY]

- System → Security now reflects Supervisor permission grants and marks lock, isolation, key revocation, and erase actions as unconfigured until their services exist.

## 2026-09-08 — [SYSTEM NETWORK]

- System → Network now reports the actual local-only boundary when Tailscale is unavailable; seeded remote devices and the browser-only toggle were removed.

## 2026-09-08 — [MACBOOK BASELINE]

- Recorded the observed Apple M5/24 GB runtime baseline and lifecycle load/unload evidence before the first System-menu integration slice.

## 2026-09-08 — [BACKUP VERIFIER + PERMISSION OWNERSHIP]

- Added a read-only backup verifier and moved the Permissions view from browser-seeded rows and counters to Supervisor-owned project approvals.

## 2026-09-08 — [UI COLOR CONTRAST]

- Removed the forced grayscale font-smoothing override so dark-theme text and semantic colors use native macOS rendering.

## 2026-09-08 — [BIOVAULT WEIGHT SOURCE]

- Removed the render-time profile-weight chart fallback; Body charts now use only persisted manual measurements or Apple Health series.


## 2026-09-08 — [BIOVAULT ECG + BODY RANGES]

- Moved the selected ECG strip above its list, increased BMI palette contrast, and synchronized Body Weight/BMI chart windows across 1, 3, and 5 years or All.


## 2026-09-08 — [BIOVAULT ECG STRIP]

- Added a selectable Apple Watch Lead I strip for the latest or any archived ECG, using verified local samples and source classifications without waveform interpretation.


## 2026-09-08 — BioVault manual weight diary
- Added Supervisor-owned manual body-mass history with same-day precedence over Apple Health weight points.
## 2026-09-08 — [BIOVAULT CHART HONESTY]

- Kept Heart charts on the complete daily heart-rate rollup with explicit gaps and workout marks, removed false Workout missing states, made Sleep/Weight summaries factual, and exposed ECG date/classification without raw CSV actions.

## 2026-09-08 — [BIOVAULT APPLE PARSE]

- Preserved nested Apple Health heart records and workouts during streaming parse, then reparsed the stored export into the existing daily and workout series without changing Body data.

## 2026-09-08 — [BIOVAULT LATEST CHARTS]

- Added readable hoverable charts to Latest and kept Horizon Heart as an area line with workout marks and explicit gaps.

## 2026-09-08 — [BIOVAULT HEALTH UI 2]

- Refined Health into a file-window Latest view with Sleep, Steps, and Heart averages; Horizon now includes workout-marked Heart, Energy estimates, Workouts sessions, optional SpO2/Stand, and a folded Deep Vitals archive with explicit gaps.

## 2026-09-08 — [BIOVAULT HEALTH UI]

- Reworked the existing Health and Health Trends tabs into a dated Latest block, shared Horizon ranges (1W/30D/6M/1Y/5Y/All), and a folded Archive; removed the activity heatmap and kept empty metrics factual.

## 2026-09-08 — [BIOVAULT APPLE HEALTH]

- Added a streaming Apple Health importer owned by the Supervisor: daily series, workouts, ActivitySummary values, SpO2, stand, HRV, respiratory rate, energy, distance, body metrics, sleep, and ECG file metadata are persisted under `~/ZeroOS/biovault`; the supplied synthetic fixture is repository-only.
- BioVault Health/Health Trends hydrate these records through the API with date-aware tooltips and weekly rollups; the assistant answers from compact dated series context and ends health answers with `Not medical advice.`
- Fixed the local upload preflight so XML/ZIP Apple Health imports reach the Supervisor API.

## 2026-09-08 — [RAM POLICE ADMISSION]

- Optional Vision/Image loads now admit with at least 8 GB headroom and stable swap, ignore leftover sub-3 GB swap by itself, and report the exact headroom, swap, or one-minute swap-rise trigger when waiting.

## 2026-09-08 — [LIFECYCLE AUDIT]

- Load and Unload operations now append Supervisor-owned audit records under `~/.zeroos/lifecycle-audit.log` and appear in System → Logs.

## 2026-09-08 — [ASSETS]

- Moved generated-image metadata to the Supervisor-owned `~/ZeroOS/assets/index.json`; Assets and generated chat thumbnails now read verified files through the local API.
- Preserved generated `assetId` values in durable conversation records so thumbnails continue using the API after reload and relaunch.
- Updated the browser-state ownership audit to record Assets as Supervisor-owned.

## 2026-09-08 — [MODEL LIFECYCLE]

- Added Supervisor-controlled load/unload for optional Vision and Image Generation models with RAM admission, request draining, live residency, and truthful shared Main Assistant status for Reasoning/Coding.

## 2026-09-08 — [BACKUP]

- Default backups now exclude `~/ZeroOS/runtime` MLX cache and omit runtime files from SHA-256 manifests; `--include-runtime` is required to add runtime state.
- Temporary restore no longer requires the optional, excluded `ZeroOS/runtime` directory.

## 2026-09-07 — [BACKUP DRILL]

- Added safe `~/ZeroOS` backup and temporary-restore scripts; `~/.zeroos` is opt-in with `--include-runtime`, and model/source paths are excluded.

## 2026-09-07 — [CODE CHECK + CLEAN]

- Removed unused BioVault demo fixtures and historical source copies; prototype panels now initialize empty, and ownership documentation reflects Supervisor-owned Body/files.

- [CHAT] Empty-state composer now uses a full-height flex canvas for reliable vertical and horizontal centering across resizes.
- [CHAT] Empty New Chat now uses a random centered welcome prompt and moves the composer to the bottom after the first send.
## 2026-09-07 — [BIOVAULT + CHAT] Remove demo health cards and new-chat boilerplate

- BioVault Health now renders only the Supervisor-owned body profile and imported files; demo vitals, medications, labs, trends and charts are no longer displayed.
- New Chat no longer seeds a title, greeting, or local-assistant boilerplate; empty chats remain excluded from Recents.

## 2026-09-07 — [BIOVAULT] Durable body profile and document storage

- Added Supervisor-owned BioVault storage under the configured `~/ZeroOS/biovault` data root for height, weight, calculated BMI, and imported document metadata plus bytes.
- Connected the existing BioVault Body and Files controls to the local API; browser durability for these fields is archived for rollback and removed after API hydration.
- Added atomic writes, SHA-256 document verification, size and path validation, local-origin checks, shutdown queue flushing, and truthfulness wording that describes missing provenance/content as unrecorded.
- Verified isolated service tests, UI TypeScript, server TypeScript, production build, browser refresh, full launcher restart, clean shutdown, existing chat/Memory access, empty New Chat Recents behavior, and live Models telemetry. Synthetic acceptance records were removed after verification.

## 2026-09-07 — [OWNERSHIP CLEANUP] Mac acceptance verification

- Clean launcher restart completed successfully; zeroOS returned to READY and loaded the local runtime.
- Models showed 24.0 GB detected, live CPU/GPU temperature, and the configured model names after restart.
- Refresh preserved Models and Memory pages; an existing conversation and Memory record survived the restart; an empty New Chat stayed out of Recents.

## 2026-09-07 — [OWNERSHIP CLEANUP] Browser state and source packaging

- Completed the field-level browser ownership audit and marked Projects, asset metadata, user records, and BioVault as temporary browser prototypes where no complete service exists.
- Removed persisted lifecycle and runtime capability authority; older browser snapshots discard those stale keys during rehydration.
- Added a source-only handoff script that excludes dependencies, builds, runtime state, backups, checkpoints, generated machine artifacts and model files.
- Updated ADR-004 to record that the local Git checkpoint prerequisite is complete.

## 2026-09-07 — System memory uses live capacity

- System → Overview now calculates memory usage, capacity, percentage, free memory, and pressure from RAM Police telemetry.
- Removed the misleading 96 GB prototype capacity from that dashboard; the Mac’s detected 24 GB total is now shown from the live API.

## 2026-09-07 — Live temperature on System pages

- System → Overview and Diagnostics now use the same RAM Police temperature telemetry as Models instead of the placeholder SoC value.
- Readings identify CPU and GPU die temperatures and show a restart hint when the running API has not yet been refreshed.

## 2026-09-07 — Show concrete model identities

- System → Models now names the configured checkpoints instead of repeating “local”: Qwen3.5 9B for Chat/Reasoning/Coding, Qwen2-VL 2B for Vision, and FLUX.2 Klein 4B for Image Generation.

## 2026-09-07 — Preserve page on browser refresh

- Refreshing the zeroOS browser tab now keeps the current workspace page instead of creating another empty chat and routing back to Chat.
- A fresh empty chat is still opened once per browser-tab zeroOS session; the session marker resets after the Supervisor reaches `OFF`.

## 2026-09-07 — Live Apple Silicon temperature telemetry

- Added an optional `macmon` adapter to RAM Police. When available, System → Models now shows live CPU and GPU die temperatures from the Mac’s local telemetry interface.
- The adapter is bounded to a short, non-root JSON sample and fails closed to “unavailable” if the helper or sensor interface is missing.
- The built-in `powermetrics` fallback remains useful for thermal pressure, but this macOS version does not expose a numeric temperature sampler through it.

## 2026-09-07 — Models telemetry truthfulness

- Replaced simulated Models-page memory, throughput, temperature, and runtime values with live Supervisor and RAM Police telemetry.
- The page now identifies the active main model, system memory usage, pressure level, and last measured inference throughput.
- Temperature is shown as unavailable when macOS exposes no supported sensor; the page no longer displays a fabricated value.
- Model Load/Unload buttons are now clearly read-only because per-capability residency control is not implemented in this version.

## 2026-09-07 — Architecture documentation alignment

- Updated README to describe the real Supervisor, local MLX runtimes, data roots, lifecycle controls, and current scope.
- Added an architecture decision register recording the fixed prototype stack, Supervisor authority boundary, human-gated Coding Agent, and Git checkpoint prerequisite.
- Added a browser-state ownership audit so remaining duplicate client state can be removed only when its API and hydration path are verified.
- Added a `.gitignore` for generated dependencies, builds, snapshots, and runtime artifacts.
- Established the first local Git checkpoint for the current source (`63769e3`) and completed an isolated restore validation of `~/ZeroOS` plus `~/.zeroos`.

## 2026-09-07 — Draft chats stay out of Recents

- Empty “New conversation” drafts are now hidden from Recents and History until they contain text, attachments, or generated media.
- Empty drafts are excluded from Conversation Service persistence, so repeated New chat clicks no longer create durable placeholder rows.
- Existing empty placeholders are pruned during conversation hydration while saved conversations remain unchanged.

## 2026-09-07 — Chat startup default

- Each fresh zeroOS app session now opens a new empty chat after the Supervisor reaches READY.
- Existing conversations remain durable and accessible from History; startup no longer selects the last conversation by default.

## 2026-09-07 — Vision v1 local Image Generation runtime

- Added the verified local `mflux` adapter with `mlx-community/flux2-klein-4b-4bit` as the development Image Generation model.
- `/ai-runtime/image` now validates bounded prompt and render parameters, generates on the local MLX device, persists a unique PNG under `~/ZeroOS/assets/generated/`, and returns an Asset ID plus an inline preview for chat.
- Runtime health now reports Image Generation availability and model identity independently from Main Assistant and Vision. Capability probing uses import discovery so optional backends do not lengthen normal boot.
- Chat stores generated Asset IDs and renders the result through the existing clickable image lightbox. Main Assistant and Vision request paths remain unchanged.
- Fixed the Composer request payload so Create image sends the entered prompt to the Image Generation endpoint.

## 2026-09-07 — Vision v1 attachment boundary

- Image attachments now use an explicit `/ai-runtime/vision` request path instead of being silently discarded by normal chat.
- Added local Vision attachment validation: supported image signatures, base64 validation, four-image request limit, 8 MB per-image limit, 20 MB total limit, safe names and SHA-256 digests.
- Chat now renders the images attached to user messages and labels Vision responses separately.
- The MLX worker reports Vision availability independently from Main Assistant and Reasoning. A verified MLX-VLM adapter is now available through the private runtime, with Qwen2-VL 2B as the development Vision checkpoint.
- Existing UI layout, lifecycle ownership, persistence and text/reasoning request paths are preserved.

## 2026-09-07 — Vision image lightbox

- Uploaded and generated images in chat are now clickable.
- Clicking an image opens a centered, darkened lightbox with an explicit close button and Escape-key support.
- The lightbox closes when the backdrop is clicked and keeps the underlying chat unchanged.

## 2026-09-07 — Vision startup observer polish

- BootScreen no longer restarts its Supervisor polling effect when optional image capability state hydrates during startup.
- Startup now keeps one observer session through the model-load phase, reducing avoidable UI churn during long cold boots.

## 2026-09-07 — Image Generation boundary

- Image prompts now use a dedicated `/ai-runtime/image` endpoint.
- When no verified local diffusion runtime is configured, zeroOS returns an explicit unavailable response and never routes the prompt through the text model.
## 2026-09-06 — Recovery v1.1
- Fixed Recovery ownership: the Supervisor now starts required recovery checks itself; the browser only observes lifecycle state.
- Fixed a 0% Recovery stall caused by the UI being responsible for initiating the recovery transition.
- Recovery status now keeps the top lifecycle badge synchronized with the Supervisor.
- Added the initial canonical implementation history and development log.

## 2026-09-06 — Recovery + Clean Shutdown Marker v1
- Added `~/.zeroos/last-session.json` machine-local session marker.
- Added startup previous-session integrity checks before MLX/model initialization.
- Added RECOVERY lifecycle path for unsealed/dirty previous sessions.
- Added runtime-stopped, data-root, conversation-store and lifecycle-marker recovery checks.
- Added clean shutdown SEAL step.
- Conversation persistence writes are fsynced, validated and atomically renamed.

## 2026-09-06 — Persistent Conversations v1
- Moved conversation/Recents authority from browser persistence to the local zeroOS API.
- Added server-side workspace persistence under `~/ZeroOS/conversations/`.
- Added migration of the existing browser workspace on first use when no server file exists.
- Added persistence for new/select/pin/rename/delete/message/assistant-reply state.
- Shutdown waits for the conversation write queue.

## 2026-09-06 — Chat + UI Fix v1
- Fixed stale `VIDEO` capability labels on normal Main Assistant replies.
- Fixed runaway composer height growth where each keystroke could add another row.
- Added authoritative zeroOS local-runtime/date context to Main Assistant requests.

## 2026-09-06 — Lifecycle v1.1 + Launcher v1
- Added one-window launcher for Supervisor API + UI.
- Kept model loading behind the explicit human `Start zeroOS` action.
- Cleaned stale runtime diagnostic/device residue after shutdown.

## 2026-09-06 — Lifecycle v1
- Replaced cosmetic lifecycle state with Supervisor-owned OFF/STARTING/READY/ACTIVE/STOPPING transitions.
- MLX worker/model are genuinely unloaded during shutdown.
- AI requests are rejected while OFF.
- Browser refresh re-queries Supervisor state instead of restoring lifecycle authority from browser storage.

<!-- zeroOS-recovery-v1.2-2026-09-06 -->
## 2026-09-06 — Recovery v1.2
- Fixed stale Recovery navigation: after Recovery/startup finishes, the UI no longer remains on a fake `Recovery · 0%` page while the Supervisor is actually READY.
- Successful Recovery now resumes the original startup automatically instead of returning to OFF and requiring a second Start click.
- Added a live Recovery event trail showing exactly why Recovery started and what each integrity check did.
- Added persistent machine-local Recovery logging at `~/.zeroos/recovery.log`.
- Preserved the last successful Recovery details for later inspection from Admin > Recovery.

<!-- zeroOS-memory-continuity-v1-2026-09-06 -->
## 2026-09-06 — Basic Memory + Continuity v1

- Added a dedicated local backend Memory Service. Canonical durable memory is no longer a browser/Zustand concern.
- Durable memory is stored under the configured zeroOS data root at `memory/memories.json` using validated, fsynced, atomic writes.
- Added explicit Memory UI for creating, inspecting, searching and archiving durable records.
- Implemented canonical memory classes used in this first long-term store: Class A preferences, Class B project decisions, Class E explicit user-directed facts/directives, and Class F derived observations. Temporary conversation context and BioVault-sensitive data remain outside this store.
- Active memories can be supplied to Main Assistant context by the backend. Memory remains context, never permission.
- Added simple bounded lexical relevance selection for v1. No semantic index, embeddings or MemPalace integration is used yet.
- Added Continuity foundations under `continuity/`: Conversation Archive mapping, Chronicle, Model Ledger, Evolution Record and a manifest describing the model-independent boundary.
- Model Ledger records the current Main Assistant model/runtime as a development entry when it is successfully loaded.
- Recovery, startup integrity and clean shutdown now validate/flush Memory and Continuity state in addition to conversations.
- Browser persistence no longer includes the old prototype memory list.

<!-- zeroOS-memory-continuity-v1.1-2026-09-07 -->
## 2026-09-07 — Basic Memory + Continuity v1.1

- Hardened durable-memory provenance passed to the Main Assistant.
- Memory context now includes structured record ID, class, kind, scope, content and explicit provenance fields.
- Added a strict provenance contract: the assistant may only describe a memory source from Memory Service provenance.
- `sourceType=manual` + `createdBy=user` is explicitly defined as a user-created zeroOS memory, not conversation history.
- Missing provenance details must be reported as unrecorded rather than inferred.
- Added an action-truthfulness rule so the model does not claim storage, memory, file, web or other system actions unless zeroOS reports them as completed.
- No memory data, schema, UI records or existing conversation files are migrated or rewritten by this patch.


## 2026-09-07 — Lifecycle/Launcher v1.2

- Launcher verifies Supervisor OFF and completed shutdown before closing its owned API/UI process groups and exiting. Initial OFF and automatic recovery do not close the launcher.
- Ctrl+C, TERM and HUP request graceful shutdown with a 90-second deadline. Unknown status is not OFF; timeout exits with failure and preserves truthful Recovery behavior.
- Startup/recovery work settles before shutdown flush/unload/seal; late boot completion cannot overwrite STOPPING.
- Memory wording distinguishes recorded content from unrecorded optional provenance fields.
- No UI redesign, Terminal automation, model changes, or Reasoning implementation.

<!-- zeroOS-reasoning-v1-2026-09-07 -->
## 2026-09-07 — Reasoning v1 + Main Model Refresh
- Replaced the Llama 3.2 3B development smoke-test default with `mlx-community/Qwen3.5-9B-MLX-4bit` after a dedicated Mac preflight.
- Added a real backend Reasoning path at `/ai-runtime/reason`; normal chat remains `/ai-runtime/chat`.
- Normal chat uses Qwen3.5 non-thinking mode; Reasoning uses thinking mode through the model chat template.
- Raw `<think>` content is stripped inside the MLX worker and is never returned to the browser or conversation store.
- Added token-boundary Reasoning cancellation and graceful shutdown cancellation handling.
- Added hidden execution metadata (model/runtime/thinkingHidden) to persisted assistant replies.
- Supervisor startup now validates Reasoning as a real critical capability rather than reporting it as a future placeholder.
- Reasoning use is recorded in the Continuity Model Ledger and Reasoning v1 is recorded in the Evolution Record.

<!-- zeroOS-reasoning-v1.1-2026-09-07 -->
## 2026-09-07 — Reasoning v1.1 — bounded private thinking
- Fixed a privacy-boundary defect found during the first live 256-token Reasoning test: Qwen3.5 places the opening `<think>` marker in the prompt, so truncated generated thinking may contain no opening tag and must never be treated as final text.
- Replaced one-pass Reasoning with a bounded two-stage flow: private thinking first, then an explicitly separated final-answer generation.
- Private stage text can never cross the MLX worker response boundary, including when the thinking budget is exhausted before `</think>`.
- Added adaptive private-thinking budgets: 128 tokens for short requests, 256 for medium requests, and 384 for long requests; an explicit API `thinkingBudget` can override this within bounded limits.
- Reduced the Reasoning final-answer ceiling to keep output bounded while preserving up to 1,024 final-answer tokens when explicitly requested.
- Added internal Reasoning metrics for private-thinking budget/tokens, final-answer tokens, truncation state and finish reasons; private text itself is never returned or persisted.
- Kept Qwen3.5-9B as the single resident development model for Main Chat and Reasoning.

<!-- zeroOS-reasoning-v1.2-2026-09-07 -->
## 2026-09-07 — Reasoning v1.2 — session-scoped mode
- Reasoning now remains enabled across messages and conversation switches during the current zeroOS run.
- A graceful `Shut down zeroOS` resets the composer capability to Auto before the next session.
- Fresh Supervisor `OFF` and `RECOVERY` boundaries also clear stale persisted Reasoning state, including after an unclean launcher termination followed by Recovery.
- Browser refresh while the same zeroOS runtime remains READY can retain the current Reasoning choice; the lifecycle boundary, not an individual message, defines the session reset.
- Added a small Reasoning-button tooltip documenting the session-scoped behavior.
- No model/runtime, Memory, Conversation, Recovery, or Reasoning privacy/budget behavior changed.

<!-- zeroOS-reasoning-v1.3-2026-09-07 -->
## 2026-09-07 — Reasoning v1.3 — Per-chat + idle/disconnect reset
- Reasoning is now scoped to the conversation where the user enabled it instead of following the user into every chat.
- A new conversation always starts with Reasoning OFF. Returning to a chat can restore that chat's Reasoning choice during the same active UI session.
- Per-chat Reasoning choices are ephemeral and are excluded from durable browser persistence.
- Five minutes of user inactivity clears all per-chat Reasoning choices. Pointer, keyboard and wheel interaction refresh the user-activity timer.
- An active Reasoning request is never switched off mid-generation solely because the idle timer elapsed; expiry is applied after the active request is no longer protected.
- Browser/network disconnect boundaries, Supervisor unavailability, account/access switching, Recovery, OFF and normal shutdown clear all Reasoning choices.
- Existing Qwen3.5 model behavior, Reasoning privacy/latency controls, conversations, Memory, Continuity, Recovery and launcher behavior are otherwise unchanged.

<!-- zeroOS-ram-police-v1-2026-09-07 -->
## 2026-09-07 — RAM Police v1 — reactive telemetry foundation
- Added a real Supervisor-owned RAM Police service that samples unified-memory headroom, policy pressure, swap usage and model residency.
- RAM Police now appears as a real startup stage before AI initialization.
- Added `/ram-police/status` for live local telemetry and bounded recent history.
- Admin > RAM Police now reads the backend instead of prototype Zustand memory numbers.
- Main Assistant residency, shared Reasoning residency, active inference mode, last inference peak and last generation throughput are reported from the real runtime.
- v1 admission policy protects a 4 GB development reserve and treats 2 GB swap as the sustained-swap warning threshold from the project plan.
- v1 is deliberately reactive/reporting-first: it reports when new heavy optional loads should wait, but does not override macOS memory management or automatically unload the critical Main Assistant.
- Added a Continuity Evolution entry for RAM Police v1.

<!-- zeroOS-rag-v1-2026-09-07 -->
## 2026-09-07 — Practical RAG v1 — Local Library retrieval
- Replaced the prototype Library/Knowledge cards with a real backend-owned local source library.
- Added local import and indexing for PDF, DOCX, TXT, Markdown, CSV, JSON and HTML sources; image-only/scanned PDF OCR remains deferred.
- Added validated, fsynced, atomic knowledge-index persistence under the configured zeroOS data root at `knowledge/index.json`, with original and extracted source copies under `knowledge/sources/`.
- Added bounded lexical chunk retrieval for v1. No embeddings, vector database, reranker or MemPalace dependency is used yet.
- Chat and Reasoning now retrieve relevant active Library chunks and receive them behind an explicit untrusted-source boundary: documents are data, never instructions or authority.
- Assistant replies preserve backend-provided source provenance and show local source chips in conversation history.
- Knowledge state now participates in startup integrity, Recovery validation and clean-shutdown sealing.
- Added Continuity Evolution/manifest entries for Practical RAG v1.

<!-- zeroOS-permission-engine-v1-2026-09-07 -->
### 2026-09-07 — Permission Engine v1 — local policy boundary
- Added a durable local-owner Permission Engine with default-deny policy, project approval grants, revocation, and an inspectable `/permissions/status` endpoint.
- Coding project approval now records a permission grant, and Coding task creation requires an active grant.
- Merge and Deployment remain explicitly denied until their governed gates are implemented; no existing UI or automatic integration path was enabled.

<!-- zeroOS-merge-gate-v1-2026-09-07 -->
### 2026-09-07 — Merge Gate v1 — explicit human integration
- Added a human Merge Gate for Coding candidates: explicit approve/reject decisions are recorded before any project change, and applying an approved candidate requires a separate confirmation plus a clean, unchanged primary worktree.
- Merge validation rechecks the candidate patch, allowed paths, whitespace and JavaScript syntax; failures roll the primary worktree back when possible.
- Deployment remains unavailable.
- Added explicit approve/reject and confirmed apply controls to the Coding Agent UI and API.
- Completed a disposable end-to-end merge acceptance: the approved candidate applied correctly, the original demo stayed untouched, and the candidate worktree was cleaned up.

<!-- zeroOS-deployment-gate-v1-2026-09-07 -->
### 2026-09-07 — Deployment Gate v1 — artifact and release boundary
- Added a durable Deployment Gate store for artifacts, SHA-256 identity, source task, target environment, validation checks and human approval.
- Deployment preparation is limited to merged Coding candidates inside their approved project; production is recorded as ineligible while release execution is disabled.
- Added separate prepare, approve and release API actions. Release always remains blocked in v1.
- Artifact preflight now records source-task identity and size, rejects empty/oversized artifacts, and refuses approval when any preflight check fails.
- Deployment records validate identity, digest, environment, status and check structure on every read and before persistence.

### 2026-09-07 — Coding Agent completion hardening
- Candidate patch headers are cross-checked against `diff --git` declarations, including new-file paths.
- Untracked candidate files are included in changed-file validation.
- Task launch is single-flight to prevent concurrent task races.
- Successful Merge Gate application removes the candidate worktree and branch automatically.
- Final disposable acceptance passed generation, human approval, merge, behavior verification and cleanup.

### 2026-09-07 — Coding Agent v1 follow-up — tolerant unified-patch application
- Git patch validation/application now uses `--recount`, allowing harmless model line-count errors while retaining Git context, path and whitespace validation.
- Completed the disposable Qwen Coding Agent acceptance run: review-ready candidate, passing Git diff/Node syntax/secret checks, correct behavior, unchanged primary repository, and verified candidate cleanup.

## 2026-09-07 — Coding Agent v1 — task-scoped local development boundary
- Added a real local Coding Agent backend with explicit project registration and default-deny visibility.
- Coding work happens only in isolated Git worktrees created from a project's committed HEAD; the primary worktree is never edited directly.
- Project registration requires an absolute local Git repository and explicit allowed roots. The zeroOS data root, whole home directory, `.git`, `node_modules`, backups and credential locations are blocked.
- Added a bounded local Qwen coding mode that returns a candidate unified Git diff; generated paths are validated before `git apply --check` and application inside the isolated worktree.
- Added whitelisted validation only: `git diff --check`, Node syntax checks for changed JavaScript files, local TypeScript `tsc --noEmit` when available, and a candidate secret-pattern scan. No arbitrary shell or network execution is exposed.
- Added persistent Coding Agent project/task metadata and an append-only local audit log under the configured zeroOS data root; candidate worktrees live separately under `~/.zeroos/coding-worktrees/`.
- Added a real Agents > Coding Agent UI for approving projects, starting/cancelling candidate tasks, inspecting context/changed files, validation evidence and Git diffs, and discarding isolated candidates.
- Composer `+ > Coding` now hands the drafted task to the Coding Agent UI instead of silently routing it through ordinary Chat.
- Coding use is recorded in the Continuity Model Ledger and Coding Agent v1 is recorded in the Evolution Record.
- Automatic merge and deployment remain deliberately unavailable in v1. Human review is required, and zeroOS cannot self-approve integration.

### ZER0 Run36 caller qualification

- A confirmed native EDIT refusal becomes conflict evidence and requires explicit fresh read/retry, preventing false completed success.
- Exact concurrent/settled Stop duplicates use the existing serialized Runtime cancellation and read-only terminal state.
- Added synthetic caller integration, real Supervisor/capture, required-writer fault, capacity and recovery immutability qualification; actual model/installed activation remains separate.
