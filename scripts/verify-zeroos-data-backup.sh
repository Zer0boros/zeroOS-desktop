#!/bin/bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: verify-zeroos-data-backup.sh BACKUP_DIRECTORY

Verifies a zeroOS data backup without copying or changing any live data.
USAGE
}

die() {
  echo "verify-zeroos-data-backup.sh: $*" >&2
  exit 1
}

if [[ $# -eq 1 && ("$1" == "--help" || "$1" == "-h") ]]; then
  usage
  exit 0
fi
if [[ $# -ne 1 ]]; then
  usage >&2
  exit 2
fi


script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
python="$(/bin/bash "$script_dir/backup-python.sh")" || die "Backup tools could not select the release interpreter"
inventory_helper="$script_dir/backup_inventory.py"
[[ -f "$inventory_helper" ]] || die "exact-inventory helper is unavailable: $inventory_helper"

backup="${1/#\~/$HOME}"
backup="${backup%/}"
case "$backup" in
  "$HOME/ZeroOS"|"$HOME/ZeroOS"/*|"$HOME/Documents/zeroOS"|"$HOME/Documents/zeroOS"/*)
    die "refusing to verify a live root or source checkout"
    ;;
esac

"$python" -E -s -B "$inventory_helper" verify "$backup"

printf 'Backup valid.\nPath: %s\nLive roots changed: no\n' "$backup"
