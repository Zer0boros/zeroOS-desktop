# Contributing to zeroOS

[Project overview](README.md) · [Build and test](docs/BUILD.md) · [Known issues](KNOWN_ISSUES.md)

## Report a problem

Search existing issues first. Include the release tag, Mac chip, memory, macOS version and relevant model family and precision. Give the shortest steps that reproduce the problem with invented content. Describe the result you expected and what actually happened. Say whether a restart changed the outcome.

Keep personal conversations, documents, model files, private logs, account details, comparison codes and keys out of the repository. See [security and privacy](docs/SECURITY-PRIVACY.md).

## Propose a change

Keep the change focused. Explain which workflow it affects and include a regression test where possible. Run the [public source checks](docs/BUILD.md#checking-a-public-source-build). Record checks you could not run, especially those requiring a signed Mac build or a particular model. If introducing a dependency, include its license, notices, offline behavior and device costs.

Do not commit installed dependencies, generated installers, model weights or data from a live workspace.
