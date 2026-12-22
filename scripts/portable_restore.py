"""Prepare an authenticated archive and bind its closed publication units."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import uuid

import content_layout
import external_data_root as drives
from offline_recovery import encoded
import qualification
import restore_promotion as recovery
from private_connection import configuration, binding
from portable_backup_inventory import INFO, validated_info
from portable_backup_offline import overlaps, owned_path, stopped_locks
from portable_creation import (
    directory_record, discard_private, facts, matches, move_prefix, receipt_channel, record, reject, transfer, verify_private,
)
from portable_backup_transport import stage_archive
from portable_restore_journal import digest, exclusive_file, observe_tree, prepare_selectors, read_fixed, run_transition
from owned_runtime import resolve_owned_node

PORTS = (8080, 8787, 8090)


def stopped_environment(config, workspace, current_root, release):
    marker = config / 'last-session.json'
    if recovery.exists(marker):
        raw = read_fixed(marker, 8192)
        value = json.loads(raw)
        if not isinstance(value, dict) or type(value.get('schemaVersion')) is not int or value['schemaVersion'] != 1 or value.get('state') != 'clean':
            raise ValueError('A clean shutdown is required before portable restore.')
        return {'kind': 'clean', 'markerSha256': digest(raw)}
    initial = config / 'config.json'
    v = configuration(json.loads(read_fixed(initial, 8192)))
    if v != {'dataRoot': str(workspace / 'data'), 'layoutVersion': 2} or current_root != workspace / 'data':
        raise ValueError('First-use restore requires the positively verified fresh macOS setup.')
    if any(recovery.exists(workspace / name) for name in ('.zeroos-p3', '.zeroos-p3-provider',
                '.zeroos-private-connection', 'private-ca', 'private-control', 'p3-control')):
        raise ValueError('Existing service custody requires a recorded clean shutdown.')
    runtime = release / '.zeroos-runtime'
    if any(recovery.exists(runtime / name) for name in ('launcher.pid', 'launcher.log', 'backend.log', 'frontend.log', 'startup-timing.log')):
        raise ValueError('Previous release activity requires a recorded clean shutdown.')
    layout = content_layout.read_layout(current_root, 2)
    store, evidence = recovery.identity_evidence(current_root)
    # docs/architecture-gates/2026-12-07-205-restore-schema3-seed.md: the exact schema-2 seed on every release, or, on a
    # release with the Personal package marker, the exact schema-3 seed with the EMPTY remote section that Fresh Setup
    # births there (qualification-setup.mjs). Same rule as qualification.finish_production; every other shape refuses.
    remote = (store['schemaVersion'] == 3 and qualification.personal_access_release(release)
              and qualification.fresh_remote(store.get('remote')))
    if (layout['partitions'] or layout['descriptorVersion'] != 1
            or set(store) != (qualification.FRESH_STORE_KEYS | {'remote'} if remote else qualification.FRESH_STORE_KEYS)
            or store['schemaVersion'] != (3 if remote else 2)
            or store['epoch'] != 1 or store['revision'] != 1
            or store['authRun'] != {'generation': 0, 'state': 'clean', 'openedAt': None, 'closedAt': None}
            or store['recovery'] is not None or len(store['activity']) != 1
            or store['activity'][0].get('kind') != 'store-initialized'
            or len(store['accounts']) != 1 or store['accounts'][0].get('lifecycle') != 'active'
            or store['accounts'][0].get('hold') is not None or evidence['epoch'] != 0 or evidence['operationId'] is not None):
        raise ValueError('Destination is not the exact fresh Identity seed.')
    allowed = {*qualification.FRESH_FILES, 'content-layout.json'}
    rows = recovery.tree_inventory(current_root)['rows']
    if any(row[1] not in ('directory', 'file') or row[1] == 'file' and row[0] not in allowed for row in rows):
        raise ValueError('The first-use destination contains existing data.')
    return {'kind': 'virgin', 'seed': observe_tree(current_root)}


def choose_destination(selected, value, archive, release):
    workspace, current = Path(selected['workspaceParent']), Path(selected['root'])
    if not isinstance(value, str) or not value.startswith('/') or str(Path(value)) != value or '..' in Path(value).parts:
        raise ValueError('Choose a canonical destination data folder.')
    target = Path(value)
    parent = owned_path(str(target.parent), 'Restore destination drive or parent')
    internal = workspace in target.parents
    if internal:
        if target.relative_to(workspace).parts[0].startswith('.'):
            raise ValueError('Data cannot overlap internal configuration or service custody.')
        volume = None
    else:
        drives.target_path(target)
        _, volume = drives.volume_identity(parent, os.getuid(), drives.pinned_probe(release, os.getuid()))
    if ((target != current and overlaps(target, current))
            or any(overlaps(target, item) for item in (archive, Path(selected['configurationDirectory']), release))):
        raise ValueError('Choose a data folder separate from the original backup and internal control.')
    if recovery.exists(target):
        owned_path(str(target), 'Destination data folder')
        if target != current and any(target.iterdir()):
            raise ValueError('Choose an empty folder or the exact current data folder.')
        if target.lstat().st_dev != parent.lstat().st_dev:
            raise ValueError('Choose a real folder below the destination volume mount.')
        if volume is not None:
            _, root_volume = drives.observe(target, os.getuid(), release=release)
            if root_volume != volume:
                raise ValueError('Destination and parent do not share the approved drive.')
    return target, volume


def run_qualifier(release, request, locks, custody, provider, inventory_pin):
    node = resolve_owned_node(release)
    storage = Path(request['custodyStage'])
    verify_private(storage, custody)
    entries = custody['entries']
    slot = str(provider.relative_to(storage)) if provider is not None else None
    credentials = slot + '/credentials.json' if slot else None
    historical = slot + '/portable-revocations.json' if slot else None
    prior = {'slot': entries.get(slot), 'credentials': entries.get(credentials), 'historical': entries.get(historical)}
    with receipt_channel(storage.parent, 0, 1, 2, *locks) as (fd, receive):
        process = subprocess.run([str(node), '--import', str(release / 'node_modules/tsx/dist/loader.mjs'),
                                  str(release / 'scripts/portable-restore-qualify.mjs')],
                                 cwd=release, input=encoded({**request, 'receiptFd': fd, 'locks': locks,
                                                             'custodyIdentity': custody['root'], 'providerFacts': prior}),
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 env={'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C',
                                      'ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256':inventory_pin},
                                 pass_fds=(*locks, fd))
        if process.returncode != 0 or len(process.stdout) > 1024:
            raise ValueError('Portable checkpoint data or private service custody could not be qualified.')
        result = json.loads(process.stdout)
        if not isinstance(result, dict) or set(result) != {'qualified', 'providerRebind'} or result['qualified'] is not True or type(result['providerRebind']) is not bool:
            raise ValueError('Portable checkpoint qualification receipt is invalid.')
        delta = receive(delta=True)
        changed = delta['entries']
        if delta['root'] != custody['root'] or (changed and (
                not prior['credentials'] or credentials not in changed or not changed.keys() <= {credentials, historical}
                or any(entry['kind'] != 'file' or entry['id'] == (entries.get(name) or {}).get('id')
                       for name, entry in changed.items()))):
            reject()
        if changed:
            updated = {**entries, **changed}
            if historical not in changed:
                updated.pop(historical, None)
            verify_private(storage, record(custody['root'], updated))
            custody['entries'] = updated
        else:
            verify_private(storage, custody)
        return result['providerRebind']


def prepare_custody(archive_stage, staging, workspace, store_id, mode, next_config, entries):
    service = archive_stage / 'Service'
    units = []
    key = digest(store_id.encode())

    def make_dir(path):
        entries[str(path.relative_to(staging))] = directory_record(path)

    def write(path, raw):
        entries[str(path.relative_to(staging))] = facts(exclusive_file(path, raw))

    def copy_private(source, target, maximum):
        write(target, read_fixed(source, maximum))

    def reserve(relative):
        source, target = staging / relative, workspace / relative
        if source.parent != staging:
            parent = entries.get(str(source.parent.relative_to(staging)))
            if parent is None:
                make_dir(source.parent)
            else:
                matches(source.parent, parent)
        make_dir(source)
        units.append((source, target))
        return source

    if 'p3' in mode:
        source = service / 'p3'
        slot = reserve(Path('.zeroos-p3') / key)
        node = slot / 'node'
        make_dir(node)
        copy_private(source / 'tailscaled.state', node / 'tailscaled.state', 1024 * 1024)
        write(node / 'p3-runtime.lock', b'')
        for name, maximum in (('intent.json',1024),('bundle.json',8192),('node-enrollment.json',1024),
                              ('ca.pem',65536),('ca-key.pem',16384),('leaf.pem',65536),('leaf-key.pem',16384)):
            if recovery.exists(source / name):
                copy_private(source / name, slot / name, maximum)
        if recovery.exists(source / 'credentials.json'):
            provider = reserve(Path('.zeroos-p3-provider') / key)
            copy_private(source / 'credentials.json', provider / 'credentials.json', 4096)
            if recovery.exists(source / 'portable-revocations.json'):
                copy_private(source / 'portable-revocations.json', provider / 'portable-revocations.json', 2 * 1024 * 1024)
    if 'legacy' in mode:
        source = service / 'legacy'
        profile = next_config.get('privateConnection')
        if profile and profile['certificate']['provider'] == 'external-pem':
            target = reserve(Path('.zeroos-private-connection') / store_id)
            names = profile['certificate']
            copy_private(source / 'certificate.pem', target / names['certificate'], 65536)
            copy_private(source / 'private-key.pem', target / names['privateKey'], 16384)
        else:
            target = reserve(Path('private-ca'))
            for name in ('pki', 'authorities', 'local'):
                target = target / name
                make_dir(target)
            for archived, name, maximum in (('certificate.pem','root.crt',65536),('private-key.pem','root.key',16384),
                                             ('intermediate.pem','intermediate.crt',65536),('intermediate-key.pem','intermediate.key',16384)):
                copy_private(source / archived, target / name, maximum)
    return units

def archive_path(value, workspace):
    if not isinstance(value, str) or not value.startswith('/') or str(Path(value)) != value or '..' in Path(value).parts:
        raise ValueError('Choose an exact portable backup file.')
    archive = Path(value)
    if workspace in archive.parents and archive.relative_to(workspace).parts[0].startswith('.'):
        raise ValueError('Choose the original backup outside protected control directories.')
    try:
        if archive.resolve(strict=True) != archive or not archive.is_file() or archive.suffix != '.zeroosbackup':
            raise ValueError('Choose a sealed portable backup archive.')
    except FileNotFoundError as error:
        raise ValueError('The selected archive or its drive is missing.') from error
    return archive


def replay_approval(channel, target, effect):
    import secrets
    import time
    deadline = time.monotonic() + 120
    operation = {'operationId':target['operationId'],
                 'backup':{'path':target['archive'],'manifestSha256':target['sourceArchiveSha256']},
                 'live':{'path':target['destination']},'retained':{'path':str(target['retained'])},
                 'activeApprovalList':target['activeApprovals']}
    consequence = ('Restore the authenticated portable backup.' if target['action']=='portable-restore' else
                   'Recover this exact interrupted portable restore using the recorded publication evidence.')
    consequence += ' Previous data is retained. This Mac will forget its remembered browser and ZER0 approvals. Approve them again after restore.'
    envelope = {'action':target['action'],'operation':operation,'reader':target['reader'],
                'nonce':secrets.token_urlsafe(32),'expiresAt':int(time.time()*1000)+120000,
                'recoveryPlan':target.get('recoveryPlan'),'consequence':consequence}
    challenge = digest(encoded(envelope))
    channel.send({'kind':'approval','binding':envelope,'digest':challenge})
    expected = {'action': 'apply', 'digest': challenge, 'nonce': envelope['nonce'], 'trustCleared': True}
    if channel.receive(deadline) != expected or time.monotonic() >= deadline:
        raise ValueError('Portable restore approval or remembered-key clearance is unconfirmed.')
    channel.live(deadline)
    return effect()


def destination_config(previous, live, staged, volume, identity):
    output = {'dataRoot': str(live), 'layoutVersion': 2}
    if 'privateConnection' in previous:
        output['privateConnection'] = previous['privateConnection']
    if volume is not None:
        output['externalRoot'] = {'version': 1, 'uuid': volume, 'inode': str(staged.lstat().st_ino), 'storeId': identity}
    return configuration(output)


def prepare_publication(units, workspace, *, verified_rebind=None):
    rows = []
    for source, destination in units:
        if destination.parent != workspace and not recovery.exists(destination.parent):
            if [child.name for child in source.parent.iterdir()] != [source.name]:
                raise ValueError('Private service staging contains an unexpected slot.')
            source, destination = source.parent, destination.parent
        desired = observe_tree(source)
        previous=None
        if recovery.exists(destination):
            current = observe_tree(destination)
            if current['digest'] == desired['digest']:
                tree,reuse=current,True
            elif destination.parent==workspace/'.zeroos-p3-provider' and verified_rebind and verified_rebind.get(str(destination))==current:
                tree,reuse,previous=desired,False,current
            else:
                raise ValueError('Existing destination service custody differs from the authenticated archive.')
        else:
            if destination.parent != workspace:
                qualification.real(destination.parent, os.getuid(), 'directory')
            tree, reuse = desired, False
        rows.append({'source': str(source), 'destination': str(destination), 'tree': tree, 'reuse': reuse, 'previous':previous, 'parentIdentity':recovery.identity(destination.parent),
                     'retentionParentIdentity':recovery.identity(source.parents[2]) if previous is not None else None})
    return rows


def restore_archive(channel, release, request, selected, reader):
    from portable_backup_transport import original_archive, archive_sha
    workspace = Path(selected['workspaceParent'])
    config = Path(selected['configurationDirectory'])
    current = Path(selected['root'])
    archive = archive_path(request['archive'], workspace)
    if any(overlaps(archive, item) for item in (current, config, release)):
        raise ValueError('The original backup may not be within any controlled restore root.')
    live, volume = choose_destination(selected, request['destination'], archive, release)
    operation = str(uuid.uuid4())
    private = live.parent / ('.zeroos-portable-archive-' + operation)
    stage = live.parent / ('.zeroos-portable-stage-' + operation)
    storage = config / ('.portable-custody-' + operation)
    journal = config / drives.PENDING_JOURNAL
    original_config = config / 'config.json'
    with stopped_locks(selected, release, current.parent, live.parent) as held:
        def frontier():
            if identity_selection.select(release) != selected or choose_destination(selected, str(live), archive, release) != (live, volume):
                raise ValueError('Native selected root or restore destination changed.')
            drives.assert_no_pending(config)
            recovery.require_no_pending(current.parent)
            if live.parent != current.parent:
                recovery.require_no_pending(live.parent)
            recovery.require_services_absent(PORTS)
            return stopped_environment(config, workspace, current, release)

        import identity_selection
        environment = frontier()
        config_before = read_fixed(original_config, 8192)
        config_identity = recovery.identity(original_config)
        parent_identity = recovery.identity(live.parent)
        previous_tree = observe_tree(live) if recovery.exists(live) else None
        if current == live and previous_tree is None:
            raise ValueError('The active data root is missing.')
        previous_active = observe_tree(current)
        archive_digest, archive_receipt = stage_archive(release, archive, private, request['recoveryCode'], creation_receipt=True)
        stage_receipt = storage_receipt = None
        try:
            archived_data=private/'Data'
            data=private/'ZeroOS'
            verify_private(private, archive_receipt)
            authenticated_data = archive_receipt['entries']['Data']
            recovery.rename_excl(archived_data,data)
            move_prefix(archive_receipt, 'Data', 'ZeroOS')
            recovery.fsync_dir(private)
            matches(data, authenticated_data)
            metadata = validated_info(read_fixed(private / INFO))
            if metadata['contentLayoutVersion'] != 2:
                raise ValueError('This release restores protected portable layout 2 only.')
            profile = configuration(json.loads(read_fixed(private / 'Service/config.json', 8192)))
            binding(profile, data)
            saved, evidence = recovery.identity_evidence(data)
            if not evidence['operationId']:
                raise ValueError('The archived Identity protection receipt is missing.')
            if profile.get('privateConnection') is not None and 'legacy' not in metadata['service']:
                raise ValueError('The archive is missing the selected legacy private service custody.')
            if 'p3' not in metadata['service'] and (saved.get('mobileInvitations') or saved.get('deviceKeyMints') or saved.get('deviceService')):
                raise ValueError('The archive is missing existing phone service custody.')
            if environment['kind'] == 'clean':
                local, _ = recovery.identity_evidence(current)
                if local['storeId'] != saved['storeId']:
                    raise ValueError('Use a positively verified fresh setup to adopt a different server identity.')
            next_value = destination_config(profile, live, data, volume, saved['storeId'])
            original = configuration(json.loads(config_before))
            next_raw = config_before if original == next_value else encoded(next_value) + b'\n'
            verify_private(private, archive_receipt)
            custody = record(directory_record(storage)['id'])
            units = prepare_custody(private, storage, workspace, saved['storeId'], metadata['service'], next_value, custody['entries'])
            storage_receipt = custody
            provider_stage, provider_unit = next(((source,destination) for source,destination in units
                                                  if destination.parent == workspace / '.zeroos-p3-provider'), (None,None))
            previous_provider=observe_tree(provider_unit) if provider_unit and recovery.exists(provider_unit) else None
            provider_rebind=run_qualifier(release, {'archiveStage': str(private), 'custodyStage': str(storage),
                                    'operation': operation, 'mode': metadata['service'], 'createdAt': metadata['capturedAt'],
                                    'nextConfig': next_raw.decode()}, held, storage_receipt, provider_stage,reader['inventorySha256'])
            verify_private(private, archive_receipt)
            approvals = recovery.active_approvals(data)
            prefix = 'ZeroOS/'
            data_entries = {name[len(prefix):]: entry for name, entry in archive_receipt['entries'].items() if name.startswith(prefix)}
            recovery.establish_identity_restore_evidence(data, operation, created=data_entries)
            evidence_path = 'identity/' + recovery.IDENTITY_EVIDENCE
            archive_receipt['entries'][prefix + evidence_path] = data_entries[evidence_path]
            if not recovery.exists(data / 'models'):
                archive_receipt['entries'][prefix + 'models'] = directory_record(data / 'models')
            verify_private(private, archive_receipt)
            recovery.rename_excl(data, stage)
            stage_receipt = transfer(archive_receipt, 'ZeroOS')
            recovery.fsync_dir(live.parent)
            verify_private(stage, stage_receipt)
            stage_tree = observe_tree(stage)
            def effects():
                nonlocal stage_receipt
                if (frontier() != environment or observe_tree(current) != previous_active
                        or read_fixed(original_config, 8192) != config_before
                        or recovery.identity(original_config) != config_identity
                        or recovery.identity(live.parent) != parent_identity):
                    raise ValueError('The approved portable restore changed before publication.')
                with original_archive(archive) as (fd, current_archive):
                    if archive_sha(fd) != archive_digest:
                        raise ValueError('The original portable archive changed.')
                    current_archive()
                verify_private(stage, stage_receipt)
                verify_private(storage, storage_receipt)
                prior_provider={str(provider_unit):previous_provider} if provider_rebind and previous_provider is not None else None
                custody = prepare_publication(units, workspace, verified_rebind=prior_provider)
                verify_private(storage, storage_receipt)
                record = {
                    'version': 1, 'operation': operation, 'state': 'verified', 'reader': reader,
                    'archive': str(archive), 'archiveSha256': archive_digest,
                    'previous': base64.b64encode(config_before).decode(), 'next': base64.b64encode(next_raw).decode(),
                    'live': str(live), 'stage': str(stage), 'parentIdentity': parent_identity, 'configIdentity': config_identity,
                    'selectors': prepare_selectors(config, operation, config_before, next_raw),
                    'environment': {'originalRoot': str(current), 'originalTree': previous_active, **environment},
                    'previousTree': previous_tree, 'stagedTree': stage_tree, 'custody': custody,
                }
                outcome = run_transition(config, workspace, record, check=channel.live)
                if outcome == 'completed':
                    # The transition owner settled these publications. Former
                    # staging names never regain cleanup custody of those inodes.
                    stage_receipt = None
                    for unit in custody:
                        if not unit['reuse']:
                            transfer(storage_receipt, str(Path(unit['source']).relative_to(storage)))
                return outcome
            approval = {'action': 'portable-restore', 'operationId': operation, 'archive': str(archive),
                        'destination': str(live), 'sourceArchiveSha256': archive_digest, 'stagedTree': stage_tree,
                        'activeApprovals': approvals,
                        'retained':live.with_name('.zeroos-portable-retained-'+operation) if live==current else current,
                        'reader': reader}
            outcome = replay_approval(channel, approval, effects)
        finally:
            if recovery.exists(private):
                discard_private(private, archive_receipt)
            if not recovery.exists(journal):
                if recovery.exists(stage):
                    discard_private(stage, stage_receipt)
                if recovery.exists(storage):
                    discard_private(storage, storage_receipt)
        result = {'kind': 'result', 'operationId': operation, 'state': outcome, 'destination': str(live)}
        channel.send(result)
        return result

def recover_archive(channel, release, request, reader):
    """Replay one internal journal. Never select a root, bind Identity, or start services."""
    from portable_backup_transport import archive_sha, original_archive
    from portable_restore_journal import at_path, file_proof, selector, validate
    account, home, workspace, _ = qualification.production_context(release)
    qualification.real(workspace, account['uid'], 'directory')
    config = qualification.real(workspace / '.zeroos', account['uid'], 'directory')
    journal = config / drives.PENDING_JOURNAL
    operation = request['operationId']
    raw = read_fixed(journal)
    record = json.loads(raw)
    previous_raw, _next_raw = validate(record, config, workspace)
    if record['operation'] != operation or record['reader'] != reader:
        raise ValueError('The pending operation and exact verified release do not match.')
    _, after = selector(record['next'])
    _, before = selector(record['previous'])
    live = Path(record['live'])
    original = Path(before['dataRoot'])
    if not original.is_absolute() or '..' in original.parts or (not before.get('externalRoot') and workspace not in original.parents):
        raise ValueError('Pending restore original folder is outside its selected scope.')
    archive = archive_path(record['archive'], workspace)
    environment = record['environment']
    retained = live.with_name('.zeroos-portable-retained-' + operation)
    if environment['originalRoot'] != str(original):
        raise ValueError('The original root does not match the pending operation.')

    def validate_replay():
        if read_fixed(journal) != raw:
            raise ValueError('The pending operation changed.')
        actual = file_proof(config / 'config.json')
        original_config={'identity':record['configIdentity'],'digest':digest(previous_raw)}
        if actual not in (original_config,*record['selectors'].values()):
            raise ValueError('The selected configuration does not match the pending operation.')
        recovery.require_services_absent(PORTS)
        with original_archive(archive) as (fd, current):
            if archive_sha(fd) != record['archiveSha256']:
                raise ValueError('The original backup changed since the pending restore.')
            current()
        device = None
        if 'externalRoot' in after:
            parent, volume = drives.volume_identity(live.parent, account['uid'], drives.pinned_probe(release, account['uid']))
            if volume != after['externalRoot']['uuid'] or parent.st_ino != record['parentIdentity'][1]:
                raise ValueError('Reconnect the original external data drive to recover.')
            device = parent.st_dev
        if before.get('externalRoot') and live != original:
            drives.check(original, before['externalRoot'], account['uid'], release=release)
        if environment['kind'] == 'clean':
            current = stopped_environment(config, workspace, original, release)
            if current != {key:environment[key] for key in ('kind','markerSha256')}:
                raise ValueError('The recorded clean shutdown changed.')
        elif environment['kind'] == 'virgin':
            if recovery.exists(config / 'last-session.json') or environment['seed'] != environment['originalTree']:
                raise ValueError('The virgin destination could no longer be proved.')
            seed = environment['seed']
            candidates = [original, retained] if original == live else [original]
            if sum(at_path(path, seed) for path in candidates) != 1:
                raise ValueError('The original virgin seed could no longer be identified.')
        else:
            raise ValueError('The pending restore lacks a clean or virgin environment proof.')
        return device

    maintenance = {'home': str(home), 'configurationDirectory': str(config)}
    with stopped_locks(maintenance, release, original.parent, live.parent):
        device = validate_replay()
        def effect():
            if validate_replay() != device:
                raise ValueError('The approved portable recovery destination changed.')
            return run_transition(config, workspace, record, recover=True, reattached_device=device, check=channel.live)
        plan='complete' if file_proof(config/'config.json')==record['selectors']['final'] else 'rollback'
        outcome = replay_approval(channel, {'action':'portable-recover','operationId':operation,'archive':str(archive),
                                           'sourceArchiveSha256':record['archiveSha256'],'destination':str(live),
                                           'retained':retained if live==original else original,
                                           'activeApprovals':[],'recoveryPlan':plan,'reader':reader}, effect)
        result = {'kind': 'result', 'operationId': operation, 'state': outcome, 'destination': str(live)}
        channel.send(result)
        return result
