# zeroOS v0.1 user manual

[Home](../README.md) · [Install](INSTALL.md) · [Network setup](NETWORK.md) · [FAQ](FAQ.md) · [Known issues](../KNOWN_ISSUES.md)

**Using one Mac?** Start here. You can run Chat, Imagine and Coding locally without a Tailscale account, a phone or a second computer.

## 1. Install and start

1. Check that you have an Apple silicon Mac running macOS 26.2 or later. This preview supports fresh installs only. If you already have a zeroOS workspace, keep it intact and wait for a compatible updater.
2. Get the disk image and checksum from the [v0.1 release](https://github.com/Zer0boros/zeroOS-desktop/releases/tag/v0.1). Follow the [verification and installation steps](INSTALL.md#the-installer).
3. Open **zeroOS** in Applications. Approve your own administrator sign-in on the Mac. Choose **Start** and wait for **READY**. If the interface opens in your browser at `127.0.0.1`, that address points to your own Mac.

**READY** means the service is running. You still need to choose a model before you can chat.

## 2. Send your first message

1. Choose a [compatible Chat model](MODELS.md) from a publisher you trust. Check its license. Keep the downloaded model folder together, including its configuration and tokenizer files.
2. Go to **Settings → Models → Choose folder…** and select the folder containing your models. Use **Refresh models** if you added files later.
3. Find the model under **Models found on this Mac**, check its path and choose **Approve**. Under **Default models**, select it for **Chat**.
4. Open **New chat** and ask “What is 17 plus 26?” You should see a reply containing 43. Try “Now subtract 3 from that result” in the same chat to check context.

If the picker is empty, [check the model format and role](MODELS.md) before downloading more weights. The installer includes Recall’s search model. You supply the generative models.

## 3. Try a task

| I want to… | Steps | Check the result |
| --- | --- | --- |
| Ask about a document | Use the **+** in Chat to attach a file. Ask for one figure and where it appears. | Compare it with the original. Give similar files distinct names. |
| Find an earlier answer | Name a topic from a previous conversation and ask what you decided. Open **Sources**. | Read the cited chat. Recall can miss a second fact. |
| Make a PDF | Ask for a Word document, then immediately ask “Convert the Word document to PDF.” | Open the attachment and inspect the title, numbers and charts. |
| Ask about a picture | Select a **Vision** model, attach an image in Chat and ask about a visible detail. | Compare the answer with the picture. |
| Generate a picture | Select an **Imagine** model, open **Imagine**, choose an available size and describe the scene. | Save and reopen the result. Sizes depend on the model. |

On the 24 GB test Mac, Chat sometimes ran out of memory after image generation. When generation has finished, unload the idle image model in **Models** and retry the message. This keeps the model files on disk.

## 4. Start coding with ZER0

Open **ZER0** after zeroOS is ready. On first use compare the codes in both windows. Approve only if they match. Choose **Coding** and a Coding model. General Chat is shared with zeroOS. Coding has its own history.

Start with a question. For a first edit, choose an empty project folder and ask for a page with a heading. Keep **Review first** selected, inspect the proposed changes and apply only what you expect. Open the resulting file. [More on edits, Undo and reconnecting](ZER0-CODING.md).

## 5. Connect another device or finish for the day

- **Another computer** — follow the [browser setup guide](NETWORK.md). The native iPhone app is distributed separately and is unavailable in this release.
- **Done for now** — save files and finish active jobs. Choose **Shut down** in zeroOS to stop the local service. Closing a browser tab or quitting ZER0 alone leaves the server running.
- **Coming back** — open zeroOS, sign in and wait for **READY**. Choose **Reconnect** in ZER0 if needed. Keep your saved client and workspace.

For startup messages, see the [FAQ](FAQ.md). For limitations, see [how we tested build 224](TESTING.md).
