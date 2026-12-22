#!/bin/bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: restore-zeroos-data.sh BACKUP_DIRECTORY

Restores a backup into a new temporary directory and prints that directory.
Live ~/ZeroOS is never modified. There is deliberately no live-restore mode.
USAGE
}

die() {
  echo "restore-zeroos-data.sh: $*" >&2
  exit 1
}

if [[ $# -eq 1 && ("$1" == "--help" || "$1" == "-h") ]]; then
  usage
  exit 0
fi
if [[ $# -ne 1 && $# -ne 4 ]]; then
  usage >&2
  exit 2
fi
[[ "$1" != "--live" ]] || die "live restore is disabled; restore is temporary only"
[[ "$1" != "--include-runtime" ]] || die "--include-runtime is a backup option, not a restore option"


script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
python="$(/bin/bash "$script_dir/backup-python.sh")" || die "Backup tools could not select the release interpreter"
node_executable="$("$python" -E -s -B "$script_dir/owned_runtime.py")" || die "owned runtime provisioning required for restore qualification"
loader="$script_dir/../node_modules/tsx/dist/loader.mjs"
[[ -f "$loader" ]] || die "release loader dependencies unavailable"
inventory_helper="$script_dir/backup_inventory.py"
qualification_helper="$script_dir/qualify-zeroos-restore.ts"
[[ -f "$inventory_helper" ]] || die "exact-inventory helper is unavailable: $inventory_helper"
[[ -f "$qualification_helper" ]] || die "service qualification helper is unavailable: $qualification_helper"

backup="${1/#\~/$HOME}"
backup="${backup%/}"
case "$backup" in
  "$HOME/ZeroOS"|"$HOME/ZeroOS"/*|"$HOME/Documents/zeroOS"|"$HOME/Documents/zeroOS"/*)
    die "refusing to treat a live root or source checkout as a backup"
    ;;
esac

# Keep the copy owner's cleanup receipt on a private, unlinked descriptor.
custody_file="$(mktemp "${TMPDIR:-/tmp}/zeroos-restore-custody.XXXXXX")"
exec 8<>"$custody_file"
rm -- "$custody_file"
if [[ $# -eq 4 ]]; then
  parent_identity="$4"
  [[ "$2" == "--reserved-parent" ]] || die "unknown restore target option"
  restore_parent="$("$python" -I -B - "$3" "$4" <<'PYRESERVE'
import os,re,stat,sys,tempfile
p,identity=sys.argv[1:]
s=os.lstat(p)
if not (os.path.realpath(p)==p and os.path.dirname(p)==os.path.realpath(tempfile.gettempdir())): raise ValueError('outside reserved temporary parent')
if not re.fullmatch(r'zeroos-restore-parent\.[A-Za-z0-9]{6}',os.path.basename(p)): raise ValueError('unreserved name')
if not (stat.S_ISDIR(s.st_mode) and stat.S_IMODE(s.st_mode)==0o700 and s.st_uid==os.getuid()): raise ValueError('unsafe reservation ownership or mode')
if identity!=f'{s.st_dev}:{s.st_ino}' or os.listdir(p): raise ValueError('changed or nonempty reservation')
print(p)
PYRESERVE
)" || die "reserved temporary destination changed or is unsafe"
else
  restore_parent="$(mktemp -d "${TMPDIR:-/tmp}/zeroos-restore-parent.XXXXXX")"
  restore_parent="$(cd "$restore_parent" && pwd -P)"
  parent_identity="$("$python" -I -B -c 'import os,sys; s=os.lstat(sys.argv[1]); print(f"{s.st_dev}:{s.st_ino}")' "$restore_parent")"
fi
restore="$restore_parent/zeroos-restore.data"
success=0
cleanup() {
  if [[ "$success" -eq 0 ]]; then
    "$python" -E -s -B "$inventory_helper" cleanup-restore-parent "$restore_parent" "$parent_identity" --custody-fd 8 || echo "Temporary restore cleanup refused; protected output retained." >&2
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

inventory_result="$("$python" -E -s -B "$inventory_helper" restore "$backup" "$restore" --custody-fd 8)"
printf '%s\n' "$inventory_result"
included_runtime="$(printf '%s\n' "$inventory_result" | sed -n 's/^included_runtime=//p')"
[[ "$included_runtime" == "0" || "$included_runtime" == "1" ]] || die "exact-inventory helper did not report runtime scope"

set +e
qualification_output="$(
  cd "$script_dir/.." &&
  HOME="$restore_parent" \
  XDG_CONFIG_HOME="$restore_parent/config" \
  XDG_DATA_HOME="$restore_parent/data" \
  XDG_CACHE_HOME="$restore_parent/cache" \
  ZEROOS_DATA_ROOT="$restore/ZeroOS" \
  ZEROOS_RECALL_EMBEDDING_MODEL_DIR="$restore_parent/models/semantic" \
  TSX_DISABLE_CACHE=1 \
  TMPDIR="$restore_parent" \
  "$node_executable" --import "$loader" "$qualification_helper" \
    --temporary-path "$restore" \
    --root "$restore/ZeroOS" \
    --backup-name "$(basename "$backup")" \
    --backup-info "$backup/BACKUP-INFO.txt" \
    --receipt "$restore/RESTORE-QUALIFICATION.json" --custody-fd 8 2>&1
)"
qualification_status=$?
set -e
if [[ "$qualification_status" -ne 0 ]]; then
  printf '%s\n' "$qualification_output" >&2
  die "temporary restore failed service-level qualification"
fi
qualification_overall="$(printf '%s\n' "$qualification_output" | sed -n 's/^qualification_overall=//p')"
[[ "$qualification_overall" == "PASS" || "$qualification_overall" == "DEGRADED" ]] || die "service qualification did not report a usable result"
"$python" -E -s -B "$inventory_helper" assert-qualified-restore "$restore_parent" "$parent_identity" --custody-fd 8 || die "qualified temporary restore custody changed"
printf '%s\n' "$qualification_output"

success=1
printf 'Restore complete.\nTemporary restore: %s\nLive roots changed: no\n' "$restore"
