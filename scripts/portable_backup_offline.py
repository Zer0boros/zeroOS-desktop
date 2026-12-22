"""Native stopped portable archive effects. No browser or ordinary CLI admission."""
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import secrets
import stat
import subprocess
import time

from external_data_root import assert_no_pending
from backup_inventory import EXCLUSION_CLASSES
import identity_selection
import private_connection_offline
import restore_promotion as recovery
from offline_recovery import Channel, encoded
from owned_runtime import resolve_owned_node
from portable_creation import directory_record, discard_private, receipt_channel, verify_private
from portable_backup_transport import seal_backup

PORTS = private_connection_offline.PORTS
CAPTURE_FAILURE_PREFIX = b'PORTABLE_CAPTURE_FAILURE='
CAPTURE_FAILURES = {
    b'stopped-admission': 'The stopped service or private backup staging could not be verified.',
    b'identity': 'The selected data folder or server identity could not be verified.',
    b'coding-history': 'The saved ZER0 Coding history could not be verified.',
    b'coding-unsettled': 'ZER0 Coding still has work that has not settled.',
    b'data-capture': 'The stopped data could not be copied and verified.',
    b'service-custody': 'The saved private connection or service keys could not be verified.',
    b'capture-receipt': 'The completed backup staging could not be verified.',
}


def owned_path(value, label):
    if (not isinstance(value, str) or not value.startswith('/') or str(Path(value)) != value
            or '..' in Path(value).parts or any(ord(char) < 32 or ord(char) == 127 for char in value)):
        raise ValueError(label + ' must be an exact absolute path')
    path = Path(value)
    try:
        identity_selection.real(path, os.getuid(), 'directory')
    except FileNotFoundError as error:
        raise ValueError(label + ' is missing. Reconnect the selected drive or choose another folder.') from error
    return path


def overlaps(a, b):
    return a == b or a in b.parents or b in a.parents


def backup_folder(value, selected, release):
    folder = owned_path(value, 'Backup folder')
    root, workspace, configuration = (Path(selected[k]) for k in ('root', 'workspaceParent', 'configurationDirectory'))
    control = Path(selected['home']) / recovery.SUPPORT
    if any(overlaps(folder, owned) for owned in (root, configuration, release, control)) or folder == workspace:
        raise ValueError('Choose a backup folder separate from zeroOS data and configuration.')
    if workspace in folder.parents and folder.relative_to(workspace).parts[0].startswith('.'):
        raise ValueError('Choose a backup folder separate from zeroOS service custody.')
    return folder


@contextmanager
def stopped_locks(selected, release, *data_parents):
    configuration = Path(selected['configurationDirectory'])
    runtime = release / '.zeroos-runtime'
    support = Path(selected['home']) / recovery.SUPPORT
    for parent in (configuration, runtime, support):
        identity_selection.real(parent, os.getuid(), 'directory')
    installation = support / 'installation.lock'
    maintenance = configuration / 'identity-maintenance.lock'
    launcher = runtime / 'launcher.lock'
    known = [installation, maintenance, launcher, *(parent / '.zeroos-promotion.lock' for parent in dict.fromkeys(data_parents))]
    _, others = private_connection_offline.lock_paths(selected, release)
    held = []
    try:
        for lock in known:
            private_connection_offline.take(lock, os.getuid(), True, held)
        for lock in others:
            if lock not in known:
                private_connection_offline.take(lock, os.getuid(), False, held)
        yield held
    finally:
        for fd in reversed(held):
            os.close(fd)


def clean_off(selected):
    config = Path(selected['configurationDirectory'])
    identity_selection.real(config / 'last-session.json', os.getuid(), 'file')
    receipt = recovery.require_clean_off(Path(selected['home']))
    recovery.require_services_absent(PORTS)
    return receipt


def capture_stage(release, stage, held, lifecycle, expected, inventory_pin):
    node = resolve_owned_node(release)
    env = {'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
    env['ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256'] = inventory_pin
    with receipt_channel(stage.parent, 0, 1, 2, *held) as (fd, receive):
        process = subprocess.run([
            str(node), '--import', str(release / 'node_modules/tsx/dist/loader.mjs'),
            str(release / 'scripts/portable-backup-capture.mjs'),
        ], input=encoded({'privateStage': str(stage), 'stageIdentity': expected,
                          'lifecycleSha256': lifecycle['sha256'], 'locks': held, 'receiptFd': fd}),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(*held, fd), cwd=release, env=env)
        try:
            projection = json.loads(process.stdout) if len(process.stdout) <= 4096 else None
        except (ValueError, UnicodeDecodeError):
            projection = None
        excluded = projection.get('excludedPaths') if isinstance(projection, dict) else None
        valid = (isinstance(projection, dict) and set(projection) == {'captured', 'excludedPaths'}
                 and projection['captured'] is True and isinstance(excluded, dict)
                 and not excluded.keys() - EXCLUSION_CLASSES
                 and all(type(count) is int and 0 < count <= 2**53-1 for count in excluded.values()))
        if process.returncode or not valid:
            diagnostics = (process.stderr or b'')[-256:].splitlines()
            diagnostic = diagnostics[-1] if diagnostics else b''
            reason = CAPTURE_FAILURES.get(diagnostic[len(CAPTURE_FAILURE_PREFIX):]) \
                if diagnostic.startswith(CAPTURE_FAILURE_PREFIX) else None
            raise ValueError('Portable backup stopped. ' + (reason or 'The capture helper did not return a verified result.'))
        receipt = receive()
        if receipt['root'] != expected:
            raise ValueError('Portable capture staging identity changed.')
        return receipt, excluded


def export_archive(channel, release, request, selected, reader):
    from identity_setup import confirm
    folder = backup_folder(request['folder'], selected, release)
    root = Path(selected['root'])
    config = Path(selected['configurationDirectory'])
    name = datetime.now(timezone.utc).strftime('zeroOS-portable-backup-%Y%m%d-%H%M%S.zeroosbackup')
    destination = folder / name
    with stopped_locks(selected, release, root.parent) as held:
        def describe(check_services=True):
            if identity_selection.select(release) != selected:
                raise ValueError('Selected root or configuration changed while zeroOS was stopped.')
            assert_no_pending(config)
            recovery.require_no_pending(root.parent)
            current = backup_folder(request['folder'], selected, release)
            marker = clean_off(selected) if check_services else recovery.require_clean_off(Path(selected['home']))
            if os.path.lexists(destination):
                raise ValueError('A backup already uses this name. Existing backups were preserved.')
            return {'action': 'portable-export', 'root': str(root), 'folder': str(folder), 'archive': str(destination),
                    'folderIdentity': recovery.identity(current), 'lifecycle': marker, 'reader': reader}

        def effect(binding):
            approved = binding['target']
            stage = config / ('.portable-capture-' + secrets.token_hex(16))
            expected = directory_record(stage)['id']
            receipt = None
            try:
                receipt, excluded = capture_stage(release, stage, held, approved['lifecycle'], expected,reader['inventorySha256'])
                def recheck():
                    channel.live()
                    if describe(check_services=False) != approved:
                        raise ValueError('Portable backup source or destination changed.')
                    verify_private(stage, receipt)
                code = seal_backup(release, stage, destination, recheck)
            finally:
                private_stage_retained = not discard_private(stage, receipt)
            result = {'kind': 'result', 'state': 'completed', 'operationId': binding['operationId'],
                      'archive': str(destination), 'recoveryCode': code, 'privateStageRetained': private_stage_retained,
                      'excludedPaths': excluded}
            channel.send(result)
            return result

        return confirm(channel, describe, effect)


def run(channel, *, release):
    request = channel.receive(time.monotonic() + 30)
    fields = {'portable-export': {'folder'}, 'portable-restore': {'archive','destination','recoveryCode'},
              'portable-recover': {'operationId'}}
    keys = {'version', 'action', 'readerInventorySha256'}
    action = request.get('action') if isinstance(request, dict) else None
    if (not isinstance(action, str) or action not in fields or set(request) != keys | fields[action]
            or type(request['version']) is not int or request['version'] != 1):
        raise ValueError('Unsupported portable backup operation.')
    reader = recovery.verify_reader_release(release, request['readerInventorySha256'])
    from portable_restore import recover_archive, restore_archive
    if action == 'portable-recover':
        from portable_restore_journal import OPERATION
        import re
        if not isinstance(request['operationId'],str) or not re.fullmatch(OPERATION,request['operationId']):
            raise ValueError('Choose the exact interrupted restore operation ID.')
        return recover_archive(channel, release, request, reader)
    selected = identity_selection.select(release)
    if selected.get('mode') != 'production-required' or selected.get('scope') != 'production':
        raise ValueError('Portable backup requires the verified production controller.')
    if action == 'portable-restore':
        return restore_archive(channel, release, request, selected, reader)
    return export_archive(channel, release, request, selected, reader)


if __name__ == '__main__':
    import sys
    channel = Channel(0, 1)
    try:
        run(channel, release=Path(__file__).resolve().parents[1])
    except (OSError, ValueError, RuntimeError) as error:
        channel.send({'kind': 'refused', 'message': str(error)})
        sys.exit(1)
