<div align="center">

<img src="public/favicon.svg" width="68" height="68" alt="">

# zeroOS

**Your own private AI system, running on your own Mac.**

[![Apple silicon](https://img.shields.io/badge/macOS-Apple%20silicon-181b22?logo=apple&logoColor=white)](docs/INSTALL.md)
[![Local models](https://img.shields.io/badge/models-local%20MLX-6f42c1)](docs/MODELS.md)
[![Version](https://img.shields.io/badge/private-build%20222-2563eb)](KNOWN_ISSUES.md)
[![Status](https://img.shields.io/badge/target-v0.1%20%2F%20223-b45309)](docs/BUILD.md)
[![License](https://img.shields.io/badge/license-MIT-15803d)](LICENSE)

[Features](docs/FEATURES.md) · [Getting started](docs/INSTALL.md) · [Models](docs/MODELS.md) · [ZER0 Coding](docs/ZER0-CODING.md) · [Known issues](KNOWN_ISSUES.md) · [Roadmap](docs/ROADMAP.md)

</div>

Turn an Apple silicon Mac into a personal AI server. Ask questions about your files, turn a table into a chart, generate an image or review a code change. Choose local models for each job and keep your workspace on your Mac.

## ✨ Highlights

- 💬 **Chat and Reasoning** — pick a model for a conversation and find your way back to it in either app.
- 🎨 **Imagine and Vision** — create an image from a description or ask about a picture you attach.
- 📄 **Documents** — work with Word, Excel, PowerPoint and PDF files. Check the numbers and labels before sharing.
- 🧠 **Projects, Library and Recall** — organize your work, find earlier conversations and inspect the sources behind an answer.
- 🛠️ **ZER0 Coding** — use a separate coding workspace and review proposed changes before applying them.
- 🔒 **Local controls** — choose which folders a project can use and see what needs your approval.

## 🚀 Quick start

**This private snapshot contains build 222. Build 223 is planned as the first public release, v0.1.** The [installer status](docs/INSTALL.md#the-installer) explains why there is no public DMG yet. Existing users should keep their current installations and data.

1. Download the [current source ZIP](https://github.com/Zer0boros/zeroOS-desktop/archive/refs/heads/main.zip) and unpack it.
2. Follow the [build guide](docs/BUILD.md) to prepare the locked dependencies. The project defaults to offline npm operation.
3. Run the web build from the extracted folder.

```sh
npm run build
```

This produces web assets. The native apps need additional runtime and signing inputs. If you already have the signed pair, start zeroOS first and wait for **READY** before opening ZER0.

## Install on a Mac

If you already have a signed test installer, **Install** is for a fresh setup and **Check** inspects an existing or interrupted setup. Preserve your workspace. Read the [installer FAQ](docs/FAQ.md) before attempting recovery.

## 🧪 How did it run?

We tested build 222 on a **MacBook Pro with Apple M5, 24 GB unified memory and macOS 27.2.1**. Of 78 desktop checks, **59 passed, 7 failed, 10 were partial and 2 were blocked**. Read [what worked, what failed and what we tried](KNOWN_ISSUES.md).

Imagine currently accepts two verified 4-bit packages. If you have more memory, you still face the same software limitation. [v0.1, build 223](docs/ROADMAP.md) aims to let you bring compatible community models without waiting for each one to be added by name.

## 📚 Learn more

| Guide | What you’ll find |
| --- | --- |
| [Features](docs/FEATURES.md) | Things to try with your own files, conversations and images |
| [Install and set up](docs/INSTALL.md) | Requirements, first launch, recovery and current download status |
| [Choosing models](docs/MODELS.md) | Tested models, image formats and memory limits |
| [ZER0 Coding](docs/ZER0-CODING.md) | Ask a question, review an edit and reconnect |
| [Architecture](docs/ARCHITECTURE.md) | How the two apps, local server and model engines fit together |
| [Security and privacy](docs/SECURITY-PRIVACY.md) | Permissions, private access and where data lives |
| [Build from source](docs/BUILD.md) | Offline setup, public tests and native prerequisites |
| [Known issues](KNOWN_ISSUES.md) | Test results, workarounds and incomplete checks |
| [Roadmap](docs/ROADMAP.md) | Planned fixes and the tests they need to pass |
| [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) | Development history and how to report a problem |

The repository includes the desktop apps, web interface, server and installer source. Model weights, the native iPhone app, personal data and private signing inputs are excluded.

## 📄 License

The original zeroOS desktop code is available under the [MIT License](LICENSE). [Third-party components](THIRD-PARTY-NOTICES.md) retain their own licenses. Model publishers set the terms for their weights.
