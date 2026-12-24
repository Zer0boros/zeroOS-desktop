# How we tested zeroOS v0.1

[Getting started](INSTALL.md) · [Known issues and workarounds](../KNOWN_ISSUES.md) · [Next priorities](ROADMAP.md)

We tested the installed **build 224** pair on an **Apple M5 MacBook Pro with 24 GB of unified memory and macOS 27.3.1**. This is one hardware configuration. Larger models, other Macs and different combinations of loaded models can behave differently.

## What we did

- **Startup and persistence.** Opened the controls with AI off, started Chat, stopped and restarted zeroOS, and reconnected ZER0 with an unsent draft. We checked model choices and changed files across two Mac reboots.
- **Chat and Recall.** Used test conversations with known facts. We compared a clean history with a history containing distracting messages, checked the cited source and tested whether deleted chats stayed out of results.
- **Documents and Coding.** Reopened generated documents and checked their contents. We asked programming questions without a project, edited disposable files, tried declining edits and checked which changes reached disk.
- **Images and memory.** Generated, saved and reopened images, checked their dimensions and switched models. We compared starting Chat with Vision loaded, with both Vision and Imagine loaded, and after unloading the idle image model.

## Where results changed

| Check | What happened | What helped or still needs testing |
| --- | --- | --- |
| 65 · Coding | Qwen2-VL 2B described a JavaScript question twice. | Three other model choices answered it. We still need to separate model behavior from how the app delivered the question. |
| 76 · PDF | Conversion by filename or after another message could fail to produce an attachment. | A generic conversion request immediately after creating the Word document worked. Check that the PDF opens. |
| 88 · Recall | The clean case worked. With intervening messages, one of two facts was missing. | Rephrasing helped locate the conversation. Verify both facts against the original. |
| 38 and 87 · Memory | A Word request failed after image generation. Chat started with Vision alone but refused twice with Vision and Z-Image loaded. | Word creation worked from a cold start. Unloading the idle image model let Chat respond again. |

## All 78 desktop checks

**54 passed · 3 failed · 11 partial · 4 mixed · 1 blocked · 5 untested**

A **pass** covers the scenario tested. **Partial** means some steps or evidence were missing. **Mixed** means results differed between conditions or runs. The **blocked** check needed an external model drive. **Untested** installer steps need direct observation on an isolated Mac. Automated checks cannot establish what appeared during installation.

The numbers follow the original test plan. Gaps cover 14 phone checks, two unsupported update checks and two proposed features. The [phone retry](../KNOWN_ISSUES.md#phone-and-memory) is separate.

| ID | Desktop workflow | Result |
| ---: | --- | --- |
| 1 | Disk image, signatures and matching pair | Pass |
| 2 | Clean Mac offers Install immediately | Untested |
| 3 | One signature check and one package check | Untested |
| 4 | Approval and safe refusal | Untested |
| 5 | Both apps open within 420 seconds | Partial |
| 6 | Verified runtime and no preset models | Pass |
| 7 | Cancel and Quit disabled during copy | Untested |
| 8 | Destination, space, integrity errors and recovery | Untested |
| 11 | Controller starts in OFF state | Pass |
| 12 | Open without starting keeps AI off | Pass |
| 13 | OFF Network entry and private network errors | Partial |
| 14 | One Start opens Chat | Pass |
| 15 | Idle shutdown releases all ports | Pass |
| 16 | Stop during reply, accept and decline | Pass |
| 19 | Chat and Reasoning assignment and residency | Pass |
| 20 | Coding label and recorded engine | Pass |
| 21 | Discover, approve and explain excluded models | Pass |
| 22 | Switch Chat models and reopen | Pass |
| 23 | Coding default, override and independent Chat | Pass |
| 24 | Replaced weights require reapproval | Pass |
| 25 | Disconnect and reconnect a model drive | Blocked |
| 26 | Every compatible model, role and device cost | Mixed |
| 27 | oMLX first with both engines available | Pass |
| 28 | MLX fallback runs once with one change | Pass |
| 29 | Chat streaming and completion | Pass |
| 30 | Follow-up uses two earlier replies | Pass |
| 31 | Multiple chats and switch isolation | Pass |
| 32 | Rename, pin, unpin, search and reopen | Pass |
| 33 | Deleted chat disappears from history and Recall | Pass |
| 35 | Cancel stream and send again | Pass |
| 36 | Shared Chat refresh and save across both apps | Pass |
| 37 | Read TXT and Office attachments accurately | Partial |
| 38 | First Word request, save, reopen and verify | Mixed |
| 39 | Confirm deletion of an owned Library file | Pass |
| 40 | Grant, refuse and revoke file or memory access | Partial |
| 41 | Projects and Knowledge ownership on reopen | Pass |
| 43 | ZER0 works with Chat cold and no extra login | Partial |
| 44 | Model picker selection, outside click and Escape | Pass |
| 45 | Choose folder once and remember it | Pass |
| 46 | Build a page and keep Coding history separate | Pass |
| 47 | Ask Coding to go back one version | Pass |
| 48 | Review first and automatic Apply | Pass |
| 49 | Decline and prevent out-of-folder changes | Pass |
| 50 | Retain a draft and send once after reconnect | Pass |
| 51 | Coding rename, pin, reopen and delete | Pass |
| 52 | Vision reads two known images offline | Pass |
| 53 | Switch Vision model and report incompatibility | Partial |
| 54 | Generate a valid image offline | Pass |
| 55 | Save, reopen and delete the correct image | Pass |
| 56 | Stop Imagine without partial files | Pass |
| 57 | Switch Imagine models and report missing files | Pass |
| 58 | Restart retains conversations, files and settings | Pass |
| 59 | Compare automated failures with prior build | Partial |
| 60 | Public notices, clean package and acceptance | Partial |
| 61 | Select first model and reopen long-ID chat | Pass |
| 62 | Change heading after creation on each engine | Mixed |
| 63 | Cancel Coding edit then use ordinary Chat | Pass |
| 64 | Reconnect saved ZER0 client after restart | Pass |
| 65 | Two programming questions without a folder | **Failed** |
| 66 | Remote sign-out prompt matches operation | Pass |
| 76 | Word and PDF contents, attachment restore and requested reversal | **Failed** |
| 78 | Discovery, permissions, runtime and role choices | Partial |
| 79 | Approved Chat models after Mac reboot | Pass |
| 80 | No unrelated Recall for self-contained prompts | Pass |
| 81 | Return to Network using running-screen instructions | Pass |
| 82 | Explain declined confirmation and manual recheck | Pass |
| 83 | One .docx extension only | Pass |
| 84 | First prompt survives model setup and return | Pass |
| 85 | Image status in two windows after restart | Pass |
| 86 | Imagine progress and Stop feedback | Pass |
| 87 | First cold Chat send in ZER0 | Mixed |
| 88 | Explicit historical query finds correct source | **Failed** |
| 89 | Imagine-only sizes and exported dimensions | Pass |
| 91 | Distinguish new pairing from rejected old client | Partial |
| 92 | Shared ordinary Chat and separate Coding histories | Pass |
| 93 | Mac Network entry, status, failure feedback and logs | Partial |
| 95 | All role choices and changed files after reboot | Pass |
| 96 | Only the current app pair is active and protected files are intact | Pass |

For source checks, see the [build guide](BUILD.md) and [automated results](../KNOWN_ISSUES.md#automated-checks). The [roadmap](ROADMAP.md) describes what we plan to test next.
