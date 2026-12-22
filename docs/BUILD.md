# Build from source

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

## Build the web interface

Use an Apple silicon Mac with Git, Node.js 24.19.0 and npm. Download the source ZIP from the main branch and open a terminal inside the extracted directory. Alternatively, run the following commands in a Git clone to export your current commit into an empty directory. The source-package checks expect the included `.zeroos-source-package` marker and no `.git` directory.

```sh
preview=$(mktemp -d) &&
  git archive --format=tar --output="$preview/source.tar" HEAD &&
  mkdir "$preview/src" &&
  tar -xf "$preview/source.tar" -C "$preview/src" &&
  cd "$preview/src"
```

The repository defaults to offline npm operation. With a populated cache, run `npm ci --offline --ignore-scripts`. With an empty cache, the following alternative uses the public npm registry once in a temporary directory, with dependency scripts disabled. Run it from the extracted source directory.

```sh
(
  seed=$(mktemp -d) || exit 1
  cp package.json package-lock.json "$seed/" &&
    cd "$seed" &&
    npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/
) && npm ci --offline --ignore-scripts
```

## Checking a public source build

```sh
npm run typecheck:client
npm run typecheck:personal
npm run typecheck:server
npm run build
node --test scripts/repository-privacy.test.mjs
```

The build creates web assets in `dist/`. Some engineering tests need private historical evidence or signing inputs. The public checks above can run without them. The npm package version identifies the UI component and is independent of the **v0.1** desktop release.

## What we checked

On the extracted desktop source, 511 packages installed offline with dependency scripts disabled. All three type checks, the web build and 54 repository privacy tests passed. Vite reported a large output chunk and npm flagged the older Recharts dependency. Neither warning stopped the build.

The public tree excludes tests tied to private checkout fixtures, including a health import sample and its internal inventory check. No health records or sample export are required for the commands above. The internal test totals are recorded separately in [known issues](../KNOWN_ISSUES.md).

## Native build prerequisites

The following additional inputs apply to native packaging. The pre-signed ZER0 helper and its matching pin are excluded from this repository. See the [release preflight](infrastructure/release-preflight.md) before attempting a native build.

| Tool or input | Used for |
| --- | --- |
| Git, Node.js 24.19.0 and npm | Check out the source and install the dependency versions in `package-lock.json`. The build uses the pinned Node and the arm64 esbuild package from that lockfile. |
| Apple Command Line Tools with a macOS SDK that supports the target, including `xcrun`, Clang and Swift (`-swift-version 5`) | Compile the Mac apps and native helpers. The packaging tools use macOS `ditto`, `hdiutil` and `codesign`. |
| macOS `/usr/bin/python3` (3.9.6 on the build Mac) | Run the launcher and release tools. The local release-document and signature checks use a separate Python environment with `cryptography`, `reportlab` and `pypdf`. The build 211 checks used versions `51.0.1`, `4.4.9` and `6.21.4` respectively. Pass the absolute path to that environment’s Python with `--release-build-python` when running `validate:safe`. |
| Pinned arm64 supplier inputs | The installer build uses the relocated CPython 3.12.14 seed, the locked Python wheels, Node, the archive and recovery helpers, and the nine Recall model files listed in `server/semanticExecution.ts`. |
| Go 1.27.4 and Tailscale v1.104.7 | Rebuild the bundled private-network helpers when needed. See [the helper notice and input inventory](third-party/p3-go/ORIGIN.md). |
| Xcode with `notarytool` and `stapler`, plus a Developer ID signing setup | Produce a signed public installer. The [release preflight](infrastructure/release-preflight.md) describes the verified input and signing steps. |

## Optional archive attachment tests

Use a fresh, disposable source tree on an Apple silicon Mac. Install the locked npm dependencies first. The tests use the existing archive helper at the version and SHA-256 listed in [the archive lock](../server/archiveEngine.lock.json). Prepare a local bundle with the exact `archive-helper`, `libarchive.a` and `libarchive-3.8.9.tar.xz` required by [the provisioner](../scripts/provision-archive-engine.mjs). The lock identifies the upstream tarball. The [helper build script](../scripts/build-archive-engine.sh) documents the required toolchain. A different compiler or SDK can produce a different hash.

Run the following from the disposable tree. Replace the example bundle path with its absolute path, without symbolic links.

```sh
bundle=/absolute/path/to/bundle
node scripts/provision-archive-engine.mjs "$bundle" &&
python3 -IB scripts/prepare-archive-fixtures.py "$bundle/libarchive-3.8.9.tar.xz" server/fixtures/practicalArchives/PROVENANCE.json &&
node --import ./scripts/offline-build-preload.mjs --experimental-test-module-mocks --import tsx --test --test-concurrency=1 server/archivePractical.test.ts server/archivePracticalProduct.test.ts client/chatAttachmentsTask1Pipeline.test.ts
```

Preparation is offline and refuses existing sample files. It decodes 16 upstream samples checked against [their original hashes](../server/fixtures/practicalArchives/PROVENANCE.json). The original ten locally generated ZIPs were unavailable. The script creates ten reproducible replacements for the same entry counts, document limits and file-type checks. [Separate hashes](../server/fixtures/practicalArchives/SYNTHETIC.json) distinguish them from the original bytes. Keep the archives, helper and supplier bundle outside the source distribution.
