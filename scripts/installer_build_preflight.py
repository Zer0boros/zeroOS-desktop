"""Observe build prerequisites and report their status read-only."""

import argparse
import json
import os
from pathlib import Path
import plistlib
import shutil
import stat
import subprocess


MINIMUM_FREE_BYTES = 70_000_000_000
CLEANUP_TARGET_BYTES = 30_000_000_000
PROBE_ATTRIBUTE = 'org.zeroos.test.synthetic'


def command(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=30)


def power_profile(source, profiles):
    first = source.splitlines()[:1]
    for supply in ('AC Power', 'Battery Power'):
        if first != [f"Now drawing from '{supply}'"]:
            continue
        _, _, settings = ('\n' + profiles).partition(f'\n{supply}:\n')
        for line in settings.splitlines():
            if not line.startswith((' ', '\t')):
                break
            fields = line.split()
            if len(fields) == 2 and fields[0] == 'lowpowermode':
                return supply, {'0': 'off', '1': 'on'}.get(fields[1], 'unknown')
        return supply, 'unknown'
    return None, 'unknown'


def ac_power(source, profiles):
    """Compatibility for older worksheets that ask about the AC profile."""
    return power_profile(source, profiles) == ('AC Power', 'off')


def power_advisory():
    try:
        supply, mode = power_profile(command('/usr/bin/pmset', '-g', 'ps').decode(),
                                     command('/usr/bin/pmset', '-g', 'custom').decode())
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return 'INFO: unavailable'
    return f'INFO: {supply}, Low Power Mode {mode}' if supply else 'INFO: unavailable'


def outside_downloads(work_dir, downloads):
    return work_dir.is_dir() and not work_dir.resolve(strict=True).is_relative_to(downloads.resolve())


def attribute_names(path):
    return command('/usr/bin/xattr', '-s', str(path)).decode().splitlines()


def provenance_controls(directory):
    empty, tagged = directory / 'empty', directory / 'tagged'
    if not stat.S_ISDIR(directory.lstat().st_mode):
        return False
    first, second = empty.lstat(), tagged.lstat()
    return (stat.S_ISREG(first.st_mode) and stat.S_ISREG(second.st_mode)
            and first.st_nlink == second.st_nlink == 1
            and attribute_names(directory) == attribute_names(empty) == []
            and attribute_names(tagged) == [PROBE_ATTRIBUTE])


def one_shot_configuration(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size > 64 * 1024:
        return False
    job = plistlib.loads(path.read_bytes())
    if not isinstance(job, dict):
        return False
    args = job.get('ProgramArguments')
    triggers = {'Program', 'StartCalendarInterval', 'StartInterval', 'WatchPaths', 'QueueDirectories',
                'Sockets', 'MachServices', 'LaunchEvents', 'ProcessType'}
    return (job.get('RunAtLoad') is True and job.get('KeepAlive') is False
            and job.get('Umask') == 0o022 and not triggers.intersection(job)
            and isinstance(args, list) and len(args) > 5
            and args[:5] == ['/usr/bin/caffeinate', '-i', '/usr/bin/python3', '-I', '-B'])


def checkout_modes(root, entries):
    def mode(path):
        value = path.lstat().st_mode
        return stat.S_IFMT(value) | stat.S_IMODE(value)

    admin = root / '.git'
    if any(mode(path) != 0o40755 for path in (root, admin)):
        return False
    if any(mode(admin / name) != 0o100644 for name in ('HEAD', 'config', 'index')):
        return False
    checked = {root}
    for row in entries.split(b'\0'):
        if not row:
            continue
        header, name = row.split(b'\t', 1)
        wanted = header.split(b' ', 1)[0]
        relative = Path(os.fsdecode(name))
        if wanted not in (b'100644', b'100755', b'120000') or relative.is_absolute() or '..' in relative.parts:
            return False
        path = root / relative
        for relative_parent in reversed(relative.parents):
            parent = root / relative_parent
            if parent in checked:
                continue
            if mode(parent) != 0o40755:
                return False
            checked.add(parent)
        actual = mode(path)
        if wanted == b'120000':
            if not stat.S_ISLNK(actual):
                return False
        elif actual != int(wanted, 8):
            return False
    return bool(entries)


def inspect(source, work_dir, downloads, probe_dir=None, launchd_plist=None):
    def git(*args):
        return command('/usr/bin/git', '--no-optional-locks', '-C', str(source), *args)

    def observe(check):
        try:
            return 'PASS' if check() else 'FAIL'
        except (OSError, ValueError, plistlib.InvalidFileException, subprocess.SubprocessError):
            return 'NOT RUN'

    # Use one observation for the decision and the operator report. Space above
    # the reserve is not evidence that old files can actually be reclaimed.
    try:
        free = shutil.disk_usage(work_dir).free
        budget = {
            'freeBytes': free,
            'reserveBytes': MINIMUM_FREE_BYTES,
            'availableAboveReserveBytes': max(0, free - MINIMUM_FREE_BYTES),
            'reviewCleanup': free <= MINIMUM_FREE_BYTES,
            'cleanupTargetBytes': CLEANUP_TARGET_BYTES,
        }
    except (OSError, ValueError):
        budget = None

    return {
        'R1.workOutsideDownloads': observe(lambda: outside_downloads(work_dir, downloads)),
        'R1.provenanceControls': observe(lambda: provenance_controls(probe_dir)) if probe_dir else 'NOT RUN',
        'R2.power': power_advisory(),
        'R2.diskSpace': 'NOT RUN' if budget is None else ('PASS' if free >= MINIMUM_FREE_BYTES else 'FAIL'),
        'R2.diskBudget': budget,
        'R2.uptimeReadable': observe(lambda: bool(command('/usr/bin/uptime').strip())),
        'R2.remoteSessionAndTimedRun': 'NOT RUN',
        'R3.oneShotPlist': observe(lambda: one_shot_configuration(launchd_plist)) if launchd_plist else 'NOT RUN',
        'R3.executedJobRemoval': 'NOT RUN',
        'R4.signingRehearsal': 'NOT RUN',
        'R6.readerBudgets': 'NOT RUN',
        'R10.cleanSource': observe(lambda: not git('status', '--porcelain')),
        'R10.checkoutModes': observe(lambda: checkout_modes(source, git('ls-tree', '-r', '-z', 'HEAD'))),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', required=True, type=Path)
    parser.add_argument('--probe-dir', type=Path, help='Fresh empty and tagged entries created by the exact worker.')
    parser.add_argument('--launchd-plist', type=Path, help='One-shot job definition to inspect without loading it.')
    args = parser.parse_args()
    source = Path(__file__).resolve().parents[1]
    result = inspect(source, args.work_dir, Path.home() / 'Downloads', args.probe_dir, args.launchd_plist)
    print(json.dumps(result, indent=2))
    if 'FAIL' in result.values():
        return 1
    return 2 if 'NOT RUN' in result.values() else 0


if __name__ == '__main__':
    raise SystemExit(main())
