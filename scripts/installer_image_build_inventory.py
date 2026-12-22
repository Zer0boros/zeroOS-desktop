"""Build-only reconciliation of an externally pinned public disk image inventory."""
from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import re
import shutil
import stat
from types import MappingProxyType
import unicodedata

from installer_checkpoint_walk import _Native, _DARWIN_SYMLINK, _copy_bytes
from installer_issuer_runtime import FRAMEWORK, ISSUER_APP, ISSUER_RUNTIME, STDLIB, VERSION, production_extension_module
from installer_runtime_members import build_only_member, release_tool_member
from installer_release_image import _measure, inspect_final_members
from installer_release_members import native_attribute_names_and_acl as _observable, verify_observed_members
from installer_runtime_contents import decode_canonical, _validate_rows
from installer_signing_inventory import _entries, payload_pin

_OUTER = 'Install zeroOS.app'
_PACKAGE = _OUTER+'/Contents/Resources/Installer/payload/'
_RELEASES = _PACKAGE+'releases/'
_ISSUER_NATIVE = _PACKAGE+ISSUER_APP+'/'+str(ISSUER_RUNTIME)+'/'
_RUNTIME = re.compile(re.escape(_RELEASES)+r'[A-Za-z0-9_-]{1,80}/ai-runtime(?:/|$)')


def _require(ok, reason='The approved disk image inventory differs.'):
    if not ok:
        raise ValueError(reason)


def _producer_modes(entries):
    """Project the existing flat native/desktop helper roles from the independently pinned rows."""
    from desktop_release import P3_METADATA, P3_NAMES
    from personal_preview import CADDY_SHA

    releases = [path for path in entries if path.startswith(_RELEASES)
                and re.fullmatch(r'[A-Za-z0-9_-]{1,80}', path[len(_RELEASES):])]
    modes = {}
    for release in releases:
        root = release+'/.zeroos-runtime'
        modes[root] = ('directory', 0o700)
        for prefix, source in [('coding-recovery-observer-', 'coding-check-helper.c'),
                               ('coding-build-gate-', 'coding-djob-gate.c'),
                               ('zeroos-volume-identity-', 'zeroos-volume-identity.c')]:
            row = entries.get(release+'/server/native/'+source, {})
            if row.get('type') == 'file':
                modes[root+'/'+prefix+row['sha256']] = ('file', 0o700)
        if entries.get(release+'/'+P3_METADATA, {}).get('type') == 'file':
            for name in (*P3_NAMES, 'zeroos-p3-enroll'):
                modes[root+'/'+name] = ('file', 0o700)
        signed_personal=(entries.get(release+'/personal-access.json',{}).get('type')=='file' and
                        entries.get(release+'/runtime/python/Python.framework/Versions/3.12/Python',{}).get('type')=='file')
        caddy=entries.get(root+'/personal-caddy',{})
        if caddy.get('sha256')==CADDY_SHA or (signed_personal and caddy.get('type')=='file' and caddy.get('mode')==0o700):
            modes[root+'/personal-caddy'] = ('file', 0o700)
    from installer_owned_native_paths import ISSUER_LOAD_ORDER
    native_dirs={str(parent) for leaf in ISSUER_LOAD_ORDER for parent in Path(leaf).parents if str(parent)!='.'}
    owned_root='runtime/python/Python.framework/Versions/3.12/'
    owned=bool(len(releases)==1 and releases[0]+'/'+owned_root+'Python' in entries)
    for path, row in entries.items():
        if not path.startswith(_ISSUER_NATIVE):
            continue
        name = path[len(_ISSUER_NATIVE):]
        if owned:
            if name in native_dirs:
                _require(row['type']=='directory' and row['mode']==0o755)
                modes[path]=('directory',0o755)
                continue
            _require(name in ISSUER_LOAD_ORDER and row['type']=='file' and row['mode']==0o555)
            source=entries.get(releases[0]+'/'+owned_root+name,{})
            _require(source.get('type')=='file' and source['sha256']==row['sha256'] and source['bytes']==row['bytes'])
            modes[path]=('file',0o555)
            continue
        _require(len(releases) == 1 and '/' not in name and row['type'] == 'file')
        if name == 'Python3':
            origin = VERSION/'Python3'
        else:
            _require(production_extension_module(name) is not None)
            origin = STDLIB/'lib-dynload'/name
        source = entries.get(releases[0]+'/'+str(FRAMEWORK/origin), {})
        _require(source.get('type') == 'file' and source['sha256'] == row['sha256']
                 and source['bytes'] == row['bytes'] and row['mode'] == 0o555)
        modes[path] = ('file', 0o555)
    return modes


def _qualified_members(entries, raw, expected_sha):
    """Match the release dependency subtrees to a second, independently approved input."""
    from installer_dependency_evidence import admit_dependency_evidence

    dependencies = {}
    dependency_roots = set()
    for path, row in entries.items():
        if not path.startswith(_RELEASES):
            continue
        release_id, _, relative = path[len(_RELEASES):].partition('/')
        top = relative.partition('/')[0]
        if top.casefold() in ('runtime', 'node_modules'):
            _require(top in ('runtime', 'node_modules'))
            dependency_roots.add(release_id)
            dependencies[relative] = dict(row, path=relative)
        elif relative == 'qualified-input-inventory.json':
            dependency_roots.add(release_id)
    if not dependency_roots and raw is None and expected_sha is None:
        return frozenset()
    _require(len(dependency_roots) == 1, 'Expected one qualified release dependency input.')
    release = _RELEASES + dependency_roots.pop() + '/'
    admitted = admit_dependency_evidence(raw, expected_sha)
    proof = entries.get(release + 'qualified-input-inventory.json', {})
    _require(proof.get('type') == 'file' and proof['sha256'] == admitted.inventory_sha256
             and proof['bytes'] == len(raw))
    admitted.check_release_rows(dependencies)
    return frozenset(release + path for path in dependencies)


def _ai_members(entries, release_id, installed_digest):
    members = set()
    for path in entries:
        if path.startswith(_RELEASES):
            rid, _, relative = path[len(_RELEASES):].partition('/')
            if relative.partition('/')[0].casefold() == 'ai-runtime':
                _require(rid == release_id and _RUNTIME.match(path),
                         'AI runtime rows must belong to the approved release.')
                members.add(path)
    if members or installed_digest is not None:
        _require(isinstance(release_id, str) and installed_digest is not None,
                 'Missing signed AI runtime evidence.')
        root = _RELEASES + release_id + '/ai-runtime'
        _require(root in members and payload_pin(entries.values(), root) == installed_digest,
                 'The AI runtime inventory differs from the signed tree.')
    return members


@dataclass(frozen=True, init=False)
class _Inventory:
    """Immutable projections used for both stage reads and the exact candidate readback."""
    _members: MappingProxyType
    _rows: MappingProxyType

    def __init__(self, raw, digest, qualified_inventory, qualified_inventory_sha256, release_id, ai_installed_digest):
        _require(type(raw) is bytes and 0 < len(raw) <= 64*1024*1024
                 and sha256(raw).hexdigest() == digest)
        rows = decode_canonical(raw, 64*1024*1024)
        _require(type(rows) is list and 1 < len(rows) <= 250001)
        by_name = _entries(rows)
        _require(by_name.get(_OUTER, {}).get('type') == 'directory')
        dependencies = _qualified_members(by_name, qualified_inventory, qualified_inventory_sha256)
        ai_members = _ai_members(by_name, release_id, ai_installed_digest)
        producer_modes = _producer_modes(by_name)
        members = {}
        runtime_sets = {}
        names = set()
        for path, row in by_name.items():
            _require(path in ('.', _OUTER) or path.startswith(_OUTER+'/'))
            # Runtime membership is relative to the selected release, as in its signed inventory.
            relative = path[len(_RELEASES):].partition('/')[2] if path.startswith(_RELEASES) else path
            # _producer_modes binds each issuer native library to its qualified runtime source.
            vendor = path in ai_members or path in dependencies or (path.startswith(_ISSUER_NATIVE) and path in producer_modes)
            prohibited = release_tool_member(relative) if vendor else build_only_member(relative, row=row)
            _require(not prohibited, 'Release build tools are not runtime members.')
            spelling = unicodedata.normalize('NFC', path.casefold())
            _require(spelling not in names and not any(p == '.ds_store' or p.startswith('._')
                                                      for p in spelling.split('/')))
            names.add(spelling)
            kind, mode = row['type'], row['mode']
            runtime = _RUNTIME.match(path)
            if runtime:
                root = runtime.group().rstrip('/')
                runtime_sets.setdefault(root,[]).append(dict(row, path=path[len(root):].lstrip('/') or '.'))
            else:
                ordinary = {'file': (0o644, 0o755), 'directory': (0o755,), 'symlink': (0o755, 0o777)}
                _require(mode in ordinary[kind] or producer_modes.get(path) == (kind, mode))
            if kind == 'symlink':
                self._check_alias(path, by_name)
            if path != '.':
                members[path] = ('link' if kind == 'symlink' else kind, mode, row.get('sha256'))
        for runtime_rows in runtime_sets.values():
            _validate_rows(runtime_rows)
        object.__setattr__(self, '_members', MappingProxyType(members))
        object.__setattr__(self, '_rows', MappingProxyType({name: MappingProxyType(row)
                                                           for name, row in by_name.items()}))

    @staticmethod
    def _check_alias(path, rows):
        # Resolve against the approved map; a walk may never leave the outer app,
        # even transiently or by traversing another approved alias.
        base = path.split('/')[:-1]
        pending = rows[path]['target'].split('/')
        hops = 0
        while pending:
            _require(rows.get('/'.join(base), {}).get('type') == 'directory')
            part, *pending = pending
            if part == '..':
                _require(len(base) > 1)
                base.pop()
                continue
            base.append(part)
            entry = rows.get('/'.join(base))
            _require(entry is not None)
            if entry['type'] == 'symlink':
                hops += 1
                _require(hops <= 40)
                base.pop()
                pending = entry['target'].split('/') + pending


def load_inventory(raw, approved_sha256, *, qualified_inventory=None, qualified_inventory_sha256=None,
                   release_id=None, ai_installed_digest=None):
    """The build controller supplies the approved digest independently of the input stage."""
    return _Inventory(raw, approved_sha256, qualified_inventory, qualified_inventory_sha256,
                      release_id, ai_installed_digest)


def _check_metadata(flags, acl, attrs):
    _require(flags == 0 and not acl, 'Disk image members must have no flags or ACLs.')
    _require(not attrs, 'Disk image members must have no extended attributes.')


def _observer(pins, native, copy_to=None):
    def observe(path, fd, info):
        row = pins._rows[path]
        kind, mode = row['type'], row['mode']
        _require(stat.S_IMODE(info.st_mode) == mode
                 and {'file': stat.S_ISREG, 'directory': stat.S_ISDIR, 'symlink': stat.S_ISLNK}[kind](info.st_mode)
                 and (kind == 'directory' or info.st_size == row['bytes']))
        acl, attrs = _observable(native, fd)
        _check_metadata(info.st_flags, acl, attrs)
        if copy_to is None:
            return
        dest = copy_to/path
        if kind == 'directory':
            if path != '.':
                dest.mkdir(mode=0o700)
            dest_fd = os.open(dest, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        elif kind == 'symlink':
            dest.symlink_to(row['target'])
            dest_fd = os.open(dest, os.O_RDONLY | os.O_NONBLOCK | _DARWIN_SYMLINK)
        else:
            dest_fd = os.open(dest, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
        try:
            if kind == 'file':
                _copy_bytes(fd, dest_fd, row['bytes'])
                os.fchmod(dest_fd, mode)
            elif kind == 'symlink' and stat.S_IMODE(os.fstat(dest_fd).st_mode) != mode:
                os.lchmod(dest, mode)
        finally:
            os.close(dest_fd)
    return observe


def _inspect_tree(root_fd, pins, copy_to):
    _require(type(pins) is _Inventory)
    return verify_observed_members(root_fd, dict(pins._members), _observer(pins, _Native(), copy_to))


def remove_stage(stage):
    """Remove only the builder's disposable copy, including approved read-only runtime folders."""
    if stage.is_dir() and not stage.is_symlink():
        for directory, _, _ in os.walk(stage, topdown=True, followlinks=False):
            os.chmod(directory, 0o700)
        shutil.rmtree(stage)


def prepare_stage(source_stage, private_stage, inventory):
    _require(type(inventory) is _Inventory)
    source_fd = os.open(source_stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        private_stage.mkdir(mode=0o700)
        try:
            _inspect_tree(source_fd, inventory, copy_to=private_stage)
            for path, row in sorted(inventory._rows.items(), reverse=True):
                if row['type'] == 'directory':
                    (private_stage/path).chmod(row['mode'])
            private_fd = os.open(private_stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                _inspect_tree(private_fd, inventory, copy_to=None)
            finally:
                os.close(private_fd)
        except BaseException:
            remove_stage(private_stage)
            raise
    finally:
        os.close(source_fd)


def verify_mounted_image(candidate, private_work, inventory, image_tool):
    """Always inspect the actual read-only mounted candidate with its pinned logical members."""
    _require(type(inventory) is _Inventory)
    with Path(candidate).open('rb') as image:
        digest = _measure(image)
    sizes = {path: row['bytes'] for path, row in inventory._rows.items()}
    return inspect_final_members(Path(candidate), digest, Path(private_work), dict(inventory._members),
                                 None, build_sizes=sizes, image_tool=image_tool)
