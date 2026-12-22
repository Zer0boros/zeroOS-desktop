#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SNAPSHOT="$ROOT/.zeroos-backups/biovault-pre-20260907-205258"
DATA_ROOT="${ZEROOS_DATA_ROOT:-$HOME/ZeroOS}"

if [ ! -d "$SNAPSHOT" ]; then
  echo "BioVault snapshot is missing: $SNAPSHOT" >&2
  exit 1
fi
if command -v curl >/dev/null 2>&1 && curl -sf --max-time 1 http://127.0.0.1:8787/health >/dev/null 2>&1; then
  echo "Stop zeroOS and close its launcher before rolling back." >&2
  exit 1
fi

mkdir -p "$ROOT/server" "$ROOT/src/lib/zeroos" "$ROOT/docs"
cp "$SNAPSHOT/server/index.ts" "$ROOT/server/index.ts"
cp "$SNAPSHOT/server/supervisor.ts" "$ROOT/server/supervisor.ts"
cp "$SNAPSHOT/src/lib/zeroos/biovault.ts" "$ROOT/src/lib/zeroos/biovault.ts"
cp "$SNAPSHOT/CHANGELOG.md" "$ROOT/CHANGELOG.md"
cp "$SNAPSHOT/docs/development-log.md" "$ROOT/docs/development-log.md"

if [ -d "$DATA_ROOT/biovault" ]; then
  archive="$DATA_ROOT/biovault.rollback-$(date +%Y%m%d-%H%M%S)"
  mv "$DATA_ROOT/biovault" "$archive"
  echo "Moved current BioVault data to $archive"
fi
rm -f "$ROOT/server/biovault.ts" "$ROOT/server/biovault.test.ts" "$ROOT/src/lib/zeroos/bioVaultApi.ts"
echo "Restored the pre-BioVault source snapshot. Restart zeroOS to apply it."
