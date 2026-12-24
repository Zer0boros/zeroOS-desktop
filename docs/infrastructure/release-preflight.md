# Release preflight: pristine and post-use contexts

### Build-context preflight

Run the read-only observer from the source checkout. Give it the intended build
directory and, when available, the one-shot job plist and a disposable probe
folder containing `empty` and `tagged` files made by that exact job. The tagged
control has only the `org.zeroos.test.synthetic` extended attribute.

```sh
/usr/bin/python3 -I -B scripts/installer_build_preflight.py \
  --work-dir "$BUILD_DIRECTORY" --launchd-plist "$BUILD_JOB_PLIST" \
  --probe-dir "$BUILD_PROBE_DIRECTORY"
```

Power source and Low Power Mode are informational. Continue on battery, in Low
Power Mode or when the Mac cannot report its power profile. Keep the disk space
and release integrity checks in force.

The report covers the build context, free space, the one-shot definition,
checkout modes and remaining qualification. Exit 1 reports an observed failure.
Exit 2 reports incomplete observations. Record signing rehearsal, exact reader
budgets and job execution with the evidence from those separate steps.

### Before the signing sitting

Prepare the outer role policy alongside the dependency policy. Include its independently reviewed SHA-256 as `outerRolePolicySha256` in the seventeen-field approval. Place the version-3 `outer-role-policy.json`, its authenticated metadata fields in `outer-role-metadata.json`, and its digest-named evidence in the shared `role-inputs/` directory of the private attempt. The policy covers every path relative to the sealed outer app, including the presenter, carrier and package, with the original nested archive roles. Since 205 (X6, X22) every build role policy is written by `installer_release_inputs.role_policy`; it carries no identity pins and no scan limits, and the build refuses a policy that has either.

Place the approved `engine-lock.json` in the private attempt. Its SHA-256 is `locks.engineLock`. `installer_release_engine.reference_lock` recreates it from the checkout (engine version and issuer code closure only). Stage 5 refuses an engine lock that differs from the journaled digest or engine version before building, and refuses a built issuer whose code differs from the lock before signing. The stage-5 evidence records the digests of the transient issuer inputs and the authority digest, which includes the stage-2 signed native modules and so is not part of the lock.

Include the independently approved whole-image policy digest as `imageRolePolicySha256`. Put `image-role-policy.json` and `image-role-metadata.json` beside the outer policy. Both use the same digest-named evidence directory. The whole-image paths start at the mounted volume. The reserved volume root and the stapled outer ticket are Apple signing metadata. Classify the ticket as binary. The approved rows must match the independent logical image inventory. The scanner substitutes each measured container digest and normalizes only the packing-generated root, directory, regular-file and symlink timestamps during metadata comparison. Symlink targets and all other metadata stay bound to the approved values.

Since 205 (X32, gate `2026-12-06-205-apps-only-update.md`, "Pairing and signing") the approval also names the key helper mode as `helperRelease`. 205-A uses `{"mode":"first"}`: stage 2 builds the helper and its signed matched manifest records the pin as `productionSigning.keyHelper`. Every later release uses `{"mode":"frozen","priorMatchedManifestSha256":…,"keptHelperSha256":…}` and places the prior release's `paired-build-manifest.json` as `prior-paired-build-manifest.json` and its signed helper bytes (`ZER0.app/Contents/Helpers/zer0-key-helper`) as `kept-zer0-key-helper` in the private attempt. Stage 2 then compiles nothing: it refuses before signing if either file is missing or differs from its digest, if the kept helper is not the prior pin, if the plan's `minimumPeerBuild` differs from the prior release's, or if the placed helper measures to another pin. The command refuses mode `first` for a release profile `buildVersion` above `HELPER_FIRST_BUILD` (the 205-A build), so 205-B and 205-C must be `frozen`. No helper-source digest is supplied (review B6c-6, 7 Dec 2026): stage 2 reads the `native/zer0-key-helper` tree from the release checkout's Git objects itself and compares it file by file (SHA-256 of each regular file) with the checkout's working tree. For `frozen` the reference is 205-A's source commit, `productSourceCommit` of the digest-approved prior matched manifest, which must be in the release checkout's history; for `first` it is the release commit itself. A changed, missing, renamed or linked file, a linked helper folder, or a stray file that is not in the reference commit (for example a Finder `.DS_Store`) is refused before any helper work or signing; remove stray files before the sitting. The release ID must end with `-<buildVersion>` (for example `zeroos-release-69206`), so a 205-B profile stamped with 205-A's build fails at load (review B6c-5). Take both frozen files from the published 205-A artifact and compare the prior manifest's digest with the published 205-A by hand (no published-A record is a release input); if 205-A is re-signed, rebuild 205-B and 205-C from the new 205-A.


Stage 1 checks the policy before signing. Stage 7 uses the reviewed timestamps on its private packing copy and verifies the sealed ZIP readback against the policy, inspected metadata and actual stage 6 package. It records the policy digest in the stage evidence.

The existing Doctor entry point provides one read-only, versioned JSON receipt:

```sh
/usr/bin/python3 -B scripts/zeroos_doctor.py --profile installed --release-preflight
```

Use with installed zeroOS OFF. It neither launches nor resolves applications by bundle
ID, imports installed Python, reads canonical content/configuration, starts a model,
changes lifecycle state nor authorizes installation. Its source identity comes from
its own checkout. Full-path app bindings select the installed release; a descendant
source commit is reported as `ahead`, separately from installed integrity.

For production Mac updates, the package builder checks the exact signed predecessor
commit and tree against the proposed product commit and tree before building the
app pair. Git must show the predecessor is an ancestor of the target (the same
commit is also valid when the existing transition policy permits it). A release
coordinator can run `release_profile_mint.verify_update_source_history` as soon
as it has verified the prior package and selected the target source, before long
qualification. A flat source export or a shallow boundary hiding the connecting
history cannot supply this evidence. Use the complete engineering checkout.
Changes to updater behavior still need their relevant regression checks.

## Verify the public installer disk image

Build the release image in a Terminal window that you opened yourself from the Dock, Finder or Spotlight. Create the staging folder in that same window. Start each reviewed Python packaging step with `/usr/bin/python3` and the path to its checked-in entry point. Never run a release script by its own name. If a staged or mounted entry has extended attributes, the builder stops with “must have no extended attributes” and leaves the image unpublished. Record the builder identity, source revision, externally approved inventory digest and build log. Keep the synthetic rehearsal and signed release receipts distinct.

Keep the qualified dependency source used across runs in a dedicated engineering directory outside the macOS temporary directories. The temporary cleaner can remove old empty directories even when their parent tree still exists. Pinned directory entries and modes are part of the input. Preserve them in a read-only image, store its SHA-256 alongside the independently pinned qualification record, and compare the entire mounted inventory with that record before reuse. An incomplete temporary copy can be rebuilt in disposable storage from verified original members. Reread every row before using the reconstructed input. Content readback and the round-4 privacy scan have separate receipts.

1. For a rehearsal, invoke the existing builder's `build-unsigned-test-image` command with the approved inventory, its independent SHA-256, an output ending in `.unsigned-test.dmg` and the explicit `--unsigned-test-build` marker. For a stage containing the release dependencies, also supply `--qualified-inventory` with the external qualification record and `--qualified-inventory-sha256` with its independently approved digest. The record is the plain qualified file inventory (205 X22: it carries no privacy-scan receipt). The embedded record and every staged dependency must match. Retain the emitted rehearsal marker in the build log.
2. Before release imaging, the release controller supplies the authenticated signing descriptor. The builder checks the copied outer application and its stapled ticket. Owner signing takes place only at the separately authorized in-person step.

   In the Owner signing session, after signing the final Python.app and before submitting for notarization, run the bundle control from the source checkout with the exact staged app path and the Team ID in the authenticated signing descriptor:

   ```sh
   /usr/bin/python3 -I -B scripts/installer-owned-signature-controls.test.py --app "$SIGNED_PYTHON_APP" --app-team "$EXPECTED_TEAM_ID"
   ```

   Record the correct-team, wrong-team, ad-hoc and unsigned bundle results. Stop before notarization if the command fails or any result is missing.

3. On the final read-only mount, require all inventory paths, sizes, digests and modes to match and require zero extended attributes on every member and on the volume root. Keep the output digest, the readback receipt and the evidence of detach. A host-added attribute or a missing readback keeps qualification open.

### The release command (S9)

One command runs the eight signing stages in order and continues from where it stopped:

```sh
/usr/bin/python3 -I -B scripts/installer_release_command.py --inputs "$RELEASE_INPUTS_JSON"
```

The inputs file holds the source commit, signing descriptor, certificate fingerprint, lock digests and approved image inventory digest. It holds no password and no name. The command never asks for names (205 X14/X15) and runs no content or privacy scan inside the build (205 X22, Owner L226); the release maker reviews the export separately. Its private folder is `~/zeroOS-release/<source commit>` with `SIGNING-RECEIPT.json`. Before each stage it re-measures the previous stage's output against the receipt. Stage 2 runs the bundle control above. Stage 8 measures the unsigned image before signing or upload, records the pending submission before `notarytool submit`, binds the returned ID, staples a copy and keeps the submitted file intact. A submission without a recorded ID holds every release folder until the Owner reconciles it. Only after it checks the stapled image's signature, Apple's ticket and mounted payload again does it link the image, its `.sha256` file and the receipt into the local downloads folder; it never replaces a different file. Stages 2 to 7 still stop at producers that are not built yet; the command names each one.

The stage 4 producer exists but the command does not call it yet: `seal_production` in `native/zeroos/build-paired.py` takes a built matched pair and seals both apps with the Developer ID certificate SHA-1 given at the sitting, after inserting the unchanged stage 2 key helper and writing the installed controller binding and cutover with the approved minimum issuer engine, so each app is sealed once. It then checks both apps with the installed package reader, including the secure Apple timestamp, and records the result in the matched manifest. The pair must be built with `build_matched(..., signing_team=TEAM)`: ZER0 then compiles the team in as a generated constant and requires the Apple-anchored key helper of that team; stage 4 refuses a ZER0 built for no team or another team. Without a team, builds keep today's local helper requirement.

## Verification contexts and existing owners

`desktop_release.verify_release(..., context='pristine')` is the default, unchanged
strict before-use package check. Installer package/staging verification retains it.
Any addition fails. Never rebuild its manifest from an observed used runtime.

Explicit `context='post-use'` composes Doctor's metadata-only `preflight_runtime`
with the existing installer's `immutable_runtime` shipped-entry verifier, then applies
the same release/profile, Python/Node, product-source and frontend/helper bindings.
The manifest digest is validated. Doctor release-preflight additionally authenticates
the manifest SHA through the signed installed controller resource and checks both
apps' release/frontend/build identity, signature and controller helper bindings.
Shipped bytes, type, mode and link target remain mandatory, including executable
helpers under `.zeroos-runtime`. Added links, hardlinks, executable files, special
files and unexpected paths fail. Existing contained shipped symlinks retain exact
inventory validation. Operational contents are never read or hashed by post-use
verification; recognized artifact counts are reported separately.

The closed path/type vocabulary comes from existing writers:

- `scripts/launcher.py`: launcher/API/UI pid files, launcher lock, startup timing,
  API/UI startup logs and opt-in `startup-captures/attempt-<8 tempfile chars>/`
  launcher/API/UI JSONL. No general `.log` suffix exception.
- `scripts/raw_log_retention.py`: `raw-launch-attempts`, its exact latest pointer
  and temporary metadata names, versioned attempt directory grammar, attempt JSON,
  API/UI prefix logs, API/UI tail directories and exact20-digit `.raw` segments.
  Existing private directory/file modes700/600 are required for raw artifacts.
- CPython caches: only `server/__pycache__/<shipped module>.cpython-<tag>[.opt-1|2].pyc`
  where the corresponding server Python file exists in the shipped inventory.

Added artifacts must be owned by the invoking UID, non-executable regular files or
expected directories; files must be singly linked. Unexpected cache modules and
arbitrary additions beneath `.zeroos-runtime` refuse. No storage location, writer,
retention rule or startup verification is changed. The installer's rollback archive
procedure is unchanged; its opaque archival policy is not a release-preflight PASS.
Historical environment-contract Doctor modes retain their pinned historical source
contracts; do not overwrite those hashes to make a newer checkout appear historical.

## Receipt meaning

`release-preflight-v1` includes observation time, source commit/tree/clean state and
relationship, installed release/build/frontend/source identity, immutable entries,
operational artifact counts, authoritative OFF, backup eligibility, known blockers
and `releaseReady`. OFF combines the existing clean marker with passive listener/
executable and existing launcher-lock observations; it is a point-in-time result.

No canonical Backup eligibility is inferred by this observer. It is `UNKNOWN`
until the owning coordinated capture is separately qualified. Fresh Backup/restore
proof, compatible rollback and current model admission likewise remain `UNKNOWN`;
they are not proven by this command. All applicable checks must be PASS for overall
readiness. This bounded observer therefore cannot alone authorize a release, even
when installed integrity and OFF pass. Exit3 denotes incomplete/unknown readiness;
exit1 is failed verification; exit0 would require complete readiness. There is no
CLI flag accepting caller claims that a missing prerequisite passed.

## Installed UAT setup checklist

Complete these checks before expensive installed UAT, alongside the existing release
preflight above. They do not authorize launching apps, inference or task actions.

- Identify an eligible current scoped draft by exact Project ID and task ID before
  testing draft-only controls. If no eligible draft exists, explicitly record model
  generation as a prerequisite; an unavailable draft is not a failed Security test.
- Immediately after any authorized Build dispatch, verify the actual Project ID,
  primary repository path and task ID against the intended target. Stop a mismatched
  test setup before further UAT actions; do not substitute a similarly named project.
- Before launching either installed app, verify GUI Automation and Accessibility
  control from the actual executing session with a read-only query of the current
  UI tree. A permission checkbox or the legacy “UI elements enabled” property alone
  is insufficient. If control cannot be confirmed, record the exact blocker and do
  not launch either app for GUI-driven UAT.

## Pre-release installer qualification

- During the separately authorized real installed update, exercise the real
  installer's read-only Tailscale status and Serve status checks outside the J5
  loopback sandbox. Record whether the native issuer verified the real private
  route before and after the update. Keep this item open until observed. A
  disposable J5 receipt marked NOT RUN does not satisfy it.

## Stage5 continuation5 synthetic backup-resolution evidence

Existing canonical ownership is unchanged. The exact owner-backed timeout fixture
creates a managed failed head with provider_unconfirmed and Runtime interrupted/
UNKNOWN, with no candidate modifications or RUN. Capture refuses in-process; a fresh
process still refuses positive-settlement eligibility. A separately explicit normal
Discard in that fresh owner is supported by current code: it removes the private
worktree and publishes discarded status, while preserving Build steps and the
byte-identical historical Runtime UNKNOWN record. The unchanged primary is captured.
A disposable copied restore validates and `prepareCapturedCodingSeed` reads the
captured primary's exact bytes. It does not resume or adopt anything.

This proof is deliberately narrow: Discard deletes the worktree. The probe proves
it was clean and at the same Git HEAD as the primary, so no unique candidate bytes
were lost. It is not a general permission to discard UNKNOWN work with unique
changes. Live task/task-source equivalence and authority were not operated or proved
in this continuation. No live Backup, restore, Discard or settings change ran.

Proposed next live action, only after separate Owner authorization: verify clean OFF
and no owned worker/launcher, launch the matched full-path pair normally, select the
exact synthetic managed task from P3-S5-03, verify current grant and complete candidate
bytes versus primary with no unresolved RUN/Apply/save, then use its ordinary **Review
Discard** confirmation. Do not substitute project2, bypass a revoked grant, force an
unavailable control, infer settlement, retry an uncertain response or edit stores.
After the canonical Discard is positively confirmed, normal Shutdown and a fresh
trusted Backup plus matched isolated restore/read qualification remain required.
If candidate evidence is unique or any prerequisite cannot be proved, retain it and
stop; no preservation-safe live action is established for that changed state.

No new Backup format, exclusion, UNKNOWN conversion or contract extension is needed
for the demonstrated clean duplicate-candidate case. Installed17008's interface
acceptance is preserved; the installed reporting repair and Security Stop UAT remain
unqualified. Real MLX timeout cause remains UNKNOWN.


## Current-account qualification package verification (2026-10-23)

For qualification installations, additionally supply the exact pristine original
package, its independently recorded installation-package.json SHA256, and frozen
helper SHA256:CDHash via `--release-package FULL_PATH --release-package-sha SHA256
--key-helper-identity SHA256:CDHash`. These flags apply only to `--release-preflight`.
Do not substitute a package synthesized from installed files. Package inventories,
local signatures/requirements and installed release policy must agree. Selection must
exist and match that policy before and after its scoped verification; missing or
changed selection cannot fall back to ordinary configuration. Verification failure
leaves OFF unproven. The observer restores its prior process-local selection on exit.
All three shared ports8080/8090/8787 are observed passively. This does not relax the
separate Backup, reader, model and release prerequisites or authorize cutover.
