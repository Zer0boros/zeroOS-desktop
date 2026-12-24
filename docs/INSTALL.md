# Install and set up zeroOS

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

## Before you start

Use an **Apple silicon Mac running macOS 26.2 or later**. We tested a MacBook Pro with an Apple M5 and 24 GB of unified memory running macOS 27.3.1. A larger model or render may need substantially more memory. Leave space for the installed runtime, your workspace and the weights you choose.

**Preserve your workspace.** Build 224 supports fresh installations only. An in-place upgrade has yet to be qualified. Keep the existing installation and data until a supported upgrade is available.

## The installer

**[Download for Apple silicon · 709 MB](https://github.com/Zer0boros/zeroOS-desktop/releases/download/v0.1/zeroOS-v0.1-macOS-arm64.dmg)** · [SHA-256](https://github.com/Zer0boros/zeroOS-desktop/releases/download/v0.1/zeroOS-v0.1-macOS-arm64.dmg.sha256)

Save both files to Downloads. To check the download in Terminal, run

```sh
cd ~/Downloads && shasum -a 256 -c zeroOS-v0.1-macOS-arm64.dmg.sha256
```

Look for **OK**. If verification fails, stop and download both files again. Open the disk image, launch the installer and choose **Install**. Approve the installation when prompted. The source ZIP is for developers.

Build 224 passed signature, notarization and Gatekeeper checks. We withheld an earlier image after finding internal planning files and a development cache. The packaging step now excludes them. A comparison of 31,161 files in the new payload against 291 excluded files found no exact matches.

## Start zeroOS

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
