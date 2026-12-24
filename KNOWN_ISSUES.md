# Known issues and tests

## Build 224 · v0.1 preview

We tested build 224 on an Apple M5 MacBook Pro with 24 GB of unified memory and macOS 27.3.1.

| Desktop checks | Passed | Failed | Partial | Mixed | Blocked | Untested |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 78 | 54 | 3 | 11 | 4 | 1 | 5 |

### What to watch for

- **Recall.** A new chat missed one of two facts after other messages intervened. Rephrasing the question helped find the conversation but did not reliably recover both facts. Open the cited conversation to verify the answer.
- **Word to PDF.** Asking by filename can return instructions without creating a PDF. Immediately after generating the Word file, try “Convert the Word document to PDF.” Check that a PDF attachment appears and opens.
- **Coding without a folder.** Qwen2-VL 2B twice described a JavaScript question instead of answering it. Three other model choices answered correctly. Try another compatible Coding model.
- **Memory pressure.** A first Word request after image generation failed, although a cold run worked. When Vision and Imagine were both loaded, Chat refused twice. Unloading the idle image model allowed Chat to respond on the test Mac.
- **PowerPoint.** Chart values were read correctly, but the answer confused the subtitle with the title. The reader retained both text boxes. Check labels against the slide.

### Remaining verification

The mixed results cover model selection, Word generation, heading edits and starting Chat with other models loaded. Both heading-edit engines worked on retest. A removable drive was unavailable. Five installer checks still need direct observation on a clean test Mac. Automated installer tests do not replace those checks.

Normal startup and reconnect worked. We have not repeated a macOS upgrade with build 224 installed. Only fresh installation is supported. Keep your existing workspace until a compatible updater is available. 

### Phone and memory

An iPhone Chat retry succeeded after unloading the idle Imagine model on the Mac. A 9B Chat model and Z-Image can exceed the available memory on a 24 GB Mac when switching tasks. This test did not establish reliable concurrent use, a second invitation or reconnect. A customized Tailscale policy can prevent setup. Use a dedicated empty network and preserve existing shared rules. The native iPhone app is outside this release.

### Automated checks

Across 575 test files, the combined phase reruns recorded 6,353 passes, 10 failures, 26 skips and one pending case. Seven failures passed individual retests. Three still require a missing historical receipt. These results combine multiple runs and are separate from the installed checks above. See [public source checks](docs/BUILD.md#checking-a-public-source-build).

## Earlier installed baseline · Build 222

We tested desktop build **222** (macOS build number **69222**) on 22 December 2026. These results apply only to the private test build. We did not reach our target for a stable desktop release.

| Installed desktop checks | Passed | Failed | Partial | Blocked | Untested |
| --- | ---: | ---: | ---: | ---: | ---: |
| Build 221 | 51 | 9 | 15 | 3 | 0 |
| Build 222 | 59 | 7 | 10 | 2 | 0 |

Nine checks moved to pass, including Word creation, project ownership on reopen, Coding approval and saved model choices. Fifty of 51 previous passes held. We found a failure in check 65 when we tested more models. Its earlier 8B and 14B scenarios still passed. Of the original 27 problem cases we set out to resolve, 11 passed in full against a target of 25.

A partial result means only some scenarios passed or the evidence was incomplete. A blocked check needed a test environment we did not have. The 78 checks exclude 14 phone checks, two unsupported update checks and two proposed features.

## Models and hardware

**MacBook Pro · Apple M5 · 24 GB unified memory · macOS 27.2.1.** Results are specific to this machine. A successful short answer does not establish model quality or the ability to run multiple models together.

| Local 4-bit model | Basic Chat arithmetic | Coding question with no project |
| --- | --- | --- |
| Qwen2-VL 2B | Correct | Asked for a folder on three attempts |
| Qwen3-VL 2B | Correct | Correct |
| Qwen3 8B | Correct | Correct |
| Qwen3.5 9B | Correct | Correct |
| Qwen2.5 Coder 14B | Correct | Correct |

Both verified Imagine packages rendered locally. Only one Vision package was available for switching tests. We have no results for a 256 GB machine. The two-model Imagine limit in 222 is a software restriction independent of RAM.

## Distribution

The signed test installer passed Apple’s checks. A later review found internal documents and development cache files in that package. We are publishing the reviewed source separately and withholding that disk image. This distribution finding is outside the 78 installed workflow checks. [Why the installer needs a rebuild](docs/INSTALL.md#the-installer).

## Seven failed checks

| Check | Observed behavior | What we tried and what helps |
| --- | --- | --- |
| 5 · Time to first use | Both apps took more than seven minutes to become usable. The installer ran for about 200 seconds. The full clock included manual inspection and pairing. | Measuring installation separately showed that copying and verification alone cannot explain the whole delay. No verification step was removed in 222. |
| 26 and 65 · Coding intent | Qwen2-VL 2B treated a JavaScript question as a request to build something. ZER0 asked for a project folder. This single issue affected two checks. | Explicitly asking for no files still triggered the prompt. Decline the folder request and try one of the other tested models. |
| 30 · Conversation context | Asked to use two earlier answers, Chat returned 57 instead of 14 for one wording. Both replies were present. | Earlier work on resolving references did not cover this wording. Rephrasing worked. State the actual values when the result matters. |
| 43 · ZER0 first use | A fresh install still required code comparison and a separate ZER0 approval. | The simpler zeroOS administrator prompt did not eliminate ZER0 enrollment. Pair only when the codes agree. The saved pairing survived subsequent app restarts and two Mac reboots. Use Reconnect on ordinary restarts. |
| 87 · Memory pressure | Chat could not start while Vision and Imagine were both loaded. | Waiting more than a minute and retrying failed. Releasing the idle image model allowed the same prompt to finish. We have not isolated the effect of RAM from model scheduling. |
| 88 · Recall | Some natural requests for the same recorded facts returned no citations, including questions about both options. | The original test wording retrieved sources. Naming the topic and asking for one detail at a time can help. Check the cited conversation before relying on a result. |

## Ten partial checks

| Check | Remaining uncertainty |
| --- | --- |
| 2 · Clean installation | The test account had prior installation history. First use on a pristine account needs confirmation. |
| 3 · Verification | The complete installation lacked counters proving how many times each component was verified. |
| 4 · Approval | Approval succeeded. The full denial path still needs a controlled test. |
| 37 · Attachments | Chart values were read, but two unlabelled text boxes made a slide title ambiguous. Duplicate filenames produced a misleading permission message. Use distinct names and confirm the selected attachment. |
| 53 · Vision | Qwen3-VL 2B worked. Switching between two supported Vision packages remains untested. |
| 59 · Historical comparison | Missing earlier records prevent a complete comparison of every previously passing test. |
| 60 · Release acceptance | The source and notice review cannot establish a stable installed release. |
| 76 · Word to PDF | A space disappeared in the first converted title. The numbers, units and charts survived, and a replacement document supplied the new chart. Check the PDF title before sharing. |
| 91 · Client recovery | Reconnection passed. The response to a rejected client still needs an isolated test. |
| 93 · Browser settings | Evidence for a failed save and its corresponding diagnostic is incomplete. |

## Two blocked checks

- **8 · Installer recovery.** Testing destination, space and integrity failures needs a disposable installation target to protect the active workspace.
- **25 · Removable storage.** Unplugging and reconnecting a model drive requires a physical external drive.

## Build 222 source testing

The complete engineering run across 574 test files recorded **6,365 passes, 3 failures, 5 skips and 1 pending**. All three failures require the same unavailable historical receipt. They remain visible. Rerunning current tests cannot recover that original evidence. The pending case belongs to phone testing.

That run used internal fixtures. For this source distribution, use the [public checks](docs/BUILD.md#checking-a-public-source-build). See [the v0.1 roadmap](docs/ROADMAP.md) for how we intend to test the changes.
