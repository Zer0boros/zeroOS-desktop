"""The closed Setup-shape rule for a Fresh fence stopped in ``started`` (gate 2026-12-07-205 §4.3).

Setup ran sandboxed to its new workspace and the apps were never published, so its only possible output is
fixed product scaffolding (gate §2 "What Setup writes"): folders, an empty Identity store with a placeholder
admin and no credential, layout files and config.json. Every observed row must be on that list, and every file
must hold its exact template bytes, or a byte prefix of them for the non-atomic writers and temp files. Only
the store ID, the activity UUID and the two ISO times vary. Anything else refuses: nothing is removed.
"""
import hashlib
import json
import os
import re
import stat

_LIMIT = 64 * 1024
_UUID = 'hhhhhhhh-hhhh-4hhh-yhhh-hhhhhhhhhhhh'
_TIME = 'dddd-dd-ddTdd:dd:dd.dddZ'
_CLASSES = {'h': b'0123456789abcdef', 'd': b'0123456789', 'y': b'89ab',
            'b': b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'}
_HANDLE = 'b' * 43  # randomBytes(32).toString('base64url') (identity.ts initializeIdentityStore)
LAYOUT = ('conversations', 'library', 'projects', 'biovault', 'memory', 'assets', 'models')  # dataRoot.ts:18-26
SERVICE = ('coding', 'continuity', 'deployment', 'knowledge', 'permissions')  # qualification-setup.mjs:389
_PROBE = re.compile(r'\.zeroos-write-test-[0-9]+-[0-9]+')
_FRESH_META = re.compile(r'\.zeroos-root\.json\.fresh-[0-9a-f]{16}')
_CHECKED_TEMP = re.compile(r'\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')  # lifecycleStoreIO.ts:123
REFUSED = 'The unfinished Setup holds files this installer did not make. Nothing was removed.'


class ShapeRefusal(ValueError):
    pass


def _template(text, **variables):
    """Split JSON text at placeholder tokens into literal bytes and (name, pattern) variables."""
    parts = [text.encode()]
    for token, (name, pattern) in variables.items():
        expanded = []
        for part in parts:
            if type(part) is bytes:
                pieces = part.split(token.encode())
                for index, piece in enumerate(pieces):
                    if index:
                        expanded.append((name, pattern))
                    expanded.append(piece)
            else:
                expanded.append(part)
        parts = expanded
    return parts


def _match(parts, data, *, exact):
    """Variable values if ``data`` is the template (exact) or one of its byte prefixes; else None."""
    values, position = {}, 0
    for part in parts:
        if type(part) is bytes:
            chunk = data[position:position+len(part)]
            if not part.startswith(chunk):
                return None
        else:
            name, pattern = part
            chunk = data[position:position+len(pattern)]
            if any(byte not in _CLASSES.get(symbol, symbol.encode()) for byte, symbol in zip(chunk, pattern)):
                return None
            if len(chunk) == len(pattern) and values.setdefault(name, chunk) != chunk:
                return None
        position += len(chunk)
    total = sum(len(part) if type(part) is bytes else len(part[1]) for part in parts)
    if position != len(data) or (exact and len(data) != total):
        return None
    return values


def templates(data_root):
    """The gate §2 Setup writers' exact output, with the varying fields as placeholders."""
    store = {
        'schemaVersion': 2, 'kind': 'zeroos-identity', 'storeId': '@S@', 'epoch': 1, 'revision': 1,
        'accounts': [{'id': 'studio', 'template': 'Mac admin', 'displayName': 'Local Admin', 'lifecycle': 'active',
                      'reason': None, 'hold': None, 'revision': 1}],
        'authRun': {'generation': 0, 'state': 'clean', 'openedAt': None, 'closedAt': None},
        'recovery': None,
        'activity': [{'id': '@A@', 'at': '@T@', 'actor': 'system', 'kind': 'store-initialized', 'target': 'studio',
                      'result': 'confirmed'}],
    }
    # 205 S8-a D1 (gate 2026-12-07-205-easy-phone-setup §5.8): a Personal access release births the same store with the
    # empty remote section (schema 3), written second like initializeIdentityStore(..., {remotePreview: true}) writes it.
    remote = {'schemaVersion': 3, 'remote': {'version': 1, 'revision': 1, 'blocked': False, 'userHandle': '@U@',
                                             'credentials': [], 'invitations': []},
              **{key: value for key, value in store.items() if key != 'schemaVersion'}}
    store_id, activity, at, created = ('store', _UUID), ('activity', _UUID), ('at', _TIME), ('created', _TIME)
    compact = lambda value: json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n'
    return {
        'store': _template(json.dumps(store, indent=2) + '\n', **{'@S@': store_id, '@A@': activity, '@T@': at}),
        'store-remote': _template(json.dumps(remote, indent=2) + '\n',
                                  **{'@S@': store_id, '@A@': activity, '@T@': at, '@U@': ('handle', _HANDLE)}),
        'restore': _template('{"schemaVersion":1,"kind":"zeroos-identity-restore","storeId":"@S@","epoch":0,'
                             '"operationId":null}\n', **{'@S@': store_id}),
        'meta-v1': _template(json.dumps({'product': 'zeroOS', 'layoutVersion': 1, 'createdAt': '@C@'}, indent=2) + '\n',
                             **{'@C@': created}),
        'meta-v2': _template(compact({'createdAt': '@C@', 'layoutVersion': 2, 'product': 'zeroOS'}),
                             **{'@C@': created}),
        'layout': _template(compact({'version': 1, 'kind': 'zeroos-content-layout', 'layoutVersion': 2,
                                     'storeId': '@S@', 'revision': 1, 'partitions': []}), **{'@S@': store_id}),
        'config': _template(json.dumps({'dataRoot': str(data_root), 'layoutVersion': 2})),
        'probe': [b'zeroOS write probe\n'],
        'marker': [b''],
    }


def _rule(path):
    """(expected type, [(template, exact)]) for one workspace-relative path, or None when not on the list."""
    head, _, leaf = path.rpartition('/')
    if path in ('.', 'data', '.zeroos', 'data/identity', 'data/personal') or (
            head == 'data' and leaf in LAYOUT + SERVICE):
        return 'directory', None
    if path == '.zeroos/config.json':
        return 'file', [('config', False)]
    if head == 'data':
        if leaf == '.zeroos-root':
            return 'file', [('marker', True)]
        if leaf == '.zeroos-root.json':
            return 'file', [('meta-v1', False), ('meta-v2', True)]
        if _FRESH_META.fullmatch(leaf):
            return 'file', [('meta-v2', False)]
        if _PROBE.fullmatch(leaf):
            return 'file', [('probe', False)]
        if leaf == 'content-layout.json':
            return 'file', [('layout', False)]
    if head == 'data/identity':
        for name, choices in (('store.json', ('store', 'store-remote')), ('restore-promotion.json', ('restore',))):
            if leaf == name:
                return 'file', [(template, True) for template in choices]
            if leaf.startswith(name) and _CHECKED_TEMP.fullmatch(leaf[len(name):]):
                return 'file', [(template, False) for template in choices]
    return None


def _read(workspace_fd, row, volume):
    """The row's bytes through held O_NOFOLLOW descriptors, bound to the observed identity and SHA-256."""
    held, parent = [], workspace_fd
    try:
        for part in row['path'].split('/'):
            fd = os.open(part, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
            held.append(fd)
            parent = fd
        info = os.fstat(parent)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > _LIMIT
                or list(volume.identity(parent)) != row['identity']):
            raise ShapeRefusal(REFUSED)
        raw = os.pread(parent, _LIMIT + 1, 0)
        if len(raw) != info.st_size or hashlib.sha256(raw).hexdigest() != row['sha256']:
            raise ShapeRefusal(REFUSED)
        return raw
    finally:
        for fd in held:
            os.close(fd)


def require_setup_shape(rows, workspace, data_root, volume):
    """Refuse unless every observed row is Setup's own scaffolding (gate §4.3 items 1-4)."""
    if not rows:
        return
    paths = {row['path'] for row in rows}
    shapes = templates(data_root)
    values = {}
    fd = os.open(workspace, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        if list(volume.identity(fd)) != rows[0]['identity'] or rows[0]['path'] != '.':
            raise ShapeRefusal(REFUSED)
        for row in rows:
            rule = _rule(row['path'])
            if rule is None or rule[0] != row['type']:
                raise ShapeRefusal(REFUSED)
            if row['type'] == 'directory':
                # Listed folders outside the workspace, data, .zeroos and identity stay empty.
                if row['path'] not in ('.', 'data', '.zeroos', 'data/identity') and any(
                        other.startswith(row['path'] + '/') for other in paths):
                    raise ShapeRefusal(REFUSED)
                continue
            if row['size'] > _LIMIT:
                raise ShapeRefusal(REFUSED)
            raw = _read(fd, row, volume)
            for name, exact in rule[1]:
                found = _match(shapes[name], raw, exact=exact)
                if found is not None:
                    break
            else:
                raise ShapeRefusal(REFUSED)
            for key, value in found.items():
                if key == 'store' and values.setdefault(key, value) != value:
                    raise ShapeRefusal(REFUSED)  # One store ID everywhere it is present.
            if row['path'] == 'data/identity/store.json':
                _require_empty_store(raw)
    finally:
        os.close(fd)


def _require_empty_store(raw):
    """The empty-store checks of qualification.fresh_identity (qualification.py:168-173), on the complete store."""
    store = json.loads(raw)
    accounts, activity = store.get('accounts'), store.get('activity')
    if (type(accounts) is not list or len(accounts) != 1 or 'credential' in json.dumps(accounts)
            or accounts[0].get('lifecycle') != 'active' or accounts[0].get('hold') is not None
            or store.get('recovery') is not None or type(activity) is not list or len(activity) != 1
            or activity[0].get('kind') != 'store-initialized'):
        raise ShapeRefusal(REFUSED)
