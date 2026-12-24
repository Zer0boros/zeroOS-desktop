"""Offline qualification utility, not a production updater or restore service.
The independently retained record SHA is the trust anchor. Verify before every
restore/owner invocation. Every internal code/runtime/dependency path is relative.
"""
import argparse
from collections import deque
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import stat
import subprocess
import sys

OLD_COMMIT = 'b2d864ee07799c630e80cb2501e8e9ad0cf9233b'
OLD_TREE = '6b64120ef8b9352d1acc5aa71c5b10bf236ee3ba'
RUNTIME = {'schema':1, 'version':'v24.19.0', 'platform':'darwin', 'architecture':'arm64',
           'sha256':'27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1',
           'executable':'runtime/node/bin/node'}

class RollbackKitError(RuntimeError):
    pass

def refuse(reason):
    raise RollbackKitError(reason + '; no old owner or restore invoked')

def digest(data):
    return hashlib.sha256(data).hexdigest()

def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True)+'\n').encode()

def inventory_digest(entries):
    return digest(encoded(entries))

def qualify_link(root, link, target):
    """Check written and expanded link paths against the same physical bundle root."""
    outside = 'LINK_OUTSIDE_KIT: ' + str(link.relative_to(root))

    def checked_parts(parent, value):
        if value.startswith('/'):
            refuse(outside)
        parts = value.split('/')
        depth = len(parent.relative_to(root).parts)
        for part in parts:
            if part == '..':
                depth -= 1
                if depth < 0:
                    refuse(outside)
            elif part not in ('', '.'):
                depth += 1
        return parts

    current = link.parent
    if current.resolve(strict=True) != current:
        refuse(outside)
    pending = deque(checked_parts(current, target))
    followed = 1
    while pending:
        part = pending.popleft()
        if part in ('', '.'):
            continue
        if part == '..':
            if current == root:
                refuse(outside)
            current = current.parent
            continue
        member = current/part
        info = member.lstat()
        if stat.S_ISLNK(info.st_mode):
            followed += 1
            if followed > 40:
                refuse('LINK_CHAIN_LIMIT: '+str(link.relative_to(root)))
            pending.extendleft(reversed(checked_parts(current, os.readlink(member))))
        else:
            if pending and not stat.S_ISDIR(info.st_mode):
                raise NotADirectoryError(member)
            current = member
    if link.resolve(strict=True) != current:
        refuse(outside)


def inventory(root, allowed_root=None, *, check_opened_sizes=False):
    root = Path(root).resolve(strict=True)
    allowed = Path(allowed_root).resolve(strict=True) if allowed_root else root
    entries = []
    def visit(relative):
        p = root / relative
        item = p.lstat()
        row = {'path':relative or '.', 'mode':stat.S_IMODE(item.st_mode)}
        if stat.S_ISLNK(item.st_mode):
            target = os.readlink(p)
            qualify_link(allowed, p, target)
            row.update(type='symlink', target=target, bytes=len(os.fsencode(target)), sha256=digest(os.fsencode(target)))
        elif stat.S_ISDIR(item.st_mode):
            row.update(type='directory', bytes=0)
        elif stat.S_ISREG(item.st_mode):
            if check_opened_sizes:
                # Fresh uses this read for both the complete inventory and the runtime projection.
                # A stable but wrong reported size must fail even when the bytes and SHA-256 agree.
                with p.open('rb') as stream:
                    observed = os.fstat(stream.fileno())
                    if (not os.path.samestat(item, observed) or observed.st_mode != item.st_mode or
                            observed.st_nlink != 1 or observed.st_size != item.st_size):
                        refuse('FILE_OBSERVATION_MISMATCH: '+relative)
                    data = stream.read()
                    if len(data) != observed.st_size or len(data) != os.fstat(stream.fileno()).st_size:
                        refuse('FILE_SIZE_MISMATCH: '+relative)
            else:
                data = p.read_bytes()
            row.update(type='file', bytes=len(data), sha256=digest(data))
        else:
            refuse('SPECIAL_ENTRY: '+relative)
        entries.append(row)
        if row['type'] == 'directory':
            for name in sorted(os.listdir(p)):
                visit(name if not relative else relative+'/'+name)
    visit('')
    return sorted(entries, key=lambda row:row['path'])

def platform_tuple():
    # These sealed-system utilities/plist identify the external OS boundary.
    def sw(flag):
        return subprocess.check_output(['/usr/bin/sw_vers', flag], text=True,
                                       env={'PATH':'/usr/bin:/bin'}).strip()
    system = plistlib.loads(Path('/System/Library/CoreServices/SystemVersion.plist').read_bytes())
    extra = sw('-productVersionExtra')
    present = 'ProductVersionExtra' in system or bool(extra)
    return {'platform':sys.platform, 'architecture':platform.machine(),
            'ProductVersion':sw('-productVersion'), 'BuildVersion':sw('-buildVersion'),
            'ProductVersionExtra':{'present':present, 'value':extra if present else None},
            'kernel':platform.release()}

def git_tree(root, resolution_alias=False):
    """Standard Git object encoding, no Git executable or .git required."""
    root = Path(root)
    def object_id(kind, data):
        return hashlib.sha1(kind+b' '+str(len(data)).encode()+b'\0'+data).digest()
    def visit(directory, top=False):
        entries = []
        for name in os.listdir(directory):
            p = directory/name
            if top and resolution_alias and name == 'node_modules':
                if not p.is_symlink() or os.readlink(p) != '../node_modules':
                    refuse('CODE_RESOLUTION_ALIAS_INVALID')
                continue
            item = p.lstat()
            if stat.S_ISDIR(item.st_mode):
                mode, oid, order = b'40000', visit(p), os.fsencode(name)+b'/'
            elif stat.S_ISLNK(item.st_mode):
                mode, oid, order = b'120000', object_id(b'blob',os.fsencode(os.readlink(p))), os.fsencode(name)
            elif stat.S_ISREG(item.st_mode):
                permissions = stat.S_IMODE(item.st_mode)
                mode = b'100755' if permissions & 0o100 else b'100644'
                oid, order = object_id(b'blob',p.read_bytes()), os.fsencode(name)
            else:
                refuse('CODE_GIT_ENTRY_INVALID')
            entries.append((order,mode+b' '+os.fsencode(name)+b'\0'+oid))
        return object_id(b'tree',b''.join(row for _,row in sorted(entries)))
    return visit(root,True).hex()

def verify_old_tree(root):
    actual = git_tree(root, resolution_alias=True)
    if actual != OLD_TREE:
        refuse('CODE_GIT_TREE_MISMATCH: '+actual)
    return actual

def location(root, relative):
    if not isinstance(relative, str) or not relative or Path(relative).is_absolute() or any(p in ('', '.', '..') for p in relative.split('/')):
        refuse('KIT_LOCATION_INVALID')
    path = root / relative
    if path.resolve() != path or not path.resolve().is_relative_to(root):
        refuse('KIT_LOCATION_INVALID')
    return path

def tree_binding(root, relative):
    entries = inventory(location(root, relative), root)
    return {'path':relative, 'inventory':entries, 'digest':inventory_digest(entries),
            'entries':len(entries), 'regularBytes':sum(e['bytes'] for e in entries if e['type']=='file'),
            'symlinkBytes':sum(e['bytes'] for e in entries if e['type']=='symlink')}

def verify_tree(root, binding, label):
    expected = binding['inventory']
    if inventory_digest(expected) != binding['digest'] or len(expected) != binding['entries']:
        refuse(label+'_INVENTORY_RECORD_INVALID')
    actual = inventory(location(root, binding['path']), root)
    by_path = {e['path']:e for e in actual}
    for entry in expected:
        if entry['path'] not in by_path:
            refuse(label+'_ENTRY_MISSING: '+entry['path'])
        if by_path[entry['path']] != entry:
            refuse(label+'_ENTRY_MISMATCH: '+entry['path'])
    if actual != expected:
        refuse(label+'_ENTRY_SET_MISMATCH')
    if sum(e['bytes'] for e in actual if e['type']=='file') != binding['regularBytes'] or sum(e['bytes'] for e in actual if e['type']=='symlink') != binding['symlinkBytes']:
        refuse(label+'_TOTAL_MISMATCH')

def file_binding(root, relative):
    path = location(root, relative)
    return {'path':relative, 'sha256':digest(path.read_bytes())}

def verify_file(root, binding, label):
    try:
        path = location(root, binding['path'])
        if not path.is_file() or path.is_symlink() or digest(path.read_bytes()) != binding['sha256']:
            refuse(label+'_HASH_MISMATCH')
    except FileNotFoundError:
        refuse(label+'_MISSING')
    return path

def seal_kit(root):
    root = Path(root).resolve(strict=True)
    marker = json.loads(location(root, 'checkpoint/last-session.json').read_text())
    if marker.get('schemaVersion') != 1 or marker.get('state') != 'clean':
        refuse('MARKER_NOT_CLEAN')
    derived_tree = verify_old_tree(location(root,'code'))
    from rollback_python import python_binding
    python = python_binding(root)
    manifest = json.loads((root/'runtime-manifest.json').read_text())
    if manifest != RUNTIME:
        refuse('RUNTIME_BINDING_INVALID')
    node = location(root, RUNTIME['executable'])
    if digest(node.read_bytes()) != RUNTIME['sha256'] or not os.access(node, os.X_OK):
        refuse('RUNTIME_HASH_MISMATCH')
    links = subprocess.check_output(['/usr/bin/otool','-L',str(node)], text=True).splitlines()[1:]
    libraries = [line.strip().split(' (',1)[0] for line in links]
    if not libraries or any(not p.startswith(('/System/Library/','/usr/lib/')) for p in libraries):
        refuse('NON_SYSTEM_RUNTIME_LIBRARY')
    record = {'schema':2, 'kind':'matched-rollback-kit', 'platform':platform_tuple(),
              'code':{'commit':OLD_COMMIT, 'tree':derived_tree, **tree_binding(root,'code')},
              'runtime':{'manifestPath':'runtime-manifest.json', 'manifest':manifest,
                         'executableMode':stat.S_IMODE(node.stat().st_mode), 'bytes':node.stat().st_size,
                         'systemLibraries':libraries},
              'python':python,
              'dependencies':tree_binding(root,'node_modules'),
              'qualification':tree_binding(root,'qualification'),
              'locks':{'installed':file_binding(root,'node_modules/.package-lock.json'),
                       'code':file_binding(root,'code/package-lock.json')},
              'checkpoint':{'config':file_binding(root,'checkpoint/config.json'),
                            'marker':file_binding(root,'checkpoint/last-session.json'),
                            'backup':tree_binding(root,'checkpoint/backup'),
                            'verification':file_binding(root,'checkpoint/verifier.json'),
                            'layoutVersion':1, 'schemas':{'Coding':1,'PE':1,'Memory':1,'Runtime':'absent'}}}
    target = root/'rollback-set.json'
    with target.open('xb') as out:
        out.write(encoded(record))
    record_sha = digest(target.read_bytes())
    verify_kit(root, record_sha)
    return record_sha

def verify_kit(root, expected_sha):
    root = Path(root).resolve(strict=True)
    try:
        data = (root/'rollback-set.json').read_bytes()
        if digest(data) != expected_sha:
            refuse('RECORD_HASH_MISMATCH')
        record = json.loads(data)
        if record['schema'] != 2 or record['kind'] != 'matched-rollback-kit':
            refuse('RECORD_SCHEMA_INVALID')
        if record['platform'] != platform_tuple():
            refuse('PLATFORM_MISMATCH')
        if record['code']['commit'] != OLD_COMMIT or record['code']['tree'] != OLD_TREE:
            refuse('CODE_IDENTITY_MISMATCH')
        if record['runtime']['manifest'] != RUNTIME:
            refuse('RUNTIME_BINDING_INVALID')
        actual = json.loads(location(root, record['runtime']['manifestPath']).read_text())
        for key in RUNTIME:
            if actual.get(key) != RUNTIME[key]:
                refuse('RUNTIME_'+('PATH' if key=='executable' else key.upper())+'_MISMATCH')
        if actual != RUNTIME:
            refuse('RUNTIME_MANIFEST_MISMATCH')
        node = location(root, RUNTIME['executable'])
        if digest(node.read_bytes()) != RUNTIME['sha256']:
            refuse('RUNTIME_HASH_MISMATCH')
        if node.stat().st_size != record['runtime']['bytes'] or stat.S_IMODE(node.stat().st_mode) != record['runtime']['executableMode'] or not os.access(node, os.X_OK):
            refuse('RUNTIME_METADATA_MISMATCH')
        from rollback_python import verify_python
        python = verify_python(root,record['python'])
        for name, binding in record['locks'].items():
            verify_file(root,binding,'LOCK_'+name.upper())
        for name in ['code','dependencies','qualification']:
            verify_tree(root,record[name],name.upper())
        verify_old_tree(location(root,record['code']['path']))
        point = record['checkpoint']
        config = json.loads(verify_file(root,point['config'],'CONFIG').read_text())
        marker = json.loads(verify_file(root,point['marker'],'MARKER').read_text())
        if config.get('layoutVersion') != point['layoutVersion'] or not Path(config.get('dataRoot','')).is_absolute():
            refuse('CONFIG_SCHEMA_MISMATCH')
        if marker.get('schemaVersion') != 1 or marker.get('state') != 'clean':
            refuse('MARKER_NOT_CLEAN')
        verification = json.loads(verify_file(root,point['verification'],'VERIFIER').read_text())
        if verification.get('exit') != 0 or verification.get('operation') != 'actual-backup-verification' or verification.get('pythonInventoryDigest') != record['python']['digest']:
            refuse('BACKUP_NOT_VERIFIED')
        verify_tree(root,point['backup'],'BACKUP')
        return {'record':record, 'node':str(node), 'python':python, 'code':str(location(root,record['code']['path'])),
                'dependencies':str(location(root,record['dependencies']['path'])),
                'backup':str(location(root,point['backup']['path'])), 'recordSha256':expected_sha}
    except (OSError, ValueError, KeyError, TypeError) as error:
        refuse('KIT_UNAVAILABLE_OR_INVALID: '+type(error).__name__)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['seal','verify']);parser.add_argument('kit',type=Path)
    parser.add_argument('--record-sha256')
    args = parser.parse_args()
    try:
        if args.action == 'seal':
            print(json.dumps({'recordSha256':seal_kit(args.kit)}))
        else:
            if not args.record_sha256:
                parser.error('verify requires the independently retained record SHA256')
            value = verify_kit(args.kit,args.record_sha256)
            print(json.dumps({k:v for k,v in value.items() if k!='record'}))
    except RollbackKitError as error:
        print(str(error),file=sys.stderr)
        raise SystemExit(1)
