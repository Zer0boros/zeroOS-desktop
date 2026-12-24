# zeroOS FAQ

[User manual](MANUAL.md) · [Network setup](NETWORK.md) · [Known issues](../KNOWN_ISSUES.md) · [Installer messages](#messages-while-checking-this-computer)

## Getting started

### Which file do I download?

Choose the **.dmg** and matching **.sha256** under [v0.1 release assets](https://github.com/Zer0boros/zeroOS-desktop/releases/tag/v0.1). GitHub’s ZIP and tar.gz are source code. The [install guide](INSTALL.md) shows how to verify the download and start the apps.

### Does zeroOS need internet or a subscription to chat?

Local inference uses models on your Mac. Once you have the software and compatible weights, local Chat can run offline without a cloud AI subscription. Downloads and optional remote access use network services. Check each model’s license separately.

### Why does READY still ask me to choose a model?

READY tells you the service has started. Open **Settings → Models**, choose a folder, approve a compatible model and assign it to Chat. The installer includes Recall’s search model. You choose the generative models.

### Why does the app open in a browser?

The web interface talks to a local server on your Mac. An address beginning with `127.0.0.1` stays on that computer. Closing the tab leaves the server running. Choose **Shut down** in zeroOS to stop it.

## Models and memory

### How much memory do I need?

We tested on an M5 MacBook Pro with 24 GB of unified memory. That is one tested configuration. The model, conversation length, image size and other loaded models all affect memory use. Start with one role and try a short prompt before loading more.

### Can Chat and Imagine run together?

Sometimes. On the test Mac, Chat failed when Vision and an image model were both loaded. After generation finishes, unload the idle image model in **Models** and retry. If the same request works locally but fails remotely, check [device access](NETWORK.md).

### Can I use any image model if I have enough RAM?

No. The loader must understand the architecture and files. Build 224 recognizes five packages and certain compatible fine-tunes. Three packages are experimental. Check the [model guide](MODELS.md) before downloading. Larger memory alone cannot add format support.

### What is the difference between Vision and Imagine?

Vision reads a picture you attach to Chat. Imagine generates a picture from a prompt. They have separate model choices. Editing part of an existing image is [planned work](ROADMAP.md).

## Connectivity and permissions

### Why does Permissions show Network access blocked?

That label describes the default policy for project actions. It does not report the Mac’s internet connection or a phone’s pairing status. Open **Network** to check device access. You can use zeroOS on one Mac without configuring Tailscale.

### Can I use another computer or my iPhone?

See [browser setup](NETWORK.md) for a second computer. The Mac includes server-side phone controls. The native iPhone app is private and unavailable in this download. Skip phone setup unless you already have the client.

### Does ZER0 need pairing every time?

First use can show two comparison codes. Only approve a match. After a normal restart, wait for zeroOS to reach **READY**, then try **Reconnect**. Avoid **Clear client** as a routine fix. It removes local pairing information.

### Will ZER0 edit files without asking?

Keep **Review first** selected to inspect changes before applying them. **Approve for me** affects eligible work across projects. Check the project folder before granting access. See [ZER0 Coding](ZER0-CODING.md).

## Results and troubleshooting

### Why did Recall miss something or a PDF fail to appear?

Recall can miss facts when other messages intervene. Check the cited conversation. For a PDF, ask for conversion immediately after generating the Word document and confirm the attachment opens. See [workarounds](../KNOWN_ISSUES.md) and [all 78 desktop checks](TESTING.md).

### How do I report a problem?

Follow the [contribution guide](../CONTRIBUTING.md). Include the build, macOS version, chip, memory, model, exact steps and what you expected. Reproduce with invented data. Remove personal content, paths, codes, keys and invitation links from screenshots and logs.

## Installation and startup

**v0.1 preview** · See the [signed installer and checksum](INSTALL.md#the-installer). This preview supports fresh installations only. Keep your current apps and workspace.

## Can this installer update this computer?

Check the release notes for your installer. If zeroOS is already installed, open the installer and choose **Check**. An installer that supports updating your installed build offers **Update** when its checks pass. An installer released for fresh installation can offer **Install** on an eligible computer. If it says it cannot update your build, keep your existing installation and workspace.

## Where your data is, and is it safe?

- Your chats, files and settings are in the **ZeroOS** folder in your home folder. To find it in Finder, choose **Go → Home**.
- The installer never deletes data you made. None of the messages below change that folder.
- **Remove** in the installer takes away only what an unfinished first installation created on this computer.
- The apps are in **Applications**: **zeroOS** and **ZER0**. The installer keeps its own files in the **zeroOS** folder inside `~/Library/Application Support/`.
- No step on this page puts the ZeroOS folder in the Trash. When a step needs it out of the way, it asks you to move it to your Desktop and look inside first.

## Messages while checking this computer

### "This installer could not be verified. Download the installer again."
- **What it means:** the installer checked its own files and they are not exactly what was published.
- **Why:** for example, the download stopped part-way, or the disk image was changed after it was published.
- **What to do:** close the installer. Use a fresh copy from the official GitHub release when one is available. Nothing on this computer was changed.

### "zeroOS cannot run on this computer. Use a computer with Apple silicon and macOS 26.2 or later."
- **What it means:** this computer has an Intel processor, or its macOS is too old.
- **What to do:** install zeroOS on a computer with Apple silicon (M1 or newer) and macOS 26.2 or later.

### "zeroOS needs macOS 26.2 or later. Update macOS, then install zeroOS."
- **What to do:** open **System Settings → General → Software Update** and update macOS. Then open the installer again.

### "The macOS version could not be checked. Click Check to try again."
- **What to do:** click **Check**. If the message stays, restart this computer and open the installer again.

### "This computer needs a check before installation. Click Check."
- **What to do:** click **Check** to see whether you can install, repair an existing installation or finish an interrupted one. No installation was started.

### "Installer verification failed. See the zeroOS FAQ on GitHub."
- **What it means:** the installer could not verify its signature or package before starting the installation.
- **What to do:** eject the disk image, open it again from Finder and retry. If verification keeps failing, stop. Wait for a verified replacement on the official GitHub release page.

### "The installer could not check this computer. Click Check to try again."
### "The installer could not check the zeroOS on this computer. Click Check to try again."
### "The installer could not read the check. Click Check to try again."
- **What it means:** a check did not finish, so the installer does not guess.
- **Why:** for example, this computer was very busy, or a file was being changed at that moment.
- **What to do:** click **Check**. If the message stays, restart this computer and try again. Nothing was changed.

### "Another installer is running. Click Check when it is done."
- **Why:** for example, the installer was opened twice.
- **What to do:** finish or close the other installer window, then click **Check**.

### "zeroOS is open. Quit zeroOS, then click Check."
### "zeroOS could not be checked. Quit zeroOS, then click Check."
- **What to do:** quit zeroOS and ZER0 (**zeroOS → Quit**), then click **Check**.

### "Another app is using a network port zeroOS needs. Quit that app, then click Check."
- **What it means:** zeroOS talks to its own parts through a few fixed local ports, and another app is already using one of them.
- **Why:** for example, a developer tool or another local server is running.
- **What to do:** quit the other app, or restart this computer. Then click **Check**.

### "zeroOS can only be installed in the Applications folder."
- **What it means:** the installer can only use the normal **Applications** folder of this computer, and that folder is not set up in the usual way on this computer.
- **What to do:** use a computer with a standard Applications folder. Nothing was changed.

### "This computer account cannot add apps to the Applications folder. Sign in with an administrator account, then click Check."
- **Why:** this is a standard computer account. Only an administrator can add apps.
- **What to do:** log out, log in with an administrator account, open the installer and click **Check**.

### "zeroOS on this computer belongs to another computer account. Sign in to that computer account and click Check."
- **Why:** another person installed zeroOS on this computer with their own computer account.
- **What to do:** log in to that account and use the installer there. Their data stays theirs.

## Messages about an earlier zeroOS on this computer

### "An installation was interrupted. Follow the install guide on the zeroOS GitHub page."
- **What it means** The installer found signs of an interrupted installation but could not verify what it can safely finish or remove.
- **What to do** Click **Check** again. If it offers **Finish** or **Remove**, use that action. If the warning stays, leave the apps, staging folders, and `~/Library/Application Support/zeroOS` in place. Keep your **ZeroOS** folder intact and ask for help with the exact message on the zeroOS GitHub page.
- If you know this was the first install and it stopped during Setup, follow the steps below.

### After a stopped first installation, Remove keeps the ZeroOS folder

If you know this first Setup created the **ZeroOS** folder, move it to your Desktop and keep it there. Click **Check**. If **Remove** is offered, click it. Once Check offers **Install**, start the installation again. If the warning stays, leave the other files in place and use the help route above.

### "Parts of an earlier zeroOS are still here. Remove them, then install."
### "An earlier installation did not finish. Remove it, then install."
- **What it means:** an earlier installation stopped before it was done, and the installer knows exactly what it left behind.
- **What to do:** click **Remove**, then click **Install**. Remove takes away only what that unfinished installation created.

### "A folder named ZeroOS is already in your home folder. Move or rename it, then click Check."
- **What it means:** the zeroOS apps are not in Applications, but a folder (or file) named ZeroOS, in any spelling, for example zeroos, is in your home folder. The installer cannot prove that zeroOS made it, so it does not install over it or remove it.
- **Why:** for example, the zeroOS and ZER0 apps were moved to the Trash, but the ZeroOS folder is still here. Or you made a folder with that name yourself.
- **What to do** If zeroOS and ZER0 are in the Trash, select both apps in Finder and choose **File → Put Back**. Open the installer again and click **Check**. If the Trash has been emptied, keep the **ZeroOS** folder intact and ask for help on the zeroOS GitHub page.
- If you created the folder yourself for something else, rename it and click **Check**.

### "Files from an earlier zeroOS are still here."
### "Parts of an earlier zeroOS are still here."
### "An earlier installation did not finish."
- **What it means** The installer found earlier zeroOS files and could not verify which ones it can safely remove.
- **What to do** Use **File → Put Back** for any missing zeroOS apps still in the Trash, then click **Check**. If the Trash has been emptied or the warning stays, keep the **ZeroOS** folder and installer records intact and ask for help on the zeroOS GitHub page.

### "zeroOS or ZER0 is missing." / "ZER0 is missing." / "zeroOS is missing."
- **What it means** One of the apps is missing from Applications.
- **What to do** If the missing app is in the Trash, choose **File → Put Back**, then click **Check**. If the Trash has been emptied, keep the **ZeroOS** folder intact and ask for help on the zeroOS GitHub page.

### "An update was interrupted. Click Update to finish it."

Click **Update** and keep the installer open until it finishes. If you see a different message after the next check, follow the instructions for that message.

### "An earlier installation or update did not finish."
- **What it means:** an install or update stopped half-way in a way this version cannot repair.
- **Why:** for example, this computer lost power during an update made with an older zeroOS installer.
- **What to do:** keep the **ZeroOS** folder and installer records in place. Record the message and both build numbers if you request help.

### "zeroOS on this computer was changed." (also "ZER0 on this computer was changed." and "zeroOS and ZER0 on this computer were changed.")
- **What it means:** files inside the app no longer match what was installed, so the installer will not trust them.
- **Why:** for example, a file inside the app was edited, or the app was replaced by a different copy.
- **What to do:** if you replaced the app and still have the original, put the original back and click **Check**. If the message persists, keep the **ZeroOS** folder and installer records in place.

### "The zeroOS installation record is damaged."
- **What it means:** the small file in which the installer records this installation cannot be read.
- **Why:** for example, a disk error, or the file was edited.
- **What to do:** keep the **ZeroOS** folder and installer records in place. Include the exact message and installer build number if you request help.

### "This installer cannot recognize the zeroOS on this computer."
- **What it means:** zeroOS is installed, but this installer has no record of installing it.
- **Why:** for example, zeroOS was installed by a much older installer, or the apps were copied from another computer.
- **What to do:** leave the existing installation and workspace in place. Check the release notes for the supported starting builds.

### "This installer does not match the zeroOS on this computer. Download the latest installer."
- **Why:** for example, the zeroOS on this computer is a build this installer does not know.
- **What to do:** keep your current installation. When a release supports your installed build, open its installer and click **Check**.

### "A newer zeroOS is already installed. You can close this installer."
- **Why:** this installer is older than the zeroOS on this computer.
- Nothing to do. Keep using the newer zeroOS.

### "This check could not confirm that this package is authorized for this update."

Keep your current installation and workspace. Check the release notes for an installer that supports updating from your installed build.

### "This installer cannot update this zeroOS."
- **What to do:** keep using the installed zeroOS. Check the release notes for an installer that supports updating from your build.

### "The zeroOS data folder or drive has changed."
- **What it means:** the ZeroOS folder in your home folder is not the one zeroOS was installed with.
- **Why:** for example, the ZeroOS folder was moved or renamed, or replaced by a copy (for example one restored from a backup).
- **What to do:** if you moved or renamed the original **ZeroOS** folder, restore its original name and location, then click **Check**. The installer identifies the original folder. Keep any backup copy intact.

## Installing on a computer with an older build

If Network says your older setup cannot connect an iPhone, a new Tailscale key will not convert the workspace. Keep the existing **ZeroOS** folder and its contents. Open the signed installer for the release you intend to use. Check which installation choices it offers for this computer.

An update is available only for supported earlier builds. If the installer requires a fresh workspace, stop and keep your existing installation until you have a supported way to move your data. Do not delete the folder or its connection files to force a fresh installation.

## Messages after Install, Finish or Remove

### "The installation was not approved. Click Try Again."
- **Why:** the macOS approval (password or Touch ID) was closed, or it timed out.
- **What to do:** click **Try Again** and approve.

### "The installation did not finish. Click Try Again."
### "The installation could not be finished. Click Try Again."
### "Removing did not finish. Click Try Again."
- **What to do:** click **Try Again**. If the same message comes back, restart this computer and open the installer again.
- After a stopped installation, a ZeroOS folder in your home folder also stops Remove. See "After a stopped installation, Remove keeps the ZeroOS folder".

### "The installation stopped before the end. Click Check to finish."
### "The installation did not finish. Click Check or visit the zeroOS FAQ on GitHub."
- **What to do:** click **Check** to see the current state and follow the action it offers. Keep the **ZeroOS** folder and installer records in place.

### "The installation stopped before the end. Click Finish."
- **What to do:** click **Finish**. It completes the installation.

### "Cancelling did not finish. Click Check."
- **What to do:** click **Check** and follow what it shows.

### "The installation was cancelled"
- Nothing was installed. Click **Install** whenever you want to start again.

## When zeroOS cannot start

### "zeroOS cannot start because an installation or update did not finish. zeroOS cannot repair this yet. Your data is safe."
- **What it means:** an earlier install or update stopped half-way, and zeroOS will not start over a half-finished installation.
- **What to do:** do not delete the ZeroOS folder, because your data is in it. Open the zeroOS installer and click **Check**, then follow what it shows. If it shows "An earlier installation or update did not finish", see that entry above.
