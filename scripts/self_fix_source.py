"""Offline custody for the reviewed source projection of an exact release commit."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

BUNDLE = 'self-fix-source.json'
READER = 'scripts/self_fix_source.py'
MAX_FILE = 256 * 1024
MAX_FILES = 128
MAX_BUNDLE = 8 * 1024 * 1024
SHA = re.compile(r'[0-9a-f]{64}')
OID = re.compile(r'[0-9a-f]{40}')
RELEASE = re.compile(r'[A-Za-z0-9_-]{1,80}')
HELPER = re.compile(r'[0-9a-f]{64}:[0-9a-f]{40}')
SERVER_SCOPE = re.compile(r'server/(?:chatPresentation|documentWorkbench|documentGraphics|documentMermaid)(?:\.test)?\.ts')
PRIVATE = re.compile(r'AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'
                     r'|(?i:(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*["\x27][^"\x27\n]{6,}["\x27])'
                     r'|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{24,})\b')
CONTROL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]')


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def blob_oid(raw):
    return hashlib.sha1(b'blob ' + str(len(raw)).encode('ascii') + b'\0' + raw).hexdigest()


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii') + b'\n'


def scoped(name):
    return (isinstance(name, str) and 0 < len(name) <= 240
            and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/-]+', name)
            and all(part and not part.startswith('.') and part.lower() != 'node_modules' for part in name.split('/'))
            and not re.search(r'(?:config|\.d)\.[^.]+$', name, re.I)
            and (SERVER_SCOPE.fullmatch(name) or
                 (name.startswith('src/components/ui/') and re.search(r'\.(?:ts|tsx|md)$', name))))


def admissible(raw):
    if len(raw) > MAX_FILE:
        raise ValueError('Self-fix source file exceeds its review limit')
    value = raw.decode('utf-8', errors='strict')
    if CONTROL.search(value) or PRIVATE.search(value):
        raise ValueError('Self-fix source needs private-data review')


def closed_bytes(file, limit):
    if not file.is_absolute() or file.resolve(strict=True) != file:
        raise ValueError('Self-fix release file is not canonical')
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        before = os.fstat(handle.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or not 0 < before.st_size <= limit:
            raise ValueError('Self-fix release file exceeds its verification limit')
        raw = handle.read(before.st_size + 1)
        def fingerprint(item):
            return (item.st_dev, item.st_ino, item.st_mode, item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
        if (len(raw) != before.st_size or fingerprint(os.fstat(handle.fileno())) != fingerprint(before)
                or fingerprint(file.lstat()) != fingerprint(before)):
            raise ValueError('Self-fix release file changed during verification')
        return raw


def git(source, *args):
    return subprocess.check_output(['/usr/bin/git', '--no-replace-objects', '--no-pager',
                                    '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', *args],
                                   cwd=source, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60,
                                   env={'HOME': str(source), 'PATH': '/usr/bin:/bin', 'GIT_CONFIG_NOSYSTEM': '1',
                                        'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_NO_LAZY_FETCH': '1',
                                        'GIT_TERMINAL_PROMPT': '0'})


def metadata(profile):
    value = {'schema': 1, 'releaseID': profile['releaseID'], 'releaseCommit': profile['productCommit'],
             'releaseTree': profile['productTree'], 'productInventorySha256': profile['productInventorySha256']}
    if (not RELEASE.fullmatch(value['releaseID']) or not OID.fullmatch(value['releaseCommit'])
            or not OID.fullmatch(value['releaseTree']) or not SHA.fullmatch(value['productInventorySha256'])):
        raise ValueError('Self-fix release source identity differs')
    return value


def selection(hashes, expected):
    if digest(encode(hashes)[:-1]) != expected:
        raise ValueError('Self-fix product inventory fingerprint differs')
    selected = sorted(name for name in hashes if scoped(name))
    if not 0 < len(selected) <= MAX_FILES or len(set(name.lower() for name in selected)) != len(selected):
        raise ValueError('Self-fix release source set is unavailable')
    return selected


def write_bundle(source, release, profile, hashes):
    """Use exact Git blobs even when the engineering checkout has packaging-only changes."""
    meta = metadata(profile)
    commit = meta['releaseCommit']
    try:
        anchored_commit = git(source, 'rev-parse', '--verify', commit+'^{commit}').decode('ascii').strip()
        anchored_tree = git(source, 'rev-parse', '--verify', commit+'^{tree}').decode('ascii').strip()
    except subprocess.CalledProcessError:
        raise ValueError('Self-fix release commit or tree differs') from None
    if anchored_commit != commit or anchored_tree != meta['releaseTree']:
        raise ValueError('Self-fix release commit or tree differs')
    selected = selection(hashes, meta['productInventorySha256'])
    entries = {}
    for row in git(source, 'ls-tree', '-r', '-z', commit, '--', *selected).split(b'\0'):
        if not row:
            continue
        fields, name = row.decode('utf-8').split('\t', 1)
        mode, kind, oid = fields.split()
        if name not in selected or name in entries or mode != '100644' or kind != 'blob' or not OID.fullmatch(oid):
            raise ValueError('Self-fix source must be a plain tracked file')
        if int(git(source, 'cat-file', '-s', oid)) > MAX_FILE:
            raise ValueError('Self-fix source file exceeds its review limit')
        raw = git(source, 'cat-file', 'blob', oid)
        admissible(raw)
        if digest(raw) != hashes[name] or blob_oid(raw) != oid:
            raise ValueError('Self-fix source differs from the release inventory')
        entries[name] = {'path': name, 'blob': oid, 'sha256': hashes[name], 'content': base64.b64encode(raw).decode('ascii')}
    if sorted(entries) != selected:
        raise ValueError('Self-fix tracked source set differs')
    raw = encode({**meta, 'files': [entries[name] for name in selected]})
    if len(raw) > MAX_BUNDLE:
        raise ValueError('Self-fix source bundle exceeds its verification limit')
    with (release/BUNDLE).open('xb') as handle:
        handle.write(raw)
    return verify_bundle(release, profile, hashes)


def verify_bundle(release, profile, hashes):
    meta = metadata(profile)
    raw = closed_bytes(release/BUNDLE, MAX_BUNDLE)
    value = json.loads(raw)
    if (encode(value) != raw or not isinstance(value, dict) or set(value) != set(meta) | {'files'}
            or type(value['schema']) is not int or any(value[key] != item for key, item in meta.items())
            or not isinstance(value['files'], list)):
        raise ValueError('Self-fix release source identity differs')
    selected = selection(hashes, meta['productInventorySha256'])
    if len(value['files']) != len(selected):
        raise ValueError('Self-fix release source set differs')
    for entry, name in zip(value['files'], selected):
        if (not isinstance(entry, dict) or set(entry) != {'path', 'blob', 'sha256', 'content'}
                or entry['path'] != name or entry['sha256'] != hashes[name]
                or not isinstance(entry['blob'], str) or not OID.fullmatch(entry['blob'])
                or not isinstance(entry['content'], str) or len(entry['content']) > (MAX_FILE+2)//3*4):
            raise ValueError('Self-fix release source set differs')
        data = base64.b64decode(entry['content'], validate=True)
        admissible(data)
        if (base64.b64encode(data).decode('ascii') != entry['content'] or digest(data) != hashes[name]
                or blob_oid(data) != entry['blob']):
            raise ValueError('Self-fix source differs from the release inventory')
    return {**meta, 'bundleSha256': digest(raw)}


def verify_signed_package(package, expected_sha, expected_helper):
    """Only the independently pinned, signature-verified installer is a source input."""
    from native_installation import verify_package
    if (not package.is_absolute() or package.resolve(strict=True) != package or not SHA.fullmatch(expected_sha)
            or not HELPER.fullmatch(expected_helper)):
        raise ValueError('Exact signed package and helper fingerprints are required')
    manifest_raw = closed_bytes(package/'installation-package.json', 4 * 1024 * 1024)
    if digest(manifest_raw) != expected_sha or json.loads(manifest_raw).get('schema') != 2:
        raise ValueError('A verified signed installation package is required')
    manifest = verify_package(package, expected_sha, expected_helper)
    profile = manifest['releaseProfile']
    release = package/'releases'/profile['releaseID']
    proof_raw = closed_bytes(package/'release-inventory.json', 16 * 1024 * 1024)
    if digest(proof_raw) != manifest['runtimeInventorySha256']:
        raise ValueError('Sealed release inventory fingerprint differs')
    rows = json.loads(proof_raw)['files']
    def sealed(name, limit):
        matches = [row for row in rows if row['path'] == name]
        raw = closed_bytes(release/name, limit)
        if len(matches) != 1 or matches[0].get('type') != 'file' or digest(raw) != matches[0].get('sha256'):
            raise ValueError('Self-fix source is absent from the sealed release inventory')
        return raw
    hashes = json.loads(sealed('product-source-inventory.json', 4 * 1024 * 1024))
    if READER not in hashes:
        raise ValueError('This release has no pinned self-fix source')
    proof = verify_bundle(release, profile, hashes)
    if digest(sealed(BUNDLE, MAX_BUNDLE)) != proof['bundleSha256']:
        raise ValueError('Sealed self-fix source fingerprint differs')
    if closed_bytes(package/'installation-package.json', 4 * 1024 * 1024) != manifest_raw:
        raise ValueError('Signed installation package changed')
    return {'release': str(release), **proof}


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        if len(sys.argv) != 4:
            raise ValueError
        print(json.dumps(verify_signed_package(Path(sys.argv[1]), sys.argv[2], sys.argv[3]), separators=(',', ':')))
    except Exception:
        print('The pinned signed release source could not be verified.', file=sys.stderr)
        raise SystemExit(1) from None
