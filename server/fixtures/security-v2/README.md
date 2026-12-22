# Security v2 synthetic detector fixtures

`cases.json` is the unchanged 28-case ground-truth file from the Owner-supplied
`zero-Stage4-Security-Implementation-Kit-20261017.zip` (archive SHA256
`0a19c3b97ad92d10cb89ca6673ac00f830179e91aa9d766dfb5c41506d65efa3`).
The kit's original status describes its preparation, not current execution evidence.
Tests verify captured-image hashes before using it; no fixture is a live credential.

Source-led adaptation is limited to selected token expressions and wildcard allow
expressions from affaan-m/agentshield commit
`b0891303bdcd6037376a94263d45cfd2ff3dfb98`, `src/rules/secrets.ts` and
`src/rules/permissions.ts`, supplied as pinned excerpts in the kit. The MIT notice is
retained at `docs/licenses/coding-security-AgentShield-MIT.txt`. Families are combined,
locations are exact entry/side/line or JSON pointer, and text is fixed/redacted.
No donor host reads, CLI, runtime, env exemption, raw findings, fixes or scoring are used.
The optional permission-entry helper and its tests were read, but not copied: this
slice recognizes only the three exact wildcard allow entries. No extra rules added.

Pure fixtures prove all eight checks; actual owner-backed tests use admitted text.
Existing secret and hidden-path gates remain authoritative. A detector fixture is
not proof that its source is admitted by the Coding owner or effective configuration.
