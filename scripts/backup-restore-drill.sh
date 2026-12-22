#!/bin/bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: backup-restore-drill.sh

Runs an isolated backup, verification, and temporary-restore drill. It creates
its own fixture under the system temporary directory and never reads or writes
~/ZeroOS, ~/Documents/zeroOS, or an existing Desktop backup.
USAGE
}

if [[ $# -gt 0 ]]; then
  case "$1" in
    --help|-h)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
fi

command -v python3 >/dev/null 2>&1 || { echo "backup-restore-drill.sh: python3 is required" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "backup-restore-drill.sh: node is required" >&2; exit 1; }

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
fixture="$(mktemp -d "${TMPDIR:-/tmp}/zeroos-backup-drill.XXXXXX")"
fixture="$(cd "$fixture" && pwd -P)"
restore_root=""
runtime_restore_root=""
cleanup() {
  if [[ -n "$restore_root" && -d "$restore_root" ]]; then
    rm -rf "$(dirname "$restore_root")"
  fi
  if [[ -n "$runtime_restore_root" && -d "$runtime_restore_root" ]]; then
    rm -rf "$(dirname "$runtime_restore_root")"
  fi
  rm -rf "$fixture"
}
trap cleanup EXIT INT TERM

data_root="$fixture/data"
backup="$fixture/backup"
capture_parent=""
capture_root=""
tampered="$fixture/tampered"
unlisted="$fixture/unlisted"
runtime_backup="$fixture/runtime-backup"
home="$fixture/home"
mkdir -p "$data_root"/{assets,biovault,coding,continuity,conversations,deployment,knowledge,library,memory,permissions,projects,runtime,models,node_modules}
: > "$data_root/.zeroos-root"
printf '{"product":"zeroOS","layoutVersion":1,"createdAt":"2026-09-13T00:00:00Z"}\n' > "$data_root/.zeroos-root.json"
printf '{"schemaVersion":1,"revision":0,"access":"admin","currentId":"","conversations":[],"savedAt":1}\n' > "$data_root/conversations/admin.json"
printf '{"schemaVersion":1,"memories":[],"savedAt":1}\n' > "$data_root/memory/memories.json"
printf 'durable sentinel\n' > "$data_root/conversations/drill.txt"
printf '{"status":"ok"}\n' > "$data_root/continuity/state.json"
printf '{"runtime":"portable state"}\n' > "$data_root/runtime/session.json"
printf 'runtime cache\n' > "$data_root/runtime/worker.bin"
printf 'model weights\n' > "$data_root/models/example.safetensors"
printf 'dependency\n' > "$data_root/node_modules/should-not-copy.txt"
mkdir -p "$home/.zeroos"
printf '{"state":"clean","sessionId":"other-install"}\n' > "$home/.zeroos/last-session.json"
printf '{"runtime":"included"}\n' > "$home/.zeroos/runtime.json"

capture_fixture() {
  local include_runtime="$1"
  local captured_at="$2"
  local capture_info
  capture_info="$(R08_REPO_ROOT="$repo_root" R08_SOURCE_ROOT="$data_root" R08_TEMP_ROOT="$fixture/staging" \
    R08_INCLUDE_RUNTIME="$include_runtime" R08_CAPTURED_AT="$captured_at" \
    node --import tsx --input-type=module <<'NODE'
import path from "node:path";
import { pathToFileURL } from "node:url";
const moduleUrl = pathToFileURL(path.join(process.env.R08_REPO_ROOT, "server", "backupCapture.ts")).href;
const { captureDataRoot } = await import(moduleUrl);
const capture = await captureDataRoot(process.env.R08_SOURCE_ROOT, {
  temporaryRoot: process.env.R08_TEMP_ROOT,
  includeRuntime: process.env.R08_INCLUDE_RUNTIME === "1",
  now: () => new Date(process.env.R08_CAPTURED_AT),
});
process.stdout.write(`${capture.stagingRoot}\t${capture.dataRoot}\t${capture.capturedAt}\n`);
NODE
  )"
  IFS=$'\t' read -r capture_parent capture_root capture_timestamp <<< "$capture_info"
}

capture_fixture 0 "2026-09-13T12:34:56.000Z"
ZEROOS_DATA_ROOT="$capture_root" \
ZEROOS_BACKUP_ORIGINAL_ROOT="$data_root" \
ZEROOS_BACKUP_STAGING_ROOT="$capture_parent" \
ZEROOS_BACKUP_CAPTURED_AT="$capture_timestamp" \
  "$repo_root/scripts/backup-zeroos-data.sh" --output "$backup" >/dev/null
"$repo_root/scripts/verify-zeroos-data-backup.sh" "$backup" >/dev/null

[[ ! -e "$backup/ZeroOS/runtime" ]] || { echo "backup-restore-drill.sh: runtime was copied by default backup" >&2; exit 1; }
[[ ! -e "$backup/ZeroOS/models" ]] || { echo "backup-restore-drill.sh: models were copied by default backup" >&2; exit 1; }
[[ ! -e "$backup/ZeroOS/node_modules" ]] || { echo "backup-restore-drill.sh: node_modules was copied" >&2; exit 1; }
grep -q '^scope=ZeroOS$' "$backup/BACKUP-INFO.txt"
grep -q '^runtimeExcludedByDefault=1$' "$backup/BACKUP-INFO.txt"
grep -q '^createdAt=2026-09-13T12:34:56.000Z$' "$backup/BACKUP-INFO.txt"
grep -Fqx "dataRoot=$data_root" "$backup/BACKUP-INFO.txt"
grep -q '^captureMode=coherent-staging$' "$backup/BACKUP-INFO.txt"

restore_output="$("$repo_root/scripts/restore-zeroos-data.sh" "$backup")"
restore_root="$(printf '%s\n' "$restore_output" | awk -F': ' '/^Temporary restore:/{print $2; exit}')"
[[ -n "$restore_root" && -d "$restore_root/ZeroOS" ]] || { echo "backup-restore-drill.sh: temporary restore path was not reported" >&2; exit 1; }
cmp -s "$data_root/conversations/drill.txt" "$restore_root/ZeroOS/conversations/drill.txt"
[[ -f "$restore_root/RESTORE-INFO.txt" ]]
[[ -f "$restore_root/RESTORE-QUALIFICATION.json" ]]
grep -q '"overall": "PASS"' "$restore_root/RESTORE-QUALIFICATION.json"
grep -q '^liveRootsChanged=no$' "$restore_root/RESTORE-INFO.txt"

cp -R "$backup" "$tampered"
printf '%064d  ../../outside\n' 0 >> "$tampered/MANIFEST.sha256"
if "$repo_root/scripts/verify-zeroos-data-backup.sh" "$tampered" >/dev/null 2>&1; then
  echo "backup-restore-drill.sh: unsafe manifest path was accepted" >&2
  exit 1
fi

cp -R "$backup" "$unlisted"
printf 'not inventoried\n' > "$unlisted/ZeroOS/conversations/unlisted.txt"
if "$repo_root/scripts/verify-zeroos-data-backup.sh" "$unlisted" >/dev/null 2>&1; then
  echo "backup-restore-drill.sh: unlisted payload was accepted" >&2
  exit 1
fi
if "$repo_root/scripts/restore-zeroos-data.sh" "$unlisted" >/dev/null 2>&1; then
  echo "backup-restore-drill.sh: unlisted payload was restored" >&2
  exit 1
fi

capture_fixture 1 "2026-09-13T12:35:00.000Z"
HOME="$home" ZEROOS_DATA_ROOT="$capture_root" \
ZEROOS_BACKUP_ORIGINAL_ROOT="$data_root" \
ZEROOS_BACKUP_STAGING_ROOT="$capture_parent" \
ZEROOS_BACKUP_CAPTURED_AT="$capture_timestamp" \
  "$repo_root/scripts/backup-zeroos-data.sh" --include-runtime --output "$runtime_backup" >/dev/null
"$repo_root/scripts/verify-zeroos-data-backup.sh" "$runtime_backup" >/dev/null
[[ -f "$runtime_backup/ZeroOS/runtime/session.json" ]] || { echo "backup-restore-drill.sh: requested data-root runtime state was omitted" >&2; exit 1; }
[[ ! -e "$runtime_backup/ZeroOS/runtime/worker.bin" ]] || { echo "backup-restore-drill.sh: model/cache payload was copied with runtime state" >&2; exit 1; }
[[ -f "$runtime_backup/.zeroos/runtime.json" ]] || { echo "backup-restore-drill.sh: requested runtime state was omitted" >&2; exit 1; }
[[ ! -e "$runtime_backup/.zeroos/last-session.json" ]] || { echo "backup-restore-drill.sh: lifecycle marker was copied" >&2; exit 1; }
runtime_restore_output="$(HOME="$home" "$repo_root/scripts/restore-zeroos-data.sh" "$runtime_backup")"
runtime_restore_root="$(printf '%s\n' "$runtime_restore_output" | awk -F': ' '/^Temporary restore:/{print $2; exit}')"
[[ -f "$runtime_restore_root/.zeroos/runtime.json" ]] || { echo "backup-restore-drill.sh: runtime state was not restored" >&2; exit 1; }
[[ ! -e "$runtime_restore_root/.zeroos/last-session.json" ]] || { echo "backup-restore-drill.sh: lifecycle marker was restored" >&2; exit 1; }
grep -q '"overall": "PASS"' "$runtime_restore_root/RESTORE-QUALIFICATION.json"

printf 'Backup/restore drill passed.\nFixture: %s\n' "$fixture"
