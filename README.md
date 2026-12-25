[![zeroOS for Apple silicon with a sample hardware dashboard](docs/images/tour/hero.png)](docs/TOUR.md)

<div align="center">

**[Download v0.1 for Apple silicon](https://github.com/Zer0boros/zeroOS-desktop/releases/tag/v0.1) · [Take the visual tour](docs/TOUR.md) · [Read the manual](docs/MANUAL.md)**

[![Apple silicon](https://img.shields.io/badge/macOS-Apple%20silicon-181b22?logo=apple&logoColor=white)](docs/INSTALL.md)
[![Local models](https://img.shields.io/badge/models-local%20MLX-6f42c1)](docs/MODELS.md)
[![Version](https://img.shields.io/badge/preview-v0.1-2563eb)](KNOWN_ISSUES.md)
[![Status](https://img.shields.io/badge/desktop-build%20224-b45309)](docs/BUILD.md)
[![License](https://img.shields.io/badge/license-MIT-15803d)](LICENSE)

[Install](docs/INSTALL.md) · [Network setup](docs/NETWORK.md) · [FAQ](docs/FAQ.md) · [Models](docs/MODELS.md) · [ZER0 Coding](docs/ZER0-CODING.md) · [Known issues](KNOWN_ISSUES.md) · [Roadmap](docs/ROADMAP.md)

</div>

Run Chat, image generation and coding on your own Mac. Choose a model for each task, watch memory and power use, and decide who can use each feature.

**Desktop preview · Fresh installs only · macOS 26.2 or later.** Bring your own generative model weights. [Check compatibility and known issues](KNOWN_ISSUES.md) before installing.

## Inside zeroOS

Select a preview to see the whole window. These examples use sample data, including the hardware readings.

| [Check RAM and swap](docs/TOUR.md#memory) | [Load and switch models](docs/TOUR.md#models) |
| --- | --- |
| [![RAM Police](docs/images/tour/ram-detail.png)](docs/TOUR.md#memory) | [![Model roles and defaults](docs/images/tour/models-detail.png)](docs/TOUR.md#models) |
| [Manage user access](docs/TOUR.md#users-and-access) | [Review code in ZER0](docs/TOUR.md#zer0-coding) |
| [![Users and Access](docs/images/tour/users-detail.png)](docs/TOUR.md#users-and-access) | [![Code review](docs/images/tour/coding-detail.png)](docs/TOUR.md#zer0-coding) |

[**Explore all 11 screens →**](docs/TOUR.md)

## ✨ Highlights

- 💬 **Chat and Reasoning** — pick a model for a conversation and find your way back to it in either app.
- 🎨 **Imagine and Vision** — create an image from a description or ask about a picture you attach.
- 📄 **Documents** — work with Word, Excel, PowerPoint and PDF files. Check the numbers and labels before sharing.
- 🧠 **Projects, Library and Recall** — organize your work, find earlier conversations and inspect the sources behind an answer.
- 🛠️ **ZER0 Coding** — use a separate coding workspace and review proposed changes before applying them.
- 🔒 **Local controls** — choose which folders a project can use and see what needs your approval.

## 🚀 Try v0.1 · Desktop preview

**[Download for Apple silicon · 709 MB](https://github.com/Zer0boros/zeroOS-desktop/releases/download/v0.1/zeroOS-v0.1-macOS-arm64.dmg)** · [SHA-256](https://github.com/Zer0boros/zeroOS-desktop/releases/download/v0.1/zeroOS-v0.1-macOS-arm64.dmg.sha256) · [Installation guide](docs/INSTALL.md)

**Fresh installs only · macOS 26.2 or later.** If you already use zeroOS, keep your apps and workspace until an updater is available.

1. Open the signed disk image and choose **Install**. Approve the installation on your Mac.
2. Open **zeroOS**, unlock it and choose **Start**. Wait for **READY**.
3. Choose a local [Chat model](docs/MODELS.md) in **Settings → Models**. Bring your own generative model weights. The installer includes the small search model for Recall.
4. For coding, open **ZER0** and compare the two codes on first use.

Developers can [build the web interface from source](docs/BUILD.md). The native apps require additional tools and signing inputs.

## 🧪 How did it run?

On an **Apple M5 MacBook Pro with 24 GB of unified memory**, build 224 passed **54 of 78** installed desktop checks. Three failed, 11 were partial, four had mixed results, one was blocked and five remain untested. Browse [all 78 checks and how we tested them](docs/TESTING.md) or jump to [known issues and workarounds](KNOWN_ISSUES.md).

Build 224 adds three experimental [Imagine packages](docs/MODELS.md#imagine-in-build-224) and recognizes some local fine-tunes. It also simplifies the Admin badge and removes build-only files from installer inputs. On the test Mac, unloading an idle Imagine model freed enough memory for Chat to respond again.

## 📚 Learn more

| Guide | What you’ll find |
| --- | --- |
| [User manual](docs/MANUAL.md) | From first launch to your first chat, document, picture and code edit |
| [Network setup](docs/NETWORK.md) | Connect a second computer, check access and troubleshoot connection problems |
| [Frequently asked questions](docs/FAQ.md) | Models, memory, privacy, permissions and startup messages |
| [Features](docs/FEATURES.md) | Things to try with your own files, conversations and images |
| [Install and set up](docs/INSTALL.md) | Requirements, first launch, recovery and current download status |
| [Choosing models](docs/MODELS.md) | Tested models, image formats and memory limits |
| [ZER0 Coding](docs/ZER0-CODING.md) | Ask a question, review an edit and reconnect |
| [Architecture](docs/ARCHITECTURE.md) | How the two apps, local server and model engines fit together |
| [Security and privacy](docs/SECURITY-PRIVACY.md) | Permissions, private access and where data lives |
| [Build from source](docs/BUILD.md) | Offline setup, public tests and native prerequisites |
| [How we tested](docs/TESTING.md) | Test setup, individual results and what changed on retry |
| [Known issues](KNOWN_ISSUES.md) | Test results, workarounds and incomplete checks |
| [Roadmap](docs/ROADMAP.md) | Planned fixes and the tests they need to pass |
| [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) | Development history and how to report a problem |

The repository includes the desktop apps, web interface, server and installer source. Model weights, the native iPhone app, personal data and private signing inputs are excluded from this repository. The native runtime includes a small multilingual E5 model for Recall. You supply your own Chat, Coding, Vision and Imagine models.

## 📄 License

The original zeroOS desktop code is available under the [MIT License](LICENSE). [Third-party components](THIRD-PARTY-NOTICES.md) retain their own licenses. Model publishers set the terms for their weights.
