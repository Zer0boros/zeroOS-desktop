# Install and set up zeroOS

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

## Before you start

Use an **Apple silicon Mac running macOS 26.2 or later**. We tested a MacBook Pro with an Apple M5 and 24 GB of unified memory running macOS 27.2.1. A larger model or render may need substantially more memory. Leave space for the installed runtime, your workspace and the weights you choose.

**Build 222 supports a fresh installation.** If you already have zeroOS or a workspace on this Mac, preserve both. This build does not offer a supported in-place upgrade. Do not delete your existing data to get past a check.

## The installer

**Build 222 is private. The first public installer is planned for build 223 (v0.1).** The tested 722 MB disk image passed Apple signature, notarization and Gatekeeper checks. During the additional public distribution review, we found internal planning documents and a development cache with local paths in the signed payload. We withheld that image. The separate source export excludes those files.

The installer and the source archive used different exclusion lists. The installer tests wrongly required two internal documents to be copied. The prepared dependency folder also carried development output. A matching checksum confirmed the contents were unchanged, but could not tell us whether those files belonged in a public release.

A replacement must exclude internal material, pass a new content and notice review, and be signed, notarized and checked again. When a public installer is available, use its own matching checksum on the [GitHub releases page](https://github.com/Zer0boros/zeroOS-desktop/releases). The automatic source ZIP does not install the desktop apps.

## If you already have the signed test pair

Open **zeroOS** from Applications and unlock the administrator session. Choose **Start** and wait for **READY**. Opening the controls while AI is off does not load a model. The built-in Recall model handles search. Choose a separate model for Chat.

## Choose a model

1. Download a compatible local model from its publisher or use a copy you already have. Keep all of its files together. Check the model’s license, disk space and memory requirements before downloading.
2. As the Mac administrator, open **Settings → Models → Choose folder…**. Select the folder containing your models. If you add files later, choose **Refresh models**.
3. Under **Models found on this Mac**, check the name and location. Choose **Approve** for a model you trust. Under **Default models**, select it for **Chat**. Approval makes a model available for selection.
4. Start a new chat and send “What is 17 plus 26?” Check for 43. Wait for zeroOS to show **READY** before opening ZER0. Use **Coding** to choose its separate default.

**Vision** reads pictures attached to Chat. **Imagine** creates pictures. Each has its own choice under **Default models**. If a choice is empty, check the supported format shown there and confirm the model folder is still available. Choosing a Chat model alone does not enable image generation.

## Open the coding app

Open ZER0 after zeroOS is ready. On first use, compare the codes shown by ZER0 and the trusted controller. Approve only if they match. A normal restart should reuse the pairing. See [ZER0 Coding](ZER0-CODING.md) if the apps lose contact.

## Interrupted installation

Keep your workspace, backups and installer records. Run **Check** in the same installer and match the exact result to the [installer FAQ](FAQ.md). Some interrupted states have no repair route in this version.

## Build from source

The [developer guide](BUILD.md) covers the offline npm setup, web build and separate native inputs.
