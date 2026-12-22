"""Version-1 AI runtime metadata and the canonical release-inventory projection."""
from hashlib import sha256
import json
import re
import unicodedata

from rollback_kit import encoded, inventory_digest


DESCRIPTOR = 'ai-runtime.json'
RUNTIME = 'ai-runtime'
MAX_DESCRIPTOR = 16 * 1024
MAX_ROWS = 60_000
MAX_BYTES = 4 * 1024**3
_METADATA = frozenset({
    'architecture', 'minimumMacOS', 'python', 'layout', 'interpreter', 'sitePackages',
    'parts', 'packages', 'spaceMarginBytes',
})
_KEYS = _METADATA | {'format', 'version', 'contentDigest', 'installedDigest', 'files', 'bytes'}
_SHA = re.compile(r'[a-f0-9]{64}')
_IDENTIFIER = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
_PACKAGE_VERSION = re.compile(r'[A-Za-z0-9._+!\-]{1,128}')
_COMPONENT = r'(?:0|[1-9][0-9]{0,2})'
_MACOS = re.compile(rf'{_COMPONENT}\.{_COMPONENT}(?:\.{_COMPONENT})?')
_PYTHON = re.compile(rf'{_COMPONENT}\.{_COMPONENT}\.{_COMPONENT}')


class RuntimeContentsError(ValueError):
    pass


def _matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def _identifier(value):
    return _matches(_IDENTIFIER, value) and len(value) <= 64


def _number(value, maximum):
    return type(value) is int and 0 <= value <= maximum


def _unique_pairs(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise RuntimeContentsError('Duplicate runtime metadata key.')
    return result


def _invalid_constant(constant):
    raise RuntimeContentsError('Invalid runtime metadata constant.')


def decode_canonical(raw, limit):
    if type(raw) is not bytes or not 0 < len(raw) <= limit:
        raise RuntimeContentsError('Runtime metadata is missing or exceeds its size bound.')
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique_pairs, parse_constant=_invalid_constant)
        canonical = encoded(value)
    except RuntimeContentsError:
        raise
    except (ValueError, RecursionError):
        raise RuntimeContentsError('Invalid runtime metadata.') from None
    if canonical != raw:
        raise RuntimeContentsError('Runtime metadata must use the canonical encoding.')
    return value


def path_parts(path, *, target=False):
    """Validate path spelling independently of the filesystem's link resolution."""
    if type(path) is not str or not path or '\\' in path or unicodedata.normalize('NFC', path) != path:
        raise RuntimeContentsError('Invalid runtime path.')
    try:
        components = path.split('/')
        if (len(path.encode('utf-8')) > 1024
                or any(not part or part == '.' or part == '..' and not target
                       or len(part.encode('utf-8')) > 255 for part in components)
                or any(unicodedata.category(char) in {'Cc','Cf'} for char in path)):
            raise RuntimeContentsError('Invalid runtime path.')
    except UnicodeError:
        raise RuntimeContentsError('Invalid runtime path.') from None
    return components


def _validate_rows(rows):
    if type(rows) is not list or not 0 < len(rows) <= MAX_ROWS:
        raise RuntimeContentsError('Invalid runtime inventory size.')
    basic = {'path','type','mode','bytes'}
    by_path, spellings = {}, set()
    regular_count = regular_bytes = 0
    for row in rows:
        if type(row) is not dict:
            raise RuntimeContentsError('Invalid runtime inventory row.')
        path, kind = row.get('path'), row.get('type')
        if type(kind) is not str or kind not in ('directory','file','symlink'):
            raise RuntimeContentsError('Unsupported runtime inventory entry.')
        keys = basic | ({'sha256'} if kind == 'file' else
                        {'sha256','target'} if kind == 'symlink' else set())
        if set(row) != keys or type(row['mode']) is not int or not _number(row['bytes'], MAX_BYTES):
            raise RuntimeContentsError('Invalid runtime inventory row.')
        if path != '.':
            path_parts(path)
        key = unicodedata.normalize('NFC', path.casefold())
        if key in spellings:
            raise RuntimeContentsError('Duplicate or colliding runtime path.')
        spellings.add(key)
        by_path[path] = row
        if kind == 'directory':
            if row['mode'] != 0o555 or row['bytes'] != 0:
                raise RuntimeContentsError('Runtime directory mode or length differs.')
        elif kind == 'file':
            if row['mode'] not in (0o444, 0o555) or not _matches(_SHA, row['sha256']):
                raise RuntimeContentsError('Invalid runtime file pin.')
            regular_count += 1
            regular_bytes += row['bytes']
            if regular_bytes > MAX_BYTES:
                raise RuntimeContentsError('Runtime file bytes exceed the bound.')
        else:
            path_parts(row['target'], target=True)
            data = row['target'].encode('utf-8')
            if row['mode'] != 0o777 or row['bytes'] != len(data) or row['sha256'] != sha256(data).hexdigest():
                raise RuntimeContentsError('Invalid runtime alias pin.')
    if by_path.get('.', {}).get('type') != 'directory':
        raise RuntimeContentsError('Runtime inventory is missing its directory root.')
    for path in by_path:
        if path != '.' and by_path.get(path.rpartition('/')[0] or '.', {}).get('type') != 'directory':
            raise RuntimeContentsError('Runtime inventory has a missing or non-directory parent.')
    return by_path, regular_count, regular_bytes


def _rebase_runtime_rows(inventory_rows):
    """Rebase paths only. Both public entry points validate these rows before use."""
    if type(inventory_rows) is not list:
        raise RuntimeContentsError('Invalid release inventory rows.')
    result = []
    for row in inventory_rows:
        if type(row) is not dict or type(row.get('path')) is not str:
            raise RuntimeContentsError('Invalid release inventory row.')
        path = row['path']
        if path == RUNTIME or path.startswith(RUNTIME+'/'):
            result.append({**row, 'path':'.' if path == RUNTIME else path[len(RUNTIME)+1:]})
    return result


def project_runtime_rows(inventory_rows):
    """Project the runtime subtree out of the existing release inventory."""
    result = _rebase_runtime_rows(inventory_rows)
    _validate_rows(result)
    return sorted(result, key=lambda row: row['path'])


def _resolve_alias(path, by_path):
    seen = set()
    while by_path.get(path, {}).get('type') == 'symlink':
        if path in seen:
            raise RuntimeContentsError('Runtime interpreter aliases contain a loop.')
        seen.add(path)
        components = path.split('/')[:-1]
        for part in path_parts(by_path[path]['target'], target=True):
            parent = '/'.join(components) or '.'
            if by_path.get(parent, {}).get('type') != 'directory':
                raise RuntimeContentsError('Runtime alias traverses a non-directory.')
            if part == '..':
                if not components:
                    raise RuntimeContentsError('Runtime alias leaves the inventory.')
                components.pop()
            else:
                components.append(part)
        path = '/'.join(components) or '.'
    return path


def _decode_projection(raw, runtime_rows):
    """Return both the descriptor and the exact sorted rows that passed its digest check."""
    row = decode_canonical(raw, MAX_DESCRIPTOR)
    if (type(row) is not dict or set(row) != _KEYS or row['format'] != 'zeroos-ai-runtime'
            or type(row['version']) is not int or row['version'] != 1):
        raise RuntimeContentsError('Unsupported AI runtime descriptor.')
    if (not _matches(_SHA,row['contentDigest']) or not _matches(_SHA,row['installedDigest'])
            or row['architecture'] != 'arm64' or not _matches(_MACOS,row['minimumMacOS'])
            or not _matches(_PYTHON,row['python']) or row['layout'] not in ('plain','venv')
            or any(not _number(row[field],maximum) for field,maximum in
                   (('files',MAX_ROWS),('bytes',MAX_BYTES),('spaceMarginBytes',MAX_BYTES)))):
        raise RuntimeContentsError('Invalid AI runtime descriptor fields.')
    parts, packages = row['parts'], row['packages']
    if (type(parts) is not list or not 1 <= len(parts) <= 32 or not all(_identifier(part) for part in parts)
            or parts != sorted(set(parts)) or type(packages) is not dict or not 1 <= len(packages) <= 256
            or any(not _identifier(name) or not _matches(_PACKAGE_VERSION, version)
                   for name,version in packages.items())):
        raise RuntimeContentsError('Invalid AI runtime packages or capabilities.')
    path_parts(row['interpreter'])
    path_parts(row['sitePackages'])
    by_path, count, size = _validate_rows(runtime_rows)
    aliases = [path for path,value in by_path.items() if value['type'] == 'symlink']
    if aliases and row['layout'] == 'plain':
        raise RuntimeContentsError('Plain AI runtimes cannot contain aliases.')
    major, minor, _ = row['python'].split('.')
    if set(aliases) - {'bin/python', f'bin/python{major}', f'bin/python{major}.{minor}'}:
        raise RuntimeContentsError('AI runtime contains an unsupported interpreter alias.')
    interpreter = _resolve_alias(row['interpreter'], by_path)
    executable = by_path.get(interpreter, {})
    if (executable.get('type') != 'file' or executable.get('mode') != 0o555
            or by_path.get(row['sitePackages'], {}).get('type') != 'directory'
            or any(_resolve_alias(path, by_path) != interpreter for path in aliases)):
        raise RuntimeContentsError('Runtime interpreter or site-packages inventory differs.')
    exact = sorted(runtime_rows, key=lambda item: item['path'])
    if row['installedDigest'] != inventory_digest(exact) or (row['files'],row['bytes']) != (count,size):
        raise RuntimeContentsError('AI runtime inventory digest or totals differ.')
    return row, exact


def decode_descriptor(raw, runtime_rows):
    """Read v1 metadata and compare all derived fields to the exact supplied subset."""
    return _decode_projection(raw, runtime_rows)[0]


def verified_runtime_projection(raw, release_rows):
    """Bind the physical descriptor bytes to the authenticated inventory before parsing."""
    if type(raw) is not bytes or not 0 < len(raw) <= MAX_DESCRIPTOR or type(release_rows) is not list:
        raise RuntimeContentsError('The AI runtime descriptor has no matching inventory row.')
    anchors = [row for row in release_rows if type(row) is dict and row.get('path') == DESCRIPTOR]
    if (len(anchors) != 1 or set(anchors[0]) != {'path','type','mode','bytes','sha256'}
            or anchors[0]['type'] != 'file' or type(anchors[0]['mode']) is not int
            or type(anchors[0]['bytes']) is not int or anchors[0]['bytes'] != len(raw)
            or anchors[0]['sha256'] != sha256(raw).hexdigest()):
        raise RuntimeContentsError('The AI runtime descriptor has no matching inventory row.')
    return _decode_projection(raw, _rebase_runtime_rows(release_rows))


def verified_descriptor(raw, release_rows):
    """Bind the descriptor for callers that do not need its inventory subset."""
    return verified_runtime_projection(raw, release_rows)[0]


def verify_fresh_placement(raw, *, digest, attempt, uid, target):
    """Match stored Fresh placement to independently authenticated pins and observed directory IDs."""
    message = 'The installed runtime placement could not be verified.'
    if type(raw) is not bytes or len(raw) > 2048 or not _matches(_SHA, digest) or sha256(raw).hexdigest() != digest:
        raise RuntimeContentsError(message)
    proof = decode_canonical(raw, 2048)
    hashes = ('manifestSHA256', 'inventorySHA256', 'installedDigest')
    if (type(target) is not dict or set(target) != {*hashes, 'volumeUUID', 'parentFileID', 'digestFileID'}
            or not all(_matches(_SHA, target[key]) for key in hashes)
            or not _number(target['volumeUUID'], 2**128-1) or not target['volumeUUID']
            or not all(_number(target[key], 2**64-1) and target[key] for key in ('parentFileID', 'digestFileID'))
            or target['parentFileID'] == target['digestFileID']
            or type(attempt) is not str or re.fullmatch('[a-f0-9]{32}', attempt) is None
            or type(uid) is not int or uid < 0):
        raise RuntimeContentsError(message)
    expected = {'version': 1, 'attempt': attempt, 'uid': uid, 'target': target, 'prior': None}
    # Comparing canonical bytes also distinguishes booleans from integers in the stored proof.
    if encoded(expected) != raw:
        raise RuntimeContentsError(message)
    return proof
