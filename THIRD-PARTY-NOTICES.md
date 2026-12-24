# Third-party notices

This inventory covers all 591 package records in `package-lock.json`, including dependencies used only in development and optional packages for other platforms. The private zeroOS project record is excluded.

Versions and declared licenses come from the lockfile. The notice column gives each observed filename relative to its package directory. Preserve the notices supplied with the packages when redistributing dependency files. This source ZIP excludes installed npm packages.

Exact versions and metadata were checked for 511 local packages. One additional optional package was inspected from its integrity-verified cached tarball. The remaining 79 optional packages are listed from lock metadata because their archives were unavailable locally. The cached Tailwind WASM archive also contains package copies without their own lock records. It declares MIT for @emnapi/core 1.11.1, @emnapi/runtime 1.11.1, @emnapi/wasi-threads 1.2.2, @napi-rs/wasm-runtime 1.1.4 and @tybys/wasm-util 0.10.2, and 0BSD for tslib 2.8.1. The three @emnapi packages and tslib carry their own notice files inside that archive.

## Package without a license field

`buffers@0.1.1` is retained via `exceljs → unzipper → binary → buffers`. Its exact installed npm package has no `license` field or license text. Original author James Halliday declared MIT/X11 for the upstream project, and Debian records MIT for its 0.1.1 source package. This upstream attribution is separate from the metadata omission in the npm release. [Original author’s license commit](https://github.com/bitpay/node-buffers/commit/1b745ee35d33eb166e15ef1866073a07c6d7de87), [Debian 0.1.1 source notice](https://sources.debian.org/copyright/license/node-buffers/0.1.1-2/), [npm package record](https://www.npmjs.com/package/buffers).

The `buffers` runtime code matches the original author’s MIT/X11 release. The following notice uses the copyright holder, year and MIT terms recorded for the upstream files in Debian’s 0.1.1 package.

~~~text
Copyright (c) 2015 James Halliday

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
~~~

## Supplemental npm notices

The six packages below ship without a standalone license file in their npm archives. The links point to local copies for offline reading. The inventory at the end of this file records the original package contents.

- [binary 0.3.0](docs/third-party/npm/binary-chainsaw-MIT.txt) and [chainsaw 0.1.0](docs/third-party/npm/binary-chainsaw-MIT.txt) both name James Halliday as author. The [binary release](https://registry.npmjs.org/binary/0.3.0) declares MIT and the [chainsaw release](https://registry.npmjs.org/chainsaw/0.1.0) declares MIT/X11. We include the [standard MIT terms](https://opensource.org/license/mit). [Debian’s chainsaw record](https://sources.debian.org/data/main/n/node-chainsaw/0.1.0-5/debian/copyright) identifies the Expat license and explains its attribution. Neither archive includes a copyright line.
- [https 1.0.0](docs/third-party/npm/https-ISC.txt) consists only of [package metadata](https://registry.npmjs.org/https/1.0.0). It credits hardus van der berg and declares ISC. We supply the [standard ISC terms](https://opensource.org/license/isc). This entry concerns the npm package. Node.js has its own notice below.
- [natural-compare 1.4.0](docs/third-party/npm/natural-compare-MIT.txt) carries the attribution “Copyright (c) 2012-2015 Lauri Rooden” in the [release README](https://github.com/litejs/natural-compare-lite/blob/eec83eee67cfac84d6db30cdd65363f155673770/README.md). We include the [author’s MIT text](https://lauri.rooden.ee/mit-license.txt) verbatim.
- [react-remove-scroll-bar 2.3.8](docs/third-party/npm/react-remove-scroll-bar-2025-LICENSE) declares MIT and names Anton Korzunov. We include the [upstream MIT notice added after 2.3.8](https://github.com/theKashey/react-remove-scroll-bar/blob/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE) verbatim. Its 2025 date belongs to that later notice.
- [saxes 5.0.1](docs/third-party/npm/saxes-5.0.1-LICENSE) includes the complete [upstream license at the 5.0.1 tag](https://github.com/lddubeau/saxes/blob/6ef6a275b20f19cb67808daf0d8f64e06aaf5b0e/LICENSE) here, including the original credits and historical license text.

## jszip 3.10.2

**zeroOS uses JSZip under the MIT option.** The selected notice from JSZip’s exact package distribution follows.

The MIT License
===============

Copyright (c) 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## pdf-lib 1.17.1

MIT License

Copyright (c) 2019 Andrew Dillon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## docx 9.16.0

The MIT License (MIT)

Copyright (c) 2016 Dolan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## exceljs 4.4.0

The MIT License (MIT)

Copyright (c) 2014-2019 Guyon Roche

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## pptxgenjs 4.0.1

The MIT License (MIT)

Copyright (c) 2015-2022 Brent Ely

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Liberation Sans 2.1.5

The PDF renderer embeds the unmodified Liberation Sans Regular and Bold fonts supplied with LibreOffice under the SIL Open Font License 1.1. The notice credits Google Corporation and Red Hat, Inc., and preserves their reserved font names. [Full SIL OFL 1.1 license](server/document-fonts/LICENSE-OFL-1.1.txt), [font provenance](server/document-fonts/NOTICE.md).

## PDF fallback fonts

The [font notices](server/document-fonts/NOTICE.md) and [source records with checksums](server/document-fonts/SOURCES.md) cover the bundled fonts. The Noto faces have individual notices for [Noto Sans](server/document-fonts/OFL-NotoSans.txt), [Noto Sans Math](server/document-fonts/OFL-NotoSansMath.txt), [Noto Emoji](server/document-fonts/OFL-NotoEmoji.txt), [Japanese](server/document-fonts/OFL-NotoSansJP.txt), [Korean](server/document-fonts/OFL-NotoSansKR.txt), [Simplified Chinese](server/document-fonts/OFL-NotoSansSC.txt) and [Traditional Chinese](server/document-fonts/OFL-NotoSansTC.txt).

## Coding review

ZER0 adapts review rules from [Gentle-AI](docs/licenses/coding-review-risk-MIT.txt) and security checks from [AgentShield](docs/licenses/coding-security-AgentShield-MIT.txt).

## Network helpers and image generation

- The [P3 helper build notes](docs/third-party/p3-go/ORIGIN.md) identify the [Go 1.27.4 license](docs/third-party/p3-go/dependency-notices/Go1.27.4-LICENSE) and the [module notice inventory](docs/third-party/p3-go/dependency-notices/inventory.json).
- Caddy 2.11.7 includes a [license](docs/third-party/caddy-2.11.7/LICENSE) and [source record](docs/third-party/caddy-2.11.7/ORIGIN.md).
- SimpleWebAuthn Server 14.0.3 includes a [license](docs/third-party/simplewebauthn-14.0.3/@simplewebauthn__server-LICENSE.md) and [dependency record](docs/third-party/simplewebauthn-14.0.3/ORIGIN.json).
- For mflux 0.19.1, see the [upstream license](docs/third-party/mflux-0.19.1/LICENSE) and [notes on the local import changes](docs/third-party/mflux-0.19.1/README.md).

## Mac runtime and archive reader

- The bundled Node.js v24.19.0 runtime uses the complete [upstream distribution notice](docs/third-party/node-24.19.0/LICENSE), including notices for its dependencies. The arm64 input in scripts/installer_release_native.py matches the binary in the [official macOS distribution](https://nodejs.org/dist/v24.19.0/) before signing.
- The offline archive helper links libarchive 3.8.9. See the [distribution notice](docs/third-party/libarchive-3.8.9/COPYING) and [component notices](docs/third-party/libarchive-3.8.9/COMPONENTS.txt) from [upstream v3.8.9](https://github.com/libarchive/libarchive/tree/v3.8.9). The original source and helper digests are recorded in server/archiveEngine.lock.json. The build recipe is scripts/build-archive-engine.sh.

## Packaged Python runtime

See the [Python runtime notices and per-crate licence index](docs/third-party/python-runtime/README.md). These supplement the individual licences included with the locked runtime.

## multilingual-e5-small, revision 614241f622f53c4eeff9890bdc4f31cfecc418b3 (built-in Recall model)

zeroOS ships the nine model files of `intfloat/multilingual-e5-small` at the revision above, unmodified, in `models/recall/multilingual-e5-small-614241f622f53c4eeff9890bdc4f31cfecc418b3/` of the release (weights, configuration, tokenizer and SentencePiece files; the pinned list with sizes and SHA-256 is `SEMANTIC_MODEL_FILES` in `server/semanticExecution.ts`). The model card's README is not shipped. The model card declares the MIT License (`license: mit`); the model repository has no separate license file and states no copyright line. Attribution, as given in the model card's citation: Liang Wang, Nan Yang, Xiaolong Huang, Linjun Yang, Rangan Majumder and Furu Wei, "Multilingual E5 Text Embeddings: A Technical Report", arXiv:2402.05672, 2024. zeroOS runs the model with its own MLX encoder (`server/semanticRecallEncoder.py`); no third-party code is copied.

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## npm lockfile inventory

| Lockfile location | Version | Dependency scope | Declared license | Package notice observed |
| --- | --- | --- | --- | --- |
| `node_modules/@babel/code-frame` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/compat-data` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/core` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/generator` | 7.29.8 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-compilation-targets` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-globals` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-module-imports` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-module-transforms` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-plugin-utils` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-string-parser` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-validator-identifier` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helper-validator-option` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/helpers` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/parser` | 7.29.8 | dev | MIT | `LICENSE` |
| `node_modules/@babel/plugin-transform-react-jsx-self` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/plugin-transform-react-jsx-source` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/runtime` | 7.29.7 | runtime | MIT | `LICENSE` |
| `node_modules/@babel/template` | 7.29.7 | dev | MIT | `LICENSE` |
| `node_modules/@babel/traverse` | 7.29.8 | dev | MIT | `LICENSE` |
| `node_modules/@babel/types` | 7.29.8 | dev | MIT | `LICENSE` |
| `node_modules/@cacheable/memory` | 2.2.0 | dev | MIT | `LICENSE` |
| `node_modules/@cacheable/utils` | 2.5.0 | dev | MIT | `LICENSE` |
| `node_modules/@esbuild/aix-ppc64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/android-arm` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/android-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/android-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/darwin-arm64` | 0.28.2 | dev, optional | MIT | No top-level notice observed |
| `node_modules/@esbuild/darwin-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/freebsd-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/freebsd-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-arm` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-ia32` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-loong64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-mips64el` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-ppc64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-riscv64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-s390x` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/linux-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/netbsd-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/netbsd-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/openbsd-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/openbsd-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/openharmony-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/sunos-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/win32-arm64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/win32-ia32` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@esbuild/win32-x64` | 0.28.2 | dev, optional | MIT | Lock metadata only |
| `node_modules/@eslint-community/eslint-utils` | 4.10.1 | dev | MIT | `LICENSE` |
| `node_modules/@eslint-community/eslint-utils/node_modules/eslint-visitor-keys` | 3.4.3 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@eslint-community/regexpp` | 4.12.2 | dev | MIT | `LICENSE` |
| `node_modules/@eslint/config-array` | 0.23.5 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@eslint/config-helpers` | 0.7.0 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@eslint/core` | 1.2.1 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@eslint/js` | 10.0.1 | dev | MIT | `LICENSE` |
| `node_modules/@eslint/object-schema` | 3.0.5 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@eslint/plugin-kit` | 0.7.3 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@fast-csv/format` | 4.3.5 | runtime | MIT | `LICENSE` |
| `node_modules/@fast-csv/format/node_modules/@types/node` | 14.18.63 | runtime | MIT | `LICENSE` |
| `node_modules/@fast-csv/parse` | 4.3.6 | runtime | MIT | `LICENSE` |
| `node_modules/@fast-csv/parse/node_modules/@types/node` | 14.18.63 | runtime | MIT | `LICENSE` |
| `node_modules/@floating-ui/core` | 1.8.0 | runtime | MIT | `LICENSE` |
| `node_modules/@floating-ui/dom` | 1.8.0 | runtime | MIT | `LICENSE` |
| `node_modules/@floating-ui/react-dom` | 2.1.9 | runtime | MIT | `LICENSE` |
| `node_modules/@floating-ui/utils` | 0.2.12 | runtime | MIT | `LICENSE` |
| `node_modules/@hexagon/base64` | 1.1.28 | runtime | MIT | `LICENSE` |
| `node_modules/@humanfs/core` | 0.19.2 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@humanfs/node` | 0.16.8 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@humanfs/types` | 0.15.0 | dev | Apache-2.0 | No top-level notice observed |
| `node_modules/@humanwhocodes/module-importer` | 1.0.1 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@humanwhocodes/retry` | 0.4.3 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/@jridgewell/gen-mapping` | 0.3.13 | dev | MIT | `LICENSE` |
| `node_modules/@jridgewell/remapping` | 2.3.5 | dev | MIT | `LICENSE` |
| `node_modules/@jridgewell/resolve-uri` | 3.1.2 | dev | MIT | `LICENSE` |
| `node_modules/@jridgewell/sourcemap-codec` | 1.6.0 | dev | MIT | `LICENSE` |
| `node_modules/@jridgewell/trace-mapping` | 0.3.31 | dev | MIT | `LICENSE` |
| `node_modules/@keyv/bigmap` | 1.3.1 | dev | MIT | `LICENSE` |
| `node_modules/@keyv/serialize` | 1.1.1 | dev | MIT | `LICENSE` |
| `node_modules/@levischuck/tiny-cbor` | 0.2.11 | runtime | MIT | `LICENSE` |
| `node_modules/@napi-rs/canvas` | 1.0.9 | optional | MIT | `LICENSE` |
| `node_modules/@napi-rs/canvas-android-arm64` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-darwin-arm64` | 1.0.9 | optional | MIT | No top-level notice observed |
| `node_modules/@napi-rs/canvas-darwin-x64` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-linux-arm-gnueabihf` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-linux-arm64-gnu` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-linux-arm64-musl` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-linux-riscv64-gnu` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-linux-x64-gnu` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-linux-x64-musl` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-win32-arm64-msvc` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@napi-rs/canvas-win32-x64-msvc` | 1.0.9 | optional | MIT | Lock metadata only |
| `node_modules/@oxc-project/types` | 0.148.0 | dev | MIT | `LICENSE` |
| `node_modules/@pdf-lib/standard-fonts` | 1.0.0 | runtime | MIT | `LICENSE.md` |
| `node_modules/@pdf-lib/upng` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-android` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-asym-key` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-cms` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-csr` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-ecc` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-pfx` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-pkcs8` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-pkcs9` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-rsa` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-schema` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-x509` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-x509-attr` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/asn1-x509-post-quantum` | 2.11.1 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/utils` | 2.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/@peculiar/x509` | 2.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/number` | 1.1.3 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/primitive` | 1.1.7 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-arrow` | 1.1.15 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-collection` | 1.1.15 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-compose-refs` | 1.1.5 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-context` | 1.2.2 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-dialog` | 1.1.23 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-direction` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-dismissable-layer` | 1.1.19 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-dropdown-menu` | 2.1.24 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-focus-guards` | 1.1.6 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-focus-scope` | 1.1.16 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-id` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-label` | 2.1.15 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-menu` | 2.1.24 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-popper` | 1.3.7 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-portal` | 1.1.17 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-presence` | 1.1.10 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-primitive` | 2.1.10 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-progress` | 1.1.16 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-roving-focus` | 1.1.19 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-scroll-area` | 1.2.18 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-separator` | 1.1.15 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-slot` | 1.3.3 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-switch` | 1.3.7 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-tabs` | 1.1.21 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-tooltip` | 1.2.16 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-callback-ref` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-controllable-state` | 1.2.6 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-effect-event` | 0.0.5 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-is-hydrated` | 0.1.3 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-layout-effect` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-rect` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-use-size` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/react-visually-hidden` | 1.2.11 | runtime | MIT | `LICENSE` |
| `node_modules/@radix-ui/rect` | 1.1.3 | runtime | MIT | `LICENSE` |
| `node_modules/@rolldown/binding-android-arm-eabi` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-android-arm64` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-darwin-arm64` | 1.2.7 | dev, optional | MIT | No top-level notice observed |
| `node_modules/@rolldown/binding-darwin-x64` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-freebsd-x64` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-arm-gnueabihf` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-arm64-gnu` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-arm64-musl` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-ppc64-gnu` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-s390x-gnu` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-x64-gnu` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-linux-x64-musl` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-openharmony-arm64` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-win32-arm64-msvc` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/binding-win32-x64-msvc` | 1.2.7 | dev, optional | MIT | Lock metadata only |
| `node_modules/@rolldown/pluginutils` | 1.0.0-rc.3 | dev | MIT | `LICENSE` |
| `node_modules/@simplewebauthn/server` | 14.0.3 | runtime | MIT | `LICENSE.md` |
| `node_modules/@tailwindcss/node` | 4.3.3 | dev | MIT | `LICENSE` |
| `node_modules/@tailwindcss/oxide` | 4.3.3 | dev | MIT | `LICENSE` |
| `node_modules/@tailwindcss/oxide-android-arm64` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-darwin-arm64` | 4.3.3 | dev, optional | MIT | `LICENSE` |
| `node_modules/@tailwindcss/oxide-darwin-x64` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-freebsd-x64` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-linux-arm-gnueabihf` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-linux-arm64-gnu` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-linux-arm64-musl` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-linux-x64-gnu` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-linux-x64-musl` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-wasm32-wasi` | 4.3.3 | dev, optional | MIT | Cached tarball · no top-level notice observed |
| `node_modules/@tailwindcss/oxide-win32-arm64-msvc` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/oxide-win32-x64-msvc` | 4.3.3 | dev, optional | MIT | Lock metadata only |
| `node_modules/@tailwindcss/vite` | 4.3.3 | dev | MIT | `LICENSE` |
| `node_modules/@types/babel__core` | 7.20.5 | dev | MIT | `LICENSE` |
| `node_modules/@types/babel__generator` | 7.27.0 | dev | MIT | `LICENSE` |
| `node_modules/@types/babel__template` | 7.4.4 | dev | MIT | `LICENSE` |
| `node_modules/@types/babel__traverse` | 7.28.0 | dev | MIT | `LICENSE` |
| `node_modules/@types/d3-array` | 3.2.2 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-color` | 3.1.3 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-ease` | 3.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-interpolate` | 3.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-path` | 3.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-scale` | 4.0.9 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-shape` | 3.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-time` | 3.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/@types/d3-timer` | 3.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/@types/esrecurse` | 4.3.1 | dev | MIT | `LICENSE` |
| `node_modules/@types/estree` | 1.0.9 | dev | MIT | `LICENSE` |
| `node_modules/@types/json-schema` | 7.0.15 | dev | MIT | `LICENSE` |
| `node_modules/@types/node` | 22.20.1 | runtime | MIT | `LICENSE` |
| `node_modules/@types/react` | 19.2.18 | dev/optional | MIT | `LICENSE` |
| `node_modules/@types/react-dom` | 19.2.7 | dev/optional | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/eslint-plugin` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/eslint-plugin/node_modules/ignore` | 7.0.9 | dev | MIT | `LICENSE-MIT` |
| `node_modules/@typescript-eslint/parser` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/project-service` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/scope-manager` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/tsconfig-utils` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/type-utils` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/types` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/typescript-estree` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/typescript-estree/node_modules/semver` | 7.8.5 | dev | ISC | `LICENSE` |
| `node_modules/@typescript-eslint/utils` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@typescript-eslint/visitor-keys` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/@vitejs/plugin-react` | 5.2.0 | dev | MIT | `LICENSE` |
| `node_modules/acorn` | 8.18.0 | dev | MIT | `LICENSE` |
| `node_modules/acorn-jsx` | 5.3.2 | dev | MIT | `LICENSE` |
| `node_modules/ajv` | 6.15.0 | dev | MIT | `LICENSE` |
| `node_modules/archiver` | 5.3.2 | runtime | MIT | `LICENSE` |
| `node_modules/archiver-utils` | 2.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/archiver-utils/node_modules/isarray` | 1.0.0 | runtime | MIT | No top-level notice observed |
| `node_modules/archiver-utils/node_modules/readable-stream` | 2.3.8 | runtime | MIT | `LICENSE` |
| `node_modules/archiver-utils/node_modules/safe-buffer` | 5.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/archiver-utils/node_modules/string_decoder` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/aria-hidden` | 1.2.6 | runtime | MIT | `LICENSE` |
| `node_modules/array-buffer-byte-length` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/arraybuffer.prototype.slice` | 1.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/asn1js` | 3.1.0 | runtime | BSD-3-Clause | `LICENSE` |
| `node_modules/async` | 3.2.6 | runtime | MIT | `LICENSE` |
| `node_modules/async-function` | 1.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/available-typed-arrays` | 1.0.7 | runtime | MIT | `LICENSE` |
| `node_modules/balanced-match` | 4.0.4 | dev | MIT | `LICENSE.md` |
| `node_modules/base64-js` | 1.5.1 | runtime | MIT | `LICENSE` |
| `node_modules/baseline-browser-mapping` | 2.11.21 | dev | Apache-2.0 | `LICENSE.txt` |
| `node_modules/big-integer` | 1.6.52 | runtime | Unlicense | `LICENSE` |
| `node_modules/binary` | 0.3.0 | runtime | MIT | No top-level notice observed |
| `node_modules/bl` | 4.1.0 | runtime | MIT | `LICENSE.md` |
| `node_modules/bluebird` | 3.4.7 | runtime | MIT | `LICENSE` |
| `node_modules/brace-expansion` | 5.0.9 | dev | MIT | `LICENSE` |
| `node_modules/browserslist` | 4.28.9 | dev | MIT | `LICENSE` |
| `node_modules/buffer` | 5.7.1 | runtime | MIT | `LICENSE` |
| `node_modules/buffer-crc32` | 0.2.13 | runtime | MIT | `LICENSE` |
| `node_modules/buffer-indexof-polyfill` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/buffers` | 0.1.1 | runtime | None declared · see upstream MIT/X11 evidence | No license field or bundled notice |
| `node_modules/cacheable` | 2.5.0 | dev | MIT | `LICENSE` |
| `node_modules/call-bind` | 1.0.9 | runtime | MIT | `LICENSE` |
| `node_modules/call-bind-apply-helpers` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/call-bound` | 1.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/caniuse-lite` | 1.0.30001810 | dev | CC-BY-4.0 | `LICENSE` |
| `node_modules/chainsaw` | 0.1.0 | runtime | MIT/X11 | No top-level notice observed |
| `node_modules/class-variance-authority` | 0.7.1 | runtime | Apache-2.0 | `LICENSE` |
| `node_modules/clsx` | 2.1.1 | runtime | MIT | `license` |
| `node_modules/compress-commons` | 4.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/concat-map` | 0.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/convert-source-map` | 2.0.0 | dev | MIT | `LICENSE` |
| `node_modules/core-util-is` | 1.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/crc-32` | 1.2.2 | runtime | Apache-2.0 | `LICENSE` |
| `node_modules/crc32-stream` | 4.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/cross-spawn` | 7.0.6 | dev | MIT | `LICENSE` |
| `node_modules/csstype` | 3.2.3 | runtime | MIT | `LICENSE` |
| `node_modules/d3-array` | 3.2.4 | runtime | ISC | `LICENSE` |
| `node_modules/d3-color` | 3.1.1 | runtime | ISC | `LICENSE` |
| `node_modules/d3-ease` | 3.0.2 | runtime | BSD-3-Clause | `LICENSE` |
| `node_modules/d3-format` | 3.1.3 | runtime | ISC | `LICENSE` |
| `node_modules/d3-interpolate` | 3.0.2 | runtime | ISC | `LICENSE` |
| `node_modules/d3-path` | 3.1.1 | runtime | ISC | `LICENSE` |
| `node_modules/d3-scale` | 4.0.3 | runtime | ISC | `LICENSE` |
| `node_modules/d3-shape` | 3.2.0 | runtime | ISC | `LICENSE` |
| `node_modules/d3-time` | 3.1.1 | runtime | ISC | `LICENSE` |
| `node_modules/d3-time-format` | 4.1.1 | runtime | ISC | `LICENSE` |
| `node_modules/d3-timer` | 3.0.2 | runtime | ISC | `LICENSE` |
| `node_modules/data-view-buffer` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/data-view-byte-length` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/data-view-byte-offset` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/dayjs` | 1.11.23 | runtime | MIT | `LICENSE` |
| `node_modules/debug` | 4.4.3 | dev | MIT | `LICENSE` |
| `node_modules/decimal.js-light` | 2.5.1 | runtime | MIT | `LICENCE.md` |
| `node_modules/deep-is` | 0.1.4 | dev | MIT | `LICENSE` |
| `node_modules/define-data-property` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/define-properties` | 1.2.1 | runtime | MIT | `LICENSE` |
| `node_modules/detect-libc` | 2.1.2 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/detect-node-es` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/docx` | 9.16.0 | runtime | MIT | `LICENSE` |
| `node_modules/docx/node_modules/@types/node` | 26.6.6 | runtime | MIT | `LICENSE` |
| `node_modules/docx/node_modules/nanoid` | 6.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/docx/node_modules/undici-types` | 8.9.0 | runtime | MIT | `LICENSE` |
| `node_modules/dom-helpers` | 5.2.1 | runtime | MIT | `LICENSE` |
| `node_modules/dunder-proto` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/duplexer2` | 0.1.4 | runtime | BSD-3-Clause | `LICENSE.md` |
| `node_modules/duplexer2/node_modules/isarray` | 1.0.0 | runtime | MIT | No top-level notice observed |
| `node_modules/duplexer2/node_modules/readable-stream` | 2.3.8 | runtime | MIT | `LICENSE` |
| `node_modules/duplexer2/node_modules/safe-buffer` | 5.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/duplexer2/node_modules/string_decoder` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/electron-to-chromium` | 1.5.422 | dev | ISC | `LICENSE` |
| `node_modules/end-of-stream` | 1.4.5 | runtime | MIT | `LICENSE` |
| `node_modules/enhanced-resolve` | 5.24.5 | dev | MIT | `LICENSE` |
| `node_modules/es-abstract` | 1.24.2 | runtime | MIT | `LICENSE` |
| `node_modules/es-abstract-get` | 1.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/es-define-property` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/es-errors` | 1.3.0 | runtime | MIT | `LICENSE` |
| `node_modules/es-object-atoms` | 1.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/es-set-tostringtag` | 2.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/es-to-primitive` | 1.3.4 | runtime | MIT | `LICENSE` |
| `node_modules/esbuild` | 0.28.2 | dev | MIT | `LICENSE.md` |
| `node_modules/escalade` | 3.2.0 | dev | MIT | `license` |
| `node_modules/escape-string-regexp` | 4.0.0 | dev | MIT | `license` |
| `node_modules/eslint` | 10.10.0 | dev | MIT | `LICENSE` |
| `node_modules/eslint-plugin-react-hooks` | 7.1.1 | dev | MIT | `LICENSE` |
| `node_modules/eslint-scope` | 9.1.2 | dev | BSD-2-Clause | `LICENSE` |
| `node_modules/eslint-visitor-keys` | 5.0.1 | dev | Apache-2.0 | `LICENSE` |
| `node_modules/espree` | 11.2.0 | dev | BSD-2-Clause | `LICENSE` |
| `node_modules/esquery` | 1.7.0 | dev | BSD-3-Clause | `license.txt` |
| `node_modules/esrecurse` | 4.3.0 | dev | BSD-2-Clause | No top-level notice observed |
| `node_modules/estraverse` | 5.3.0 | dev | BSD-2-Clause | `LICENSE.BSD` |
| `node_modules/esutils` | 2.0.3 | dev | BSD-2-Clause | `LICENSE.BSD` |
| `node_modules/eventemitter3` | 4.0.7 | runtime | MIT | `LICENSE` |
| `node_modules/exceljs` | 4.4.0 | runtime | MIT | `LICENSE` |
| `node_modules/fast-csv` | 4.3.6 | runtime | MIT | `LICENSE` |
| `node_modules/fast-deep-equal` | 3.1.3 | dev | MIT | `LICENSE` |
| `node_modules/fast-equals` | 5.4.2 | runtime | MIT | `LICENSE` |
| `node_modules/fast-json-stable-stringify` | 2.1.0 | dev | MIT | `LICENSE` |
| `node_modules/fast-levenshtein` | 2.0.6 | dev | MIT | `LICENSE.md` |
| `node_modules/fdir` | 6.5.0 | dev | MIT | `LICENSE` |
| `node_modules/fflate` | 0.8.3 | runtime | MIT | `LICENSE` |
| `node_modules/file-entry-cache` | 11.1.5 | dev | MIT | `LICENSE` |
| `node_modules/find-up` | 5.0.0 | dev | MIT | `license` |
| `node_modules/flat-cache` | 6.1.23 | dev | MIT | `LICENSE` |
| `node_modules/flatted` | 3.4.4 | dev | ISC | `LICENSE` |
| `node_modules/for-each` | 0.3.5 | runtime | MIT | `LICENSE` |
| `node_modules/fs-constants` | 1.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/fs.realpath` | 1.0.0 | runtime | ISC | `LICENSE` |
| `node_modules/fsevents` | 2.3.3 | dev, optional | MIT | `LICENSE` |
| `node_modules/fstream` | 1.0.12 | runtime | ISC | `LICENSE` |
| `node_modules/function-bind` | 1.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/function.prototype.name` | 1.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/functions-have-names` | 1.2.3 | runtime | MIT | `LICENSE` |
| `node_modules/generator-function` | 2.0.1 | runtime | MIT | `LICENSE.md` |
| `node_modules/gensync` | 1.0.0-beta.2 | dev | MIT | `LICENSE` |
| `node_modules/get-intrinsic` | 1.3.0 | runtime | MIT | `LICENSE` |
| `node_modules/get-nonce` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/get-proto` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/get-symbol-description` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/glob` | 7.2.3 | runtime | ISC | `LICENSE` |
| `node_modules/glob-parent` | 6.0.2 | dev | ISC | `LICENSE` |
| `node_modules/glob/node_modules/balanced-match` | 1.0.2 | runtime | MIT | `LICENSE.md` |
| `node_modules/glob/node_modules/brace-expansion` | 1.1.22 | runtime | MIT | `LICENSE` |
| `node_modules/glob/node_modules/minimatch` | 3.1.5 | runtime | ISC | `LICENSE` |
| `node_modules/globalthis` | 1.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/gopd` | 1.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/graceful-fs` | 4.2.11 | runtime | ISC | `LICENSE` |
| `node_modules/has-bigints` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/has-property-descriptors` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/has-proto` | 1.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/has-symbols` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/has-tostringtag` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/hashery` | 1.5.1 | dev | MIT | `LICENSE` |
| `node_modules/hasown` | 2.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/hermes-estree` | 0.25.1 | dev | MIT | `LICENSE` |
| `node_modules/hermes-parser` | 0.25.1 | dev | MIT | `LICENSE` |
| `node_modules/hookified` | 1.15.1 | dev | MIT | `LICENSE` |
| `node_modules/https` | 1.0.0 | runtime | ISC | No top-level notice observed |
| `node_modules/ieee754` | 1.2.1 | runtime | BSD-3-Clause | `LICENSE` |
| `node_modules/ignore` | 5.3.2 | dev | MIT | `LICENSE-MIT` |
| `node_modules/image-size` | 1.2.1 | runtime | MIT | `LICENSE` |
| `node_modules/immediate` | 3.0.6 | runtime | MIT | `LICENSE.txt` |
| `node_modules/imurmurhash` | 0.1.4 | dev | MIT | No top-level notice observed |
| `node_modules/inflight` | 1.0.6 | runtime | ISC | `LICENSE` |
| `node_modules/inherits` | 2.0.4 | runtime | ISC | `LICENSE` |
| `node_modules/internal-slot` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/internmap` | 2.0.3 | runtime | ISC | `LICENSE` |
| `node_modules/is-array-buffer` | 3.0.5 | runtime | MIT | `LICENSE` |
| `node_modules/is-async-function` | 2.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-bigint` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/is-boolean-object` | 1.2.2 | runtime | MIT | `LICENSE` |
| `node_modules/is-callable` | 1.2.7 | runtime | MIT | `LICENSE` |
| `node_modules/is-data-view` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/is-date-object` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/is-document.all` | 1.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/is-extglob` | 2.1.1 | dev | MIT | `LICENSE` |
| `node_modules/is-finalizationregistry` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-generator-function` | 1.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/is-glob` | 4.0.3 | dev | MIT | `LICENSE` |
| `node_modules/is-map` | 2.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/is-negative-zero` | 2.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/is-number-object` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-regex` | 1.2.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-set` | 2.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/is-shared-array-buffer` | 1.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/is-string` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-symbol` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-typed-array` | 1.1.15 | runtime | MIT | `LICENSE` |
| `node_modules/is-weakmap` | 2.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/is-weakref` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/is-weakset` | 2.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/isarray` | 2.0.5 | runtime | MIT | `LICENSE` |
| `node_modules/isexe` | 2.0.0 | dev | ISC | `LICENSE` |
| `node_modules/jiti` | 2.7.0 | dev | MIT | `LICENSE` |
| `node_modules/js-tokens` | 4.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/jsesc` | 3.1.0 | dev | MIT | `LICENSE-MIT.txt` |
| `node_modules/json-schema-traverse` | 0.4.1 | dev | MIT | `LICENSE` |
| `node_modules/json-stable-stringify-without-jsonify` | 1.0.1 | dev | MIT | `LICENSE` |
| `node_modules/json5` | 2.2.3 | dev | MIT | `LICENSE.md` |
| `node_modules/jszip` | 3.10.2 | runtime | (MIT OR GPL-3.0-or-later) · **MIT selected** | `LICENSE.markdown` |
| `node_modules/jszip/node_modules/isarray` | 1.0.0 | runtime | MIT | No top-level notice observed |
| `node_modules/jszip/node_modules/readable-stream` | 2.3.8 | runtime | MIT | `LICENSE` |
| `node_modules/jszip/node_modules/safe-buffer` | 5.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/jszip/node_modules/string_decoder` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/keyv` | 5.6.0 | dev | MIT | `LICENSE` |
| `node_modules/lazystream` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/lazystream/node_modules/isarray` | 1.0.0 | runtime | MIT | No top-level notice observed |
| `node_modules/lazystream/node_modules/readable-stream` | 2.3.8 | runtime | MIT | `LICENSE` |
| `node_modules/lazystream/node_modules/safe-buffer` | 5.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/lazystream/node_modules/string_decoder` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/levn` | 0.4.1 | dev | MIT | `LICENSE` |
| `node_modules/lie` | 3.3.0 | runtime | MIT | `license.md` |
| `node_modules/lightningcss` | 1.32.0 | dev | MPL-2.0 | `LICENSE` |
| `node_modules/lightningcss-android-arm64` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-darwin-arm64` | 1.32.0 | dev, optional | MPL-2.0 | `LICENSE` |
| `node_modules/lightningcss-darwin-x64` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-freebsd-x64` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-linux-arm-gnueabihf` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-linux-arm64-gnu` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-linux-arm64-musl` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-linux-x64-gnu` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-linux-x64-musl` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-win32-arm64-msvc` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/lightningcss-win32-x64-msvc` | 1.32.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/listenercount` | 1.0.1 | runtime | ISC | `LICENSE.md` |
| `node_modules/locate-path` | 6.0.0 | dev | MIT | `license` |
| `node_modules/lodash` | 4.18.1 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.defaults` | 4.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.difference` | 4.5.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.escaperegexp` | 4.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.flatten` | 4.4.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.groupby` | 4.6.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.isboolean` | 3.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.isequal` | 4.5.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.isfunction` | 3.0.9 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.isnil` | 4.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.isplainobject` | 4.0.6 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.isundefined` | 3.0.1 | runtime | MIT | `LICENSE.txt` |
| `node_modules/lodash.union` | 4.6.0 | runtime | MIT | `LICENSE` |
| `node_modules/lodash.uniq` | 4.5.0 | runtime | MIT | `LICENSE` |
| `node_modules/loose-envify` | 1.4.0 | runtime | MIT | `LICENSE` |
| `node_modules/lru-cache` | 5.1.1 | dev | ISC | `LICENSE` |
| `node_modules/lucide-react` | 0.510.0 | runtime | ISC | `LICENSE` |
| `node_modules/magic-string` | 0.30.21 | dev | MIT | `LICENSE` |
| `node_modules/math-intrinsics` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/minimatch` | 10.2.6 | dev | BlueOak-1.0.0 | `LICENSE.md` |
| `node_modules/minimist` | 1.2.8 | runtime | MIT | `LICENSE` |
| `node_modules/mkdirp` | 0.5.6 | runtime | MIT | `LICENSE` |
| `node_modules/ms` | 2.1.3 | dev | MIT | `license.md` |
| `node_modules/nanoid` | 3.3.18 | dev | MIT | `LICENSE` |
| `node_modules/natural-compare` | 1.4.0 | dev | MIT | No top-level notice observed |
| `node_modules/node-releases` | 2.0.54 | dev | MIT | `LICENSE` |
| `node_modules/normalize-path` | 3.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/object-assign` | 4.1.1 | runtime | MIT | `license` |
| `node_modules/object-inspect` | 1.14.0 | runtime | MIT | `LICENSE` |
| `node_modules/object-keys` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/object.assign` | 4.1.7 | runtime | MIT | `LICENSE` |
| `node_modules/once` | 1.4.0 | runtime | ISC | `LICENSE` |
| `node_modules/optionator` | 0.9.4 | dev | MIT | `LICENSE` |
| `node_modules/own-keys` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/p-limit` | 3.1.0 | dev | MIT | `license` |
| `node_modules/p-locate` | 5.0.0 | dev | MIT | `license` |
| `node_modules/pako` | 1.0.11 | runtime | (MIT AND Zlib) | `LICENSE` |
| `node_modules/path-exists` | 4.0.0 | dev | MIT | `license` |
| `node_modules/path-is-absolute` | 1.0.1 | runtime | MIT | `license` |
| `node_modules/path-key` | 3.1.1 | dev | MIT | `license` |
| `node_modules/pdf-lib` | 1.17.1 | runtime | MIT | `LICENSE.md` |
| `node_modules/pdf-lib/node_modules/tslib` | 1.14.1 | runtime | 0BSD | `LICENSE.txt` |
| `node_modules/pdfjs-dist` | 6.3.289 | runtime | Apache-2.0 | `LICENSE` |
| `node_modules/picocolors` | 1.1.1 | dev | ISC | `LICENSE` |
| `node_modules/picomatch` | 4.0.7 | dev | MIT | `LICENSE` |
| `node_modules/possible-typed-array-names` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/postcss` | 8.5.28 | dev | MIT | `LICENSE` |
| `node_modules/pptxgenjs` | 4.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/prelude-ls` | 1.2.1 | dev | MIT | `LICENSE` |
| `node_modules/process-nextick-args` | 2.0.1 | runtime | MIT | `license.md` |
| `node_modules/prop-types` | 15.8.1 | runtime | MIT | `LICENSE` |
| `node_modules/prop-types/node_modules/react-is` | 16.13.1 | runtime | MIT | `LICENSE` |
| `node_modules/punycode` | 2.3.1 | dev | MIT | `LICENSE-MIT.txt` |
| `node_modules/pvtsutils` | 1.3.6 | runtime | MIT | `LICENSE` |
| `node_modules/pvutils` | 1.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/qified` | 0.10.1 | dev | MIT | `LICENSE` |
| `node_modules/qified/node_modules/hookified` | 2.2.0 | dev | MIT | `LICENSE` |
| `node_modules/queue` | 6.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/react` | 19.2.8 | runtime | MIT | `LICENSE` |
| `node_modules/react-dom` | 19.2.8 | runtime | MIT | `LICENSE` |
| `node_modules/react-is` | 18.3.1 | runtime | MIT | `LICENSE` |
| `node_modules/react-refresh` | 0.18.0 | dev | MIT | `LICENSE` |
| `node_modules/react-remove-scroll` | 2.7.2 | runtime | MIT | `LICENSE` |
| `node_modules/react-remove-scroll-bar` | 2.3.8 | runtime | MIT | No top-level notice observed |
| `node_modules/react-smooth` | 4.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/react-style-singleton` | 2.2.3 | runtime | MIT | `LICENSE` |
| `node_modules/react-transition-group` | 4.4.5 | runtime | BSD-3-Clause | `LICENSE` |
| `node_modules/readable-stream` | 3.6.2 | runtime | MIT | `LICENSE` |
| `node_modules/readdir-glob` | 1.1.3 | runtime | Apache-2.0 | `LICENSE` |
| `node_modules/readdir-glob/node_modules/balanced-match` | 1.0.2 | runtime | MIT | `LICENSE.md` |
| `node_modules/readdir-glob/node_modules/brace-expansion` | 2.1.8 | runtime | MIT | `LICENSE` |
| `node_modules/readdir-glob/node_modules/minimatch` | 5.1.9 | runtime | ISC | `LICENSE` |
| `node_modules/recharts` | 2.15.4 | runtime | MIT | `LICENSE` |
| `node_modules/recharts-scale` | 0.4.5 | runtime | MIT | `LICENSE` |
| `node_modules/reflect-metadata` | 0.2.2 | runtime | Apache-2.0 | `LICENSE` |
| `node_modules/reflect.getprototypeof` | 1.0.10 | runtime | MIT | `LICENSE` |
| `node_modules/regexp.prototype.flags` | 1.5.4 | runtime | MIT | `LICENSE` |
| `node_modules/rimraf` | 2.7.1 | runtime | ISC | `LICENSE` |
| `node_modules/rolldown` | 1.2.7 | dev | MIT | `LICENSE` |
| `node_modules/rolldown/node_modules/@rolldown/pluginutils` | 1.0.1 | dev | MIT | `LICENSE` |
| `node_modules/safe-array-concat` | 1.1.4 | runtime | MIT | `LICENSE` |
| `node_modules/safe-buffer` | 5.2.1 | runtime | MIT | `LICENSE` |
| `node_modules/safe-push-apply` | 1.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/safe-regex-test` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/saxes` | 5.0.1 | runtime | ISC | No top-level notice observed |
| `node_modules/scheduler` | 0.27.0 | runtime | MIT | `LICENSE` |
| `node_modules/semver` | 6.3.1 | dev | ISC | `LICENSE` |
| `node_modules/set-function-length` | 1.2.2 | runtime | MIT | `LICENSE` |
| `node_modules/set-function-name` | 2.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/set-proto` | 1.0.0 | runtime | MIT | `LICENSE` |
| `node_modules/setimmediate` | 1.0.5 | runtime | MIT | `LICENSE.txt` |
| `node_modules/shebang-command` | 2.0.0 | dev | MIT | `license` |
| `node_modules/shebang-regex` | 3.0.0 | dev | MIT | `license` |
| `node_modules/side-channel` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/side-channel-list` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/side-channel-map` | 1.0.1 | runtime | MIT | `LICENSE` |
| `node_modules/side-channel-weakmap` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/sonner` | 2.0.8 | runtime | MIT | `LICENSE.md` |
| `node_modules/source-map-js` | 1.2.1 | dev | BSD-3-Clause | `LICENSE` |
| `node_modules/stop-iteration-iterator` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/string_decoder` | 1.3.0 | runtime | MIT | `LICENSE` |
| `node_modules/string.prototype.trim` | 1.2.11 | runtime | MIT | `LICENSE` |
| `node_modules/string.prototype.trimend` | 1.0.10 | runtime | MIT | `LICENSE` |
| `node_modules/string.prototype.trimstart` | 1.0.8 | runtime | MIT | `LICENSE` |
| `node_modules/tailwind-merge` | 3.6.0 | runtime | MIT | `LICENSE.md` |
| `node_modules/tailwindcss` | 4.3.3 | runtime | MIT | `LICENSE` |
| `node_modules/tapable` | 2.3.3 | dev | MIT | `LICENSE` |
| `node_modules/tar-stream` | 2.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/tiny-invariant` | 1.3.3 | runtime | MIT | `LICENSE` |
| `node_modules/tinyglobby` | 0.2.17 | dev | MIT | `LICENSE` |
| `node_modules/tmp` | 0.2.7 | runtime | MIT | `LICENSE` |
| `node_modules/traverse` | 0.3.10 | runtime | MIT | `LICENSE` |
| `node_modules/ts-api-utils` | 2.5.0 | dev | MIT | `LICENSE.md` |
| `node_modules/tslib` | 2.8.1 | runtime | 0BSD | `LICENSE.txt` |
| `node_modules/tsx` | 4.23.13 | dev | MIT | `LICENSE` |
| `node_modules/tsyringe` | 4.10.0 | runtime | MIT | `LICENSE` |
| `node_modules/tsyringe/node_modules/tslib` | 1.14.1 | runtime | 0BSD | `LICENSE.txt` |
| `node_modules/tw-animate-css` | 1.4.0 | runtime | MIT | `LICENSE` |
| `node_modules/type-check` | 0.4.0 | dev | MIT | `LICENSE` |
| `node_modules/typed-array-buffer` | 1.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/typed-array-byte-length` | 1.0.3 | runtime | MIT | `LICENSE` |
| `node_modules/typed-array-byte-offset` | 1.0.5 | runtime | MIT | `LICENSE` |
| `node_modules/typed-array-length` | 1.0.8 | runtime | MIT | `LICENSE` |
| `node_modules/typedarray.prototype.slice` | 1.0.6 | runtime | MIT | `LICENSE` |
| `node_modules/typescript` | 5.9.3 | dev | Apache-2.0 | `LICENSE.txt` |
| `node_modules/typescript-eslint` | 8.70.0 | dev | MIT | `LICENSE` |
| `node_modules/unbox-primitive` | 1.1.0 | runtime | MIT | `LICENSE` |
| `node_modules/undici-types` | 6.21.0 | runtime | MIT | `LICENSE` |
| `node_modules/unzipper` | 0.10.14 | runtime | MIT | `LICENSE` |
| `node_modules/unzipper/node_modules/isarray` | 1.0.0 | runtime | MIT | No top-level notice observed |
| `node_modules/unzipper/node_modules/readable-stream` | 2.3.8 | runtime | MIT | `LICENSE` |
| `node_modules/unzipper/node_modules/safe-buffer` | 5.1.2 | runtime | MIT | `LICENSE` |
| `node_modules/unzipper/node_modules/string_decoder` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/update-browserslist-db` | 1.3.2 | dev | MIT | `LICENSE` |
| `node_modules/uri-js` | 4.4.1 | dev | BSD-2-Clause | `LICENSE` |
| `node_modules/use-callback-ref` | 1.3.3 | runtime | MIT | `LICENSE` |
| `node_modules/use-sidecar` | 1.1.3 | runtime | MIT | `LICENSE` |
| `node_modules/util-deprecate` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/uuid` | 8.3.2 | runtime | MIT | `LICENSE.md` |
| `node_modules/victory-vendor` | 36.9.2 | runtime | MIT AND ISC | No top-level notice observed |
| `node_modules/vite` | 8.2.2 | dev | MIT | `LICENSE.md` |
| `node_modules/vite/node_modules/lightningcss` | 1.33.0 | dev | MPL-2.0 | `LICENSE` |
| `node_modules/vite/node_modules/lightningcss-android-arm64` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-darwin-arm64` | 1.33.0 | dev, optional | MPL-2.0 | `LICENSE` |
| `node_modules/vite/node_modules/lightningcss-darwin-x64` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-freebsd-x64` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-linux-arm-gnueabihf` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-linux-arm64-gnu` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-linux-arm64-musl` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-linux-x64-gnu` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-linux-x64-musl` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-win32-arm64-msvc` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/vite/node_modules/lightningcss-win32-x64-msvc` | 1.33.0 | dev, optional | MPL-2.0 | Lock metadata only |
| `node_modules/which` | 2.0.2 | dev | ISC | `LICENSE` |
| `node_modules/which-boxed-primitive` | 1.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/which-builtin-type` | 1.2.1 | runtime | MIT | `LICENSE` |
| `node_modules/which-collection` | 1.0.2 | runtime | MIT | `LICENSE` |
| `node_modules/which-typed-array` | 1.1.24 | runtime | MIT | `LICENSE` |
| `node_modules/word-wrap` | 1.2.5 | dev | MIT | `LICENSE` |
| `node_modules/wrappy` | 1.0.2 | runtime | ISC | `LICENSE` |
| `node_modules/xmlchars` | 2.2.0 | runtime | MIT | `LICENSE` |
| `node_modules/yallist` | 3.1.1 | dev | ISC | `LICENSE` |
| `node_modules/yocto-queue` | 0.1.0 | dev | MIT | `license` |
| `node_modules/zip-stream` | 4.1.1 | runtime | MIT | `LICENSE` |
| `node_modules/zip-stream/node_modules/archiver-utils` | 3.0.4 | runtime | MIT | `LICENSE` |
| `node_modules/zod` | 4.6.1 | dev | MIT | `LICENSE` |
| `node_modules/zod-validation-error` | 4.0.2 | dev | MIT | `LICENSE` |
| `node_modules/zustand` | 5.0.15 | runtime | MIT | `LICENSE` |
