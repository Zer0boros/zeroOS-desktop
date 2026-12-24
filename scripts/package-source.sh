#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SNAPSHOT=no
PUBLIC_DESKTOP=no
if [ "${1:-}" = "--public-desktop" ]; then
  PUBLIC_DESKTOP=yes
  shift
fi
if [ "${1:-}" = "--reviewed-snapshot" ]; then
  if [ "$PUBLIC_DESKTOP" = yes ]; then
    echo 'Desktop export requires a Git commit.' >&2
    exit 2
  fi
  SNAPSHOT=yes
  shift
fi
case "${1:-}" in
  -*) echo 'Unknown or conflicting source package option.' >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then
  echo 'Usage: package-source.sh [--reviewed-snapshot | --public-desktop] [destination.zip]' >&2
  exit 2
fi
STAMP=$(date +%Y%m%d-%H%M%S)
NAME=zeroOS-source
if [ "$PUBLIC_DESKTOP" = yes ]; then NAME=zeroOS-desktop-source; fi
OUTPUT=${1:-"$ROOT/../$NAME-$STAMP.zip"}
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/zeroos-source.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT INT TERM

# Export the committed snapshot, never an index or a developer's working files.
# Unpacked review snapshots still use the exclusions below. A broken checkout
# must fail instead of silently falling back to a directory copy.
SOURCE=$ROOT
if [ -L "$ROOT/.git" ]; then
  echo 'Refusing redirected Git metadata.' >&2
  exit 1
elif [ -e "$ROOT/.git" ]; then
  if [ "$SNAPSHOT" = yes ]; then
    echo 'A Git checkout must be exported from its commit.' >&2
    exit 1
  fi
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
  export GIT_NO_REPLACE_OBJECTS=1
  TOP=$(git -C "$ROOT" rev-parse --show-toplevel)
  [ "$(cd -P "$TOP" && pwd -P)" = "$(cd -P "$ROOT" && pwd -P)" ] || exit 1
  REVISION=$(git -C "$ROOT" rev-parse --verify 'HEAD^{commit}')
  printf 'Packaging committed source %s. Local edits are excluded.\n' "$REVISION" >&2
  SOURCE="$STAGE/committed"
  mkdir "$SOURCE"
  git -C "$ROOT" archive --format=tar --output="$STAGE/committed.tar" "$REVISION"
  tar -xf "$STAGE/committed.tar" -C "$SOURCE"
elif [ "$SNAPSHOT" != yes ]; then
  echo 'Git metadata is missing. Use --reviewed-snapshot only for a separately inspected export.' >&2
  exit 1
else
  # The marker identifies the format only. It cannot prove provenance.
  MARKER="$ROOT/.zeroos-source-package"
  if [ -L "$MARKER" ] || [ ! -f "$MARKER" ] || ! printf '%s\n' '{"sourcePackage":1}' | cmp -s - "$MARKER"; then
    echo 'A reviewed snapshot must be an unpacked zeroOS source package.' >&2
    exit 1
  fi
  echo 'Packaging an explicitly selected snapshot without Git provenance.' >&2
fi

mkdir -p "$STAGE/zeroOS"
# Secrets, private keys and private configuration never enter a source package (REVIEW2 L7).
# .git is excluded as a folder or a file (a worktree's .git file names a local path).
# Model weights: the root models/ cache (anchored), weight files anywhere by extension, and .bin/.pt/.onnx/.npz under any
# models/ folder (no tracked file matches; CR L4); an unanchored
# 'models/' also dropped source folders such as src/components/zeroos/models/ (CR, release-exclude3).
# server/codingHarness/ (benchmark fixtures, hidden tests, reference solutions) stays out too (R20 rule change, Coordinator OK 2026-11-17).
# Root ZEROOS-DECISIONS.md / ZEROOS-STATE.md stay out as exact root paths (leading / anchors them; CR LOW on 7e50e32).
# The not-shipped rule below is scripts/desktop_release.py rsync_excludes() verbatim, the reports folder included
# (Coordinator 2026-11-17 14:16: nothing internal or private ships, in a release or a source package): every entry is
# anchored at the transfer root (/), and [Xx] classes make it case-insensitive like not_shipped.
# docs-out-of-build.test.py pins the two lists equal.
rsync -a --safe-links --delete \
  --exclude '[Ii][Oo][Ss]/' \
  --exclude '[Ii][Pp][Hh][Oo][Nn][Ee]/' \
  --exclude '/[Bb][Uu][Ii][Ll][Dd]/' \
  --exclude '*.[Xx][Cc][Oo][Dd][Ee][Pp][Rr][Oo][Jj]/' \
  --exclude '*.[Xx][Cc][Ww][Oo][Rr][Kk][Ss][Pp][Aa][Cc][Ee]/' \
  --exclude '[Rr][Ee][Cc][Ee][Ii][Pp][Tt][Ss]/' \
  --exclude '[Rr][Ee][Ll][Aa][Tt][Ii][Vv][Ee]-[Hh][Oo][Mm][Ee]/' \
  --exclude '*.[Ii][Pp][Aa]' \
  --exclude '*.[Xx][Cc][Aa][Rr][Cc][Hh][Ii][Vv][Ee]' \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude 'dist/' \
  --exclude '.zeroos-backups/' \
  --exclude '.zeroos-checkpoints/' \
  --exclude '.zeroos-runtime/' \
  --exclude 'runtime/' \
  --exclude '__pycache__/' \
  --exclude '.DS_Store' \
  --exclude '._*' \
  --exclude '__MACOSX/' \
  --exclude 'tsc' \
  --exclude 'UI-SNAPSHOT.txt' \
  --exclude '*.pyc' \
  --exclude '/models/' \
  --exclude '*.[Ss][Aa][Ff][Ee][Tt][Ee][Nn][Ss][Oo][Rr][Ss]' \
  --exclude '*.[Gg][Gg][Uu][Ff]' \
  --exclude '*.[Mm][Ll][Xx]' \
  --exclude '**/models/**.[Bb][Ii][Nn]' \
  --exclude '**/models/**.[Pp][Tt]' \
  --exclude '**/models/**.[Oo][Nn][Nn][Xx]' \
  --exclude '**/models/**.[Nn][Pp][Zz]' \
  --exclude '/.zeroos-source-package' \
  --exclude '/server/fixtures/practicalArchives/*.[Rr][Aa][Rr]' \
  --exclude '*.zip' \
  --exclude '*.log' \
  --exclude '.[Ee][Nn][Vv]*' \
  --exclude '*.[Pp][Ee][Mm]' \
  --exclude '*.[Kk][Ee][Yy]' \
  --exclude '*.[Pp]12' \
  --exclude '*.[Pp]8' \
  --exclude '*.[Pp][Ff][Xx]' \
  --exclude '*.[Kk][Ee][Yy][Cc][Hh][Aa][Ii][Nn]-[Dd][Bb]' \
  --exclude '*.[Xx][Cc][Cc][Oo][Nn][Ff][Ii][Gg]' \
  --exclude '*.[Mm][Oo][Bb][Ii][Ll][Ee][Pp][Rr][Oo][Vv][Ii][Ss][Ii][Oo][Nn]' \
  --exclude '[Ii][Dd]_*' \
  --exclude '.[Nn][Pp][Mm][Rr][Cc]' \
  --exclude '.npmrc' \
  --exclude '.[Nn][Ee][Tt][Rr][Cc]' \
  --exclude '.zeroos/' \
  --exclude '[Ss][Ee][Cc][Rr][Ee][Tt][Ss]/' \
  --exclude '.[Ss][Ee][Cc][Rr][Ee][Tt][Ss]/' \
  --exclude '[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/' \
  --exclude '/[Dd][Oo][Cc][Ss]/[Rr][Ee][Pp][Oo][Rr][Tt][Ss]' \
  --exclude '/[Ss][Ee][Rr][Vv][Ee][Rr]/[Cc][Oo][Dd][Ii][Nn][Gg][Hh][Aa][Rr][Nn][Ee][Ss][Ss]' \
  --exclude '/[Zz][Ee][Rr][Oo][Oo][Ss]-[Dd][Ee][Cc][Ii][Ss][Ii][Oo][Nn][Ss].[Mm][Dd]' \
  --exclude '/[Zz][Ee][Rr][Oo][Oo][Ss]-[Ss][Tt][Aa][Tt][Ee].[Mm][Dd]' \
  --exclude '/[Dd][Oo][Cc][Ss]/*-[Cc][Oo][Nn][Tt][Rr][Aa][Cc][Tt].[Mm][Dd]' \
  --exclude '/[Dd][Oo][Cc][Ss]/[Aa][Rr][Cc][Hh][Ii][Tt][Ee][Cc][Tt][Uu][Rr][Ee]-[Dd][Ee][Cc][Ii][Ss][Ii][Oo][Nn]-[Rr][Ee][Gg][Ii][Ss][Tt][Ee][Rr]*' \
  --exclude '/[Dd][Oo][Cc][Ss]/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]-[Cc][Oo][Nn][Nn][Ee][Cc][Tt][Ii][Oo][Nn]-[Ss][Ee][Tt][Uu][Pp]*' \
  --exclude '/[Dd][Oo][Cc][Ss]/[Uu]28-[Ff][Rr][Ee][Ss][Hh]-[Ss][Ee][Tt][Uu][Pp]*' \
  --exclude '/[Dd][Oo][Cc][Ss]/[Ss][Yy][Ss][Tt][Ee][Mm]-[Aa][Dd][Mm][Ii][Nn]-[Cc][Ll][Aa][Rr][Ii][Tt][Yy]*' \
  --exclude '/[Dd][Oo][Cc][Ss]/[Ff][Ii][Xx][Tt][Uu][Rr][Ee][Ss]/[Aa][Pp][Pp][Ll][Ee]-[Hh][Ee][Aa][Ll][Tt][Hh]/*' \
  "$SOURCE/" "$STAGE/zeroOS/"

# Review archives retain internal engineering history. Public desktop source
# omits it and the legacy signed supplier pair. Only filter the private stage.
if [ "$PUBLIC_DESKTOP" = yes ]; then
  /usr/bin/python3 -IB - "$STAGE/zeroOS" <<'PYEXPORT'
from pathlib import Path
import sys

root = Path(sys.argv[1])
if root.is_symlink() or (root / "scripts").is_symlink():
    raise SystemExit("Refusing a redirected source stage.")
entries = list(root.rglob("*"))
if any(p.is_symlink() for p in entries):
    raise SystemExit("Desktop export requires regular files and directories.")
sys.path.insert(0, str(root / "scripts"))
from desktop_release import internal_paper

# Also exclude the owner's roadmap and gate notebook from public sources.
private = {"docs/product-blueprint.md", "docs/architecture-change-gate.md", "native/zer0/helper"}
# Keep private fixture tests in the internal review archive only.
private.update((Path(folder) / filename).as_posix().casefold() for folder, filename in (
    ("scripts", "docs-out-of-build.test.py"), ("server", "appleHealth.test.ts")))
binaries = {bytes.fromhex(magic) for magic in (
    "cffaedfe", "cefaedfe", "feedface", "feedfacf", "cafebabe",
    "bebafeca", "cafebabf", "bfbafeca", "7f454c46")}
for p in sorted(entries, key=lambda path: len(path.parts), reverse=True):
    name = p.relative_to(root).as_posix().casefold()
    if internal_paper(name) or name in private or name.startswith("native/zer0/helper/"):
        if p.is_dir():
            p.rmdir()
        else:
            p.unlink()
    elif p.is_file():
        with p.open("rb") as stream:
            if stream.read(4) in binaries:
                raise SystemExit("Unexpected executable binary in desktop source.")
    elif not p.is_dir():
        raise SystemExit("Unsupported file in desktop source.")
for required in ("LICENSE", "THIRD-PARTY-NOTICES.md", "docs/security/INVARIANTS.md",
                 "native/zer0-key-helper/main.swift", "native/zer0-key-helper/v4/main.swift"):
    if not (root / required).is_file():
        raise SystemExit("Incomplete desktop source package.")
PYEXPORT
fi

# Never copy a local npm config. Export only the fixed public offline policy.
cat > "$STAGE/zeroOS/.npmrc" <<'EOF'
offline=true
update-notifier=false
audit=false
fund=false
registry=http://127.0.0.1:9/
EOF

# Marker for validate:safe: only an unpacked source package (this file present, no .git) may lack not-shipped test folders.
printf '%s\n' '{"sourcePackage":1}' > "$STAGE/zeroOS/.zeroos-source-package"
# Use the archived file time for the three generated entries. git archive
# already stamps the tracked files. Reuse that time without a platform-specific date parser.
touch -h -r "$STAGE/zeroOS/scripts/package-source.sh" "$STAGE/zeroOS/.npmrc" \
  "$STAGE/zeroOS/.zeroos-source-package" "$STAGE/zeroOS"
# SLE-217 finding #60 (MED-3): scan the staged package before any ZIP exists. A credential,
# private-key block or other unreviewed private identifier stops packaging with a non-zero exit.
if ! command -v node >/dev/null 2>&1; then
  echo 'Privacy scan needs node on PATH. No package was written.' >&2
  exit 1
fi
if ! node "$ROOT/scripts/repository-privacy-gate.mjs" "$STAGE/zeroOS"; then
  echo 'Privacy scan refused this source package.' >&2
  exit 1
fi
mkdir -p "$(dirname -- "$OUTPUT")"
if [ -d "$OUTPUT" ]; then
  echo 'The source ZIP destination is a directory.' >&2
  exit 1
fi
# Store symlinks (-y), omit host-specific extra fields (-X), and replace any prior ZIP in full.
(cd "$STAGE" && ZIPOPT= zip -q -r -X -y source.zip zeroOS)
mv -f -- "$STAGE/source.zip" "$OUTPUT"
printf '%s\n' "$OUTPUT"
