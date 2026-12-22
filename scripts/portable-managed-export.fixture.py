"""Use the actual stopped Export and its Node capture with a disposable OS-selection stand-in."""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from unittest.mock import patch

import identity_selection
from login_binding import create as bind_login, expected_record
from native_installation import installation_lock
import portable_backup_offline as offline
import portable_restore as restore
import qualification
from portable_backup_inventory import InventoryError
from portable_backup_transport import stage_archive


class Channel:
    def __init__(self, approve=True, restore_destination=None, trust_cleared=True):
        self.approve = approve
        self.restore_destination = restore_destination
        self.trust_cleared = trust_cleared
        self.approvals = 0

    def send(self, value):
        self.last = value
        if value['kind'] == 'approval':
            self.approvals += 1

    def receive(self, _deadline):
        if not self.approve:
            return {}
        binding = self.last['binding']
        reply = dict(action='apply', digest=self.last['digest'], nonce=binding['nonce'])
        if self.restore_destination is not None:
            if binding['action'] != 'portable-restore' or binding['operation']['live']['path'] != str(self.restore_destination):
                raise AssertionError('Unexpected synthetic approval target.')
            reply['trustCleared'] = self.trust_cleared  # Synthetic acknowledgement only. No Keychain calls.
        return reply

    def live(self, _deadline=None):
        pass


def fixture_reader(release):
    # This opt-in fixture links to its test dependencies; inventory the link itself.
    from restore_promotion import tree_inventory
    return {'inventorySha256': tree_inventory(release)['digest']}


def move_backup(release, account, archive, code, source_root, source_config, authenticated, node, invoke):
    original = restore.observe_tree(source_root)
    original_config = (source_config / 'config.json').read_bytes()
    original_archive = sha256(archive.read_bytes()).digest()
    workspace = Path(account['home']) / 'Workspace'
    root, config = workspace / 'data', workspace / '.zeroos'
    qualification.finish_production(release, account=account)
    real_select = identity_selection.select

    def select(candidate):
        if candidate != release:
            raise AssertionError('Expected the separately bound disposable release.')
        return real_select(candidate, account=account)

    reader = fixture_reader(release)
    selected = select(release)
    if any(selected[key] != value for key, value in json.loads((release / 'fixture-selection.json').read_text()).items()):
        raise AssertionError('Destination does not match its bound configuration.')
    if restore.stopped_environment(config, workspace, root, release)['kind'] != 'virgin':
        raise AssertionError('Expected the new destination to be positively verified as fresh.')
    source_store, _ = offline.recovery.identity_evidence(source_root)
    virgin_store, _ = offline.recovery.identity_evidence(root)
    if virgin_store['storeId'] == source_store['storeId']:
        raise AssertionError('The installed selections must start with different Identity stores.')

    virgin = restore.observe_tree(root)
    config_bytes = (config / 'config.json').read_bytes()
    handoff = Path(account['home']) / 'transfer'
    handoff.mkdir(mode=0o700)
    transferred = handoff / archive.name
    shutil.copyfile(archive, transferred)
    transferred.chmod(0o600)
    if transferred.stat().st_ino == archive.stat().st_ino or sha256(transferred.read_bytes()).digest() != original_archive:
        raise AssertionError('The destination needs a separate exact copy of the sealed archive.')
    publication = workspace / 'moved-data'
    request = {'archive': str(transferred), 'destination': str(publication), 'recoveryCode': code}

    def assert_no_publication():
        if (os.path.lexists(publication) or restore.observe_tree(root) != virgin
                or (config / 'config.json').read_bytes() != config_bytes or select(release) != selected
                or list(workspace.glob('.zeroos-portable-*')) or list(config.glob('.portable-custody-*'))
                or os.path.lexists(config / restore.drives.PENDING_JOURNAL)):
            raise AssertionError('A refused move changed the selected configuration or retained staging.')

    def assert_refused(channel, command, expected_error, reason, approvals):
        try:
            restore.restore_archive(channel, release, command, selected, reader)
        except expected_error as error:
            if reason not in str(error):
                raise
        else:
            raise AssertionError('An invalid portable move completed.')
        if channel.approvals != approvals:
            raise AssertionError('Portable Restore requested approval at the wrong stage.')
        assert_no_publication()

    def unpack(*args, **options):
        return stage_archive(*args, node=node, **options)

    with patch.object(restore, 'resolve_owned_node', return_value=node), \
         patch.object(restore, 'stage_archive', side_effect=unpack), \
         patch.object(restore.recovery, 'require_services_absent'), \
         patch.object(restore.subprocess, 'run', side_effect=invoke), \
         patch.object(identity_selection, 'select', side_effect=select):
        wrong = ('A' if code[0] != 'A' else 'B') + code[1:]
        assert_refused(Channel(), {**request, 'recoveryCode': wrong},
                       InventoryError, 'authentication', 0)
        # A clean marker represents an already-used destination. Its unrelated Identity cannot be replaced.
        marker = config / 'last-session.json'
        marker.write_text('{"schemaVersion":1,"state":"clean"}')
        try:
            assert_refused(Channel(), request, ValueError, 'verified fresh setup', 0)
        finally:
            marker.unlink()
        assert_refused(Channel(restore_destination=publication, trust_cleared=False), request,
                       ValueError, 'approval or remembered-key clearance', 1)
        approved = Channel(restore_destination=publication)
        moved = restore.restore_archive(approved, release, request, selected, reader)
    if moved.get('state') != 'completed' or moved.get('destination') != str(publication) or approved.approvals != 1:
        raise AssertionError('Portable Restore did not record the approved publication.')
    if select(release)['root'] != str(publication) or restore.observe_tree(root) != virgin:
        raise AssertionError('Portable Restore failed to select the moved data and retain the previous root.')
    restored_store, evidence = offline.recovery.identity_evidence(publication)
    archived_store, archived_evidence = offline.recovery.identity_evidence(authenticated)
    if (restored_store != archived_store or restored_store['storeId'] != source_store['storeId']
            or evidence['storeId'] != source_store['storeId']
            or evidence['operationId'] != moved['operationId']
            or evidence['operationId'] == archived_evidence['operationId']
            or evidence['epoch'] != restored_store['epoch']):
        raise AssertionError('The restored Identity or its operation receipt does not match the authenticated archive.')
    if (restore.observe_tree(source_root) != original or (source_config / 'config.json').read_bytes() != original_config
            or any(sha256(path.read_bytes()).digest() != original_archive for path in (archive, transferred))
            or list(workspace.glob('.zeroos-portable-*')) or list(config.glob('.portable-custody-*'))
            or os.path.lexists(config / restore.drives.PENDING_JOURNAL)):
        raise AssertionError('Portable Move changed the original or retained private staging.')
    print('Fresh destination adopted the source Identity; wrong code, unrelated existing Identity and missing trust clearance refused')


def main():
    options = sys.argv[4:]
    move = len(options) == 2 and options[0] == 'move'
    if options not in ([], ['publish']) and not move:
        raise ValueError('Unsupported fixture scenario.')
    publish = options == ['publish']
    release, fixture_home, node = map(Path, sys.argv[1:4])
    selected = json.loads((release / 'fixture-selection.json').read_text())
    root, config, workspace = map(Path, (selected['root'], selected['configurationDirectory'], selected['workspaceParent']))
    if Path.home() != fixture_home or fixture_home not in release.parents or workspace != fixture_home \
            or workspace not in root.parents or workspace not in config.parents:
        raise ValueError('Disposable selection required.')
    publication = fixture_home / 'published-restore'
    if (publish or move) and (root != fixture_home / 'source-data' or not fixture_home.name.startswith('portable-caller-home-')
                             or not fixture_home.parent.name.startswith('coding-build-') or os.path.lexists(publication)):
        raise ValueError('Separate disposable publication required.')
    consumers = {release: fixture_home}
    if move:
        destination_release = Path(options[1])
        destination_home = destination_release.parent
        if (destination_home.parent != fixture_home.parent or not destination_home.name.startswith('destination-mac-')
                or destination_release.name != 'reader' or destination_release.resolve(strict=True) != destination_release):
            raise ValueError('Separate disposable destination required.')
        account = {'uid': os.getuid(), 'username': 'fixture-destination', 'home': str(destination_home)}
        policy = {'schema': 2, 'mode': 'production-required', 'scope': 'production',
                  'binding': 'login-record-v1', 'namespace': None, 'workspace': 'Workspace'}
        with installation_lock(destination_home, os.getuid()):
            bind_login(expected_record(account, policy['workspace']))
        marker_contents = json.dumps(policy).encode()
        (destination_release / 'identity-build.json').write_bytes(marker_contents)
        (destination_release / 'backend-release.json').write_text(json.dumps({
            'identityPolicySha256': sha256(marker_contents).hexdigest(),
        }))
        consumers[destination_release] = destination_home
    reader = fixture_reader(release)
    marker = offline.recovery.sha(config / 'last-session.json')
    locks = [fixture_home / offline.recovery.SUPPORT / 'installation.lock', config / 'identity-maintenance.lock',
             release / '.zeroos-runtime/launcher.lock', root.parent / '.zeroos-promotion.lock']

    @contextmanager
    def stopped(*_args):
        held = []
        try:
            for lock in locks:
                lock.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                held.append(os.open(lock, os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR, 0o600))
            yield held
        finally:
            for fd in held:
                os.close(fd)

    run = subprocess.run

    def invoke(arguments, *args, **kwargs):
        worker = Path(arguments[-1])
        reader = worker.parent.parent
        if reader in consumers and worker in (reader / 'scripts/portable-backup-capture.mjs',
                                               reader / 'scripts/portable-restore-qualify.mjs'):
            arguments = [arguments[0], '--experimental-test-module-mocks', *arguments[1:3],
                         '--import', str(reader / 'fixture-selection.mjs'), arguments[3]]
            kwargs['env']['HOME'] = str(consumers[reader])
            kwargs['env']['TSX_DISABLE_CACHE'] = '1'
            if worker.name == 'portable-restore-qualify.mjs':
                kwargs['stderr'] = None
        return run(arguments, *args, **kwargs)

    from portable_backup_transport import seal_backup
    def seal(reader, stage, destination, check):
        return seal_backup(reader, stage, destination, check, node=node)

    with patch.object(offline, 'resolve_owned_node', return_value=node), \
         patch.object(offline, 'seal_backup', side_effect=seal), \
         patch.object(offline, 'stopped_locks', side_effect=stopped), \
         patch.object(identity_selection, 'select', return_value=selected), \
         patch.object(offline, 'clean_off', return_value={'sha256': marker}), \
         patch.object(offline.recovery, 'require_clean_off', return_value={'sha256': marker}), \
         patch.object(offline.subprocess, 'run', side_effect=invoke):
        result = offline.export_archive(Channel(), release, {'folder': str(fixture_home.parent / ('portable-exports-' + release.parent.name))}, selected, reader)

    if result['privateStageRetained'] or list(config.glob('.portable-capture-*')):
        raise AssertionError('Complete managed Export retained its verified staging.')
    authenticated = fixture_home / 'authenticated'
    stage_archive(release, Path(result['archive']), authenticated, result['recoveryCode'], node=node)
    print('Authenticated managed Portable Export and verified private cleanup')

    def unpack(*args, **options):
        return stage_archive(*args, node=node, **options)

    archive = Path(result['archive'])
    original_archive = archive.read_bytes() if publish else None
    original_root = restore.observe_tree(root) if publish else None
    request = {'archive': str(archive), 'destination': str(root), 'recoveryCode': result['recoveryCode']}
    with patch.object(restore, 'resolve_owned_node', return_value=node), \
         patch.object(restore, 'stage_archive', side_effect=unpack), \
         patch.object(restore, 'stopped_locks', side_effect=stopped), \
         patch.object(restore.recovery, 'require_services_absent'), \
         patch.object(restore.subprocess, 'run', side_effect=invoke), \
         patch.object(identity_selection, 'select', return_value=selected):
        try:
            restore.restore_archive(Channel(False), release, request, selected, reader)
        except ValueError as error:
            if 'approval or remembered-key clearance' not in str(error):
                raise
        else:
            raise AssertionError('Declined Portable Restore completed.')
        if publish:
            if any(root.parent.glob('.zeroos-portable-*')) or any(config.glob('.portable-custody-*')):
                raise AssertionError('Declined restore retained staging before the publication check.')
            request['destination'] = str(publication)
            promoted = restore.restore_archive(Channel(restore_destination=publication), release, request, selected, reader)
            if promoted.get('state') != 'completed' or Path(promoted['destination']) != publication:
                raise AssertionError('Disposable Portable promotion did not complete.')
            if json.loads((config / 'config.json').read_text())['dataRoot'] != str(publication):
                raise AssertionError('Synthetic selector did not use the approved destination.')
            if archive.read_bytes() != original_archive or restore.observe_tree(root) != original_root:
                raise AssertionError('Portable promotion changed the archive or original data.')
            print('Approved Portable Restore published to a separate disposable folder; original and archive preserved')
    if list(root.parent.glob('.zeroos-portable-*')) or list(config.glob('.portable-custody-*')):
        raise AssertionError('Declined managed Restore retained verified staging.')
    print('Refused managed Portable Restore cleaned verified stages')

    if move:
        move_backup(destination_release, account, archive, result['recoveryCode'], root, config,
                    authenticated / 'Data', node, invoke)



if __name__ == '__main__':
    main()
