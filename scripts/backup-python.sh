#!/bin/bash
# Called with /bin/bash. The enclosing checked release selects the interpreter.
set -eu
script_dir="$(cd -P -- "${BASH_SOURCE[0]%/*}" && pwd -P)"
root="${script_dir%/*}"
parent="${root%/*}"
if [[ "${parent##*/}" == releases || -e "$root/backend-release.json" || -L "$root/backend-release.json" ]]; then
  directory="$root/runtime/python/bin"
  python="$directory/zeroos-python"
  if [[ ! -f "$python" || ! -x "$python" || -L "$python" || "$(cd -P -- "$directory" && pwd -P)" != "$directory" ]]; then
    echo 'The zeroOS Python runtime is unavailable. Please reinstall zeroOS.' >&2
    exit 1
  fi
else
  python=/usr/bin/python3
fi
printf '%s\n' "$python"
