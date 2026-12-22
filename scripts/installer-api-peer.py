"""Verify the kernel-attributed installer peer of the installed API control socket."""
import os
from pathlib import Path
import pwd
import re
import socket
import subprocess
import sys

from installed_controller_handoff import _decode_cutover_binding
from installer_launcher_handoff import immutable_input
from installer_maintenance_peer import peer_cdhash
from installer_maintenance_transport import _check_peer, inspect_process


def _check_signature(application):
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', str(application)],
                   check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=8, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})


def _matching_binding(applications, release, inventory):
    matches = []
    for directory in dict.fromkeys(applications):
        application = directory/'zeroOS.app'
        if not os.path.lexists(application):
            continue
        if application.resolve(strict=True) != application:
            raise ValueError()
        resource = application/'Contents/Resources/zeroos-cutover.json'
        if not os.path.lexists(resource):
            continue  # A previously installed legacy pair has no cutover issuer.
        raw = immutable_input(resource, limit=4096)
        binding = _decode_cutover_binding(raw)
        if binding['qualification'] or binding['releaseID'] != release or binding['inventorySHA256'] != inventory:
            continue
        _check_signature(application)
        if immutable_input(resource, limit=4096) != raw:
            raise ValueError()
        _check_signature(application)
        if immutable_input(resource, limit=4096) != raw:
            raise ValueError()
        matches.append(binding)
    if len(matches) != 1:
        raise ValueError()
    return matches[0]


def verify(release, inventory, pid):
    runtime = Path(__file__).resolve().parents[1]
    uid = os.getuid()
    if (not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}', release)
            or not re.fullmatch(r'[a-f0-9]{64}', inventory) or runtime.name != release
            or pid <= 1 or uid == 0):
        raise ValueError()
    home = Path(pwd.getpwuid(uid).pw_dir)
    if runtime != home/'Library/Application Support/zeroOS/releases'/release:
        raise ValueError()
    binding = _matching_binding((Path('/Applications'), home/'Applications'),release,inventory)
    with socket.socket(fileno=3) as control:
        _check_peer(control, inspect_process(pid), peer_cdhash(binding['issuerCDHash']))


if __name__ == '__main__':
    try:
        if len(sys.argv) != 4:
            raise ValueError()
        verify(sys.argv[1], sys.argv[2], int(sys.argv[3]))
    except (OSError, ValueError, RuntimeError, KeyError, subprocess.SubprocessError):
        raise SystemExit(78) from None
