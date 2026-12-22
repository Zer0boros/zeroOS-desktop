"""Explicit offline promotion of a verified, qualified zeroOS restore to the configured live root.

Owner-invoked only; zeroOS must be cleanly OFF. The matched reader's own verify/restore scripts
validate and qualify the checkpoint in a same-volume operation directory. The previous root is
retained beside the live path under a unique name and is never deleted; at completion it is sealed
read-only (C08-Q17) and it is not the only backup and not a guaranteed rollback. Permissions and
canonical stores are never written. Same-layout promotion is config-inert; the approved
cross-layout amendment changes only the version at the existing configured path. No retry is automatic: an interrupted operation is
completed or rolled back only by the explicit `recover` command, or refused when ambiguous.
See docs/architecture-gates/2026-10-16-offline-restore-promotion.md and docs/backup-restore.md.
"""
import argparse
import base64
import stat
import contextlib
import ctypes
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import socket
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'scripts') not in sys.path:
    sys.path.insert(0, str(ROOT / 'scripts'))

SCHEMA = 1
SERVICE_PORTS = (8080, 8787)
CARRIED = ('runtime', 'models')
TERMINAL = ('completed', 'abandoned', 'rolled_back')
ACCEPTED_DEGRADED = ('Derived Recall',)  # A-04, Owner-parked derived index limitation only.
RUN56_STORE_VERSIONS = {
    'identity/store.json': (2,3),
    'permissions/store.json': (1, 2, 3),
    'coding/store.json': (1, 2, 3, 4, 5),
    'agent-sessions/store.json': (1, 2),
    'projects/index.json': (1, 2, 3),
    'conversations/user.json': (1, 2, 3),
    'conversations/advanced.json': (1, 2, 3),
    'conversations/admin.json': (1, 2, 3),
}
# Run56 PE approval collections; all return active exactly as checkpointed (path- or folder-bound).
APPROVAL_KINDS = (('grants', 'project'), ('workspaceGrants', 'workspace'), ('callerGrants', 'caller'))
RESULT_KEYS = ('operationId', 'state', 'live', 'retained', 'qualification', 'activeApprovals', 'activeApprovalList', 'reason')
SUPPORT = 'Library/Application Support/zeroOS'
RENAME_EXCL = 0x00000004
READER_ENV_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'


class PromotionError(RuntimeError):
    pass


def refuse(reason):
    raise PromotionError(reason)


def now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def sha(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def identity(path):
    item = os.lstat(path)
    return [item.st_dev, item.st_ino]


def exists(path):
    return os.path.lexists(path)


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


_libc = None


def rename_excl(source, destination):
    """Rename that never replaces an existing destination (an empty directory included)."""
    global _libc
    if _libc is None:
        _libc = ctypes.CDLL(None, use_errno=True)
        _libc.renamex_np.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        _libc.renamex_np.restype = ctypes.c_int
    if _libc.renamex_np(os.fsencode(str(source)), os.fsencode(str(destination)), RENAME_EXCL) != 0:
        code = ctypes.get_errno()
        refuse('No-replace rename refused (' + errno.errorcode.get(code, str(code)) + '): ' + str(source) + ' -> ' + str(destination))


def real_directory(path, label):
    path = Path(path)
    if not path.is_absolute():
        refuse(label + ' must be an absolute path')
    if not exists(path):
        refuse(label + ' is missing: ' + str(path))
    if os.path.islink(path) or not path.is_dir():
        refuse(label + ' must be a real directory, not a symlink: ' + str(path))
    if os.path.realpath(path) != str(path):
        refuse(label + ' path has a symlink or non-canonical component: ' + str(path))
    return path


def contains(parent, child):
    parent, child = str(parent), str(child)
    return child == parent or child.startswith(parent.rstrip('/') + '/')


def tree_inventory(root):
    """Exact entry inventory (type, mode, bytes, content/target hash). Absolute links allowed."""
    root = Path(root)
    rows = []
    for current, directories, files in os.walk(root, followlinks=False):
        directories.sort()
        for name in sorted(directories + files):
            path = Path(current) / name
            relative = str(path.relative_to(root))
            item = os.lstat(path)
            if os.path.islink(path):
                rows.append([relative, 'symlink', os.readlink(path)])
            elif path.is_dir():
                rows.append([relative, 'directory', item.st_mode & 0o7777])
            elif path.is_file():
                rows.append([relative, 'file', item.st_mode & 0o7777, item.st_size, sha(path)])
            else:
                refuse('Special filesystem entry is not supported: ' + relative)
    rows.sort()
    encoded = json.dumps(rows, separators=(',', ':')).encode()
    return {'entries': len(rows), 'digest': hashlib.sha256(encoded).hexdigest(), 'rows': rows}


def tree_bytes(root):
    total = 0
    for current, _directories, files in os.walk(root, followlinks=False):
        for name in files:
            total += os.lstat(Path(current) / name).st_size
    return total


# ---- Owner environment: data-root contract, lifecycle and services -------------------------

def owner_home():
    if os.getuid() == 0:
        refuse('Run as the Owner account, not root')
    return Path(pwd.getpwuid(os.getuid()).pw_dir)


def read_config(home):
    from qualification import configuration_directory
    path = configuration_directory(home) / 'config.json'
    try:
        from content_layout import regular
        raw = regular(path, 8192)
        value = json.loads(raw)
    except (OSError, ValueError):
        refuse('Data-root configuration is missing or invalid: ' + str(path))
    if not isinstance(value, dict) or set(value) not in ({'dataRoot', 'layoutVersion'},{'dataRoot','layoutVersion','privateConnection'}) or type(value['layoutVersion']) is not int or value['layoutVersion'] not in (1, 2):
        refuse('Data-root configuration does not match the supported layout contract')
    from private_connection import configuration
    configuration(value)
    root = value['dataRoot']
    if not isinstance(root, str) or not root.strip():
        refuse('Configured data root is invalid')
    if root == '~':
        root = str(home)
    elif root.startswith('~/'):
        root = str(Path(home) / root[2:])
    return {'path': os.path.normpath(root), 'sha256': hashlib.sha256(raw).hexdigest()}


def prepare_layout_config(home, record, staged):
    """Derive only the selected checkpoint's version; never a caller-supplied path.

    Existing stopped custody owns this preparation. The qualified reader and staged
    bytes are checked by _stage before this proposal can reach native approval.
    """
    from qualification import configuration_directory
    from content_layout import regular, read_layout
    file = configuration_directory(home) / 'config.json'
    raw = regular(file, 8192)
    if read_config(home) != record['config']:
        refuse('Configuration drift before layout preparation')
    old = json.loads(raw)
    previous = read_layout(record['live']['path'], old['layoutVersion'])
    target = read_layout(staged)
    from private_connection import binding
    binding(old,Path(staged))
    if previous['layoutVersion'] == target['layoutVersion']:
        return
    if not record.get('reader', {}).get('content'):
        refuse('Cross-layout promotion requires a verified content reader')
    expected = 'zeroos-protected-checkpoint-v2' if target['layoutVersion']==2 else 'zeroos-protected-checkpoint-v1'
    if record.get('compatibility', {}).get('contract') != expected:
        refuse('Checkpoint layout is not qualified')
    next_raw = (json.dumps({**old, 'layoutVersion':target['layoutVersion']},ensure_ascii=False,separators=(',',':'))+'\n').encode()
    def bound(data, version):
        return {'bytes':base64.b64encode(data).decode(),'sha256':hashlib.sha256(data).hexdigest(),'layoutVersion':version}
    record['layoutConfig'] = {'version':1,'previous':bound(raw,previous['layoutVersion']),
                             'next':bound(next_raw,target['layoutVersion']),'mode':stat.S_IMODE(file.stat().st_mode)}


def layout_config_bytes(record, which):
    transition = record.get('layoutConfig')
    if not isinstance(transition,dict) or set(transition)!={'version','previous','next','mode'} or transition['version']!=1:
        refuse('Invalid layout config journal')
    values = {}
    for name in ('previous','next'):
        row=transition[name]
        if not isinstance(row,dict) or set(row)!={'bytes','sha256','layoutVersion'} or type(row['layoutVersion']) is not int or row['layoutVersion'] not in (1,2):
            refuse('Invalid layout config evidence')
        try: raw=base64.b64decode(row['bytes'],validate=True);value=json.loads(raw)
        except (ValueError,TypeError):refuse('Invalid config evidence bytes')
        if len(raw)>8192 or hashlib.sha256(raw).hexdigest()!=row['sha256'] or not isinstance(value,dict) or set(value) not in ({'dataRoot','layoutVersion'},{'dataRoot','layoutVersion','privateConnection'}) or value['layoutVersion']!=row['layoutVersion']:
            refuse('Invalid config evidence digest')
        from private_connection import configuration
        configuration(value)
        values[name]=(raw,value)
    if values['previous'][1]['dataRoot']!=values['next'][1]['dataRoot'] or transition['previous']['sha256']!=record['config']['sha256']:
        refuse('Layout transition attempted a path change')
    if values['previous'][1].get('privateConnection')!=values['next'][1].get('privateConnection'):refuse('Profile change during layout promotion')
    if transition['previous']['layoutVersion']==transition['next']['layoutVersion']:
        refuse('Same-layout promotion must be config inert')
    mode=transition['mode']
    if type(mode) is not int or mode & ~0o777 or mode & 0o022:
        refuse('Unsafe original configuration permissions')
    return values[which][0]


def assert_layout_config(home, record):
    current=read_config(home)
    if not record.get('layoutConfig'):
        if current!=record['config']:refuse('Bound configuration changed')
        return
    for which in ('previous','next'):layout_config_bytes(record,which)
    if current['path']!=record['config']['path'] or current['sha256'] not in [record['layoutConfig'][key]['sha256'] for key in ('previous','next')]:
        refuse('Bound cross-layout configuration changed')


def publish_layout_config(home, record, which, fault=None):
    """Atomic config file replacement, not an atomic multi-file/root transaction.

    Only _publish/_complete or freshly authorized recover call this under locks.
    Interrupted temp files remain evidence; no startup repair or blind cleanup.
    """
    if not record.get('layoutConfig'):
        assert_layout_config(home,record);return
    from qualification import configuration_directory
    from content_layout import regular
    file=configuration_directory(home)/'config.json'
    data=layout_config_bytes(record,which);assert_layout_config(home,record)
    if regular(file,8192)==data:return
    stamp=identity(file);before=sha(file)
    temp=file.with_name('.config-layout-'+str(uuid.uuid4())+'.tmp')
    def at(name):
        if fault:fault('config-'+name)
    at('before-write')
    fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,record['layoutConfig']['mode'])
    try:
        with os.fdopen(fd,'wb',closefd=False) as out:out.write(data);out.flush();os.fsync(fd)
    finally:os.close(fd)
    at('after-write');at('before-replace')
    if identity(file)!=stamp or sha(file)!=before:refuse('Config changed at publication')
    os.replace(temp,file);at('after-replace');at('before-dir-fsync');fsync_dir(file.parent);at('durable')
    if regular(file,8192)!=data:refuse('Config publication read-back differs')


def require_clean_off(home):
    from qualification import configuration_directory
    path = configuration_directory(home) / 'last-session.json'
    try:
        marker = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        refuse('Authoritative lifecycle marker is missing or invalid; a clean OFF is required')
    if not isinstance(marker, dict) or marker.get('schemaVersion') != 1 or marker.get('state') != 'clean':
        refuse('zeroOS did not record a clean OFF (lifecycle marker state is not clean)')
    return {'sessionId': marker.get('sessionId'), 'cleanShutdownAt': marker.get('cleanShutdownAt'), 'sha256': sha(path)}


def require_services_absent(ports):
    for port in ports:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.settimeout(0.5)
            if probe.connect_ex(('127.0.0.1', port)) == 0:
                refuse('A zeroOS service is listening on port ' + str(port) + '; stop zeroOS first')


@contextlib.contextmanager
def launcher_locks(home):
    """Hold every installed release's launcher lock so zeroOS cannot start during promotion."""
    releases = Path(home) / SUPPORT / 'releases'
    held = []
    try:
        if releases.is_dir():
            for lock in sorted(releases.glob('*/.zeroos-runtime/launcher.lock')):
                try:
                    fd = os.open(lock, os.O_RDWR | os.O_NOFOLLOW)
                except OSError as error:
                    refuse('Launcher lock cannot be checked safely: ' + str(lock) + ' (' + str(error) + ')')
                held.append(fd)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    refuse('An installed zeroOS launcher still holds its lock: ' + str(lock))
        yield len(held)
    finally:
        for fd in held:
            os.close(fd)


@contextlib.contextmanager
def promotion_lock(parent):
    lock = Path(parent) / '.zeroos-promotion.lock'
    fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            refuse('Another promotion or recovery holds the promotion lock')
        yield
    finally:
        os.close(fd)


def live_root(home, requested):
    config = read_config(home)
    requested = os.path.normpath(str(requested))
    if requested != config['path']:
        refuse('Requested live root is not the configured data root (' + config['path'] + ')')
    live = real_directory(requested, 'Configured live data root')
    if os.lstat(live).st_uid != os.getuid() or os.lstat(live.parent).st_uid != os.getuid():
        refuse('Live root and its parent must belong to the invoking Owner')
    for marker in ('.zeroos-root', '.zeroos-root.json'):
        if os.path.islink(live / marker) or not (live / marker).is_file():
            refuse('Live path is not a recognized zeroOS root (missing ' + marker + ')')
    from content_layout import read_layout
    from qualification import configuration_directory
    selected=json.loads((configuration_directory(home)/'config.json').read_text())
    read_layout(live,selected['layoutVersion'])
    return live, config


def environment_guard(home, ports):
    require_clean_off(home)
    require_services_absent(ports)


# ---- Journal ----------------------------------------------------------------------------------

def journal_path(operation_dir):
    return Path(operation_dir) / 'promotion.json'


def write_journal(operation_dir, record, state, fault=None, **fields):
    record.update(fields)
    record['state'] = state
    record['history'].append({'state': state, 'at': now()})
    path = journal_path(operation_dir)
    temporary = path.with_name('.promotion.json.tmp')
    payload = (json.dumps(record, sort_keys=True, indent=2) + '\n').encode()
    fd = os.open(temporary, os.O_CREAT | os.O_TRUNC | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        os.write(fd, payload)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(temporary, path)
    fsync_dir(operation_dir)
    if fault:
        fault(state)


@contextlib.contextmanager
def failure_receipt(operation, record, read_journal=None):
    """Last readable journal observation under locks, never a durability claim.

    read_journal is a preview-only custody reader; installed callers omit it."""
    try:
        yield
    except (PromotionError, OSError, ValueError, KeyError, TypeError) as error:
        error.recovery_operation_id = record['operationId']
        error.recovery_journal_state = None
        try:
            path = journal_path(operation)
            if read_journal:
                try:
                    observed = json.loads(read_journal(path))
                except PromotionError:
                    observed = None
            else:
                observed = json.loads(path.read_text()) if not path.is_symlink() else None
            if isinstance(observed, dict) and observed.get('schema') == SCHEMA \
                    and observed.get('operationId') == record['operationId'] \
                    and observed.get('live') == record['live'] \
                    and observed.get('state') in ('prepared', 'qualified', 'staged', 'retaining', 'retained', 'promoting', *TERMINAL):
                error.recovery_journal_state = observed['state']
        except (OSError, ValueError, KeyError, TypeError):
            pass
        raise


def operations(parent, read_journal=None):
    found = []
    for directory in sorted(Path(parent).glob('.zeroos-promotion-*')):
        if os.path.islink(directory) or not directory.is_dir():
            if read_journal:
                # Preview fails closed: a symlinked, dangling or non-directory entry stays pending.
                found.append((directory, {'state': 'unreadable'}))
            continue
        try:
            if read_journal:
                # Preview custody refusal never reads; the journal stays pending (unreadable).
                record = json.loads(read_journal(journal_path(directory)))
            else:
                record = json.loads(journal_path(directory).read_text())
        except (OSError, ValueError, PromotionError):
            record = {'state': 'unreadable'}
        found.append((directory, record))
    return found


def require_no_pending(parent, read_journal=None):
    pending = [str(d) + ' (' + str(r.get('state')) + ')' for d, r in operations(parent, read_journal) if r.get('state') not in TERMINAL]
    if pending:
        refuse('An earlier promotion is not finished; inspect it and run recover explicitly: ' + ', '.join(pending))


# ---- Reader and checkpoint --------------------------------------------------------------------

def verify_reader_release(reader, inventory_sha, profiles=None, *, parallel_files=False):
    """Existing release identity checks for the matched old reader; no execution."""
    import desktop_release
    import native_installation
    reader = real_directory(reader, 'Reader release')
    inventory = reader.parent / (reader.name + '.inventory.json')
    if os.path.islink(inventory) or not inventory.is_file() or sha(inventory) != inventory_sha:
        refuse('Reader release inventory is missing or does not match the supplied SHA-256')
    try:
        native_installation.immutable_runtime(reader, inventory, parallel_files=parallel_files)
    except (native_installation.InstallationError, OSError, ValueError, KeyError) as error:
        refuse('Reader release bytes changed: ' + str(error))
    profile = desktop_release.load_profile(Path(profiles or ROOT / 'scripts' / 'release-profiles') / (reader.name + '.json'))
    backend = json.loads((reader / 'backend-release.json').read_text())
    hashes = json.loads((reader / 'product-source-inventory.json').read_text())
    if backend.get('releaseID') != profile['releaseID'] or sha(reader / 'scripts/launcher.py') != profile['launcherSha256'] \
            or sha(reader / 'scripts/controller_intents.py') != profile['controllerIntentsSha256'] \
            or desktop_release.source_inventory_digest(hashes) != profile['productInventorySha256']:
        refuse('Reader release does not match its tracked release profile')
    result = {'path': str(reader), 'releaseID': profile['releaseID'], 'productCommit': profile['productCommit'], 'inventorySha256': inventory_sha}
    if exists(reader / 'shared/contracts/contentLayout.json') or exists(reader / 'content-layout-capabilities.json'):
        from content_layout import reader_capability
        result['content'] = reader_capability(reader)
    return result


def run_reader(reader, script, arguments, home, temporary):
    env = {'PATH': READER_ENV_PATH, 'HOME': str(home), 'TMPDIR': str(temporary), 'LANG': 'C', 'LC_ALL': 'C'}
    try:
        result = subprocess.run([str(Path(reader) / 'scripts' / script), *map(str, arguments)], env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=3600)
    except subprocess.TimeoutExpired:
        refuse('Reader ' + script + ' did not finish within one hour')
    if result.returncode != 0:
        refuse('Reader ' + script + ' refused: ' + (result.stderr.strip().splitlines() or ['no detail'])[-1])
    return result.stdout


def reader_report(output):
    """Paths and summary from the reader's stdout; service statuses come from its JSON receipt."""
    values = {}
    for line in output.splitlines():
        if line.startswith('Temporary restore: '):
            values.setdefault('temporary', line[len('Temporary restore: '):])
        elif '=' in line:
            key, value = line.split('=', 1)
            values.setdefault(key, value)
    return values


def accept_qualification(receipt, reported_overall):
    services = receipt.get('services') if isinstance(receipt, dict) else None
    if not isinstance(services, list) or not services or not all(isinstance(s, dict) for s in services):
        refuse('Restore qualification receipt has no service results')
    overall = receipt.get('overall')
    statuses = {s.get('status') for s in services}
    degraded = sorted(str(s.get('service')) for s in services if s.get('status') == 'DEGRADED')
    if overall != reported_overall or overall not in ('PASS', 'DEGRADED') or not statuses <= {'PASS', 'DEGRADED'}:
        refuse('Restore qualification did not pass (' + str(overall) + '): ' + '; '.join(
            str(s.get('service')) + ' ' + str(s.get('status')) + ' - ' + str(s.get('message')) for s in services if s.get('status') != 'PASS'))
    if (overall == 'DEGRADED') != bool(degraded) or any(name not in ACCEPTED_DEGRADED for name in degraded):
        refuse('Restore qualification is DEGRADED outside the accepted Derived Recall limitation: ' + ', '.join(degraded))
    return {'overall': overall, 'degraded': degraded, 'services': [str(s.get('service')) + '|' + str(s.get('status')) for s in services]}


def active_approvals(staged):
    """Every approval active in the restored checkpoint, in a deterministic order. Read only."""
    path = Path(staged) / 'permissions' / 'store.json'
    if not exists(path):
        return []
    try:
        store = json.loads(path.read_text())
    except (OSError, ValueError):
        refuse('Restored permission store is unreadable')
    rows = []
    for order, (key, kind) in enumerate(APPROVAL_KINDS):
        for item in store.get(key) or []:
            if isinstance(item, dict) and not item.get('revokedAt'):
                if kind == 'project':
                    row = {'type': kind, 'projectId': str(item.get('projectId')), 'path': str(item.get('path'))}
                else:
                    root = item.get('root') if isinstance(item.get('root'), dict) else {}
                    row = {'type': kind, 'id': str(item.get('id')), 'rootPath': str(root.get('path'))}
                rows.append((order, row))
    # Current reader-validated PE records: disclose conservatively even when a
    # new root identity will make a recorded binding stale. Never repair it here.
    locations = {item['id']: item for item in store.get('scopedLocations', [])}
    collections = [
        ('managed-area', store.get('managedAreas', []), lambda item: item['path']),
        ('automatic-save', store.get('autoSaveConsents', []), lambda item: item['area']['path']),
        ('scoped-location', store.get('scopedLocations', []), lambda item: item['directory']['path']),
        ('scoped-binding', store.get('scopedBindings', []), lambda item: item['repository']['path']),
        ('scoped-save', (store.get('scopedSave') or {}).get('consents', []),
         lambda item: locations[item['locationId']]['directory']['path']),
    ]
    for order, (kind, items, location) in enumerate(collections, start=len(APPROVAL_KINDS)):
        for item in items:
            if item['revokedAt'] is None:
                rows.append((order, {'type': kind, 'id': item['id'], 'rootPath': location(item)}))
    rows.sort(key=lambda entry: (entry[0], entry[1].get('projectId', entry[1].get('id')), entry[1].get('path', entry[1].get('rootPath'))))
    return [row for _order, row in rows]


def approval_refusal(approvals, acknowledged):
    count = len(approvals)
    if not count:
        return ('The checkpoint restores 0 active folder approval(s); omit --acknowledge-active-approvals '
                '(got ' + str(acknowledged) + '). Nothing was moved; the live root is unchanged.')
    lines = ['The checkpoint restores ' + str(count) + ' active folder approval(s):']
    for row in approvals:
        lines.append('  - ' + row['type'] + ' ' + row.get('projectId', row.get('id')) + ': ' + row.get('path', row.get('rootPath')))
    lines += ['Each is restored exactly as it was at the checkpoint. An approval you revoked after the checkpoint '
              '(for example in the newer release) will be ACTIVE again after promotion.',
              'Nothing was moved; the live root is unchanged. To decline, do nothing.',
              'To proceed after reviewing this list, re-run with --acknowledge-active-approvals ' + str(count)
              + ' (got ' + str(acknowledged) + '). After promotion, revoke any unwanted approval before resuming Coding.']
    return '\n'.join(lines)


def store_versions(root):
    versions = {}
    for relative, accepted in RUN56_STORE_VERSIONS.items():
        path = Path(root) / relative
        if not exists(path):
            continue
        try:
            value = json.loads(path.read_text())
        except (OSError, ValueError):
            refuse('Promoted store is unreadable: ' + relative)
        version = value.get('schemaVersion') if isinstance(value, dict) else None
        if version not in accepted or 'contentVersion' in value:
            refuse('Promoted store is not Run56-compatible: ' + relative)
        versions[relative] = version
    if exists(Path(root) / 'coding' / 'managed-capture'):
        refuse('Promoted root contains a managed capture, which is newer than Run56')
    return versions


def compatible_checkpoint(staged, receipt, *, reader=None, manifest_sha=None):
    """The selected verified reader's own parsers, before any live-root effect.

    Legacy Run56 is retained only for Identity-absent legacy formats. A legacy
    reader's generic PASS never establishes Identity/current-format support.
    """
    capability = receipt.get('offlinePromotion')
    from content_layout import read_layout, validate_inventory
    layout = read_layout(staged)
    forward = layout['layoutVersion'] == 2
    if capability is None:
        if forward or exists(Path(staged) / 'identity'):
            refuse('Selected reader did not qualify protected Identity recovery')
        return {'contract': 'legacy-run56-identity-absent', 'storeVersions': store_versions(staged)}
    required = {'Data root', 'Identity', 'Conversations', 'Memory', 'Projects', 'Assets', 'Knowledge',
                'BioVault', 'Continuity', 'Apple Health', 'Permissions', 'Deployment', 'Coding',
                'Managed captures', 'Agent Runtime', 'Cross-service relationships', 'Derived Recall', 'Machine-local state'}
    if forward:
        required |= {'Personal content', 'Package content binding'}
    point=receipt.get('recoveryPoint', {})
    schema_matches=(point.get('includedConfiguration') is True and point.get('includedRuntime') is False and point.get('contentLayoutVersion')==layout['layoutVersion']) if point.get('backupSchemaVersion')=='4' else (point.get('backupSchemaVersion')==('3' if forward else '2') and 'includedConfiguration' not in point and 'contentLayoutVersion' not in point)
    services = receipt.get('services', [])
    names = [s.get('service') for s in services]
    if len(names) != len(required) or set(names) != required \
            or receipt.get('schemaVersion') != 1 or receipt.get('byteObjectIntegrity') != 'PASS' \
            or not schema_matches \
            or not isinstance(capability, dict) or set(capability) != ({'contract', 'identity', 'storeVersions', 'content'} if forward else {'contract', 'identity', 'storeVersions'}) \
            or capability['contract'] != ('zeroos-protected-checkpoint-v2' if forward else 'zeroos-protected-checkpoint-v1'):
        refuse('Selected reader compatibility evidence is unsupported or incomplete')
    if forward:
        qualified = capability.get('content')
        verified = (reader or {}).get('content')
        if not isinstance(qualified,dict) or set(qualified)!={'inventoryDigest','readerFingerprint','descriptorDigest','manifestSha256'} \
                or not isinstance(verified,dict) or qualified['readerFingerprint']!=verified.get('readerFingerprint') \
                or not re.fullmatch(r'[a-f0-9]{64}',verified.get('capabilitySha256','')) \
                or not re.fullmatch(r'[a-f0-9]{64}',manifest_sha or '') \
                or qualified['manifestSha256']!=manifest_sha \
                or receipt.get('recoveryPoint',{}).get('manifestSha256')!=manifest_sha:
            refuse('Content checkpoint is not bound to the selected verified reader and manifest')
        checked = validate_inventory(staged)
        if qualified['inventoryDigest']!=sha(Path(staged)/'CONTENT-INVENTORY.json') or qualified['descriptorDigest']!=checked['descriptorDigest']:
            refuse('Content checkpoint changed after owning-parser qualification')
    observed = identity_evidence(staged)
    if observed is not None:
        store, evidence = observed
        if capability['identity'] != ('protected-v'+str(store['schemaVersion']) if store['schemaVersion'] in (7,8,9,10,11,12,13) else 'protected-v6' if store['schemaVersion']==6 else 'protected-v5' if store['schemaVersion']==5 else 'protected-v4' if store['schemaVersion']==4 else 'protected-v3' if store['schemaVersion']==3 else 'protected-v2') or evidence['operationId'] is None or evidence['epoch'] != store['epoch']:
            refuse('Checkpoint does not carry pending protected Identity evidence')
    elif capability['identity'] != 'absent':
        refuse('Reader Identity evidence does not match checkpoint')
    versions = capability['storeVersions']
    if not isinstance(versions, dict):
        refuse('Reader format evidence is missing')
    observed_versions = {}
    version_files = list(RUN56_STORE_VERSIONS)
    project_file = Path(staged) / 'projects/index.json'
    if exists(project_file) and json.loads(project_file.read_text()).get('schemaVersion') == 5:
        version_files += ['projects/coding-index.json', 'projects/legacy-index.json']
        version_files += [f'conversations/{prefix}-{access}.json' for access in ('user', 'advanced', 'admin') for prefix in ('coding', 'legacy')]
    if forward:
        version_files += [part['relativePath']+'/'+name for part in layout['partitions'] for name in ['conversations/user.json','projects/index.json']]
    for relative in version_files:
        target = Path(staged) / relative
        if exists(target):
            value = json.loads(target.read_text())
            observed_versions[relative] = {key: value[key] for key in ('schemaVersion', 'contentVersion') if key in value}
    if observed_versions != versions:
        refuse('Checkpoint versions changed after reader qualification')
    return capability


# ---- Promote -----------------------------------------------------------------------------------

# Identity's additive handoff. This is evidence only: the canonical Identity store
# stays byte-exact and is consumed only by its single writer at enabled startup.
IDENTITY_EVIDENCE = 'restore-promotion.json'


def identity_evidence(root):
    directory = Path(root) / 'identity'
    if not exists(directory):
        return None  # Legacy checkpoint; no Identity state or implicit creation.
    real_directory(directory, 'Identity directory')
    def bounded_json(name):
        target = directory / name
        if not exists(target) or target.is_symlink() or not target.is_file() or target.stat().st_size > (8*1024*1024 if name=='store.json' else 262144):
            refuse('Identity restore evidence/store is missing or unsafe')
        try:
            # JSON has one numeric type. Match Number.isSafeInteger in the TS owner:
            # 1.0/1e0 are integers; true is never a version/count.
            return json.loads(target.read_text(), parse_float=lambda value: int(float(value)) if float(value).is_integer() else float(value))
        except (OSError, ValueError):
            refuse('Identity restore metadata cannot be read')
    store, evidence = bounded_json('store.json'), bounded_json(IDENTITY_EVIDENCE)
    if not isinstance(store, dict) or type(store.get('schemaVersion')) is not int or store.get('schemaVersion') not in (2,3,4,5,6,7,8,9,10,11,12,13) or store.get('kind') != 'zeroos-identity' \
            or not isinstance(store.get('storeId'), str) or not 0 < len(store['storeId'].encode('utf-16-le', errors='surrogatepass')) // 2 <= 80 \
            or type(store.get('epoch')) is not int or not 1 <= store['epoch'] < 9007199254740991:
        refuse('Identity checkpoint version/header is unsupported; no migration')
    if not isinstance(evidence, dict) or set(evidence) != {'schemaVersion', 'kind', 'storeId', 'epoch', 'operationId'} \
            or type(evidence['schemaVersion']) is not int or evidence['schemaVersion'] != 1 or evidence['kind'] != 'zeroos-identity-restore' or evidence['storeId'] != store['storeId'] \
            or type(evidence['epoch']) is not int or not 0 <= evidence['epoch'] <= store['epoch']:
        refuse('Identity restore evidence is invalid or mismatched')
    operation = evidence['operationId']
    if (operation is None and evidence['epoch'] != 0) or (operation is not None and (not isinstance(operation, str) \
            or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', operation) or evidence['epoch'] == 0)):
        refuse('Identity restore operation is invalid')
    return store, evidence


def establish_identity_restore_evidence(staged, operation_id, fault=None, *, created=None):
    observed = identity_evidence(staged)
    if observed is None:
        return None
    store, _prior = observed
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', operation_id):
        refuse('Identity promotion operation is invalid')
    record = dict(schemaVersion=1, kind='zeroos-identity-restore', storeId=store['storeId'], epoch=store['epoch'], operationId=operation_id)
    directory = Path(staged) / 'identity'
    temporary = directory / (IDENTITY_EVIDENCE + '.tmp-' + str(uuid.uuid4()))
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    replaced = False
    target = directory / IDENTITY_EVIDENCE
    try:
        with os.fdopen(fd, 'w') as handle:
            json.dump(record, handle, sort_keys=True); handle.write('\n'); handle.flush(); os.fsync(handle.fileno())
            if created is not None:
                from portable_creation import facts, matches, reject
                key = 'identity/' + IDENTITY_EVIDENCE
                original = facts(os.fstat(handle.fileno()))
                if fault:
                    fault('identity-before-replace')
                matches(temporary, original)
                matches(target, created[key])
                os.replace(temporary, target)
                replaced = True
                landed = facts(os.fstat(handle.fileno()))
                if landed != {**original, 'ctimeNs': landed['ctimeNs']}:
                    reject()
                matches(target, landed)
                created[key] = landed
        if created is None:
            if fault:
                fault('identity-before-replace')
            os.replace(temporary, target)
            replaced = True
    finally:
        # The Portable owner retains any disputed temporary writer output.
        if not replaced and created is None:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass
    if fault:
        fault('identity-after-replace')
    if fault:
        fault('identity-before-dir-fsync')
    fsync_dir(directory)
    if fault:
        fault('identity-durable')
    return record


# ---- Retained previous root (Connection08 C08-Q17) ------------------------------------------------
# The retained previous root is the set-aside copy, not the only backup and not a guaranteed rollback: a build
# that cannot read the identity format in it needs a separately approved compatible rollback or a coherent
# checkpoint restore. After completion every non-symlink entry (and the root) loses its write bits; fingerprints
# compare against the sealed digest and a forward restore first returns the recorded modes.
RETAINED_INVENTORY = 'retained-inventory.json'


def read_only_inventory(rows, root_mode=None):
    sealed = [row[:2] + [row[2] & ~0o222] + row[3:] if row[1] in ('directory', 'file') else list(row) for row in rows]
    sealed.sort()
    encoded = json.dumps(sealed, separators=(',', ':')).encode()
    return {'entries': len(sealed), 'digest': hashlib.sha256(encoded).hexdigest(), 'rows': sealed,
            **({'rootMode': root_mode & ~0o222} if root_mode is not None else {})}


def record_retained_inventory(operation, record, live):
    try:
        inventory = tree_inventory(live)
        root_mode = os.lstat(live).st_mode & 0o7777
    except OSError as error:
        refuse('The live root cannot be inventoried before promotion; nothing was moved (' + type(error).__name__ + ')')
    payload = (json.dumps({'rootMode': root_mode, 'rows': inventory['rows']}, separators=(',', ':')) + '\n').encode()
    target = Path(operation) / RETAINED_INVENTORY
    temporary = target.with_name('.' + RETAINED_INVENTORY + '.tmp')
    try:
        fd = os.open(temporary, os.O_CREAT | os.O_TRUNC | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        try:
            os.write(fd, payload)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(temporary, target)
        fsync_dir(operation)
    except OSError as error:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        refuse('The live-root inventory cannot be saved before promotion; nothing was moved (' + type(error).__name__ + ')')
    sealed = read_only_inventory(inventory['rows'], root_mode)
    record['retainedInventory'] = {'digest': inventory['digest'], 'entries': inventory['entries'], 'rootMode': root_mode,
                                   'rowsSha256': hashlib.sha256(payload).hexdigest(), 'readOnlyDigest': sealed['digest'],
                                   'readOnlyRootMode': sealed['rootMode']}


def _saved_rows(operation, record):
    saved = record.get('retainedInventory')
    target = Path(operation) / RETAINED_INVENTORY
    if not isinstance(saved, dict) or not exists(target) or target.is_symlink() or sha(target) != saved.get('rowsSha256'):
        refuse('Retained-root inventory is missing or changed; inspect explicitly')
    value = json.loads(target.read_text())
    return saved, value['rows'], value['rootMode']


def _apply_modes(retained, rows, root_mode, read_only):
    # Deepest entries first and the root last, so a sealed directory never blocks a later chmod.
    for row in sorted(rows, key=lambda r: r[0].count('/'), reverse=True):
        if row[1] in ('directory', 'file'):
            os.chmod(retained / row[0], row[2] & ~0o222 if read_only else row[2])
    os.chmod(retained, root_mode & ~0o222 if read_only else root_mode)


def _only_modes_differ(retained, rows, root_mode):
    """True when the retained copy equals the recorded rows except that some entries (an interrupted seal or
    restore) already lack or regained their write bits. Any content, type, size or other mode change is False."""
    current = tree_inventory(retained)['rows']
    if len(current) != len(rows) or os.lstat(retained).st_mode & 0o7777 not in (root_mode, root_mode & ~0o222):
        return False
    for now_row, row in zip(current, sorted(rows)):
        if row[1] in ('directory', 'file'):
            if now_row[:2] != row[:2] or now_row[3:] != row[3:] or now_row[2] not in (row[2], row[2] & ~0o222):
                return False
        elif now_row != row:
            return False
    return True


def seal_retained(operation, record):
    if record.get('retainedInventory') is None:
        return  # Journal from before Connection08: retained copy is left as it was (no new claim).
    saved, rows, root_mode = _saved_rows(operation, record)
    retained = Path(record['retained']['path'])
    if not _only_modes_differ(retained, rows, root_mode):
        refuse('Retained previous root changed after the swap; completion refused')
    _apply_modes(retained, rows, root_mode, True)
    if tree_inventory(retained)['digest'] != saved['readOnlyDigest'] or os.lstat(retained).st_mode & 0o7777 != saved['readOnlyRootMode']:
        refuse('Retained previous root did not become read-only as recorded')
    fsync_dir(retained.parent)
    record['retained']['readOnly'] = True


def retained_fingerprint(record):
    """Fingerprint of the retained copy as it was live: verifies the sealed state, returns the original digest."""
    saved = record['retainedInventory']
    if tree_inventory(record['retained']['path'])['digest'] != saved['readOnlyDigest']:
        refuse('Retained previous root does not match its sealed fingerprint')
    return saved['digest']


def restore_retained_modes(operation, record):
    """Forward restore of the retained copy: return the recorded modes and verify the original fingerprint."""
    saved, rows, root_mode = _saved_rows(operation, record)
    retained = Path(record['retained']['path'])
    if not _only_modes_differ(retained, rows, root_mode):
        refuse('Retained previous root changed; modes were not restored')
    _apply_modes(retained, rows, root_mode, False)
    if tree_inventory(retained)['digest'] != saved['digest'] or os.lstat(retained).st_mode & 0o7777 != root_mode:
        refuse('Retained previous root modes were not restored exactly')
    return saved['digest']


def promote(*, backup, manifest_sha, live, reader, reader_inventory_sha, acknowledged_approvals=None,
            home=None, ports=SERVICE_PORTS, verify_reader=None, fault=None, authorize=None, read_journal=None):
    home = Path(home) if home else owner_home()
    environment_guard(home, ports)
    require_no_pending(Path(read_config(home)['path']).parent, read_journal)
    live, config = live_root(home, live)
    parent = live.parent
    backup = real_directory(backup, 'Backup')
    if contains(live, backup) or contains(backup, live) or Path(backup).name.startswith('.zeroos-promotion-'):
        refuse('Backup must be outside the live root and promotion workspace')
    manifest = backup / 'MANIFEST.sha256'
    if os.path.islink(manifest) or not manifest.is_file() or sha(manifest) != manifest_sha:
        refuse('Backup manifest is missing or does not match the supplied SHA-256')
    with promotion_lock(parent), launcher_locks(home) as locks:
        environment_guard(home, ports)
        require_no_pending(parent, read_journal)
        reader_info = (verify_reader or verify_reader_release)(reader, reader_inventory_sha)
        operation_id = str(uuid.uuid4())
        operation = parent / ('.zeroos-promotion-' + operation_id)
        retained = parent / (live.name + '.retained-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + operation_id[:8])
        if exists(retained):
            refuse('Retained-root name already exists: ' + str(retained))
        if os.lstat(parent).st_dev != os.lstat(live).st_dev:
            refuse('The live root is a separate volume mount; promotion by rename is not possible')
        os.mkdir(operation, 0o700)
        fsync_dir(parent)
        record = {'schema': SCHEMA, 'operationId': operation_id, 'history': [], 'createdAt': now(),
                  'live': {'path': str(live), 'identity': identity(live)}, 'retained': {'path': str(retained)},
                  'config': config, 'lifecycle': require_clean_off(home), 'launcherLocksHeld': locks,
                  'backup': {'path': str(backup), 'manifestSha256': manifest_sha, 'infoSha256': sha(backup / 'BACKUP-INFO.txt')},
                  'reader': reader_info}
        with failure_receipt(operation, record, read_journal):
            write_journal(operation, record, 'prepared', fault)
            try:
                staged, staged_identity = _stage(record, operation, backup, live, reader_info['path'], home, acknowledged_approvals, fault, defer_acknowledgement=authorize is not None)
                before_effect = authorize(record) if authorize else None
            except (PromotionError, OSError) as error:
                write_journal(operation, record, 'abandoned', None, reason=str(error))
                raise
            return _publish(record, operation, live, retained, staged, staged_identity, home, ports, fault, before_effect)


def _stage(record, operation, backup, live, reader, home, acknowledged, fault, *, defer_acknowledgement=False):
    run_reader(reader, 'verify-zeroos-data-backup.sh', [backup], home, operation)
    report = reader_report(run_reader(reader, 'restore-zeroos-data.sh', [backup], home, operation))
    if report.get('included_runtime') != '0':
        refuse('Only default backups can be promoted (runtime/ is preserved from the live root instead)')
    temporary = report.get('temporary')
    if not temporary or not contains(operation, os.path.realpath(temporary)):
        refuse('Reader did not report a staging path inside the promotion workspace')
    temporary = Path(os.path.realpath(temporary))
    staged = real_directory(temporary / 'ZeroOS', 'Staged restore')
    receipt = temporary / 'RESTORE-QUALIFICATION.json'
    try:
        receipt_value = json.loads(receipt.read_text())
    except (OSError, ValueError):
        refuse('Qualification receipt is missing or invalid')
    if not isinstance(receipt_value, dict) or os.path.realpath(str(receipt_value.get('temporaryPath'))) != str(temporary):
        refuse('Qualification receipt belongs to a different restore')
    qualification = accept_qualification(receipt_value, report.get('qualification_overall'))
    compatibility = compatible_checkpoint(staged, receipt_value, reader=record['reader'], manifest_sha=record['backup']['manifestSha256'])
    if os.lstat(staged).st_dev != os.lstat(live).st_dev:
        refuse('Staged restore is not on the live root volume')
    approvals = active_approvals(staged)
    if not defer_acknowledgement and (approvals or acknowledged is not None) and acknowledged != len(approvals):
        refuse(approval_refusal(approvals, acknowledged))
    qualified_rows = tree_inventory(staged)['rows']
    write_journal(operation, record, 'qualified', fault, staging={'path': str(staged)},
                  qualification=dict(qualification, receiptSha256=sha(receipt)), compatibility=compatibility, activeApprovals=len(approvals),
                  activeApprovalList=approvals,
                  restoredPermissionsSha256=sha(staged / 'permissions/store.json') if exists(staged / 'permissions/store.json') else None)
    carried = {}
    needed = sum(tree_bytes(live / name) for name in CARRIED if exists(live / name))
    if shutil.disk_usage(operation).free < needed + 256 * 1024 * 1024:
        refuse('Not enough free space to copy runtime/ and models/ into staging')
    for name in CARRIED:
        source, target = live / name, staged / name
        if exists(target):
            refuse('Staged restore unexpectedly contains ' + name + '/')
        if not exists(source):
            if name == 'models':
                os.mkdir(target, 0o700)
            carried[name] = None
            continue
        real_directory(source, 'Live ' + name + '/')
        before = tree_inventory(source)
        shutil.copytree(source, target, symlinks=True)
        after = tree_inventory(target)
        if after['digest'] != before['digest'] or tree_inventory(source)['digest'] != before['digest']:
            refuse('Copy of ' + name + '/ does not match its source')
        carried[name] = {'entries': before['entries'], 'digest': before['digest']}
    # Carrying machine-local runtime/models may add only those subtrees. Bind
    # canonical bytes to the generation the selected reader actually qualified.
    canonical_rows = [row for row in tree_inventory(staged)['rows'] if row[0].split('/')[0] not in CARRIED]
    if canonical_rows != qualified_rows:
        refuse('Canonical staging bytes changed after qualification')
    record['compatibility'] = compatibility
    prepare_layout_config(home,record,staged)
    intent = establish_identity_restore_evidence(staged, record['operationId'], fault)
    if intent is not None:
        record['identityRestore'] = intent
    fsync_dir(staged)
    staged_identity = identity(staged)
    record['staging']['identity'] = staged_identity
    write_journal(operation, record, 'staged', fault, carried=carried, stagedInventory=tree_inventory(staged)['digest'])
    return staged, staged_identity


def _publish(record, operation, live, retained, staged, staged_identity, home, ports, fault, before_effect=None):
    try:
        environment_guard(home, ports)
        if read_config(home) != record['config']:
            refuse('Data-root configuration changed during promotion')
        if not exists(live) or not exists(staged) or identity(live) != record['live']['identity'] \
                or identity(staged) != staged_identity or exists(retained):
            refuse('Live root, staging or retained name changed before promotion; nothing was moved')
        # Connection08 (C08-Q6 route B, C08-Q17): the whole previous root becomes the read-only retained copy after
        # completion. Its exact pre-swap inventory is taken here; any failure refuses before the swap (no 'retaining'
        # journal, no .retained-* name, identities unchanged).
        record_retained_inventory(operation, record, live)
    except PromotionError as error:
        write_journal(operation, record, 'abandoned', None, reason=str(error))
        raise
    if record.get('identityRestore') is not None and (identity_evidence(staged) or (None, None))[1] != record['identityRestore']:
        refuse('Identity promotion evidence changed before publication')
    if tree_inventory(staged)['digest'] != record.get('stagedInventory'):
        refuse('Qualified staging bytes changed before publication')
    # Native boundary gets its final cancellation/channel check after expensive byte checks.
    if before_effect:
        before_effect()
    write_journal(operation, record, 'retaining', fault)
    if fault:
        fault('before-rename-live')
    if before_effect:
        before_effect()  # Recheck after the durable journal write, adjacent to rename.
    if record.get('layoutConfig',{}).get('next',{}).get('layoutVersion')==2:
        publish_layout_config(home,record,'next',fault)
    # Config fencing adds IO after native revalidation; bind roots again beside rename.
    if not exists(live) or identity(live)!=record['live']['identity'] or not exists(staged) or identity(staged)!=staged_identity:
        refuse('Root identity changed after configuration fence; preserve transition evidence')
    rename_excl(live, retained)
    if fault:
        fault('after-rename-live')
    fsync_dir(live.parent)
    if fault:
        fault('renamed-live')
    write_journal(operation, record, 'retained', fault)
    write_journal(operation, record, 'promoting', fault)
    if fault:
        fault('before-rename-staging')
    rename_excl(staged, live)
    if fault:
        fault('after-rename-staging')
    fsync_dir(live.parent)
    fsync_dir(staged.parent)
    if fault:
        fault('renamed-staging')
    return _complete(record, operation, home, fault)


def _complete(record, operation, home, fault=None, before_effect=None):
    live = Path(record['live']['path'])
    if identity(live) != record['staging']['identity'] or identity(record['retained']['path']) != record['live']['identity']:
        refuse('Promoted or retained root identity is not as recorded')
    assert_layout_config(home,record)
    if record.get('identityRestore') is not None and (identity_evidence(live) or (None, None))[1] != record['identityRestore']:
        refuse('Identity promotion evidence changed; completion refused')
    if not record.get('stagedInventory') or tree_inventory(live)['digest'] != record['stagedInventory']:
        refuse('Promoted bytes do not match qualified staging; completion refused')
    compatibility = record.get('compatibility')
    if not isinstance(compatibility, dict) or 'storeVersions' not in compatibility:
        refuse('Journal has no pre-effect reader compatibility evidence; inspect explicitly')
    versions = compatibility['storeVersions']
    if before_effect:
        before_effect()
    if record.get('layoutConfig'):
        publish_layout_config(home,record,'next',fault)
    seal_retained(operation, record)
    write_journal(operation, record, 'completed', fault, completedAt=now(), promotedIdentity=identity(live), storeVersions=versions)
    return record


# ---- Recover -----------------------------------------------------------------------------------

def recover(*, live, operation_id, home=None, ports=SERVICE_PORTS, authorize=None, validate_record=None, read_journal=None):
    home = Path(home) if home else owner_home()
    environment_guard(home, ports)
    if not re.fullmatch(r'[0-9a-f-]{36}', operation_id or ''):
        refuse('Invalid operation ID')
    config = read_config(home)
    if os.path.normpath(str(live)) != config['path']:
        refuse('Requested live root is not the configured data root')
    live = Path(config['path'])
    parent = Path(os.path.realpath(live.parent))
    if str(parent) != str(live.parent):
        refuse('Live root parent path is not canonical')
    with promotion_lock(parent), launcher_locks(home):
        environment_guard(home, ports)
        operation = real_directory(parent / ('.zeroos-promotion-' + operation_id), 'Promotion workspace')
        # Preview callers supply read_journal: custody (no link, single-link owned
        # regular file inside the namespace) is checked before any byte is read.
        try:
            if read_journal:
                record = json.loads(read_journal(journal_path(operation)))
            else:
                record = json.loads(journal_path(operation).read_text())
        except (OSError, ValueError):
            refuse('Promotion journal is unreadable; nothing changed')

        def journal_sha():
            if read_journal:
                return hashlib.sha256(read_journal(journal_path(operation))).hexdigest()
            return sha(journal_path(operation))
        state = record.get('state')
        if record.get('operationId') != operation_id or record['live']['path'] != str(live):
            refuse('Promotion journal does not belong to this live root')
        with failure_receipt(operation, record, read_journal):
            # A preview owner confines journal targets before recovery_plan reads
            # them. Installed callers retain the existing path with no callback.
            if validate_record:
                validate_record(record)
            if state in TERMINAL and not authorize:
                return record
            plan = recovery_plan(record)
            journal_digest = journal_sha()
            final_check = authorize(record) if authorize else None

            def revalidate():
                environment_guard(home, ports)
                assert_layout_config(home,record)
                if journal_sha() != journal_digest:
                    refuse('Bound recovery configuration or journal changed')
                if recovery_plan(record) != plan:
                    refuse('Bound recovery plan changed')
                if final_check:
                    final_check()

            revalidate()
            if plan == 'abandon':
                publish_layout_config(home,record,'previous')
                write_journal(operation, record, 'abandoned', reason='Explicit recover: no live effect had occurred')
                return record
            if plan == 'rollback':
                rename_excl(Path(record['retained']['path']), live)
                fsync_dir(parent)
                if identity(live) != record['live']['identity']:
                    refuse('Restored live identity is not as recorded')
                publish_layout_config(home,record,'previous')
                write_journal(operation, record, 'rolled_back', reason='Explicit recover: previous root returned to the live path')
                return record
            return _complete(record, operation, home, before_effect=revalidate)


def recovery_plan(record):
    """Existing recovery rules, read under promotion/launcher locks; no effects."""
    state = record['state']
    if state in TERMINAL:
        refuse('Recovery operation ' + str(record.get('operationId', 'unknown')) + ' is already terminal (' + str(state) + '); nothing moved')
    live, retained = Path(record['live']['path']), Path(record['retained']['path'])
    live_id, staged_id = record['live']['identity'], (record.get('staging') or {}).get('identity')
    here = identity(live) if exists(live) else None
    kept = identity(retained) if exists(retained) else None
    if state in ('prepared', 'qualified', 'staged', 'retaining') and here == live_id and kept is None:
        return 'abandon'
    if state in ('retaining', 'retained', 'promoting') and here is None and kept == live_id:
        staged = Path(record['staging']['path'])
        if state == 'promoting' and (not exists(staged) or identity(staged) != staged_id):
            refuse('Staged restore is missing or changed; nothing moved')
        return 'rollback'
    if state == 'promoting' and staged_id and here == staged_id and kept == live_id \
            and not exists(record['staging']['path']):
        return 'complete'
    refuse('Observed filesystem does not match journal state ' + str(state) + '; nothing moved')


def status(*, live, home=None):
    home = Path(home) if home else owner_home()
    parent = Path(read_config(home)['path']).parent if live is None else Path(live).parent
    return [{'operation': str(d), 'state': r.get('state'), 'retained': (r.get('retained') or {}).get('path')} for d, r in operations(parent)]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    item = commands.add_parser('promote')
    item.add_argument('--backup', type=Path, required=True)
    item.add_argument('--backup-manifest-sha256', required=True)
    item.add_argument('--live', type=Path, required=True)
    item.add_argument('--reader-release', type=Path, required=True)
    item.add_argument('--reader-inventory-sha256', required=True)
    item.add_argument('--acknowledge-active-approvals', type=int)
    item.add_argument('--confirm-off', action='store_true')
    item = commands.add_parser('recover')
    item.add_argument('--live', type=Path, required=True)
    item.add_argument('--operation', required=True)
    item.add_argument('--confirm-off', action='store_true')
    item = commands.add_parser('status')
    item.add_argument('--live', type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == 'status':
            result = status(live=args.live)
        else:
            if not args.confirm_off:
                refuse('Explicit Owner clean-OFF confirmation (--confirm-off) is required')
            if args.command == 'promote':
                for value in (args.backup_manifest_sha256, args.reader_inventory_sha256):
                    if not re.fullmatch('[0-9a-f]{64}', value):
                        refuse('SHA-256 values must be 64 lowercase hex characters')
                record = promote(backup=args.backup, manifest_sha=args.backup_manifest_sha256, live=args.live,
                                 reader=args.reader_release, reader_inventory_sha=args.reader_inventory_sha256,
                                 acknowledged_approvals=args.acknowledge_active_approvals)
            else:
                record = recover(live=args.live, operation_id=args.operation)
            result = {k: record.get(k) for k in RESULT_KEYS}
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except (PromotionError, OSError) as error:
        print('restore_promotion: ' + str(error), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
