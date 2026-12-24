# After v0.1 · Proposed improvements

The [build 224 test report](../KNOWN_ISSUES.md) guides the next round of work. These are priorities for testing, without a promised release date.

## Switching between Chat and Imagine

Make it clear when an idle image model is occupying memory. Test switching on a 24 GB Mac and concurrent use on larger Macs, with a clear recovery option when a model cannot load.

## Bring your own image model

The [current loader](MODELS.md#imagine-in-build-224) recognizes five specific packages, plus compatible local fine-tunes of the two original 4-bit layouts. Test offline rendering, switching, reopening and invalidation after a file changes. Check different memory capacities and resolutions.

Further engines, flexible checkpoint layouts and image editing remain future work. A server-side prototype explores how clients could request sizes and save an edit as a new image. No phone editing endpoint is enabled. We are targeting a Mac installer below 2 GB, with generative weights supplied separately.

## Other priorities

The new source shows **Admin** alone after a verified local sign-in. Check that other access states still explain any restriction.

| Area | Change to test | Evidence needed |
| --- | --- | --- |
| Coding | Keep explanation-only questions out of the file workflow. | All five tested models answer without a folder. Explicit edits still require the correct project and permission. |
| Context and Recall | Check which earlier replies and sources actually reach the answer. | Equivalent wordings cite the same evidence. Unrelated chats and history opt-outs stay excluded. |
| First launch | Simplify ZER0 setup after local administrator unlock. | Test a clean install, saved pairing, ordinary restart and revoked access separately. |
| Memory | Coordinate Chat, Vision and Imagine when memory is tight. | Measure peak usage and recovery on different machines without interrupting active work. |
| Documents | Improve slide-title selection, duplicate-name feedback and PDF spacing. | Reopen the exported files and compare visible titles, units, numbers and charts. |
| Installer | Measure each phase, avoid repeated reads of unchanged files and retain integrity checks. | Compare equivalent signed installs and time both apps through first use. Verify refusal and recovery on an isolated target. |
| Remaining coverage | Check removable storage, Vision switching, client recovery and failed browser saves. | Record each result independently and keep historical evidence gaps visible. |

We will report desktop and mobile results separately. The iPhone app is outside this source release.
