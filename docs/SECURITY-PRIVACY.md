# Security and privacy

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

## Where inference happens

Chat, Recall, Vision and Imagine use local models. The local Supervisor handles conversations, permission decisions and access to files. Its local API uses loopback. A browser tab and a model response cannot grant themselves project access.

Private access from other devices is separate. Configuring a Tailscale connection involves an external coordination service. Joining a private network alone does not authorize a zeroOS account. This desktop release does not include the iPhone client.

## Understanding Permissions

The default policy for project actions is distinct from macOS network settings. **Network access blocked** in that panel describes the project policy. It does not mean your Mac has no internet connection. Check each approved folder and revoke access you no longer want.

ZER0 normally waits for review before applying edits. Its global automatic approval option affects eligible work in multiple projects. See [Coding](ZER0-CODING.md).

## Protect your data

The default workspace lives under `~/ZeroOS`. Treat that folder, exported conversations, backups, model approval records and logs as private. Preserve existing data before experimenting with a fresh build. Full live restore has not been qualified.

When filing a public issue, use invented data and remove local paths, codes, keys, private documents and unedited logs. For a security problem, use GitHub’s private reporting option if available. Avoid posting sensitive details publicly.

Read the [security invariants](security/INVARIANTS.md) for the implementation rules.
