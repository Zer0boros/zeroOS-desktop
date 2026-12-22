#!/bin/bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: backup-zeroos-data.sh [--include-runtime | --include-configuration] [--output PATH]

Packages a coordinated zeroOS staging capture into a new Desktop backup directory
by default. Live application state must enter through the backup service so its
mutation gate remains closed until staging completes. --include-runtime additionally
copies captured ZeroOS/runtime and ~/.zeroos. ZeroOS/models, node_modules, and the
source checkout are never copied. --include-configuration packages only the already
captured selected config.json (plus runtime-preferences.json when one was saved),
independently of executable runtime.

The output is a portable, checksum-verified backup. Runtime is excluded unless
explicitly requested. The selected data root's model directory always stays out.
USAGE
}

die() {
  echo "backup-zeroos-data.sh: $*" >&2
  exit 1
}

include_runtime=0
include_configuration=0
output=""
while (($# > 0)); do
  case "$1" in
    --include-runtime)
      include_runtime=1
      shift
      ;;
    --include-configuration)
      include_configuration=1
      shift
      ;;
    --output)
      (($# >= 2)) || die "--output needs a path"
      output="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1"
      ;;
  esac
done

[[ "$include_runtime" -eq 0 || "$include_configuration" -eq 0 ]] || die "choose runtime or configuration-only inclusion"

command -v rsync >/dev/null 2>&1 || die "rsync is required"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
python="$(/bin/bash "$script_dir/backup-python.sh")" || die "Backup tools could not select the release interpreter"
source_root="$(cd "$script_dir/.." && pwd -P)"
inventory_helper="$script_dir/backup_inventory.py"
[[ -f "$inventory_helper" ]] || die "exact-inventory helper is unavailable: $inventory_helper"

data_root="${ZEROOS_DATA_ROOT:-$HOME/ZeroOS}"
config_dir="${ZEROOS_BACKUP_CONFIG_DIR:-$HOME/.zeroos}"
[[ -d "$data_root" ]] || die "data root does not exist: $data_root"
data_root="$(cd "$data_root" && pwd -P)"

original_root="${ZEROOS_BACKUP_ORIGINAL_ROOT:-}"
staging_root="${ZEROOS_BACKUP_STAGING_ROOT:-}"
captured_at="${ZEROOS_BACKUP_CAPTURED_AT:-}"
[[ -n "$original_root" && -n "$staging_root" && -n "$captured_at" ]] || \
  die "coordinated staging identity and capture metadata are required; start backups through zeroOS"
[[ -d "$original_root" ]] || die "original data root does not exist: $original_root"
original_root="$(cd "$original_root" && pwd -P)"
[[ -d "$staging_root" ]] || die "backup staging root does not exist: $staging_root"
staging_root="$(cd "$staging_root" && pwd -P)"
[[ "$data_root" == "$staging_root/ZeroOS" && "$data_root" != "$original_root" ]] || \
  die "backup input is not the owned coherent staging payload"
[[ "$captured_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$ ]] || \
  die "coherent capture timestamp is invalid"
capture_mode="coherent-staging"

parent_guard=()
if [[ -n "${ZEROOS_BACKUP_SELECTED_FOLDER:-}" ]]; then
  [[ -z "$output" && "${ZEROOS_BACKUP_SELECTED_DEVICE:-}" =~ ^[0-9]+$ && "${ZEROOS_BACKUP_SELECTED_INODE:-}" =~ ^[0-9]+$ ]] || die "invalid selected backup folder proof"
  [[ -d "$ZEROOS_BACKUP_SELECTED_FOLDER" ]] || die "Backup folder is unavailable. Reconnect its disk or choose another folder."
  output="$ZEROOS_BACKUP_SELECTED_FOLDER/zeroOS-data-backup-$(date +%Y%m%d-%H%M%S)"
  parent_guard=(--expected-parent "$ZEROOS_BACKUP_SELECTED_DEVICE" "$ZEROOS_BACKUP_SELECTED_INODE")
elif [[ -z "$output" ]]; then
  output="$HOME/Desktop/zeroOS-data-backup-$(date +%Y%m%d-%H%M%S)"
fi
output="${output/#\~/$HOME}"

case "$data_root" in
  "$source_root"|"$source_root"/*)
    die "refusing to back up the source checkout"
    ;;
esac
case "$original_root" in
  "$source_root"|"$source_root"/*)
    die "refusing to back up the source checkout"
    ;;
esac

success=0
output_created=0
output_device=""
output_inode=""
payload_device=""
payload_inode=""
cleanup() {
  if [[ "$success" -eq 0 && "$output_created" -eq 1 ]]; then
    if ! "$python" -E -s -B "$inventory_helper" cleanup-output \
      "$output" "$output_device" "$output_inode" "$payload_device" "$payload_inode" >/dev/null; then
      echo "backup-zeroos-data.sh: exact-identity cleanup did not complete; output was not recursively removed through an unverified path: $output" >&2
    fi
  fi
}
trap cleanup EXIT INT TERM

requested_output="$output"
receipt="$("$python" -E -s -B "$inventory_helper" prepare-output "$requested_output" "$original_root" "$source_root" ${parent_guard[@]+"${parent_guard[@]}"})" || die "output containment validation failed"
IFS=$'\t' read -r output output_device output_inode payload_device payload_inode extra <<< "$receipt"
[[ -n "$output" && -n "$output_device" && -n "$output_inode" && -n "$payload_device" && -n "$payload_inode" && -z "${extra:-}" ]] || \
  die "exact-inventory helper returned an invalid output receipt"
output_created=1

confirm_output() {
  "$python" -E -s -B "$inventory_helper" assert-output \
    "$output" "$output_device" "$output_inode" "$payload_device" "$payload_inode" >/dev/null
}

receipt_args=(describe-exclusions "$staging_root")
if [[ "$include_runtime" -eq 1 ]]; then
  [[ -d "$data_root/runtime" ]] || die "captured runtime directory is missing"
  [[ -d "$config_dir" ]] || die "selected configuration directory is missing"
  receipt_args+=(--configuration "$config_dir")
fi
omission_counts="$("$python" -E -s -B "$inventory_helper" "${receipt_args[@]}")"

confirm_output
# Capture owns the data-root filter. Packaging copies the complete staged tree.
rsync -a "$data_root/" "$output/ZeroOS/"

if [[ "$include_runtime" -eq 1 ]]; then
  confirm_output
  mkdir "$output/.zeroos"
  confirm_output
  rsync -a --exclude=.DS_Store --exclude='node_modules/' --exclude='runtime/' \
    --exclude='/last-session.json' "$config_dir/" "$output/.zeroos/"
  [[ "$("$python" -E -s -B "$inventory_helper" "${receipt_args[@]}")" == "$omission_counts" ]] || \
    die "local configuration exclusions changed while capturing the backup"
fi

if [[ "$include_configuration" -eq 1 ]]; then
  confirm_output
  "$python" -I -B - "$staging_root" "${ZEROOS_BACKUP_CONFIG_SNAPSHOT:-}" "$output" "${ZEROOS_BACKUP_RUNTIME_PREFERENCES_SNAPSHOT:-}" <<'PYCONFIG'
import os,stat,sys
from pathlib import Path
stage,source,output=map(Path,sys.argv[1:4])
preferences=sys.argv[4]
identity=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_nlink,s.st_uid,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def frozen(source,name,limit):
 if source != stage/'.zeroos'/name or str(source.resolve()) != str(source): raise ValueError(name+' is not the frozen capture')
 before=source.lstat()
 if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or before.st_uid!=os.getuid() or before.st_size>limit or before.st_mode&0o022: raise ValueError('unsafe captured '+name)
 fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  if identity(os.fstat(fd))!=identity(before): raise ValueError('captured '+name+' changed')
  body=os.read(fd,limit+1)
  if len(body)!=before.st_size or identity(os.fstat(fd))!=identity(before): raise ValueError('captured '+name+' changed')
 finally: os.close(fd)
 return body
body=frozen(source,'config.json',8192)
# 69191: the Runtime settings file is optional (absent before it was ever saved, and in older captures).
extra=frozen(Path(preferences),'runtime-preferences.json',4096) if preferences else None
(output/'.zeroos').mkdir(mode=0o700)
for name,data in (('config.json',body),('runtime-preferences.json',extra)):
 if data is None: continue
 fd=os.open(output/'.zeroos'/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'wb') as stream: stream.write(data)
PYCONFIG
fi

# Derive the version from the validated staged root, never from a caller flag.
backup_schema="$("$python" -I -B -c 'import sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); from content_layout import read_layout,validate_inventory; r=Path(sys.argv[2]); v=read_layout(r)["layoutVersion"]; validate_inventory(r) if v==2 else None; print(3 if v==2 else 2)' "$(dirname "$inventory_helper")" "$output/ZeroOS")"
content_layout_version="$([[ "$backup_schema" == 3 ]] && echo 2 || echo 1)"
if [[ "$include_configuration" -eq 1 ]]; then backup_schema=4; fi
confirm_output
(
  set -C
  printf 'zeroOS data backup\nbackupSchemaVersion=%s\nscope=ZeroOS\ncreatedAt=%s\ndataRoot=%s\ncaptureMode=%s\nincludedRuntime=%s\nruntimeExcludedByDefault=1\nmodelsExcluded=1\nsourceCheckoutExcluded=1\nlifecycleMarkerExcluded=1\nexcludedPaths=%s\n' \
    "$backup_schema" "$captured_at" "$original_root" "$capture_mode" "$include_runtime" "$omission_counts" > "$output/BACKUP-INFO.txt"
  if [[ "$include_configuration" -eq 1 ]]; then printf 'includedConfiguration=1\ncontentLayoutVersion=%s\n' "$content_layout_version" >> "$output/BACKUP-INFO.txt"; fi
)

confirm_output
"$python" -E -s -B "$inventory_helper" create "$output" >/dev/null
confirm_output

success=1
includes="$original_root"
if [[ "$include_runtime" -eq 1 ]]; then
  includes="$includes and $config_dir"
fi
printf 'Backup complete.\nPath: %s\nIncludes: %s\nManifest: %s\n' \
  "$output" "$includes" "$output/MANIFEST.sha256"
