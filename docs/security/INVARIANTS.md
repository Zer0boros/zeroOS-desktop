# zeroOS Security Invariants v0.1

This document records engineering decisions over time. References to internal reviews and architecture decisions describe their historical context. Those documents are absent from this source snapshot. See the [current privacy guide](../SECURITY-PRIVACY.md) for user-facing controls.

## 6 November — failed-start cleanup result (source candidate)

Reserved launcher status 20 reports only an actual native-controller pre-handoff startup failure after positive existing lifecycle/process cleanup and completed required raw-log settlement. Cancellation, partial spawn, post-handoff failure and missing/false/non-boolean cleanup proof cannot issue it. Startup remains failed and nonzero. Only normal exit of the retained release-pinned Process is interpreted; signal termination has no result authority. Current service observation is separate from the stopped attempt. Maintenance remains restricted to its prior code-0/no-owner guard. No recovery, root, timing or phone authority changes. See the gate.

## 6 November 2026 — transient access and capture correction (source candidate)

The shared content observer checks its captured access generation before publishing a refusal, including after asynchronous refusal-body decoding. An obsolete response cannot replace newer verified state. Current Identity refusals still pause content, and body/stream delivery retains its existing generation fences; this changes no server authorization.

A temporary ordinary-operation capture pauses background admission without retiring the lifecycle epoch. Only the current, unreleased capture object may assert capture authority or reopen admission, and only in its captured epoch without finalization failure. Actual lifecycle close still aborts capture and retires old timer callbacks. Ordinary/root leases remain held until physical work settles.

Backup start refuses while a catalog inspection remains physically in flight. That transient refusal does not replace the previous operation receipt, initiate capture, release the inspection early or imply successful verification. The UI prevents pending-catalog submission, and the server guard independently protects admission. Once physical inspection settles, an explicit retry can proceed. Existing capture deadlines, Restore checks, persistence and selected-root authority are unchanged. See the bounded gate; source evidence is not installed acceptance.

**Status:** Documentation baseline for the v6.4 build  
**Date:** 9 September 2026  
**Source checkpoint:** `827fc12`
**Scope:** This document records the current trust boundaries, including the local UI↔API session credential added in v0.1. It does not add user login, remote access, or a general authentication service.

These invariants are the conditions a later implementation or review must preserve. A UI label, model response, browser cache, or imported file cannot weaken them.

## Authority and ownership

1. **The Supervisor is the authority for system facts and actions.** The browser is a display and command surface. Lifecycle state, conversations, projects, Memory, Knowledge, assets, permissions, diagnostics, model residency, data-root information, BioVault durable records, and backup receipts are owned by Supervisor services and their local files. Library/Knowledge imports remain source material and are never verified facts merely because they were indexed or retrieved.
2. **A browser value is never a durable fact by itself.** When a browser cache and a Supervisor response disagree, the Supervisor response wins. Empty drafts and view state may disappear on refresh without implying data loss.
3. **Every durable field has one owner.** A field is presented as durable only when there is a service, a persistence format, a hydration path, validation, and an acceptance check. Remaining browser-only fields are prototypes or preferences and must be labeled accordingly.
4. **Evidence is separate from interpretation.** Stored records and calculated values come from their owning service; model output and retrieved/imported Knowledge cannot promote themselves into authoritative Memory or system facts. The explicit Memory create action assigns `sourceType=manual` and `createdBy=user` server-side, and updates preserve that provenance. Unsupported records remain unavailable.

## Control-plane boundaries

5. **The local API is a control plane, not a public HTTP service.** The Supervisor binds to `127.0.0.1:8787` in the current build. It is not exposed through Tailscale or another network path.
6. **The local browser boundary is enforced before route handling.** Requests must use the expected loopback Host; browser Origins must be exactly zeroOS http://127.0.0.1:8080 or content-only ZER0 http://127.0.0.1:8090 (Owner Run24 amendment); ZER0-origin Admin operations refuse even with Identity disabled; cross-site Fetch Metadata is rejected; body-bearing JSON mutations require JSON content type; and every request other than the explicit unauthenticated `GET /health` and `GET /session` bootstrap reads must carry the current runtime session credential. Streamed Apple Health uploads and explicitly bodyless lifecycle/model actions remain content-type exceptions, not authentication exceptions.
7. **The launcher issues a runtime session credential.** `ZEROOS_LAUNCHER_SESSION` is generated from a cryptographically secure random source for the current launcher/API pair. The trusted UI bootstraps it into an HttpOnly, SameSite cookie; launcher-owned control requests use the equivalent private header. The value is neither persisted nor logged and is not user authentication.
8. **Session authentication is local and short-lived.** The credential rotates when the launcher/API runtime restarts. Loopback access is necessary but is not sufficient for owner-content HTTP reads: conversations, Recall, Memory, Knowledge, BioVault, assets, Projects, Coding/Permissions, backups, logs/diagnostics, storage/data-root, lifecycle, and runtime state require the session. Only `GET /health` and `GET /session` are unauthenticated bootstrap reads; authorized CLI reads use the existing runtime header. No login, account identity, refresh token, or remote session exists, and this HTTP boundary does not sandbox other same-user filesystem access.

## Sensitive data and inputs

9. **Sensitive records stay behind their owning service.** BioVault durable records and files are Supervisor-owned. A browser, model, agent, or local API caller has no authority to expose or change them outside the service boundary; the runtime credential protects the launched UI/API pair but does not claim complete per-user authorization.

## Models, tools, and human authority

10. **Model output is untrusted data.** A model, prompt, imported document, web/research result, generated asset, or model file cannot grant permissions, change policy, assert a system state, or approve a release.
11. **Reasoning is unrestricted text generation; authority is restricted.** The Permission Engine and Supervisor remain outside the LLM. Risk classification comes from deterministic policy and validated inputs, not from model confidence or wording. The model-provider boundary is an invocation adapter only: it exposes no tools, filesystem, network, permission, or system-mutation methods and does not add content moderation, refusal, or output-sanitization policy.
12. **Tool access is deny-by-default.** A tool call must be within an existing service boundary and an allowed operation. Missing services are unavailable; a prototype control is not permission to invent a backend.
    **Coding C4 approved reads:** model-driven LIST, READ, SEARCH, DRAFT_STATUS and DRAFT_DIFF require the current bound project and task grant at the broker's execution and return boundaries. Existing readers still enforce their own path, custody and cancellation checks. Batched reads authorize each operation. The Permissions menu observes the grant; it does not authorize a read. Source gate and checks (internal record).
    **Coding C4 draft and check tiers:** CREATE, WRITE and EDIT pass only to the existing isolated draft executor. RUN passes only to the existing sealed runner. These distinct tool tiers check the same exact current grant and preserve the before-effect and custody checks in their owners. Shell and preview receive no new authority.
13. **Coding Agent work is bounded and human-gated.** Projects are explicit Git repositories with approved relative roots. The agent cannot use the whole home directory or filesystem root, cannot cross blocked locations enforced by `server/codingAgent.ts` such as `.ssh`, `.gnupg`, `.env`, `Library`, `.git`, `node_modules`, or `.zeroos-backups`, and cannot register the zeroOS data root. Review, Merge Gate approval, and Deployment release remain separate human decisions.
    **69202 source candidate, 28 November.** Explicit prospective session-save consent permits the verified completion writer to save only in newly allocated managed session folders within the selected scope. The native ZER0 setting can disable it, including during a running task. Old consents, picked repositories, restored work and manual or replayed submissions never gain new authority. See the session-save gate (internal record).

    **Run53 managed automatic save: retired (Nov 17, 2026, zer0a-gates 54b71a5 and d33ee3d).** The server no longer saves any draft without the Review/Apply path, and stored per-area consents stay inert. The only shortcut is the client-side "Approve for me" switch (one global switch, off by default), which uses the same Review approve and Apply gates. The retired contract is kept with the engineering records.
14. **Destructive security actions are human-only and unimplemented where the service is absent.** Lock, isolation, key revocation, erase, YubiKey integration, and Kill Switch levels 3–4 are not simulated by the current UI.

## Data, recovery, and auditability

15. **User data stays in the configured data root.** Durable records normally live under `~/ZeroOS`; source checkout, dependencies, model weights, and MLX runtime cache are separate. Default backup excludes runtime and model trees and restores to a temporary directory.
16. **No live restore is implicit.** A restore operation must state its destination and validation result. The normal workflow does not overwrite the live data root. The only path back to the live location is the explicit, offline, Owner-invoked restore promotion. It qualifies with the matched reader, retains the previous root unchanged beside it, never writes permissions, and never runs an old reader on a forward root. Same-layout promotion never writes config. The 25-Oct explicitly approved cross-layout amendment permits only the selected qualified checkpoint’s layout version at the existing config path under stopped locks and exact native approval: upgrade fence first, downgrade config last, retained prior root, and fresh explicit recovery after interruption. No arbitrary path/config change, content merge, automatic rollback or Identity repair is authorized.
17. **Lifecycle transitions are explicit and recoverable.** Start, stop, drain, release, clean-shutdown sealing, and Recovery are Supervisor-owned. A launcher interruption should request graceful shutdown where possible and must never kill unrelated Terminal sessions or processes.
18. **Security-relevant decisions are reviewable.** Permission, lifecycle/model-control, Coding Agent, deployment, backup, and Recovery outcomes are recorded by their owning service when that audit path exists. Missing audit detail is a gap to fix, not a reason to invent a success state.

## Change rule

### Autonomous Build file loop — source Run 1

Only authenticated Owner-session `POST /coding/tasks/build` creates Build mode;
the existing `coding.task.create` grant and fresh Runtime reservation still own
admission. Model actions are closed untrusted JSON, never permissions or a
generation authority token. Coding resolves paths only inside its owned isolated
worktree and approved text scope, refusing traversal, substituted symlinks and
linked/special files. The existing serialized canonical writer journals unknown
before effect and confirmed/refused before feedback; interrupted effects are not
replayed. Build steps use existing task retention and statuses, separate from
final all-PASS evidence. Review/Approve/Apply remain human-gated. No RUN, new
Runtime role/grant/store version, direct-folder activation or UI is introduced.
See the Run 1 gate.

Build `RUN` (Run 2) executes only the pinned Node image on a private snapshot
under the existing deny-by-default Seatbelt profile: no network including
loopback, no shell, writes only to private scratch/output, never the worktree,
project primary, other jobs or canonical data. The model supplies a closed argv
only. Durable custody precedes every process escalation; unknown execution never
becomes PASS, blocks further RUN globally and is released only on positive
identity-bound observation. Missing or mismatched trusted tools disable RUN; no
unsandboxed fallback exists. Task creation retains every unresolved RUN custody
record within the existing 80-task history ceiling, evicting only oldest eligible
ordinary/resolved tasks; if no eligible slot exists, creation is refused before
publication without losing history. See the Run 2 gate. The workspace CHECK profile also fingerprints the watchdog's portable creation dependency through its source-image catalogue.

Any future change that affects authority, path access, API exposure, model/tool permissions, durable storage, or destructive actions must update this document and its threat-model assessment before implementation is treated as complete. This v0.1 document records the current local session baseline, including the owner-content HTTP read boundary; it does not claim user authentication, remote access, multi-user isolation, YubiKey, or Kill Switch services are implemented.

### Source-only Doctor history projection (Infrastructure Run 7)

The Owner's explicit `--history --profile installed` command may read only existing operational metadata under the authoritative same-user HOME and the contract-selected release. It emits closed metadata projections to stdout; it never reads canonical data, raw role logs or credentials, and never emits free-text messages, private paths or identifiers. Descriptor-relative no-follow access, same-UID regular-file checks and bounded reads prevent substituted paths and unbounded log ingestion. The existing filesystem same-user trust boundary remains: these snapshots do not authenticate their producer or establish current lifecycle, Recovery integrity or health. No service, HTTP authority, writer, store or permission change is added. The source ownership, access bounds, privacy exclusions, concurrency limits and synthetic proof are documented in `doctor-history.md`.

### Autonomous Build controls — source Run 3

Explicit authenticated Owner controls may create an exclusive child project at
an approved destination, register/grant only `app/`, dispose interrupted tasks,
Continue verified retained content in a fresh task, and request identity-bound
RUN retirement. Runtime exposes read-only session/incarnation/grant evidence;
Coding never edits historical Runtime records. Missing proof refuses disposition
or continuation. Task terminalization never implies RUN settlement or success.
Unresolved custody remains durable and globally blocking within Run 2.1 retention.

Only backend-provenanced ZER0-created projects save a local version after exact
human-approved Apply. The fixed Git identity, raw blobs/private index, disabled
hooks and expected-parent ref update preserve the existing Merge Gate. Imported
projects retain Apply without automatic commit. Partial effects consume approval
and remain failed, with phase/commit evidence; no blind retry or rollback exists.

Nested Build writes create only bounded parents below existing approved roots.
Interrupted effects remain unknown. Old saved limit shapes retain their exact
limits; new sessions use reviewed bounded ceilings and deterministic active-context
omission markers without changing Owner input or durable steps. RUN remains 90s.
Cleanup requires resolved custody and a verified, exact private task-bound bundle;
refusal/failure is observable and cannot upgrade the historical result. Only
settled execution is eligible as final RUN evidence, never a released passed
receipt. See the Run 3 gate.

### Build observation and presentation — source Run 4

The existing ZER0 shell may read authenticated bounded Build catalog/task/diff
projections. Canonical revision-bound pages detect edits to existing steps/RUNs
and terminal metadata, not only appended step numbers; polling has no writer,
repair or execution effect. UI state, estimates and model text grant no authority.
Existing Coding controls and confirmations own all mutations. Pending and
uncertain Continue is never automatically resent; existing successor evidence
is shown and prevents another Continue from that predecessor in the UI.

Closed Build action v2 adds optional public plain text up to 200 characters.
Separate step.modelNote and progress.finalSummary remain model-authored, count
within existing response/history bounds and never overwrite trusted outcomes,
summaries, permissions or evidence. v1 and prior saved records remain readable.
Only confirmed FINAL text may be latched for Coding's existing terminal writer;
UNKNOWN publication/cancellation cannot gain a successful candidate receipt.

Owner-triggered preview uses the task's bound, authorized candidate and fixed
app/index.html, bounded no-follow file/identity verification and a fixed external
file-URL opener. No arbitrary client/model path/URL enters this route. Generated
HTML is outside the privileged ZER0 origin/native bridge. Dispatch is inspection,
not rendering, test, overall-health or browser-network-isolation proof. No preview
server, model streaming or new browser tool is introduced. See the Run 4 gate.


### Build source repair/qualification — Run 5

Only proven pre-effect Coding control refusals gain definite HTTP classification;
errors after attempted writes or preview dispatch remain uncertain. A fresh,
positively identified active task can still receive the existing exact Stop request
when unrelated presentation uncertainty exists. No presentation field grants access.
Serialized UTF-8 page budgets/omission labels and stable catalog navigation change
only derived views. Canonical RUN custody, receipts and unresolved blocks remain.
Public note/FINAL lengths use Unicode code points with unchanged byte limits and
closed version/ownership rules; historical records are not migrated.

Explicit merged-created-project preview reads fixed current app/index.html under
current identity/grant, created provenance and saved ancestry. It never attests that
later current bytes equal the reviewed candidate. Existing candidate preview and
no-follow/fixed external opener remain. No automatic preview, native bridge exposure,
new execution owner or network-isolation claim is added. See the
Run 5 gate.

### Conversation association — source Run18

Conversations4 server-issued Coding references cannot be forged, removed,
reordered, rebound or altered by general saves, including browser recovery.
All new Coding origin/lineage data belongs to closed BuildProgress2. A reference
is evidence of a requested association, never a grant or durable dispatch token.
Fresh one-use in-process publication reservation is consumed on admission or
refusal and cannot survive restart. Only current typed Owner text proposes Build;
attachments/recall/Memory/source/assistant content never classify into execution.
Attached-file edits stay Chat/ask. Explicit project/folder consent and current PE
scope remain mandatory. Chat delegates to its existing owner; Runtime historical
and Run35 recovery-bound objects remain immutable. No output attachments, new
permission family, caller activation, Preview or automatic retry is introduced.

### Approved project source Chat — Run22

Current typed source questions may reuse the existing Coding project grant and
approval scope for bounded read-only primary files at a pinned repository/HEAD.
Association is not permission. Existing Coding serialization and hardened Build
LIST/READ own path, no-follow/inode/nlink/byte checks; selected whole images also
reuse secret screening and must equal the pinned raw Git blobs. Revocation,
substitution, drift or busy authority refuses without fallback discovery.
Source/list metadata enters only a transient server-built untrusted Chat envelope,
never classification, writable attachments, a grant, Memory or test-success fact.
No new store, background index, model tool loop, recovery owner or source writer.
Chat keeps canonical final publication, exact Stop and no automatic replay.

### Generated HTML Preview disabled — Run24

Owner-approved Run24 supersedes the historical external Build Preview behavior above: all existing Preview APIs and legacy Coding/opener entry points refuse before filesystem or dispatch work. No generated HTML may be launched through /usr/bin/open, LaunchServices or another viewer by Preview. Interactive embedded Preview is deferred; no replacement renderer or execution authority is added. Observation/UI availability cannot override the refusal. Verified escaped source/Changes, failed-draft inspection, Tests and human-gated Review/Apply retain their existing owners and checks.

The 21 November C3 decision authorizes the separate offline preview source candidate. The verified draft image can enter only its dedicated, qualified renderer after an explicit Owner action. It has no trusted webview bridge or model tool. The existing opener and routes still refuse. Product activation requires proof of the native sandbox, private transport, and process retirement in the C3 gate (internal record).

### Bounded first-Build conversation references — Run30

Prior conversation text may enter a first Build only as delimited, untrusted,
bounded reference; it never classifies, grants or approves. Conversations selects
and revalidates the canonical source rows; Coding's existing immutable prompt and
submission digest bind the admitted composite. Current typed text and its hash
remain exact. Continue reuses that prompt; revisions keep their existing input.
Reference framing and a visible omission notice cannot substitute for supplied
bytes. Existing approved-root context selection also sees the composite.

### Conversation experience foundation — Run32 / P2

Conversations v5 alone owns immutable experience and the closed dormant future
reference/organization fields. Authenticated scoped create and generic new-chat
save (zeroos only) are the P2 admission paths. Exact duplicate create returns its
recorded identity without dispatch; changed inputs conflict. General saves and
browser recovery cannot forge, erase or change server-issued fields or linked
message identity/order/content. Historical untagged rows remain Legacy; forward
stores fail closed. Selecting a view is not permission, execution or cancellation.
zeroos and untagged Legacy route canonical Chat only. Since the 2026-10-16 Owner
amendment only a recorded zer0 conversation may admit a new Coding Build or bind a
Coding project over HTTP, with its existing explicit consent and grants; an
already-admitted Legacy turn only reconciles its recorded task. Markdown remains inert, clipboard is explicit and lifecycle
status derives from authenticated reads, separate from model readiness. No new
PE, Coding, Runtime, recovery or Preview authority is added. The threat/compatibility
assessment and synthetic rollback boundary are recorded with the P2 engineering records.

The ZER0 file panel source action is local to the ZER0 surface. Exact result, project and scoped-parent authority plus the current caller admission are checked before the system editor receives verified plain text on standard input. The temporary text document carries no original project path or URL. The Owner retired the C3 renderer and left the legacy Preview entry points disabled. The separate website action may send the exact, freshly reverified output folder to the default HTTPS handler as a read-only temporary copy. The allowlist and bounds cover only verified candidate images and hash-checked base objects within the output folder. The launch inherits no API environment and exposes no project path. The copy adds a Content Security Policy to each HTML file for local resources. Each copied SVG is a fixed XML wrapper with the verified SVG bytes in a data URL used only through an image element. This keeps scripts, event handlers and exterior resource references inside the browser’s secure image mode, including when someone opens the copied SVG directly. Ordinary self-contained SVG images remain renderable. Top-level navigation stays under the browser's control.

The ZER0 working-folder controls take the selected directory directly from the local macOS picker. The renderer supplies the active Coding chat revision and never supplies a path for either picker. Selected Git roots and metadata stay within the exact folder before full inspection. The server verifies the grant and captures project and scoped-parent retirement signals before the conversation writer attaches the project. A different folder uses a separate chat, preserving old work references. A legacy revoked or unverifiable grant stays closed. The managed default may create only its existing isolated child workspaces. The approval preference still operates the existing Apply gate. See the working-folder gate (internal record).

The ZER0 content origin cannot issue a grant through legacy managed-area allow, scoped-access allow, enrollment, or direct registration. Existing read and revoke actions still have their original authority checks. The default allocation checks project approval explicitly. Picker preflight refuses Git configuration includes, custom filters, text converters and alternate object stores before project discovery. See the 69189 benchmark gate (internal record).

### Managed standalone Coding — Run34 / P3a

PE's closed v4 envelope adds explicit area allocation consent while retaining a
validated legacy variant; it does not activate another Coding branch or reinterpret
history. Ordinary child ProjectGrants remain app/-scoped. Revocation atomically
revokes the area and its child grants in PE; files remain intact. Coding holds its
existing control/root admission, validates deterministic registered provenance and
current consent, measures retained primary/worktree usage and refuses unsafe or
unmeasurable capacity before effects. Partial effects are retained, never rolled
back or silently adopted. No new recovery authority is introduced.

Only the existing live Chat owner can authorize continuation of a proposal.
External consent checks exact root/turn/request eligibility at entry and queued
effect boundaries. Cancelled/refused/expired work cannot be resurrected from a
saved turn. A completed Coding handoff is a distinct exact task identity; UI Stop
acknowledgements never infer cancellation or dispatch both owners. Classification
contains only current typed text and server-derived folder/head booleans; untrusted
attachments/history/source do not enter it. Lost responses use reads, not replay.
The Run33 two-wall stop and Run34 explicit bounded re-approval remain documented
in the experience contract and ZER0-UAT-01. Managed backup/adoption is P3b, not an
implicit guarantee of this source qualification.

### Project member controls — Run38/39 / P4b

Independent member archive uses Conversations v5's closed member/v1 cause. It
retains membership and never restores an inactive parent or silently detaches.
Project restoration leaves these individually archived chats archived. General
saves/recovery preserve lifecycle and server-issued fields; old closed readers
refuse a present forward cause before mutation. Organization-only removal uses
explicit per-member CAS and fresh empty-Project eligibility. Current Chat and
Coding eligibility is checked at publication, including entered admissions and
Continue descendants; harmless active-chat organization retains frozen context.
No task, grant, source file or recovery-bound history is rewritten by these controls.

Directory Reveal accepts a known source link and an explicit authenticated UI
gesture, never an arbitrary path or generated file. Existing Project serialization
and PE invalidation remain valid through fixed opener dispatch, with synchronous
final directory identity checks. Source detachment is not global grant revocation.
Preview remains disabled; actual Finder behavior is separate native qualification.
The bounded compatibility/reassessment record is kept with the engineering records.

### Run44 exact-folder consent and named capture exclusions

Re-allowing a managed area never revives a revoked child grant. Existing registered
never-granted provisioning is distinct from revoked authority. A fresh exact-folder
confirmation binds active chat allocation, canonical repository/scope and observed
Conversations/area/PE revisions through existing writers. It grants only that folder;
no saved request, task or candidate approval resumes. Stale/changed confirmation
refuses, and uncertain responses reconcile by GET.

Managed-capture v2 names only verified initial absence and unregistered root names
as exclusions. Unregistered contents are never followed. Required present sources
retain strict identity/access/hash checks and capture-time disappearance fails.
The manifest partitions canonical managed inventory exactly, including all-excluded
captures; excluded paths are descriptive, never restore or adoption authority.
Historical task/grant/Runtime recovery bytes remain immutable. V1 remains readable;
unknown/forward artifact forms fail closed. See the Run44 gate for compatibility.

### Run45 initial active-area absence

Owner-approved initial active-area absence is descriptive `missing-active-area`
coverage, never permission revocation or recovery authority. The unchanged PE record
must be active; every registered child is partitioned as unavailable with the same
reason, and restore validation checks IDs/path/provenance without opening originals.
Existing initial-absence and publication identity rechecks still apply. Present
unsafe/unreadable/drifted sources and mid-capture loss remain failures. Excluded bytes
cannot seed, execute or Adopt; existing grants/history remain unchanged. Closed v2
readers lacking the new reason reject it; v1 and earlier v2 meanings stay intact.

### Run53 managed automatic-save exception: retired (Nov 17, 2026)

The Owner's ruling (Nov 16 to 17, relayed by the Coordinator): there is no per-area automatic save and there is one apply path.
Removed in zer0a-gates 54b71a5 and d33ee3d (see `SERVER-AUTOSAVE-REMOVAL.md`): the `/coding/managed-autosave` route, `managedSaveIntent`,
and the managed auto-save authority in `server/permissions.ts`. Policy `merge` is always `"human-approved-only"`.
A task admitted with an old v1 intent is refused by the fence and waits for Review.

Stored `autoSaveConsents` and `excludeFromAutoSave` records still load, but they are never used for saving.

"Approve for me" is a single global client switch, off by default, and Review is the default. When it is on, the client
approves and applies a finished draft through the normal `reviewTask` approve and `mergeTask` gates, attempts each draft
digest at most once, and never resends. It grants no new access, approves no unsafe command, and creates no human `review` record
beyond the one those gates write. Manual Review/Apply remains the baseline. Scoped standing saves (v5, user-chosen Git projects) were removed too in d33ee3d: stored
scoped consents are ignored, `/coding/scoped-save` GET returns empty and POST returns 410.

### Route B Slice 2 — scoped access source candidate

Explicit authenticated Owner approval may issue PE6 recursive-parent or exact-project
access. Enrollment selects a compatible clean named-branch repository beneath that
scope; Git common-directory and all identities must remain inside the approved
location. An explicit typed repository-tree scope supports root files; legacy roots
never acquire this meaning. Current PE tenure, project binding, frozen Runtime v2
maximum and candidate binding v2 must all agree. Revocation is prompt and permanent
for that tenure, with no legacy fallback or implicit child resurrection.

Manual Review/Apply remains required. D1 permits a future explicit standing-save
choice including local version commits, but this slice neither issues that consent
nor commits existing-project changes. Existing PE5/option 1b behavior is preserved.
No new RUN, shell/network, recovery, caller, Security/Research or Full access authority.
External sources remain excluded from managed backup. See the Tier3 gate.

### Route B Slice 3 — prospective scoped saving source candidate

The separately closed PE6 scopedSave extension binds explicit local-version
consent to a selected location tenure and data-root identity. It covers fresh
Build5 tasks in explicitly enrolled compatible clean Git projects on their
current named branch. Access alone and historical tasks/approvals never imply
saving authority. Disable keeps access; scope revocation ends saving. New consent
is required after reallow. PE5 managed option 1b retains its prior meaning.

Build5 freezes scope and nullable intent under a distinct submission digest;
v2 attempts retain existing phases/effects/custody. Manual scoped approval binds
explicit local-version consent to the exact submission and candidate. Candidate
bytes, current grant/consent, repository/branch/HEAD/index and root are checked
through the existing Apply and fixed Git version owner. No push, hooks, branch
switch, merge, rebase, model Git commands, RUN or network expansion.

Unresolved applications and attempts retain custody independently of conversation
lineage: no discard, seed, same-project replay or history eviction. Save fences
reach primary effects, ref/index publication and canonical receipt rename. A
possible commit without a durable verified receipt remains failed/UNKNOWN, never
Saved. Startup/polling cannot resume it; existing explicit interruption disposition
retains uncertain effects. Observations require version3 for Build5; old parsers
refuse forward consent/task state before writes. External files remain outside
managed backups. See the gate.

### Route B Slice4 — managed area selection (source candidate)

Explicit v2 area control may opt PE6 into multiple separately approved managed
areas and a defaultAreaId. Selection never grants a location or saving consent.
Existing projects/tasks/consents resolve their recorded area ID; default changes
only future unassociated allocations. Missing or revoked default has no fallback.
Legacy PE meanings and external scoped-save authority are unchanged. Capture3
records all active area identities/default and complete managed partitions;
restored records remain historical and do not reactivate root-bound authority.
See bounded gate.

### Restart-stable explicit reapproval and captured drafts — focused A/B correction

Explicit managed-child reapproval retains a fresh canonical area observation in
its same-operation dev/inode fence after validating restart-stable area identity.
PE revision and revocation checks still govern publication; reapproval cannot
revive saving consent or rewrite historical area approvals. Captured-draft
inspection/Adopt compares supported recorded identities through the shared pure
comparator, with source path provenance from the captured managed-area PE record.
Historical paths are descriptive and never opened for authority. Legacy identities
remain exact, mixed forms refuse, and capture integrity and positive Runtime
settlement remain required. Adoption still targets a fresh explicitly authorized
location; no historical Runtime origin or capture is rewritten. See the existing
restart gate.


### Current-upload Chat Research (Stage 3 source candidate, 2026-10-17)

Explicit one-shot Research is restricted to the two shared zeroOS Chat surfaces.
Coding conversations cannot admit this route. Conversations reserves the canonical
question and 1–4 current direct-text uploads; no old-turn, Library, filesystem path,
Coding grant or model-supplied object can create document authority. The Runtime
owner records a separate closed Research v2 role with exact raw-byte and captured-text
hashes. Its snapshot evidence is admitted from Conversations, not read by a tool.
Legacy Research v1 and its Reviewer continue through their own unchanged guards.

The selected local provider receives only the question and numbered captured text
with source aliases/names. Complete selections must fit existing upload, smaller
Research and token bounds. No truncation, compaction, dropped source or retry.
Model output cannot supply excerpts, identities, grants or trusted Memory. Closed
citations resolve exact captured text ranges; backend excerpts prove correspondence,
not semantic truth. Conversations v6 preserves the bounded historical projection;
old readers refuse it. Currentness/Stop checks run before token count, generation,
claim and canonical publication; the existing Supervisor, root leases, Runtime
settlement and protected-turn writer retain authority. Cached document-bearing
request replies additionally recheck root and original conversation/source access
on every projection, including duplicate POST, and withhold the reply when unavailable.
Inert restart does not recreate live authority or automatically resume a request.
See the bounded architecture gate.


### Identity P2b Run7 — disabled source recovery contract

Production Identity remains `directory:null`; no issuer, account initialization or activation is added. When explicitly composed on disposable enabled roots, `GET /runtime/availability` is a closed, content-scoped Supervisor observation for host Studio only. It exposes the schema1 lifecycle/runtime allowlist in the P2 gate, not detailed Admin diagnostics, model execution authority or Coding qualification. Coding shares the canonical main-model slot; display-label equality grants nothing. Required unknown facts refuse availability. Existing launcher/origin checks, Identity delivery fence and no-store remain; the three detailed lifecycle/model reads remain Admin. Admin expiry alone does not revoke Studio content.

Both shells revalidate server context before content and resume; presentation generations suppress stale response bodies and hydration commits. Browser state is never the admission boundary. Unknown Chat observation requires an explicit choice before ordinary safety Stop; active Chat uses the existing exact target, with no refusal fallback. Shutdown completion requires the Supervisor's marked OFF, not a failed Admin read. Launcher fallback retains positive service/session/process ownership.

Offline promotion records additive, store/epoch/operation-bound intent durably before root publication. Python never writes canonical Identity v2. Identity's writer holds restored content or refuses readiness; consumed intent is idempotent. Roots without identity remain legacy and uninitialized. Identity-bearing roots without valid evidence refuse; only explicit new initialization creates origin evidence. Existing promotion journal/locks, retained root, matched reader, Backup and stateIntegrity owners remain. This source contract requires independent review and separately authorized matched installed-reader/native/real-root qualification before activation.

### Identity P2b Run9 — passive observation and unresolved presentation

The existing `/identity/context` read observes expiry/revocation without refreshing any idle deadline. Its closed `scope=content` reduction never selects or reads Admin; a client scope can only reduce projection, never establish trusted ZER0 identity. Other admitted operations retain activity semantics. ZER0's ordinary availability polling still refreshes content idle time; native surface binding and activation lifetime policy remain unqualified. The shared launcher/Identity credential is not claimed to cryptographically bar a malicious ZER0 caller from all Admin endpoints.

Unresolved status, transport or launcher failure cannot establish disabled Identity or disclose cached content. Only an explicit guarded disabled response restores legacy content presentation; enabled content still requires its valid subcontext. Only the existing Identity refusal code invalidates Identity presentation generations; ordinary business/session refusals retain their own status/body. The server remains authoritative. Unreleased availability schema1 now expresses unknown optional vision/image residency as null, never resident; required lifecycle/admission/core facts still refuse. Availability never qualifies Coding. Frozen Shutdown and promoter/open/restore contracts above are unchanged; non-promoter/rollback restore M3 remains an activation policy decision.

### Identity P2 Run17 — Owner-approved host entry and browser proof (source-only)

The Run17 Owner amendment supersedes the proposed host 30-minute/8-hour limits and lock-triggered revocation. Host-local sessions use the active backend incarnation; browser close, lock, sleep and user switch are not revocation signals. Explicit sign-out/revocation, holds/epoch and restart still apply. Retained controller-lane EOF ends Admin and pending native material only, preserving otherwise eligible Studio content. Remote policy is unchanged. `studio`/legacy `local-owner` and existing content/Coding owners are unchanged.

Identity remains the only server session/admission/writer authority. The native controller supplies ephemeral K through one bounded pre-intent frame and an API-only inherited pipe. K-authenticated HTTP mint/confirmation is independent of safety-intent serialization; browser headers, cookies or surface labels cannot authenticate it. Entries/reservations are hash-only, bounded, one-use, generation/epoch-bound and expire together within 60 seconds. Registration requires possession of a browser signing key; it does not eliminate interception of the *unbound entry before its first claim*.

Owner explicitly permits only origin-scoped IndexedDB custody of a non-exportable browser signing key and public binding metadata. No bearer, password, content or native K is stored there. Enabled protected HTTP requests require both the Identity cookie and a session-bound signature covering method, exact URL, timestamp, nonce, content type, filename and body digest. Identity owns a bounded replay cache; clock rollback cannot resurrect expired proof. Body readers validate before effects/publication; direct assets use signed fetch and transient Blob presentation. Missing/invalid key requires trusted Open re-entry; it cannot trigger cookie-only recovery. The cookie travels to other localhost ports, but alone cannot read Owner content or authorize Admin. Origin/key custody does not protect against same-origin script compromise, malicious same-user native code, or copying browser-profile files by that user; it makes no hardware/at-rest encryption claim. Already delivered data cannot be recalled.

The native confirmation transport accepts only the currently supported exact Identity hold-review effect, bound to operation/session/revision/epoch/digest and <=120-second pending expiry. Device-owner LocalAuthentication uses reuse duration zero. Deny/cancel/late/loss refuse; no generic or model-defined effect is accepted. Other Owner Option-1 effects remain later gate work, not automatically protected by this transport. ZER0 content-only issuance is Package B, not a route-name trust claim. Production stays `directory:null`, with no store initialization or enabled issuer. Independent review, real native/LocalAuthentication/WebKit, compatible matched reader, M3/Backup/coherence and installed Owner qualification remain open.

### Identity P2 Run19 — caller correction without authority expansion

Trusted host-entry mode never treats an unavailable/refused Identity context as disabled. Only an explicit existing disabled metadata response selects legacy launcher Start; otherwise Start belongs to the existing signed browser route. Launcher monitoring may reuse the positively owned `/health` lifecycle summary, but cannot manufacture detailed startup stages, content request IDs or a completed-shutdown timestamp. Recovery/initial OFF is not a shutdown receipt. Explicit native/signal safety cleanup remains independent; no new bearer privilege, unprotected diagnostics or route exemption is added. Production remains disabled. Same-origin ZER0 Admin isolation and unused entry first-claim interception remain activation blockers, not properties solved by this caller change.


### Identity P2 Run24 — approved source contract, implementation qualification pending

Option A permits controller-owned remembered public-key bindings in a separate0600 file under the existing ~/.zeroos user-config directory; config.json/Identity canonical schema and all content/recovery owners remain unchanged. One requester-bound pairing requires exact comparison-code verification and fresh native device-owner approval for an unknown key; recognized store/epoch/ceiling bindings may be approved through live K without a new prompt. New claims never gain authority from a fragment, cookie, Origin, scope label or post-claim key proof alone. Conflict tombstones cancel unapproved contested pairing. Distinct8080/8090 origins, per-class cookies and server-fixed ceilings protect both browser and native ZER0; ephemeral WebKit storage or page paths alone are not security boundaries. Production remains disabled. Native/installed/Owner authentication and matched package qualification are separate, unclaimed.

### Identity P2 Run26 — bounded pairing availability and explicit recovery

Content reservations are capped independently of K-backed Admin entries/tombstones. Unrelated requests cannot cancel each other; conflicting claims of the same entry still fail closed. Unknown ZER0 keys can invoke a native comparison/LocalAuthentication prompt only within one deliberate controller Pair ZER0 intent, with a server-assigned nonce, <=60-second window and one local consumption before prompting. Recognized exact key/store/epoch/ceiling bindings can reenter without that unknown-key intent. Neither Origin nor launcher cookie creates consent; the existing Identity issuer and fixed content ceiling remain sole authority.

Forget attempts authenticated revocation before public-key metadata recovery. Unconfirmed revocation or failed durable cleanup keeps that launcher's HostEntryClient pairing latched and displays the distinct outcome. Full per-ceiling capacity is a visible refusal, not a global latch that an unrelated content request could induce. Explicit recovery may atomically replace the exact owned metadata directory entry even when corrupt, mis-moded, symlinked or hardlinked, without following/changing its target or alias; unsafe parents and non-file entries refuse. File/directory durability and strict ordinary reads remain. The latch is per-launcher HostEntryClient memory, not a new durable blacklist; an unconfirmed Forget is not completed revocation and makes no crash-survival claim. No canonical schema/content/PE/Backup owner changes; production directory:null. Native/installed/Owner qualification remains separate.


### Identity P2 Run29 — bounded correction and Owner-approved Forget limitation

Run29 supersedes only Run26's server-confirmation prerequisite for attempting local cleanup. Forget attempts authenticated revocation and safe local cleanup independently; complete requires confirmed revocation plus durable removal. Explicit disabled Identity permits truthful local-only completion, never a revocation claim. Atomic empty replacement may fall back to exact-entry no-follow unlinkat with parent fsync under the same validated parent. Failed/ambiguous cleanup or unconfirmed live revocation retains the current launcher's HostEntryClient latch and reports incomplete/retry. Owner Option A expressly accepts surviving remembered trust across restart when every permitted durable cleanup fails; no second store/tombstone or restart approval is added.

Identity's serialized issuer ends only prior host-local sessions with the same account/browser public key/authority ceiling. Replacement invalidates old admission and pending delivery; it cannot recall already-delivered data. Other keys/ceilings and private-personal issuance remain separate. Replay retention is at most512 nonce entries per session and128 live session buckets (65536 entries aggregate); expiration reclaims the requesting session's budget, whole-session termination removes its bucket. No content session spends Admin's budget; the existing proof clock/signature policy is unchanged. Fresh ZER0 issuance requires a protected ready read-back before automatic reload; refusal pauses automatic reentry with explicit retry. Unknown unsolicited content requests cannot produce storage/full recovery advice; pairing status expires after60 seconds, clears on successful approval and appears only in Details. Pair is hidden until the existing K lane positively identifies enabled Identity. Production remains disabled; native/installed qualification remains separate.


### Build 205 L261 — Remembered host admission

The Supervisor Identity writer owns remembered admission for the current store and epoch. It accepts known-key entry only after the existing origin, key possession and native checks and an exact persisted match. ZER0 must also match its prior session ID. The writer enrolls deliberate fresh approval before issuing a usable session. Each ceiling has four slots. Live access ends immediately on revocation. Removing the remembered binding and confirming the write precedes a successful ZER0 sign-out or Forget receipt. Closed or missing bindings cannot authorize fresh entry by fallback. A clean restart preserves valid remembered bindings for manual Reconnect. Existing dirty-run recovery removes ZER0 eligibility before a hold may be lifted. A promoted restore clears remembered eligibility when the epoch changes.

Forget covers both host ceilings. If either the Supervisor saves the removal or the controller durably removes the key, the old pairing cannot reconnect. A partial failure remains visible. The Run29 restart limitation applies if neither side can confirm its durable step. Controller approval and the retained launcher pause do not grant Supervisor access. The L261 gate (internal record) records the qualification boundary.

Batch 1f N-ID-N1R permits replacement of the oldest of four current-store, current-epoch controller ZER0 keys during the existing automatic pairing window. The Mac must freshly authenticate the exact request and describe the replacement. The receipt must confirm that the Supervisor accepted that exact fresh admission before the native writer rechecks and replaces the oldest key. Refusal or an uncertain result retains the local key. Other scopes and the Supervisor's durable eligibility remain separate. An unsuccessful sign-out or Forget denies the affected surviving remembered bindings for the rest of the run, including both host ceilings for Forget, even if the writer latch is clear. The durable ledger and existing recovery rules own behavior across restart.

### Identity P2 Run32 — bounded lifecycle/recovery correction, source only

The controller may observe only the exact eligible active Chat target or idle through its existing K-authenticated native lane. The launcher gains no Admin/content credential. Confirmed cancellation remains owned and checked by ChatRequests; a generic Stop receipt cannot establish targeted cancellation. Supervisor OFF plus its completion marker, delivered through positively owned health, permits existing launcher cleanup; unmarked OFF never supplies that receipt. Unknown observation retains explicit safety Stop.

Incomplete Forget guidance remains visible for the existing per-launcher HostEntryClient latch lifetime, separately from primary lifecycle guidance. Run34 corrects the retained copy after that launcher ends; the latch itself does not survive a new launcher. This changes no revocation/cleanup guarantee or accepted restart limitation. Explicit unavailable Identity can reach the existing safety recovery screen without a session or automatic Start; it never becomes disabled/content-ready or gains Admin. Unreadable-to-READY repair and coherent Backup/Restore authority remain OPEN, not bypassed. Production stays directory:null.


### Identity P2 Run34 — R33-1 retained Forget wording, source only

Run33 proved that a new launcher could approve surviving remembered trust while the controller's retained Run32 text still claimed a pause. Owner option (a) changes display scope only: retained Forget guidance records its originating launcher (or none). The live originating launcher's text stays unchanged. After it ends, guidance preserves the exact server/local outcome facts, states that its pause ended and a new Start does not retain it, discloses possible remembered browser/ZER0 approval, and requests Retry Forget. Earlier no-launcher cleanup is described historically once a launcher runs. Later Pair status may temporarily take precedence; expiry restores only the scoped guidance. Successful running-launcher Forget clears the retained copy. Primary lifecycle guidance stays separate.

No latch propagation, durable owner, approval, revocation or cleanup behavior changes. Owner Option A remains unchanged. R20-3 unavailable/write-latched-to-READY, consequential native confirmation, M3/Backup/Restore, F5/F6, P3/P4 and native/installed qualification remain OPEN. Production directory:null is unchanged; this detached source correction is not activation or installed Owner PASS.

### Identity P2 Run36 — one consequential hold-release confirmation, source only

Readable held Identity uses the existing Local Admin review/commit and HostEntry NativeConfirmation; no new issuer, session, permission owner or durable format. The Mac reason explicitly names release of the target Identity hold, revision/epoch/operation digest and non-effects. Only an active visible controller may begin this consequential prompt. App deactivation, hide/close/minimize, session switch or sleep invalidate an in-flight decision; immediate app-activity read-back also guards submission. This is prompt cancellation only, not lock-triggered session revocation. Pairing and ordinary Chat/model work retain their existing behavior.

The client consumes each consequential request before prompting, bounded to256 entries until their existing expiry; duplicate polling cannot prompt or submit twice. Production still uses fresh device-owner LocalAuthentication with reuse0; availability is not proof. The existing K-only response binds id/digest to operation/session/target/revision/epoch, consumes the pending decision, and Identity revalidates proof and authority at the serialized writer turn before durable hold removal. Stop remains independent. No browser claim can supply native K. Same-user malicious native software remains outside the accepted custody model; no hardware attestation claim is added.

Source/injected cross-language tests are separate from actual LA dialogs, notification/focus/lock behavior, browser and installed qualification, all NOT RUN here. Production remains directory:null. Unreadable/write-latched-to-READY recovery, M3/coherent Backup/Restore, other consequential actions, F5/F6, P3/P4 and activation gates remain OPEN.

### Identity P2 Run45 — capture fence and read-only qualification (source only)

The existing Backup service binds once, before use, to the same Identity runtime as HTTP admission. It retains ordinary/root ownership while draining/flushing canonical writers, then freezes Identity's single writer admission and drains its admitted queue without waiting for Identity request tickets. Missing/mismatched/unreadable/latched enabled authority refuses capture. Legacy absence remains inert; production directory:null is unchanged.

Identity capture is deadline-bound and holds through protected staging verification. Lifecycle epoch loss, host loss, revocation or close invalidate capture; revocation remains effective and terminal Identity cannot be reopened by release. Only read-only source copy/private stage work may settle after cancellation; no late result is packaged, overlapping Backup/Restore/verification is refused until settlement. Canonical flush/write ownership is never force-released. Existing packaging/shutdown failure semantics remain authoritative.

Temporary restore qualification invokes Identity's closed store2/evidence1 parsers through regular, nonlinked files in real directories; malformed/partial/unsupported/mismatched Identity fails. It never opens/initializes Identity, consumes intent, changes account lifecycle/holds, restores authority or promotes a root. This source foundation adds no public recovery endpoint, issuer, PE bypass or live restore policy. Full M3/native/installed activation prerequisites remain OPEN.

### Identity P2 Run47 — disabled Backup composition clarification

The Run45 Identity deadline and host-loss cancellation apply to enabled capture. Bound-disabled Identity instead requires read-only absence of an Identity checkpoint and retains ordinary-operation Stop cancellation, without starting an Identity fence or imposing its timeout. Unbound Identity-bearing roots still refuse. Enabled runtime admission, freeze/drain, timeout, late-copy fencing and read-only qualification remain unchanged. Enabled whole-copy deadline design (OPEN-R46-A) and pending-late-copy explanation (F3) remain unresolved; no activation is authorized.

### Identity P2 Run50 — common capture point with short Identity fences

Enabled Backup holds ordinary writers/root selection quiescent through private staging. Identity's existing short fence first drains/validates its writer, releases for ordinary/managed copy, then freezes only identity/ copy and protected restore evidence. One Identity-owned task guard spans these windows: new unfrozen mutate admission invalidates the Backup before queuing the write; frozen conflicts refuse. Accepted C/I bytes therefore coexisted at the final protected-copy boundary. Host loss, revocation, Stop, close and restore invalidate both phases; no stale stage can package. Fence acquisition/copy timeout aborts the task, while late IO/cleanup remains bounded to one unfinished capture and is never treated as undone. Disabled/unbound composition retains Run47 behavior; no authority/schema/admission/activation change. Full M3 and other recorded activation prerequisites remain OPEN.


### Identity P2 Run53 — protected checkpoint promotion (source candidate)

The verified selected reader must itself qualify supported canonical formats and protected Identity before any live-root rename. An additive offlinePromotion receipt is evidence of its actual owner-parser checks, not authority from another reader. Identity-present checkpoints without that contract refuse; the explicit Identity-absent Run56 adapter checks legacy versions before effect. Exact qualified canonical bytes survive machine-local carry; complete staged bytes bind publication and completion. The prior root is retained unchanged, never merged or deleted. Current PE authority collections are explicitly acknowledged without permission edits or binding repair.

Identity's existing writer preserves prior security-hold provenance and lifecycle, adds holds only when absent, advances epoch and invalidates sessions/reviews. Blocked stays blocked; unsupported rejected/retired Owner states refuse parsing. Interrupted promotion resolves only proven prior/completed states through the existing journal or refuses ambiguity. No new journal state, canonical schema, issuer, session, native ceremony or read-to-READY bypass. Old incomplete journals missing the new evidence cannot be optimistically completed. Controller trust, real storage/power-loss/native/installed qualification and full recovery remain OPEN; source tests do not activate Identity.

### Identity P2 Run69 qualification account binding (source candidate only)

Explicit Owner amendment permits current-account qualification. New package-bound policy2 pins actual non-root/equal UID, passwd account name and canonical home; HOME remains observation, never identity. Native checks precede UI; launcher/backend/offline worker validate the same binding. Selected config, lifecycle state, public remembered keys and working data are confined to `~/zeroos-qualification/.zeroos` and sibling `data`; no normal-config fallback after selection. Actual-home release locks remain the offline recovery owner. Ordinary packages have no qualification policy and stay Identity OFF with existing paths. Legacy policy1 semantics remain for old evidence only. Qualification WebKit uses a distinct persistent store identifier on supported macOS; this does NOT isolate the OS Keychain or qualify macOS13 persistence. OS-mediated authentication/fresh exact Apply, existing custody boundary, strict inventories, retained-root recovery and no silent reset remain unchanged. No Owner data reset, model provision/execution, production enable or installed-app modification is authorized by this source change.

### P2 D1/D2 required selection and stopped setup (24 October source candidate)

Required Identity is a package-bound mode selected before owner composition; missing/malformed required metadata/config cannot fall back to legacy-disabled. The actual Mac account, immutable config/root bindings and optional disposable current-account namespace apply across native/Python/Node. Ordinary process lifetime cannot change its root. Only the fixed controller-owned stopped worker may consume a fresh exact native authenticate→foreground Apply proof and invoke the existing Identity initializer or dataRoot transaction, with launcher/maintenance/promotion lock custody and checkpoint/reader validation. No online Admin session is invented for bootstrap. The existing offline recovery ceremony remains separate and setup does not clear trust.

Initialization preserves existing Studio content and refuses every existing/partial Identity directory; post-first-write uncertainty preserves evidence and cannot retry initialization. Root publication requires positive owned retirement where the controller has an owner, no listeners and common locks, clean Identity classification and fresh composition after worker exit. A failed retirement cannot be erased by retry. Existing same-root ordinary actions/session lifetimes and content ceilings remain unchanged. Existing Backup exclusions/protected evidence and the sole clean-close transition are recognized read-only; all other checkpoint content drift refuses. Frozen helper policy has no per-preview credential slot: preview helper access is refused before spawn, and its WebKit store is nonpersistent. Source tests, native qualification and installed Owner PASS remain separate; P2 OPEN.

### P2 preview-only credential boundary — 24 October new batch assignment1

The explicitly approved compile-time preview variant accepts only the separate signed preview peer, exact preview build and package marker, under the existing actual Mac account. Its service/account cannot address frozen qualification/production slots. Kernel peer verification precedes the shared connection factory; that factory rejects any unrecognized account before constructing a Keychain backend. First creation is add-only: namespace collision, unknown/unreadable/unbound state or a failed write cannot trigger replacement/reset. Existing verified same-preview bindings reopen; missing local helper identity with an existing key and changed helper identities refuse adoption. Preview Clear refuses. No general signing endpoint or runtime/environment-selected profile exists.

Native client validates its signed compiled profile before spawning the separately signed helper; the sealed Info.plist pins helper CDHash and existing kernel live-peer checks still bind the spawned process to the verified disk image. Distinct app identifiers isolate UserDefaults; preview WebKit is nonpersistent; controller Open uses an owned dedicated Chrome profile in the fixed preview namespace. Config/root and remembered controller keys use that namespace. Production/qualification signed helper bytes/pin and slots remain frozen and existing source branches retain their semantics. Synthetic tests/typechecks are not native Keychain/ACL/GUI qualification. Assignment2 independent review and assignment3 named-effects approval remain required before the real preview round.


### 25-Oct Prompt4 source-only remote Identity amendment

Owner dispatch approves native-only remote block/unblock and credential recovery, native-approved enrollment/read-back, one-use15-minute invitations, remote-only30-minute idle/12-hour absolute sessions. Local lifetimes and content are unchanged; remote blocking does not alter local lifecycle or release holds. Identity remains the only writer; version2 stays legacy, explicit disposable version3 stores carry closed remote metadata. There is no production initializer, listener or activation. Real cryptographic verification is only evidence for Identity's current one-use challenge; it grants no independent session or account authority. Native exact proof is consumed at the serialized frontier, remote delivery is closed during publication, and uncertain writes remain latched. Invitation ID/original expiry, account revision/epoch and current credential are rechecked through enrollment and login. See the Prompt4 plan for the two-finding reassessment, source tests and unqualified boundaries. Additional in-app test account remains deferred; no cross-user or native PASS is claimed.


### 26-Oct dispatch 1 — disposable Personal composition (source only)

The Owner-approved package-only preview extension connects the existing schema3
initializer, scoped provisioning, single Identity, HostEntry and Supervisor. A
closed source-bound release profile is required; no environment/browser toggle,
existing-store conversion, private Admin route or new credential issuer exists.
Normal/legacy/production remote admission remains closed. Host controls consume
existing native exact proofs; package/root/config checks also run inside the
Identity writer. Services-only Start is explicit and native-confirmed, stays OFF
for models, and the real Supervisor Stop retires its resource. The implementation
plan records the state matrix and proof boundary. This amendment authorizes source
integration only: native/device trust, credentials, listeners and installed changes
still require the separate named-effect qualification. Orphan custody refusal,
availability limits and P2 OPEN remain unchanged.

### 26-Oct Prompt 4 Owner amendment — disposable session controls

This explicitly dispatched exception supersedes native confirmation only for Start of the selected disposable Personal service, issuing a new invitation, and approving one exact pending credential. The trusted `loadPersonalPreview` composition supplies the selection assertion; request fields and environment cannot select this policy. Existing authenticated host-local Admin, current root/package/config, session, account, store revision/epoch, target and cancellation remain checked at the existing effect owner. Identity is still the sole writer. Native proof is neither fabricated nor globally disabled. Block/revoke/recovery and non-test profiles retain native policy; no remote Admin is added.

For newly verified registrations in that composition, the existing credential deadline is verification time +15 minutes. The cryptographic challenge remains one-use, <=120 seconds and capped by invitation expiry. Spent invitations cannot enroll again; explicit revocation still cancels pending approval. Expired spent invitations are retained while an unexpired pending review references them. No existing credential deadline is rewritten; older expired entries remain refused. Same schema/readers; no initializer, migration or reset. Old code may conservatively refuse approval after invitation expiry.

Device links wrap the original strong secret in a fixed-origin HTTPS fragment, stripped synchronously before asynchronous browser setup; no secret is persisted by the client or sent in query/referrer. Sharing uses the Owner-selected local share/clipboard action. Displayed comparison codes are not admission credentials; exact full digest/credential remains bound server-side. Approved means durable writer success; Signed in means a live authenticated session, not merely saved passkey. Source/synthetic review is not device or installed acceptance. See the approved Prompt4 plan.


### 27-Oct real-provider Prompt1 — source boundary, default closed
Personal plain-text execution may be selected only by trusted in-process composition of an already selected disposable preview. It derives canonical input and dispatch checks from the opaque existing request context; no body/env/model-loading or host-context authority is introduced. Genuine Supervisor admission and an already-ready configured main worker are mandatory. Personal has128 retained request identities independently of local4096; one active inference owner and duplicate fences remain.

The ordinary provider uses bounded count/generation work and request-local prompt cache, final text only, no structured Coding or hidden-context supplier. The originating ticket and leases remain through settlement. After abort, targeted cancellation may settle cooperatively; otherwise the existing worker retirement is used and positive exit is required before releasing Personal scheduler/request custody. HTTP timeout or cancel acknowledgement never proves settlement. Unconfirmed retirement refuses new work while custody stays held. These source tests do not authorize activation or claim real-model/native/platform/installed qualification.


### 27-Oct Prompt2 — signed consumer, cancellation race and canonical display
The Personal browser may append own text through the existing writer and dispatch only exact signed chat/cancel/poll operations. It never chooses a model/provider or supplies ownership/path authority. Replies are rendered from current canonical history, using textContent; saved role/ID fields are preserved. Stop remains usable during waiting. A cancel overtaking admission creates only a scoped deny marker in the existing bounded cancellation set, counted within Personal128 independently of local4096; no new grant, eviction or replay reset.

Known live-scope transient reply errors and canonical save revision conflicts preserve the browser projection and draft for explicit recovery. Actual authority refusal fails closed. Lost responses are never retried as writes/generation; canonical refresh/poll is explicit. Clear/pagehide aborts owned fetches and stale-view callbacks cannot render into a newer sign-in. The existing session/credential lifetimes, strict reader/storage formats, one inference owner and positive worker-settlement custody are unchanged. All evidence remains source/synthetic until separately qualified.

### 27-Oct Prompt5 — package-bound reply preview (source only)
Only the existing preview package may carry the optional literal `personalReplies: true`, bound through its marker digest, source inventory, assets and required root/config selection. The actual entry composition may then supply the already-reviewed own-text provider. Absence stays closed; production scope, malformed capability or binding drift refuses. Browser, phone, request and environment fields never select it.

That selected preview uses model-first ordering: read-only host status while OFF, then explicit existing host model Start/BootScreen/Supervisor. It does not create an OFF management marker before boot; no prior-session marker is adopted or cleared. Existing dirty-state Recovery and OFF root-operation leases are unchanged. The private resource can start only at genuine READY/ACTIVE, with current host Admin and exact selection rechecked at the effect frontier. Old services-only previews retain their OFF-only resource route. Invites/approvals in the new host panel wait for readiness and retain the previously approved session-scoped shortcut; consequential native gates remain. Stop still retires the one resource and real worker before seal/release. No phone model-start authority, persistent schema/credential conversion, new namespace, cancellation change or activation is introduced.

### 28-Oct Users02 — registered-principal foundation, source only

The Owner-authorized source amendment adds closed Identity4/descriptor2/inventory2 on copied synthetic layout2 roots. The protected host ID, paths, content and credentials remain; the retired personal IDs, paths, content and credentials are REMOVED in RB3 (fresh start, no migration; Rulings 19 and 21); ordinary IDs and independent partition UUIDs are issued only by the existing Identity writer. Current in-flight host Admin/root/revision authority coordinates explicit provisioning under the existing Personal writer fence. A durable incomplete marker closes reads during publication; partial bytes remain unavailable and preserved, with no automatic repair, retry or deletion. Registered rows alone issue no session. The management marker is `{version:1,state:'inactive'}` and names no account; ordinary passkey admission and management remain later03/04 work, with no new production route/enable switch.

Opaque Identity-proven scopes select one declared own-text/Projects partition, never a display name or caller path. All required stores, strict schema7 completion and selected-reader fingerprints remain mandatory. Capture drains every physical Personal writer and inventories every declared partition; actual older readers must refuse unsupported bytes. Node owns semantic parsing; Python inventory/correspondence and promotion bind its exact qualified reader. Real-root conversion, release/native/device/HTTP-cookie qualification and activation remain separately closed. See the pre-code gate and03 binding contract for the finite budgets, interruption matrix and test-only composition limits.

### 28-Oct Users03 — account-scoped Personal admission, source only

Existing schema4 ordinary envelopes participate in the same strict passkey verifier, one-use challenges and Identity writer. Canonical invitation/credential lookup chooses the account; request principal/display/path never does. Identified challenges bind account/store/epoch/auth generation/revisions/browser key from begin. Discoverable challenges bind global current authority until the returned credential resolves its canonical account before asynchronous verification; target revisions are then frozen and checked through issuance. Existing Owner envelope/credentials and fixed RP/origin are unchanged.

Host-native-confirmed source preparation/approval/block/revoke can explicitly target ordinary accounts; no new route, initializer, session issuer or Super policy is activated. Publication fences are account-local; global uncertainty/restore/auth-run holds remain global. Only an actual remote ticket+manifest yields its own opaque text/Projects scope. Shared request registry remains one inference slot with non-evicted identities keyed by owner/account revision/session/request. Private guard rejects unavailable suppliers before access. Personal context accepts validated registered IDs without role/grant authority; planned Owner Video stays Owner-only. Users06 independent review and deployment/native/HTTP-cookie gates remain open.
# 2 November 2026 — prepared phone association update

Owner-approved association replacement uses the existing issued host-local Admin ticket, Supervisor stopped-config barrier, fresh native effect and atomic selected-config publisher. App IDs stay in one fixed owned mode0600 regular singly-linked host input, never a browser draft/projection or arbitrary request path. The closed proposal binds store/config hash/Identity revision and exactly one validated webcredentials ID; bytes and file identity are rechecked after confirmation and at publication. Only associatedApps changes; current stored TLS/listenPort and all Identity records remain. Ordinary profile updates keep existing same-RP/drop-on-RP-change rules. A pending-only BootScreen action requests this existing owner without starting/stopping services; actual activation uses the separately qualified no-Personal temporary production controller, not a launcher/lifecycle bypass. No live activation or phone PASS is implied by source evidence.


### 2-Nov Next7 phase2 — transient content entry availability

ZER0's existing visible context poll may recover transient bootstrap/context/reservation5xx and remembered-resume transport failure through the existing signed content entry owner. Unavailable transport is not a credential decision or content authority. Identity's unavailable200 projection, no-session401, held content reduction and entry/resume403 retain their distinct semantics; no transient error clears a deliberate refusal latch. Frozen helper binding, trusted remembered-key approval, contentFlight single-flight, proof replay checks, session lifetimes and protected delivery generations remain unchanged. Fresh key prepare/bind/complete, Send/Apply and lifecycle operations gain no automatic retry. No new timer, store or native operation is introduced. Source qualification is separate from phase5 review and approved native activation.


### 2-Nov Next7 phase3 — selected private route and retained enrolled trust

A stored v2 privateConnection.routeBinding is transport configuration, never account/session authority. Only the existing host-local Admin/OFF/native/config publication owner may explicitly select, replace or remove it. The exact node/tailnet/own IPv4 must match CLI Self; no peer or arbitrary logged-in node is adopted. V1 remains readable but does not activate this candidate's private route. Explicit null removal yields v1 without Identity/content restore. Existing enrolled origin/RP, TLS, store and associated-app bindings remain. Network input stays v1 and cannot select a route; response confirmation requires retained route equality.

Launcher supplies its existing selected config, revalidated by file identity/hash and the closed parser. The phone route owns only exact TCP443 forwarding and its fixed owned DNS plist/job path. Created and deliberately reused resources are distinct: failed setup rolls back created resources only; normal shutdown retains t519u retirement of both. Foreign/unknown/replaced state is preserved; failed cleanup is unconfirmed. No new always-on owner or DNS schema. Enrolled internal TLS refuses missing/corrupt public CA or unsafe/missing key-file custody before spawn and pins the public root for readiness; no trust installation, fallback CA, key read, new pin store or authority change. Fresh unenrolled provisioning remains under its existing owner. Stubbed source evidence is distinct from real renewal, native confirmation and installed acceptance.


### 3-Nov registered-person hold native correction

The existing Identity hold-review request may name studio or one canonical registered-person ID. Display names never select authority. Identity alone verifies current host-local Admin, existence, hold and reviewed revision, binds operation/session/target/revision/epoch, and rechecks at its serialized durable writer. HostEntry validates the target vocabulary and retains native-lane authentication, expiry, controller generation and single-use response; Swift independently parses the closed message and names the exact target. Person hold review remains outside session-covered effects and always requires fresh local authentication. It cannot change lifecycle, permissions, credentials, content, another account's hold or ended sessions. No schema, migration, new issuer or native bypass is introduced; mixed older controllers fail closed for person requests. Source/synthetic evidence is separate from real native and installed Owner qualification.

### 3 November 2026 — approved baseline Personal chat lifecycle (source candidate)

The Owner-approved own detached-chat extension retains signed active-account/session admission and the opaque physical partition scope. Pin is baseline own metadata; lifecycle/deadlines/prior archive state are server-issued only. Full-array saves preserve hidden rows and exact lifecycle state; inactive/protected-generation rows cannot be edited. Only the existing Conversations atomic writer publishes changes. Maintenance expires due deleted rows under an issued active Personal capture, verified root/layout/partition and confirmed clock, with bounded work and publication checks; directory or Super management access is never content authority. Old Personal readers refuse new metadata; no migration or metadata stripping is permitted. See the approved Tier3 gate. Source/review and activation remain distinct.

Temporary restore failure cleanup is confined to the still-owned reservation and copied tree. A replaced root, nested directory or link does not confer deletion authority. The outer shell retains the copy owner’s refusal. See the temporary restore custody assessment.

### Registered Personal tools
On the explicitly selected private-tools profile, the signed context describes the operations available to the current person. The older stored feature bits do not by themselves authorize an operation. The Mac confirms an existing, previously inactive Library grant before its first use. Library admission binds a live Personal ticket, partition and role revision. Reads recheck before delivery and writers before publication. An off/on cycle cannot authorize an earlier queued request. Studio, remote clients and other people cannot select this partition by supplying a person ID or file path.

Personal Library documents are opaque, bounded records. Listing never initializes a store. Opening a Library grants no access to Studio assets, Chat context or model execution. The matched recovery reader must inventory the published records and verify their bytes against an isolated restore.

A Personal tool action binds the signed URL to the per-person roles revision observed when the action starts. The listener matches the live session and revision both at header admission and after signed-body verification. Storage owners recheck before publishing or returning records. Revoking a tool clears its current review marker. An enabled unreviewed legacy switch requires Mac review. Browser clients discard state when the signed context generation changes. Retained Memory notes and health measurements do not feed Studio or Chat. Personal generated PNGs and prompts stay in the requesting account’s partition.


### 4-Nov Personal Imagine on-demand amendment — source correction

The Owner explicitly permits every currently granted Imagine user to request the
configured image model on demand, without an Admin preload. Main AI must already
be READY and accepting work. The existing optional-load owner and RAM Police
admission execute inside the same physical runtime queue as private generation;
Personal may not start zeroOS, load main AI, choose a model or invoke direct
Admin Load/Unload controls. Gallery reads perform no model loading.

The original signed principal, captured grant revision, cancellation signal,
worker channel and runtime epoch are rechecked after asynchronous admission,
before optional-load dispatch, after loading, and before generation/delivery.
Revoke/regrant cannot revive an old request. Loading plus generation shares the
existing bounded Personal operation deadline; request/scheduler custody survives
cancellation until physical settlement or confirmed worker exit. Refused RAM
admission cannot dispatch a load. Generated RGB enters only the existing private
image writer under current authority; no Studio path or shared gallery is used.

Storage formats and image quotas are unchanged. Capacity refusal uses the fixed
scoped PERSONAL_IMAGINE_CAPACITY message, never raw host/model/policy details.
This source amendment replaces the resident-image-only implementation choice,
not the mandatory already-ready main-AI boundary. Its gate and Owner acceptance
checks are in architecture-gates/2026-11-04-personal-imagine-on-demand.md;
synthetic qualification, independent review and installed Owner acceptance stay
separate. Existing direct Admin and ordinary Studio model controls are unchanged.

### 4-Nov Personal Imagine conversations — source correction

Personal Imagine chats are a grant-projected view of the existing Conversations store. Schema 9 kind and image references are server-issued; ordinary Personal reads, current selection, mutation responses, Projects and all Recall snapshots exclude them even when the tool is currently enabled. Older full-array saves preserve the hidden rows exactly and cannot collide with their IDs. Tool routes require the captured signed grant revision and a live same-person partition through delivery/publication.

Image schema 2 binds one request/user UUID to its chat and exact canonical text prefix. The physical partition queue commits the image before the chat reference; interruption may retain a gallery orphan, never a false successful chat turn. Only a new explicit current-grant action can reconcile an unchanged pending turn without inference. Cancelled/revoked work cannot resume under regrant. Cross-partition references and forward fields under older schemas refuse. Backup readers qualify both stores together under inventory 9. Existing chat expiry leaves gallery images under their existing retention policy; no new store, quota, image deletion or reference-pixel editing is introduced. See the Tier 3 gate.


### 5-Nov inactive P3 device HTTP adapter — source candidate

The constructor-selected P3 profile reuses the existing Personal handler, Identity issuer/writer and content/grant owners. It accepts only the actual TLSSocket recognized by the native ingress authority, retaining current validity through body reads, ticket checks, cookie issuance and delivery. Parsed H1 fields, forwarded headers, caller origins and copied peer objects grant no authority. Its immutable service and public current-pin snapshot come from trusted composition; the legacy enrolled origin/RP and default browser lane remain unchanged. No production composition selects this profile yet.

Device begin proves the exact sorted canonical arguments; protected requests retain the existing exact raw-body request proof and cookie. P3 decoding rejects duplicate decoded JSON keys, malformed UTF-8/base64url, extras and bounded proof/route shape errors before effects. Status additionally binds the signed proof key to the current service/node and existing device credential. Pending device approval remains fresh Mac-only. Sessions, revision/epoch/generation, failure latch, capture, revocation and publication remain existing owners; this adapter changes no durable format.

The shared context projects current grants and a closed constructor-supplied server block. Ordinary and Imagine histories retain their existing separated projections and per-account image references; no inference or generation is implied by reading saved images. Existing identity/status error codes can end a session or request a fresh proof, never authorize device-key deletion. Richer draft invite/retry/destructive-key errors and self-delete are not emitted. See the approved `reports/engineering/2026-11-05-p3-contract-freeze/device-key-http-gate.md` for the exact inactive scope and qualification boundary.

### 5-Nov inactive pinned-tsnet adapter — source candidate

The additional adapter accepts only a trusted copied selection of service, dedicated tailnet and exact self identity. It cannot learn bootstrap authority from traffic or ordinary Tailscale state. Only a validated Running/self/tailnet snapshot enables its sole TCP 443 listener; every accepted peer additionally requires current full WhoIs authorization and the exact service phone tag. Entry-incarnation leases, full identity updates, terminal watch loss and self expiry invalidate the existing relay evidence. Policy/filter attestation is not claimed. InitialStatus's missing MachineAuthorized field and the SDK's local-observation limits remain explicit.

One adapter owns one runtime through actual Start/Listen settlement and Close; cancellation cannot permit an adopted replacement. Existing relay/native ingress/Identity/HTTP own their existing boundaries. No main, provider, persistent writer, production composition or live node is added. The real edge requires explicit hosted control URL, state provider and bounded enrollment-key class, refuses environment credential/control overrides and returns constant errors. Pinned Start may internally request interactive login; concrete setup must address this before live operation. Fake tests/offline compile are distinct from network/installed acceptance. See the approved gate and threat assessment.


### 12-Nov build 69169 phone admission amendment — source candidate, Security accepted (SECURITY-B2.md, 5 LOWs addressed in lane 2)

Amends the 5-Nov sentence "every accepted peer additionally requires current full WhoIs authorization". Real Tailscale control may omit a peer's `MachineAuthorized` (`tailcfg.Node`, `json:",omitempty"`), and after decoding an omitted field and an explicit `false` are the same Go value. A phone is now admitted when one WhoIs, answered while the netmap evidence revision did not change, matches the current netmap entry exactly (node ID, stable node ID, node key, tags, key expiry, expired flag), carries exactly `tag:zeroos-phone-<serverId>`, and is neither expired nor denied. Denial is detected as a transition: once `MachineAuthorized=true` has been seen for a node (bus update or WhoIs), a later `false` for that node, on the bus or in WhoIs, refuses it, revokes its leases and stays latched until a positive update. The latch lives only in the netmap entry: when control removes a node and later re-adds it, the re-added node is a fresh entry with no denial memory and is admitted again on an exact match (with a new lease; old leases never revive). Against real control the field is always omitted, so in practice network-layer denial is control removing the node from the netmap, and bringing it back needs an Admin or tailnet action. The independent authority is zeroOS credential revocation: every phone action needs an active device credential at the current revision bound to the node's stable ID, node key and tag (`sameDeviceBinding`, identity.ts), so a phone revoked in zeroOS cannot sign in even when its node is admitted at the relay, and enrolling again needs a valid invitation. In-flight lookups are capped at 8 overall and 2 per source address. If the WhoIs node is not yet in the evidence, or the evidence changed during the WhoIs, the lookup waits for the next netmap change (at most 750 ms, at most 4 WhoIs calls, inside the 1.5 s admission budget) and repeats the whole check with a fresh WhoIs; a stale WhoIs answer never admits. Self authorization, the one-tag rule, tailnet, key, expiry, TLS, pins and ACL are unchanged. Every refusal before hand-off reports one fixed reason code from a closed list to the parent over fd 4 (`ZP3DROP1 <reason>`), which keeps a rate-bounded, size-capped rotating log in the p3 control directory; no peer data crosses. Source tests are not runtime proof against real control.

### 6-Nov P3 setup prerequisite and state admission — source candidate

The local setup command accepts only bounded closed prepare/check-state input, owns no network runtime, and emits a constant result. Preparation requires an existing private reservation and creates fresh P-256 CA/leaf material exclusively through the owned directory descriptor. Existing or partial material is not reset, replaced, repaired or retried. Private bytes remain in their owned files and process memory, never in command output or the package metadata. This command is an inactive building block; it supplies no host HTTP authority, custody publication, account, invitation or production startup selection.

Check-only state validation reuses the existing service lock and bounded snapshot with the pinned SDK memory parser. Runtime admission uses one licensed snapshot-initialized store with the pinned SDK's existing state format and write methods. Neither admission constructor may initialize a missing state file or directory. Current file bytes/identity, captured parent and held-lock/current-path custody must agree at admission. The existing service/Runner remains the single writer/retirement owner. SDK-authorized later updates retain existing cache-before-write and atomic-write semantics, including their write-error limitations; no new durability, automatic recovery or permanent mutable-state inode pin is claimed.

For package-selected P3, only fixed artifact names/hashes covered by the actually selected Personal package's already anchored product inventory may reach the command/ingress owners. The unchanged explicit-input constructors and native fixtures still accept trusted supplied executable pins; the package loader is the anchoring boundary. Custody records, an unanchored self-hashed manifest, browser input or environment flags cannot choose executable authority. No-Personal and older metadata-absent packages retain their selection rules; invalid overall product inventory remains the existing package failure. Actual matched signing/installation, live SDK startup, initial node enrollment, host setup publication and physical-phone acceptance remain separate. The bounded gate and reassessment records exact scope; final qualification is recorded in its closeout, not inferred from these invariants.


### 6-Nov P3 host custody and persisted composition — source candidate

The host-only P3 setup route reuses an issued host-admin ticket, explicit trusted UI origin, fresh one-use native effect proof, existing serialized Identity writer and structured stopped Supervisor settlement. Its publisher owns only fixed sibling service custody and returns the unchanged canonical Identity store. Captured fd identity and intended bytes follow exclusive intent/stage creation through helper execution and publication; later pathname reads verify rather than adopt. Binding retirement is prospective, responses are captured, and post-publication settlement uses captured facts without reusing retired binding authority. Uncertain publication/seal does not authorize retry, reset, cleanup or a clean-state claim.

Saved selection uses the existing validated Identity checkpoint and one actual Identity open. StoreId/current custody are checked after legitimate holds; unavailable P3 resources retire without a second Identity or mutable authority setter. Typed optional P3 failures remain distinct from canonical root/config/package failures. Immutable TLS custody and anchored artifact facts have synchronous terminal validity and synchronous poll cleanup. Mutable SDK state is not permanently pinned. Existing browser authority and content owners remain separate. Actual native qualification uses a synthetic SDK; no live network, first enrollment, UI provisioning, backup coverage or installed acceptance is inferred. The continuation gate and closeout record the explicit staged-file reassessment and loader-artifact correction.


### 6-Nov explicit P3 service-node enrollment — source candidate

The supplied-key host enrollment operation reuses issued local-admin admission, fresh native confirmation, structured OFF settlement and the existing Identity/custody publisher. Expected stable tailnet identity is supplied explicitly; the child must observe the exact nonempty self-tailnet identity before success. No learned identity, effective-policy attestation or extra OAuth scope is substituted.

One pinned enrollment child owns the existing raw node guard through exclusive fresh reservation/state creation, Start, self observation, Close and saved-state validation. The key crosses only the bounded inherited private channel and is absent from public effects/results and durable reservation. Parent configured publication requires positive child exit and exact bytes plus bigint device/inode from the same opened reservation descriptor, retained through subsequent publication checks. Separate pathname observations cannot establish that correlation. Existing numeric custody readers and legacy authority stay unchanged.

Reservation presence consumes the attempt. Failure may retain local state and a remote node; ordinary configure or another enrollment cannot complete/retry it. No automatic cleanup, deletion, rollback or success inference follows. Existing three-artifact and absent-P3 packages retain their behavior. Independent source, synthetic native and deterministic offline artifact checks are separate from real Tailscale enrollment, ordinary setup UI, phone invitation issuance, signed installation and Owner acceptance; see the node-enrollment gate and closeout for exact evidence and the combined-validation status.

### 7-Dec 205 S8-b easy iPhone setup (Connect, Start again, Finish) — source candidate

Gate: `docs/architecture-gates/2026-12-07-205-easy-phone-setup.md` §5, §6, §13. This amends the 6-Nov P3 entries above only as written here.

- **Transient admin token.** Connect takes the person's one-day Tailscale API access token (`tskey-api-…`) and the network ID they copied, on the existing host-only, admin, trusted-origin P3 setup route inside the stopped host configuration owner. The token lives in Supervisor memory for that one request: it is never written to disk, a log, the native effect text, an error, a refusal or the returned view, and it is not retained after the request. Refusals carry a fixed code and line, plus bounded display names when Connect discovers earlier zeroOS objects. Every Tailscale request goes through the injected `ProviderExchange`; nothing reads, prefills or derives the network ID from the token's other endpoints.
- **Read-only checks first; conditional writes only.** All zeroOS-only checks (same-network ETag for `-` and the copied ID, rules managed on Tailscale's website, exactly one active owner/admin, absence of devices and keys from earlier setups, foreign object refusal and policy validation) run before the native confirmation. The only policy write is zeroOS's own fixed template, with `If-Match` of either `"ts-default"` or the ETag of a policy that is exactly zeroOS's template; a 412 preserves the remote policy and leaves the prepared Mac slot incomplete, with no committed profile or invite credentials. Minted keys and the invite client carry only zeroOS's fixed tags, scopes and descriptions; the existing node enrollment adapter and its tailnet/tag checks are unchanged.
- **One publication.** After confirmation, staged custody (credentials, record, then config last) is published through exactly one `retireConfiguration()`. A failure at any frontier leaves an `incomplete` state, never ready; there is no automatic retry, repair or success inference.
- **Person-confirmed Start again (L262).** R1. Setup writes to Tailscale only after the Mac has stopped. R2. Setup removes no remote device, key or client. Start again accepts no token and makes zero Tailscale calls. After OFF and the existing native approval, it moves this store’s positively identified unfinished slots to `.zeroos-p3-set-aside/<time>/` even if an old ID is unreadable. It leaves the profile and existing custody formats intact, and returns success only after local read-back. If interrupted, the next start examines only still-active slots. Connect refuses before confirmation while the chosen network has earlier devices or usable earlier credentials, and shows only verified display names and manual cleanup links. Known auth keys and OAuth clients with provider-confirmed invalidity, revocation or expiry do not block inspection. Unknown key state is not evidence of inactivity. A device without a safe display name still blocks setup, without revealing its provider ID. Whole-network removal is the person’s option only for a zeroOS-only network. Finish writes the missing profile only. Existing separately reviewed phone invitation revocation and phone node removal keep their own authority.
- **Setup-only loader.** With no stored profile, `loadP3Artifacts(binding, release, setupStoreId)` runs the same Personal marker, product inventory, pin and executable checks against the server-constant fixed profile of this store, and only for the setup operation. It does not change the process selection: Personal, its private listener, Caddy and remote sign-in still see no profile until the next start.

### 8-Dec 206 route 2 name service (S8-d, D5 option a) — source candidate

Gate: `docs/architecture-gates/2026-12-08-206-route2-name-service.md`. This amends the phone route entry above ("its fixed owned DNS plist/job path") only as written here.

- **Own child, no plist.** The phone route owns exact TCP 443 forwarding and one name service child (`scripts/zeroos_dns.py`) that the launcher starts with the release's own Python, as the launcher's user, after the route checks, and stops at Shut down or on any failed start. No LaunchAgent, login item or admin right is created or needed. The child exits when the launcher goes away.
- **Legacy job.** A hand-made `local.zeroos.private-dns` job is booted out only when loaded from its exact legacy path (never deleted); a job of any other path is left alone.
- **Exposure.** One UDP socket on `0.0.0.0:53`; no TCP. A reply is sent only when the destination is the route's Tailscale IPv4, the packet arrived on the `utun` interface that holds it, and the source is in `100.64.0.0/10`, within per-source and global rate limits; everything else is dropped silently. It answers one name (`zeroos.home.arpa`), never recurses or forwards, and sends only to the asking address.
- **Status.** The child's status file (`<release>/.zeroos-runtime/private-dns.json`, 0600) is derived and ephemeral, not canonical. The Supervisor only reads it, with closed checks, through a host-local Mac admin GET (`/identity/private-dns-status`); a stale or malformed file never reads as working.
- **Not proven:** the macOS firewall prompt when the child binds, binding port 53 as the user on a clean Mac, and any real Tailscale, Windows or browser lookup (all NOT RUN).
- 8 Dec review fixes: the responder runs only while the launcher that started it (`--parent`) is its parent, including during start-up; a status-write error never stops it; `private-dns-seen.json` (closed, derived, release runtime) only changes step 4's words after a restart and never grants or widens anything.

### Internal built-in model folders

New built-in model approvals on the verified system Data volume bind the volume UUID, complete configured source path, file ID, creation time and model artifact fingerprint. A changed legacy device number cannot establish consent to load weights or traverse that source. Only the local Admin model-approval command can bind a newly verified identity to an exact previously approved leaf. Refresh and verification alone do not change settings. See the threat assessment and recovery boundary (internal record).

### 217 isolated desktop candidate • Coding Go back

* The existing Coding writer stores a versioned, candidate-ordered list of path commitments in the task's private Undo sidecar. The main store contains no such fields. A commitment covers the relative name, original directory depth, root, existing ancestors and final entry identity or absence. The record never grants access or supplies paths for a write.
* Go back requires explicit confirmation and unchanged task, repository, grant, branch, HEAD, index and approved before-images. A missing or invalid commitment cannot authorize a filesystem change. A symlink or an identical replacement of an applied path or parent is refused. An extra entry in a directory made by Apply prevents its removal. Never remove an owner directory recursively.
* Independent working edits are outside the inverse. Keep their bytes and exclude them from the new saved version. Publish the inverse through the existing temporary Git index. Normal Apply still requires a complete clean base. A changed Git index remains grounds for refusal.
* Persist intent before any inverse write. Use the existing Apply helper for inverse writes and recheck pending paths on explicit resume. Never restart a failed Undo automatically. A restored copy on a different filesystem must not inherit authority from the old identities.
* Go back keeps every original folder even when the inverse removes its last file. The writer checks the recorded identities through helper admission and uses only the helper's own mkdir receipt for a newly restored directory.
* The 64 KiB record budget for pre-existing fields is unchanged. Only the bounded path commitment list has extra room, up to 10,000 entries and 60 bytes per entry plus 128 bytes for its envelope.

## ZER0 unsent Coding text after service interruption

* The ordinary access and section checks must succeed independently. A server-issued draft comparison tag is presentation metadata. Never accept it as an input to login, access control, selection authority or a write.
* A mounted pane may keep one unsent text value in memory. Expose it only after a new authorized Coding history read matches the original owner, account revision, session, workspace, access, pane, mode and active row. A mutation response cannot reopen a draft. A missing or different binding cannot unlock it.
* Preserve the closed screen and quit warning while pending. Explicit pairing end, a confirmed rejection, fresh enrollment, a held account or a changed identity cancels recovery. Cross-window invalidation carries no content. Never restore attachments, consent, action state or requests, and never automatically submit.

## Internal Coding chat model choice on a fresh workspace

A model choice never grants access to weights or replaces model approval. For an internal production root, use only the launcher's verified Data volume, path and folder identity alongside access and conversation. Never recover from an earlier device key. Recheck the current scope and observed revision before publishing a choice. External and development roots retain their existing boundaries.

An unavailable internal proof disables preference writes, resets and auto-pick. Any opaque saved choice makes substitution ambiguous, so refuse selection. Otherwise only the independently approved and revalidated Coding assignment can run. A staged draft choice must still bind before Send. Reads leave all stored selections intact. Device-only folder approvals can require choosing the folder again after a reboot.
