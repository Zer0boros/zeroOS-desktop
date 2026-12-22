# Environment Contract v1

These contracts describe expected identity from versioned source authorities.
They do not describe observed installation or host state. Run from this source
checkout with explicit selection:

```sh
/usr/bin/python3 -E -s -B scripts/environment_contract.py --profile installed
/usr/bin/python3 -E -s -B scripts/environment_contract.py --profile development
/usr/bin/python3 -E -s -B scripts/environment-contract.test.py -v
```

zeroOS may be OFF or READY: these commands read checkout sources only. They
never launch services, inspect installed paths, read personal data or write
files. `-E -s -B` ignores Python environment/user-site settings and suppresses
bytecode writes, including imports of existing pure helpers.

## Closed schema

| Field | Contract |
| --- | --- |
| `schema` | Integer `1`; booleans are invalid |
| `profile` | Explicit `installed` or `development`, matching CLI selection |
| `launchProfile` | `packaged-desktop` for installed; `development` for dev |
| `sources` | Exact named authority set below; each is `{path, sha256}` with a repository-relative prescribed path and lowercase 64-hex SHA-256 of full source bytes |
| `releaseID` | Installed only; binds the release profile filename and its `releaseID` |
| `anchors` | Installed only; required `runtimeInventorySha256` and `provenance` |
| `optionalResources` | Optional unique array drawn from `mlx-runtime`, `models`; declared entries are `NOT_APPLICABLE`, never inspected or required |
| `notes` | Optional string; informational only |

Unknown keys, omitted required fields and cross-profile installed fields fail.
Provenance is `{kind:"accepted-release-evidence", releaseID, report, checksums,
packageManifest, inventoryArtifact}`. The first three evidence documents use
`{name, sha256}`; `inventoryArtifact` names the independently hashed proof.
Evidence names are documentary references under Downloads, never paths the
validator opens. Provenance release ID must match the contract.

## Existing authorities

Both profiles reference `runtimeManifest`, `launchProfiles`, `package`,
`dependencies` and `launcher`. The runtime manifest owns Node identity and its
platform/architecture. `launch_profiles.launch_profile` owns roles and ports.
`package.json` and `package-lock.json` own dependency definitions; launcher
source owns the release-relative tsx loader requirement and dev command shape.
The validator does not require a staged Node executable, node_modules or an
installed-runtime fingerprint for development.

Installed adds `releaseProfile`, `installationProfile`, `desktopRelease`,
`pythonPins`, `installationTool`, `controllerRelease`, `controllerBuilder`,
`viewerBuilder` and `controllerIntents`. Their exact paths and hashes are in
the contract. Existing release validation is reused. Release ID, frontend
digest, build version and launcher/intent pins come from the release profile;
installation layout and converter/controller pins come from the installation
profile. Frontend profile identities and the four critical source pins must
agree. Python identities remain in `rollback_python.KEYS`; frontend helper
identity remains in `desktop_release.HELPER_SHA`. Native builders own the
macOS 13.0 target/floor and application bundle identities; installation
`APPS`/`IDENTIFIERS` own stable installed names and IDs. No duplicated platform
floor, Python hash, app ID or frontend digest is introduced as authority.

The complete Run56 inventory-file SHA-256 is the explicit Owner-approved
external anchor. It was independently hashed from the saved Run56 package,
cross-checked against the installation manifest (itself externally SHA-bound)
and the SHA-bound report. This is an expected-state anchor, not a hash learned
from installed controller configuration. The contract is the trusted input;
the validator checks fingerprint syntax and provenance shape, not a digital
signature or independent authenticity of arbitrary substitute contracts.

## Validator boundary

Success emits JSON with `status:"PASS"` and
`scope:"expected-source-identity-only"`; validation failure exits 1 with a
stderr explanation. Missing/unsupported CLI profile exits 2. There is no
automatic profile or release fallback. `--contract` and `--source-root` are
explicit fixture/source overrides, not installed-system discovery options.
An override must reference the same launch-profile bytes as the imported
checkout helper; conflicting bytes fail before any roles/ports are reported.

Source references must be regular files without symlink ancestors beneath
the resolved source root. Source hashing covers complete bytes. The validator
checks schema, identities and cross-profile pins; it does not run packaging,
resolve Git commits, inventory runtime dependencies, execute native builders
or inspect their embedded constants dynamically. The permanent engineering
report records source/Git/evidence verification separately.

Canonical content, agent-sessions, raw logs, audit contents, recovery stores,
installed applications, host/platform fitness and live service identity are
outside this validator. Adding these files cannot qualify a rebuilt Run56:
its accepted product inventory and sealed runtime remain unchanged. A later
matched release is a separate objective.
