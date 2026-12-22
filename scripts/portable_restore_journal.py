"""Durable checked publication for an authenticated portable restore."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from backup_inventory import _hash_regular, _open_absolute_directory, _scan
from external_data_root import PENDING_JOURNAL, validate_binding
from offline_recovery import encoded
from portable_backup_inventory import PathBudget
from qualification import real
import restore_promotion as recovery

STATES = ('verified', 'publishing', 'custody-published', 'root-published', 'config-published', 'completed')
HEX = r'[0-9a-f]{64}'
OPERATION = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def observe_tree(directory):
    """No links, bounded inventory, exact verified content of a publication unit."""
    directory = real(directory, os.getuid(), 'directory')
    fd = _open_absolute_directory(directory)
    try:
        scanned = _scan(directory, PathBudget().add)
        rows = []
        for name, detail in sorted(scanned.identities.items()):
            row = [name, detail.mode, detail.size]
            if stat.S_ISREG(detail.mode):
                row.append(_hash_regular(fd, name, detail))
            elif stat.S_ISDIR(detail.mode):
                row[2] = 0
            else:
                raise ValueError('Restore custody contains an unsupported filesystem entry.')
            rows.append(row)
        if recovery.identity(directory) != [os.fstat(fd).st_dev, os.fstat(fd).st_ino]:
            raise ValueError('Restore custody changed while being verified.')
        return {'identity': recovery.identity(directory), 'digest': digest(encoded(rows))}
    finally:
        os.close(fd)


def exclusive_file(path, raw, mode=0o600):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as file:
        file.write(raw)
        file.flush()
        os.fsync(file.fileno())
        return os.fstat(file.fileno())


def read_fixed(file, limit=65536):
    real(file, os.getuid(), 'file')
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as data:
        before = os.fstat(fd)
        raw = data.read(limit + 1)
        after = file.lstat()
        if (len(raw) != before.st_size or len(raw) > limit or
                (before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns) !=
                (after.st_dev, after.st_ino, after.st_mtime_ns, after.st_ctime_ns)):
            raise ValueError('Restore transaction file changed.')
        return raw


def witness(value):
    if (not isinstance(value, dict) or set(value) != {'identity', 'digest'}
            or not isinstance(value['identity'], list) or len(value['identity']) != 2
            or any(type(part) is not int or part < 0 for part in value['identity'])
            or not re.fullmatch(HEX, value['digest'])):
        raise ValueError('Invalid portable restore custody evidence.')


def selector(value):
    from private_connection import configuration
    raw = base64.b64decode(value, validate=True)
    if len(raw) > 8192:
        raise ValueError('Restore selector exceeds its bound.')
    return raw, configuration(json.loads(raw))


def validate(record, config, workspace):
    if (not isinstance(record, dict) or set(record) != {'version', 'operation', 'state', 'reader',
            'archive', 'archiveSha256', 'previous', 'next', 'live', 'stage', 'parentIdentity', 'configIdentity', 'environment', 'selectors',
            'previousTree', 'stagedTree', 'custody'} or type(record['version']) is not int or record['version'] != 1
            or not re.fullmatch(OPERATION, record['operation']) or record['state'] not in STATES
            or not re.fullmatch(HEX, record['archiveSha256'])):
        raise ValueError('Portable restore journal is invalid.')
    previous_bytes, previous = selector(record['previous'])
    witness(record['stagedTree'])
    next_bytes, forthcoming = selector(record['next'])
    expected_selectors={'fence':fence_bytes(previous,record['operation']),'final':next_bytes,'rollback':previous_bytes}
    selectors=record['selectors']
    if not isinstance(selectors,dict) or set(selectors)!=set(expected_selectors):
        raise ValueError('Portable selector journal proofs are incomplete.')
    for name, raw in expected_selectors.items():
        witness(selectors[name]);
        if selectors[name]['digest']!=digest(raw):raise ValueError('Portable selector proof differs.')
    ids=[tuple(item['identity']) for item in selectors.values()]
    if len(set(ids))!=3 or tuple(record['configIdentity']) in ids:
        raise ValueError('Portable prepared selector identities must be distinct.')
    live, stage, archive = (Path(record[k]) for k in ('live', 'stage', 'archive'))
    operation = record['operation']
    if (str(live) != forthcoming['dataRoot'] or not live.is_absolute() or not archive.is_absolute()
            or '..' in live.parts or '..' in archive.parts or stage != live.parent / ('.zeroos-portable-stage-' + operation)
            or live == config or live in config.parents or config in live.parents
            or previous['dataRoot'] == str(live) and record['previousTree'] is None
            or config != workspace / '.zeroos'):
        raise ValueError('Journal paths differ from the published selector.')
    if 'externalRoot' in forthcoming:
        validate_binding(forthcoming['externalRoot'])
        if str(record['stagedTree']['identity'][1]) != forthcoming['externalRoot']['inode']:
            raise ValueError('Journal external directory proof differs.')
    elif workspace not in live.parents:
        raise ValueError('Journal target escapes its internal workspace.')
    if record['previousTree'] is not None:
        witness(record['previousTree'])
    for numbers in (record['parentIdentity'], record['configIdentity']):
        if not isinstance(numbers, list) or len(numbers) != 2 or any(type(n) is not int or n < 0 for n in numbers):
            raise ValueError('Invalid portable restore identity evidence.')
    environment = record['environment']
    if not isinstance(environment,dict) or environment.get('kind') not in ('clean','virgin'):
        raise ValueError('Portable restore environment evidence is invalid.')
    needed = {'originalRoot','originalTree','kind','markerSha256' if environment['kind']=='clean' else 'seed'}
    if set(environment)!=needed or environment['originalRoot']!=previous['dataRoot']:
        raise ValueError('Portable restore original environment differs.')
    witness(environment['originalTree'])
    if environment['kind']=='virgin':
        witness(environment['seed'])
    elif not isinstance(environment['markerSha256'],str) or not re.fullmatch(HEX,environment['markerSha256']):
        raise ValueError('Portable restore clean OFF evidence is invalid.')
    slots = record['custody']
    if not isinstance(slots, list) or len(slots) > 3:
        raise ValueError('Invalid portable service custody publication.')
    seen = set()
    for item in slots:
        if (not isinstance(item, dict) or set(item) != {'source', 'destination', 'tree', 'reuse', 'previous', 'parentIdentity', 'retentionParentIdentity'}
                or type(item['reuse']) is not bool or item['destination'] in seen):
            raise ValueError('Invalid portable service publication unit.')
        destination = Path(item['destination'])
        source = Path(item['source'])
        allowed = {'.zeroos-p3', '.zeroos-p3-provider', '.zeroos-private-connection', 'private-ca'}
        if (workspace not in destination.parents or destination.relative_to(workspace).parts[0] not in allowed
                or '..' in destination.parts or source != config / ('.portable-custody-' + operation) / destination.relative_to(workspace)):
            raise ValueError('Service custody escaped its canonical workspace slot.')
        witness(item['tree'])
        if item['previous'] is not None:
            witness(item['previous'])
            if item['reuse'] or destination.parent != workspace/'.zeroos-p3-provider' or not re.fullmatch(HEX,destination.name):
                raise ValueError('Only the exact verified provider slot may retain previous custody.')
        parent_ids=[item['parentIdentity']]
        if item['previous'] is not None:parent_ids.append(item['retentionParentIdentity'])
        elif item['retentionParentIdentity'] is not None:raise ValueError('Unexpected provider retention parent proof.')
        if any(not isinstance(parent_id,list) or len(parent_id)!=2 or any(type(n) is not int or n<0 for n in parent_id) for parent_id in parent_ids):
            raise ValueError('Invalid service custody parent identity.')
        seen.add(item['destination'])
    return previous_bytes, next_bytes


def at_path(file, expected, *, reattached_device=None):
    identity = expected['identity'] if reattached_device is None else [reattached_device, expected['identity'][1]]
    return recovery.exists(file) and recovery.identity(file) == identity and observe_tree(file) == {**expected, 'identity': identity}


def absent(file):
    return not recovery.exists(file)


def fence_bytes(previous,operation):
    return encoded({**previous,'portableTransition':{'version':1,'operationId':operation}})+b'\n'


def selector_file(config,operation,name):
    return config/('.portable-config-'+operation+'-'+name+'.tmp')


def file_proof(file):
    return {'identity':recovery.identity(file),'digest':digest(read_fixed(file,16384))}


def prepare_selectors(config,operation,previous,forthcoming):
    candidates={'fence':fence_bytes(json.loads(previous),operation),'final':forthcoming,'rollback':previous}
    rows={}
    for name, raw in candidates.items():
        file=selector_file(config,operation,name)
        exclusive_file(file,raw)
        rows[name]=file_proof(file)
    recovery.fsync_dir(config)
    return rows


def replace_selector(file, expected, prepared_file, prepared_proof):
    if file_proof(file)!=expected or file_proof(prepared_file)!=prepared_proof:
        raise ValueError('Portable selector identity or approved bytes changed.')
    os.replace(prepared_file,file)
    recovery.fsync_dir(file.parent)
    if file_proof(file)!=prepared_proof:
        raise ValueError('Selected configuration did not read back.')


def change_state(journal, record, state, fault):
    newer = {**record, 'state': state}
    data = encoded(newer)
    if len(data) > 65536:
        raise ValueError('Portable restore evidence exceeds its bound.')
    temporary = journal.with_name('.portable-journal-' + record['operation'] + '.tmp')
    if recovery.exists(temporary):
        raw = read_fixed(temporary)
        if raw != data:
            candidate = json.loads(raw)
            if not isinstance(candidate,dict) or candidate.get('state') not in STATES or candidate != {**record,'state':candidate['state']}:
                raise ValueError('An unresolved portable transaction record is present.')
            os.unlink(temporary)
            recovery.fsync_dir(temporary.parent)
            exclusive_file(temporary, data)
    else:
        exclusive_file(temporary, data)
    if state == 'verified':
        recovery.rename_excl(temporary, journal)
    else:
        if read_fixed(journal) != encoded(record):
            raise ValueError('Portable restore journal changed.')
        os.replace(temporary, journal)
    recovery.fsync_dir(journal.parent)
    if read_fixed(journal) != data:
        raise ValueError('Portable restore journal did not read back.')
    fault(state)
    return newer


def directory_rename(source, target, expected, *, reattached_device=None):
    if not at_path(source, expected, reattached_device=reattached_device) or not absent(target):
        raise ValueError('Portable publication or retained path changed.')
    recovery.rename_excl(source, target)
    for parent in {source.parent, target.parent}:
        recovery.fsync_dir(parent)
    if not at_path(target, expected, reattached_device=reattached_device):
        raise ValueError('Portable publication did not read back.')


def final_journal(config, journal, record, outcome):
    destination = config / ('portable-restore-' + record['operation'] + '-' + outcome + '.json')
    if read_fixed(journal) != encoded(record):
        raise ValueError('Portable restore completion evidence changed.')
    recovery.rename_excl(journal, destination)
    recovery.fsync_dir(config)


def run_transition(config, workspace, record, *, recover=False, reattached_device=None, check=lambda: None, fault=lambda _: None):
    previous, forthcoming = validate(record, config, workspace)
    journal, file = config / PENDING_JOURNAL, config / 'config.json'
    live, stage = Path(record['live']), Path(record['stage'])
    retained = live.with_name('.zeroos-portable-retained-' + record['operation'])
    prior, new = record['previousTree'], record['stagedTree']
    def service_paths(item):
        return Path(item['source']), Path(item['destination'])

    def kept_provider(item):
        return config / ('.portable-retained-provider-'+record['operation'])

    slots=record['custody']

    check()
    parent_identity = record['parentIdentity'] if reattached_device is None else [reattached_device, record['parentIdentity'][1]]
    if recovery.identity(live.parent) != parent_identity:
        raise ValueError('Restore destination drive or folder changed. Reconnect the original drive.')

    def root_at(target, proof):
        return at_path(target, proof, reattached_device=reattached_device)

    def root_rename(source, target, proof):
        directory_rename(source, target, proof, reattached_device=reattached_device)
    def slot_verified(item):
        _, target=service_paths(item)
        return (recovery.identity(target.parent)==item['parentIdentity'] and at_path(target,item['tree'])
                and (item['previous'] is None or at_path(kept_provider(item),item['previous'])))

    if any(recovery.identity(Path(item['destination']).parent)!=item['parentIdentity'] for item in slots):
        raise ValueError('Portable service custody parent changed.')
    if any(item['previous'] is not None and (recovery.identity(config)!=item['retentionParentIdentity']
            or item['parentIdentity'][0]!=item['retentionParentIdentity'][0]) for item in slots):
        raise ValueError('Portable provider retention parent changed or is on another volume.')
    old={'identity':record['configIdentity'],'digest':digest(previous)}
    fence,final,rollback=(record['selectors'][name] for name in ('fence','final','rollback'))
    current=file_proof(file)
    if recover:
        if read_fixed(journal) != encoded(record):
            raise ValueError('Portable restore transaction no longer matches.')
        if current==final:
            if (not root_at(live, new) or not absent(stage)
                    or (prior is not None and not root_at(retained, prior))
                    or any(not slot_verified(item) for item in slots)):
                raise ValueError('The selected portable restore cannot be completed safely.')
            if record['state'] != 'completed':
                record = change_state(journal, record, 'completed', fault)
            final_journal(config, journal, record, 'completed')
            return 'completed'
        if current not in (old,fence,rollback) or record['state'] in ('config-published','completed'):
            raise ValueError('Portable restore recovery cannot prove the previous or next selector.')
        if root_at(live, new) and absent(stage):
            root_rename(live, stage, new)
        elif not root_at(stage, new):
            raise ValueError('The unpublished new data root cannot be identified.')
        if prior is not None:
            if root_at(retained, prior) and absent(live):
                root_rename(retained, live, prior)
            elif not root_at(live, prior) or not absent(retained):
                raise ValueError('The retained previous root cannot be identified.')
        elif not absent(live):
            raise ValueError('An unrelated destination was found during recovery.')
        for item in reversed(slots):
            source,target=service_paths(item)
            proof,previous=item['tree'],item['previous']
            if item['reuse']:
                if not slot_verified(item):
                    raise ValueError('Existing service custody changed during recovery.')
                continue
            if at_path(target,proof) and absent(source):
                directory_rename(target,source,proof)
            elif not at_path(source,proof):
                raise ValueError('Uncertain service custody cannot be rolled back.')
            if previous is not None:
                retained_slot=kept_provider(item)
                if at_path(retained_slot,previous) and absent(target):
                    directory_rename(retained_slot,target,previous)
                elif not at_path(target,previous) or not absent(retained_slot):
                    raise ValueError('Original provider custody cannot be identified.')
            elif not absent(target):
                raise ValueError('Unrelated service custody was not removed.')
        if current==fence:
            replace_selector(file,fence,selector_file(config,record['operation'],'rollback'),rollback)
        final_journal(config, journal, record, 'rolled-back')
        return 'rolled_back'

    if current!=old or not root_at(stage,new):
        raise ValueError('Portable restore selection or stage changed.')
    if not absent(retained) or (not absent(live) if prior is None else not root_at(live, prior)):
        raise ValueError('The selected data folder is no longer available for this restore.')
    for item in slots:
        source,target=service_paths(item)
        previous_slot=item['previous']
        if item['reuse']:
            safe=slot_verified(item)
        else:
            safe=at_path(source,item['tree']) and (absent(target) if previous_slot is None else at_path(target,previous_slot) and absent(kept_provider(item)))
        if not safe:
            raise ValueError('Approved service custody changed.')
    record = change_state(journal, record, 'verified', fault)
    replace_selector(file,old,selector_file(config,record['operation'],'fence'),fence)
    fault('config-fenced')
    record = change_state(journal, record, 'publishing', fault)
    for item in slots:
        if not item['reuse']:
            source,target=service_paths(item)
            if item['previous'] is not None:
                directory_rename(target,kept_provider(item),item['previous'])
                fault('provider-original-retained')
            directory_rename(source,target,item['tree'])
            if item['previous'] is not None:
                fault('provider-rebound-published')
    record = change_state(journal, record, 'custody-published', fault)
    if prior is not None:
        root_rename(live, retained, prior)
    root_rename(stage, live, new)
    record = change_state(journal, record, 'root-published', fault)
    if (not root_at(live,new) or not absent(stage) or (prior is not None and not root_at(retained,prior))
            or any(not slot_verified(item) for item in slots)):
        raise ValueError('Portable publication evidence changed before completion.')
    replace_selector(file,fence,selector_file(config,record['operation'],'final'),final)
    fault('config-replaced')
    record = change_state(journal, record, 'config-published', fault)
    record = change_state(journal, record, 'completed', fault)
    final_journal(config, journal, record, 'completed')
    return 'completed'
