"""Compose a fresh immutable packaged-desktop release from qualified inputs; never run services."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from frontend_resources import verify_frontend,resolve_frontend
from installer_runtime_members import P3_NOTICE_PATH, build_only_member, release_tool_member
from installer_dependency_evidence import MAX_INVENTORY_BYTES, admit_dependency_evidence, dependency_path
from owned_runtime import resolve_owned_node
from rollback_kit import inventory,inventory_digest
from rollback_python import KEYS as PYTHON_PINS, release_keys

RUN20_INVENTORY_SHA='f8906a4bb33872deded27d71ae39b109e85df38eb6cd2f01b2b72559a03b0d5d'
RUN24_DIGEST='1378dd55b68a156238d3c46b70b375a8c42c4cd761c26cedb1074593db2e17e6'
HELPER_SHA='b4cfff474e52b4bfe89eef50aa919e8b4d2e7d516f6e9e94442aeceacb9c0fe9'
PACKAGING_PATHS={'scripts/desktop_release.py','native/zeroos/build-paired.py',
                 'native/zer0/build-release.py','native/zeroos/README.md'}
# Reports out of build (from 69183): tracked in git for history, tests and review, never copied into a release
# and never in its product inventory (nor, from release-exclude3, in a package-source.sh source zip). One rule for the
# copy loop and every product-inventory function. The P3 Go licence notices ship from
# docs/third-party/p3-go/dependency-notices/ instead. Case-insensitive: macOS volumes are.
# server/codingHarness/ (B1 benchmark harness: fixtures, hidden tests, reference solutions; test tooling, never imported
# by the product): deliberate R20 rule change, OK'd by Coordinator 2026-11-17 11:05 at Release Manager's request.
NOT_SHIPPED_PREFIXES=('docs/reports/','server/codingHarness/')
# Root working notes (CR LOW on 7e50e32: they hold a private home path): exact repo-root paths, not prefixes, so a
# same-named file elsewhere (or a longer name) still ships. Same R20 OK (Coordinator 2026-11-17).
NOT_SHIPPED_PATHS=('ZEROOS-DECISIONS.md','ZEROOS-STATE.md')
# Restored working docs (release-exclude3, Coordinator 2026-11-17 14:04; same R20 OK): repo-relative patterns
# anchored at the repo root, never a file list. '*' and '?' stay inside one path segment and a pattern that matches a
# folder covers everything under it (both as in rsync). Tests are their only readers; no runtime code reads them.
NOT_SHIPPED_PATTERNS=('docs/*-contract.md','docs/architecture-decision-register*','docs/PRIVATE-CONNECTION-SETUP*',
                      'docs/U28-FRESH-SETUP*','docs/system-admin-clarity*','docs/fixtures/apple-health/*')
def _segment_glob(pattern):
    out=''
    for c in pattern.lower():out+='[^/]*' if c=='*' else '[^/]' if c=='?' else re.escape(c)
    return re.compile(out+r'\Z')
_NOT_SHIPPED_GLOBS=tuple(_segment_glob(p) for p in NOT_SHIPPED_PATTERNS)
def not_shipped(path):
    lower=str(path).lower()
    return (any(lower==prefix[:-1].lower() or lower.startswith(prefix.lower()) for prefix in NOT_SHIPPED_PREFIXES)
            # a folder named like a root note is left out with everything under it, as rsync does (CR L1)
            or any(part==exact.lower() for part in _path_and_ancestors(lower) for exact in NOT_SHIPPED_PATHS)
            # as rsync: a pattern that matches a folder leaves out everything below it
            or any(glob.match(part) for part in _path_and_ancestors(lower) for glob in _NOT_SHIPPED_GLOBS))
def _path_and_ancestors(lower):
    parts=lower.split('/');return ['/'.join(parts[:i]) for i in range(len(parts),0,-1)]
def _rsync_any_case(text):
    return ''.join(f'[{c.upper()}{c}]' if c.isalpha() else c for c in text.lower())
def rsync_excludes():
    """The rsync --exclude list package-source.sh must carry for the same rule: anchored at the transfer root ('/')
    and case-insensitive through [Xx] classes, because rsync matches case-sensitively and not_shipped does not."""
    # prefixes without their trailing '/': rsync then drops a file or a folder of that exact name, like not_shipped
    return (['/'+_rsync_any_case(p.rstrip('/')) for p in NOT_SHIPPED_PREFIXES]+['/'+_rsync_any_case(p) for p in NOT_SHIPPED_PATHS]
            +['/'+_rsync_any_case(p) for p in NOT_SHIPPED_PATTERNS])
# Internal papers out of the installer (206; Owner L301, 8 Dec 2026: 206 may go public, so the internal papers come
# out of the installer). AI working rules, review hand-overs, working notes and patches, the incident records and the
# architecture gate papers stay in git and in a package-source.sh source package, but never reach a release copy, its
# product inventory or its native plan. Exact repo-root paths and anchored folders, case-insensitive like not_shipped.
# README, CHANGELOG, user guides, notices and docs/security/INVARIANTS.md still ship.
INTERNAL_PAPER_PATHS=('AGENTS.md','A6-STOP-CODES.md','CR-HANDOFF.md','SERVER-AUTOSAVE-REMOVAL.md',
                      'UIP-ConversationWorkspace.patch','UIP-ConversationWorkspace.d994e46.patch','docs/INCIDENTS.md',
                      'docs/PRODUCT-BLUEPRINT.md','docs/architecture-change-gate.md')
INTERNAL_PAPER_FOLDERS=('docs/incidents/','docs/architecture-gates/')
def internal_paper(path):
    lower=str(path).lower()
    return (any(part==exact.lower() for part in _path_and_ancestors(lower) for exact in INTERNAL_PAPER_PATHS)
            or any(lower==folder[:-1].lower() or lower.startswith(folder.lower()) for folder in INTERNAL_PAPER_FOLDERS))
# First-party repo utilities and native build notes are never runtime guides.
_SOURCE_ONLY_NOTES = frozenset({'.gitignore', 'native/zeroos/readme.md', 'native/zer0/readme.md',
                               'native/zer0/assets/readme.md', 'scripts/environment-contracts/readme.md',
                               'server/ruling16guard.allowlist.txt'})
_DEVELOPMENT_PARTS = frozenset({'.git', '.cache', '.ds_store', '.agents', '.eslintcache', '__pycache__',
                                '.env', '.env.local', '.env.production.local', '.env.development.local',
                                '.env.test.local', 'npm-debug.log', 'yarn-error.log', '.pytest_cache', '.mypy_cache'})


def development_residue(path):
    return any(part in _DEVELOPMENT_PARTS or part.endswith(('.tsbuildinfo','.pyc','.pyo'))
               for part in str(path).casefold().split('/'))


def excluded_from_runtime(path,*,source_helper_only=True):
    """The source archive keeps build tools for the next build. Installed runtimes omit them."""
    # The exact supplier notice must be selected for hashing. The copy and package readers validate its row.
    if str(path).casefold() in _SOURCE_ONLY_NOTES or development_residue(path):
        return True
    return not_shipped(path) or internal_paper(path) or (path != P3_NOTICE_PATH and build_only_member(path)) or (source_helper_only and path in ('native/zer0/helper/zer0-key-helper','native/zer0/helper/helper-pin.json'))

def excluded_from_product_inventory(path,*,source_helper_only=True):
    """Product inventory omits packaging inputs, including shared runtime verification code."""
    return path in PACKAGING_PATHS or excluded_from_runtime(path,source_helper_only=source_helper_only)
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def _json_text(value):return json.dumps(value,sort_keys=True,indent=2)+'\n'
def write_json(path,value):Path(path).write_text(_json_text(value))

def validate_profile(profile):
    keys={'schema','releaseID','productCommit','productTree','frontendDigest',
          'launcherSha256','controllerIntentsSha256','productInventorySha256','buildVersion'}
    if isinstance(profile,dict) and profile.get('schema') in (2,3):keys |= {'qualifiedInventorySha256','frontendHelperSha256','qualification' if profile['schema']==2 else 'identity'}
    if isinstance(profile,dict) and 'ownedPython' in profile:
        from rollback_python import owned_keys
        owned_keys(profile['ownedPython'])
        if not isinstance(profile.get('buildVersion'),str) or not re.fullmatch(r'[1-9][0-9]{0,8}',profile['buildVersion']) or int(profile['buildVersion'])<69204:
            raise ValueError('Owned Python requires a compatible release build.')
        keys.add('ownedPython')
    if isinstance(profile,dict) and 'personalPreview' in profile:
        from personal_preview import validate
        if profile.get('schema')!=3:raise ValueError('Personal preview requires required Identity')
        validate(profile['personalPreview'],profile.get('identity',{}));keys.add('personalPreview')
    if isinstance(profile,dict) and 'personalAccess' in profile:
        # RB3 phone phase 1: the installed production twin; never together with personalPreview.
        from personal_preview import validate_access
        if profile.get('schema')!=3 or 'personalPreview' in profile:raise ValueError('Personal access requires required production Identity')
        validate_access(profile['personalAccess'],profile.get('identity',{}));keys.add('personalAccess')
    if not isinstance(profile,dict) or set(profile)!=keys or type(profile['schema']) is not int or profile['schema'] not in (1,2,3):
        raise ValueError('Release profile invalid')
    for key in ('productCommit','productTree'):
        if not isinstance(profile[key],str) or not re.fullmatch(r'[0-9a-f]{40}',profile[key]):raise ValueError('Product source pin invalid')
    for key in ('frontendDigest','launcherSha256','controllerIntentsSha256','productInventorySha256'):
        if not isinstance(profile[key],str) or not re.fullmatch(r'[0-9a-f]{64}',profile[key]):raise ValueError('Release digest pin invalid')
    if not isinstance(profile['releaseID'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',profile['releaseID']):raise ValueError('Release ID invalid')
    if not isinstance(profile['buildVersion'],str) or not re.fullmatch(r'[1-9][0-9]{0,8}',profile['buildVersion']):raise ValueError('Bundle build version invalid')
    if profile['schema'] in (2,3):
        for key in ['qualifiedInventorySha256','frontendHelperSha256']:
            if not isinstance(profile[key],str) or not re.fullmatch('[0-9a-f]{64}',profile[key]):raise ValueError('Qualification closure pin invalid')
        if profile['schema']==2:
            from qualification import validate_policy
            validate_policy(profile['qualification'])
        else:
            from identity_selection import validate_policy
            validate_policy(profile['identity'])
    return dict(profile)

def native_identity_policy(policy):
    from identity_selection import validate_policy
    value=validate_policy(policy)
    # Property lists have no null. The closed native representation uses an
    # empty namespace only for production; the backend JSON retains null.
    return {**value,'namespace':value['namespace'] or ''}

def load_profile(path):
    path=Path(path).resolve(strict=True)
    if not path.is_file():raise ValueError('Release profile unavailable')
    with path.open('rb') as stream:
        raw=stream.read(32769)
    if len(raw)>32768:raise ValueError('Release profile unavailable')
    profile=validate_profile(json.loads(raw))
    if len(raw)>4096 and 'ownedPython' not in profile:raise ValueError('Release profile unavailable')
    return profile


def source_inventory_digest(hashes):
    return hashlib.sha256(json.dumps(hashes,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def verify_product_source(source,profile):
    """Packaging may change; every R2 product blob compiled/copied stays exact."""
    source=Path(source).resolve(strict=True);profile=validate_profile(profile)
    tree=subprocess.check_output(['git','rev-parse',profile['productCommit']+'^{tree}'],cwd=source,text=True).strip()
    if tree!=profile['productTree']:raise ValueError('Product tree pin mismatch')
    entries=subprocess.check_output(['git','ls-tree','-rz',profile['productCommit']],cwd=source).decode().split('\0')
    hashes={}
    for entry in entries:
        if not entry:continue
        metadata,path=entry.split('\t',1);mode,kind,blob=metadata.split()
        if excluded_from_product_inventory(path,source_helper_only=int(profile['buildVersion'])>=69204):continue
        file=source/path
        if kind!='blob' or mode not in ('100644','100755') or file.is_symlink() or not file.is_file():raise ValueError('Product source unavailable: '+path)
        data=file.read_bytes()
        if hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()!=blob:raise ValueError('Product source changed: '+path)
        hashes[path]=hashlib.sha256(data).hexdigest()
    if hashes['scripts/launcher.py']!=profile['launcherSha256'] or hashes['scripts/controller_intents.py']!=profile['controllerIntentsSha256']:
        raise ValueError('Critical launcher source pin mismatch')
    if source_inventory_digest(hashes)!=profile['productInventorySha256']:raise ValueError('Product source inventory pin mismatch')
    return hashes

def python_pins(profile):
    if profile is not None and int(profile['buildVersion'])>=69204:
        return release_keys(profile)
    return PYTHON_PINS


def python_manifest_fields(profile):
    if profile is not None and int(profile['buildVersion'])>=69204:
        signed=profile['ownedPython']
        return {'pythonVersion':signed['version'],'pythonSha256':signed['launcherSha256'],'ownedPython':signed}
    return {'pythonVersion':'3.9.6','pythonSha256':PYTHON_PINS['runtime/python/Python3.framework/Versions/3.9/bin/python3.9']}


def reject_build_debris(path):
    """Reject development data on new builds. Leave historical release readers unchanged."""
    lower = path.casefold() + '/'
    if lower.startswith(('node_modules/.vite/', 'node_modules/.vite-temp/')) or '/.vite/deps/' in lower:
        raise ValueError('A qualified dependency contains a Vite cache. Use a clean dependency input.')
    if development_residue(path):
        raise ValueError('A qualified dependency contains development data. Use a clean dependency input.')


def verify_qualified(root,profile=None,*,final_rows=None):
    if profile is not None and validate_profile(profile)['schema'] in (2,3):
        root=Path(root).resolve(strict=True);manifest=root.parent/'release-inventory.json'
        if sha(manifest)!=profile['qualifiedInventorySha256']:raise ValueError('Qualification closure trust anchor differs')
        proof=json.loads(manifest.read_text());actual=inventory(root)
        expected = proof['files']
        compared = actual
        if final_rows is not None:
            if actual != final_rows:
                raise ValueError('The complete stage-3 qualified input changed.')
            compared = [row for row in actual if row['path']=='.' or dependency_path(row['path'])]
        if compared != expected or inventory_digest(compared) != proof['digest']:
            raise ValueError('Qualification closure inventory changed')
        # The matched builder verifies these inputs before starting the viewer build.
        for row in actual:
            reject_build_debris(row['path'])
        resolve_owned_node(root)
        for path,pin in python_pins(profile).items():
            if sha(root/path)!=pin:raise ValueError('Qualified Python pin changed')
        frontend=resolve_frontend(root)
        if sha(frontend['helper'])!=profile['frontendHelperSha256'] or frontend['digest']!=profile['frontendDigest']:raise ValueError('Current helper/frontend pin changed')
        return root
    root=Path(root).resolve(strict=True);manifest=root.parent/'release-inventory.json'
    if sha(manifest)!=RUN20_INVENTORY_SHA:raise ValueError('Qualified Run20 input inventory pin differs')
    previous=json.loads(manifest.read_text())['files'];actual={row['path']:row for row in inventory(root) if row['path']!='.'}
    if set(actual)!={row['path'] for row in previous}:raise ValueError('Qualified input inventory changed')
    for row in previous:
        value=actual[row['path']]
        if value['type']!=row['type'] or value['mode']!=int(row['mode'],8):raise ValueError('Qualified input type/mode changed')
        if row['type']=='file' and (value['sha256']!=row['sha256'] or value['bytes']!=row['size']):raise ValueError('Qualified input bytes changed')
        if row['type']=='symlink' and value['target']!=row['target']:raise ValueError('Qualified input link changed')
    resolve_owned_node(root)
    for path,pin in python_pins(profile).items():
        if sha(root/path)!=pin:raise ValueError('Qualified Python pin changed')
    frontend=resolve_frontend(root)
    if sha(frontend['helper'])!=HELPER_SHA:raise ValueError('Qualified helper changed')
    return root

COMPILED_RUNTIME_HELPERS = {
    'buildGate': ('server/native/coding-djob-gate.c', 'coding-build-gate-'),
    'volumeIdentity': ('server/native/zeroos-volume-identity.c', 'zeroos-volume-identity-'),
}


def compiled_helper_input(source, kind):
    relative, prefix = COMPILED_RUNTIME_HELPERS[kind]
    unit = Path(source)/relative
    fingerprint = sha(unit)
    return unit, '.zeroos-runtime/'+prefix+fingerprint, fingerprint


def compile_build_gate(source,runtime):
    """Package the existing launcher gate using its existing source, name and flags."""
    source,path,fingerprint=compiled_helper_input(source,'buildGate')
    target=Path(runtime)/Path(path).name
    if target.exists() or target.is_symlink():raise ValueError('Fresh build gate output required')
    subprocess.run(['/usr/bin/clang','-Wall','-Wextra','-Werror','-O2',str(source),'-o',str(target)],check=True)
    target.chmod(0o700)
    if sha(source)!=fingerprint:raise ValueError('Build gate source changed during compilation')
    return {'path':path,'sha256':sha(target),'sourceSha256':fingerprint}

def compile_volume_identity(source,runtime):
    """Package the read-only volume identity helper under its exact launcher name and flags."""
    source,path,fingerprint=compiled_helper_input(source,'volumeIdentity')
    target=Path(runtime)/Path(path).name
    if target.exists() or target.is_symlink():raise ValueError('Fresh volume identity output required')
    subprocess.run(['/usr/bin/clang','-Wall','-Wextra','-Werror','-O2',str(source),'-o',str(target)],check=True)
    target.chmod(0o700)
    if sha(source)!=fingerprint:raise ValueError('Volume identity source changed during compilation')
    return {'path':path,'sha256':sha(target),'sourceSha256':fingerprint}

P3_NAMES=('p3-peer-query','zeroos-p3','zeroos-p3-setup')
P3_METADATA='server/p3ArtifactPins.json'

def p3_package_selected(profile):
    return bool(profile and profile.get('schema')==3 and ('personalAccess' in profile or 'personalPreview' in profile))

def personal_inventory_pins(profile,rows):
    if not profile or 'personalAccess' not in profile or int(profile['buildVersion'])<69204:
        return None
    if not isinstance(rows,list):
        raise ValueError('Missing signed Personal inventory')
    names=(*P3_NAMES,'zeroos-p3-enroll','personal-caddy')
    paths={'.zeroos-runtime/'+name:name for name in names}
    pins={}
    for row in rows:
        name=paths.get(row['path'])
        if name is None:
            continue
        if (name in pins or row['type']!='file' or row['mode']!=0o700 or
                type(row['bytes']) is not int or not 0<row['bytes']<=256*1024*1024 or
                not re.fullmatch('[a-f0-9]{64}',row.get('sha256',''))):
            raise ValueError('Invalid signed Personal inventory row')
        pins[name]=row['sha256']
    if set(pins)!=set(names):
        raise ValueError('Missing signed Personal inventory row')
    return pins


def p3_artifact_pins(source,hashes,anchor):
    """The existing selected product inventory authorizes metadata, never itself."""
    if not isinstance(hashes,dict) or source_inventory_digest(hashes)!=anchor:raise ValueError('Product source inventory pin mismatch')
    source=Path(source);file=source/P3_METADATA
    if P3_METADATA not in hashes:
        if file.exists() or file.is_symlink():raise ValueError('Unbound P3 artifact metadata')
        return None
    raw=_p3_regular_bytes(file,1024,False)
    if hashlib.sha256(raw).hexdigest()!=hashes[P3_METADATA]:raise ValueError('P3 artifact metadata pin mismatch')
    pins=json.loads(raw)
    if not isinstance(pins,dict) or set(pins) not in (set(P3_NAMES),set(P3_NAMES)|{'zeroos-p3-enroll'}) or any(not isinstance(v,str) or not re.fullmatch('[a-f0-9]{64}',v) for v in pins.values()):raise ValueError('P3 artifact metadata invalid')
    return pins

def _p3_regular_bytes(file,limit,executable):
    import stat
    file=Path(file);before=file.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or before.st_uid!=os.getuid() or before.st_mode&0o022 or (executable and not before.st_mode&0o100) or not 0<before.st_size<=limit or file.resolve(strict=True)!=file:raise ValueError('P3 artifact custody invalid')
    fd=os.open(file,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        opened=os.fstat(fd)
        if (opened.st_dev,opened.st_ino)!=(before.st_dev,before.st_ino):raise ValueError('P3 artifact changed')
        with os.fdopen(fd,'rb',closefd=False) as stream:raw=stream.read(limit+1)
        after=os.fstat(fd);current=file.lstat()
        if (current.st_dev,current.st_ino)!=(before.st_dev,before.st_ino) or (after.st_size,after.st_mtime_ns,after.st_ctime_ns)!=(before.st_size,before.st_mtime_ns,before.st_ctime_ns) or len(raw)!=before.st_size:raise ValueError('P3 artifact changed')
        return raw
    finally:os.close(fd)

def verify_p3_artifacts(source,hashes,anchor,runtime,*,signed=None):
    pins=p3_artifact_pins(source,hashes,anchor)
    if signed is not None:
        if set(pins or {})!=set(P3_NAMES)|{'zeroos-p3-enroll'}:
            raise ValueError('Signed Personal requires all four published P3 suppliers')
        pins={name:signed[name] for name in pins}
    if pins is None:return None
    for name,pin in pins.items():
        if hashlib.sha256(_p3_regular_bytes(Path(runtime)/name,256*1024*1024,True)).hexdigest()!=pin:raise ValueError('P3 executable pin mismatch')
    return pins

def validate_p3_package_input(source,hashes,profile,binaries):
    if not p3_package_selected(profile):
        if binaries is not None:raise ValueError('Unselected P3 binaries')
        return
    pins=p3_artifact_pins(source,hashes,profile['productInventorySha256'])
    if pins is None:
        if binaries is not None:raise ValueError('Unselected P3 binaries')
    elif binaries is None:raise ValueError('Qualified P3 binaries required')
    else:verify_p3_artifacts(source,hashes,profile['productInventorySha256'],binaries)

def assemble_p3_artifacts(source,hashes,anchor,binaries,runtime,*,signed=None):
    """Exact copy only; never compile/download or execute an input artifact."""
    pins=p3_artifact_pins(source,hashes,anchor)
    if pins is None:
        if binaries is not None:raise ValueError('Unselected P3 binaries')
        return None
    if binaries is None:raise ValueError('Qualified P3 binaries required')
    pins=verify_p3_artifacts(source,hashes,anchor,binaries,signed=signed)
    runtime=Path(runtime)
    if any((runtime/n).exists() or (runtime/n).is_symlink() for n in (*P3_NAMES,'zeroos-p3-enroll')):raise ValueError('Fresh P3 artifact output required')
    for name,pin in pins.items():
        raw=_p3_regular_bytes(Path(binaries)/name,256*1024*1024,True)
        if hashlib.sha256(raw).hexdigest()!=pin:raise ValueError('P3 input changed during copy')
        target=runtime/name
        with target.open('xb') as out:out.write(raw)
        target.chmod(0o700)
    verify_p3_artifacts(source,hashes,anchor,runtime,signed=signed)
    return pins

def _qualified_dependency_inventories(qualified, evidence):
    """Keep the verified inputs intact. Refuse build-only content before creating a release."""
    directories = ('runtime', 'node_modules')
    expected = {}
    for name in directories:
        directory = qualified / name
        if directory.is_symlink() or not directory.is_dir():
            raise ValueError('The qualified dependency directory is unavailable.')
        rows = inventory(directory, qualified)
        for row in rows:
            path = directory / row['path']
            relative = path.relative_to(qualified).as_posix()
            reject_build_debris(relative)
            if release_tool_member(relative):
                raise ValueError('A qualified dependency contains a build-only member.')
            if row['type'] == 'symlink':
                target = path.resolve(strict=True).relative_to(qualified)
                if not target.parts or target.parts[0] not in directories or release_tool_member(target.as_posix()):
                    raise ValueError('A qualified dependency link has no permitted shipped target.')
        expected[name] = rows
    if evidence is not None:
        evidence.check_release_rows(
            {**row, 'path': (Path(name) / row['path']).as_posix()}
            for name, rows in expected.items() for row in rows
        )
    return expected

def install_compiled_helpers(source, runtime, prepared):
    """Reuse an admitted stage-2 result while retaining local source-only builds."""
    if prepared is None:
        return compile_build_gate(source, runtime), compile_volume_identity(source, runtime)
    directory, records = prepared
    specs = (('buildGate', 'coding-djob-gate.c', 'coding-build-gate-'),
             ('volumeIdentity', 'zeroos-volume-identity.c', 'zeroos-volume-identity-'))
    if set(records) != {key for key, _, _ in specs}:
        raise ValueError('The signed helper set differs from stage 2.')
    installed = []
    for key, src, prefix in specs:
        source_sha = sha(source/'server/native'/src)
        name = prefix+source_sha
        record = records[key]
        if (set(record) != {'path','sha256','sourceSha256'} or record['sourceSha256'] != source_sha
                or record['path'] != '.zeroos-runtime/'+name):
            raise ValueError('The signed helper record differs from its source.')
        old = directory/name
        new = runtime/name
        if old.resolve(strict=True) != old or not old.is_file() or sha(old) != record['sha256'] or os.path.lexists(new):
            raise ValueError('The signed helper content differs from stage 2.')
        shutil.copy2(old,new)
        if sha(new) != record['sha256'] or not os.access(new,os.X_OK):
            raise ValueError('The staged signed helper differs from stage 2.')
        installed.append(record)
    return tuple(installed)


def build_personal_assets(source, release, commit, dependency_rows):
    """Run the committed browser builder with only measured project inputs and packages."""
    import tempfile
    from validation_network import deny_build_arguments
    builder = 'scripts/build-personal.mjs'
    # Tailwind scans the project beyond the JavaScript entry's import graph.
    entries = subprocess.check_output(['/usr/bin/git', 'ls-tree', '-rz', commit], cwd=source)
    with tempfile.TemporaryDirectory(prefix='zeroos-personal-', dir='/private/tmp') as scratch:
        private = Path(scratch)
        project = private/'project'
        project.mkdir()
        for parent in project.parents:
            if os.path.lexists(parent/'node_modules'):
                raise ValueError('Ambient Personal dependencies outside the private project.')
        for entry in entries.decode().split('\0'):
            if not entry:
                continue
            metadata, name = entry.split('\t', 1)
            if name != builder and excluded_from_product_inventory(name):
                continue
            mode, kind, blob = metadata.split()
            original = source/name
            if kind != 'blob' or mode not in ('100644','100755') or not original.is_file() or original.resolve(strict=True) != original:
                raise ValueError('Invalid Personal build source: '+name)
            data = original.read_bytes()
            if hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest() != blob:
                raise ValueError('Changed Personal build source: '+name)
            staged = project/name
            staged.parent.mkdir(parents=True, exist_ok=True)
            staged.write_bytes(data)
        if not (project/builder).is_file():
            raise ValueError('Missing committed Personal build source.')
        deps = project/'node_modules'
        shutil.copytree(release/'node_modules', deps, symlinks=True)
        if inventory(deps) != dependency_rows:
            raise ValueError('Changed Personal build dependencies.')
        node = resolve_owned_node(release)
        output = project/'personal-dist'
        for name in ('home','tmp'):
            (private/name).mkdir()
        env = {'HOME':str(private/'home'), 'TMPDIR':str(private/'tmp'),
               'PATH':str(Path(node).parent)+':/usr/bin:/bin'}
        command = [node, '--no-global-search-paths', str(project/builder), str(output)]
        subprocess.run(deny_build_arguments(command), cwd=project, env=env, check=True)
        from personal_preview import ASSETS
        if (output.is_symlink() or {p.name for p in output.iterdir()} != {*ASSETS, 'metafile.json'}
                or any(p.is_symlink() or not p.is_file() for p in output.iterdir())):
            raise ValueError('Unexpected Personal browser output.')
        # Keep the dependency graph inside the private build. Only the files
        # pinned by both Personal profiles belong in the published runtime.
        destination = release/'personal-dist'
        destination.mkdir()
        for name in ASSETS:
            shutil.copy2(output/name, destination/name, follow_symlinks=False)
        shutil.copystat(output, destination)


def assemble_release(source,qualified,frontend,destination,release_id,*,profile=None,personal_caddy=None,p3_artifacts=None,prepared_helpers=None,final_rows=None,generated=None):
    source=Path(source).resolve(strict=True);frontend=Path(frontend).resolve(strict=True);destination=Path(destination).resolve()
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',release_id) or release_id=='zer0-run19-20261008':raise ValueError('Fresh release identity required')
    if destination.exists() or source==destination or source in destination.parents:raise ValueError('New external output required')
    product_hashes=None
    if profile is not None:
        profile=validate_profile(profile)
        if release_id!=profile['releaseID']:raise ValueError('Release profile ID mismatch')
        if generated is None:
            product_hashes=verify_product_source(source,profile)
        else:
            from installer_runtime_members import NODE_PACKAGING_SLOTS
            original_profile, slots = generated
            if set(slots)!=set(NODE_PACKAGING_SLOTS):
                raise ValueError('Unexpected generated packaging slot.')
            product_hashes=verify_product_source(source,original_profile)
            for name,data in slots.items():
                if hashlib.sha256((source/name).read_bytes()).hexdigest()!=product_hashes[name] or (qualified/name).read_bytes()!=data:
                    raise ValueError('A generated slot differs from its admitted input or output.')
                product_hashes[name]=hashlib.sha256(data).hexdigest()
            if source_inventory_digest(product_hashes)!=profile['productInventorySha256']:
                raise ValueError('Final projected product pins differ.')
    signed=personal_inventory_pins(profile,final_rows) if generated is not None else None
    if signed is None:
        validate_p3_package_input(source,product_hashes,profile,p3_artifacts)
    elif p3_artifacts!=Path(qualified)/'.zeroos-runtime' or personal_caddy!=p3_artifacts/'personal-caddy':
        raise ValueError('Signed Personal inputs must come from the stage-3 projection')
    qualified=verify_qualified(qualified,profile=profile) if final_rows is None else verify_qualified(qualified,profile=profile,final_rows=final_rows)
    if (source/'package-lock.json').read_bytes()!=(qualified/'package-lock.json').read_bytes() or (generated is None and (source/'runtime-manifest.json').read_bytes()!=(qualified/'runtime-manifest.json').read_bytes()):raise ValueError('Qualified dependency/runtime pins differ')
    for name in ['FrontendServer.swift','FrontendServiceMain.swift']:
        if (source/'native/zer0'/name).read_bytes()!=(qualified/'native/zer0'/name).read_bytes():raise ValueError('Qualified helper source changed')
    manifest=verify_frontend(frontend/'manifest.json',RUN24_DIGEST if profile is None else profile['frontendDigest'])
    paths=subprocess.check_output(['git','ls-files','-z'],cwd=source,text=True).split('\0')
    # Include this run's explicit new source units before its single final checkpoint.
    paths=set(p for p in paths if p)
    paths.update(str(p.relative_to(source)) for p in (source/'native/zeroos').rglob('*') if p.is_file() and p.suffix in ('.swift','.py','.md'))
    paths.update(['scripts/desktop_release.py','scripts/bundle_signing.py'])
    public_dependencies = profile is not None and int(profile['buildVersion']) >= 69204
    if public_dependencies and any(dependency_path(path) for path in paths):
        raise ValueError('A project source path occupies a qualified dependency namespace.')
    paths={p for p in paths if not excluded_from_runtime(p,source_helper_only=public_dependencies)}
    # External qualification profiles are supplied independently, not invented tracked paths.
    evidence = None
    if public_dependencies:
        if 'qualifiedInventorySha256' not in profile:
            raise ValueError('The public release requires qualified dependency evidence.')
        with (qualified.parent / 'release-inventory.json').open('rb') as handle:
            raw = handle.read(MAX_INVENTORY_BYTES + 1)
        evidence = admit_dependency_evidence(raw, profile['qualifiedInventorySha256'])
    dependencies = _qualified_dependency_inventories(qualified, evidence)
    destination.mkdir(parents=True)
    source_hashes={}
    for path in sorted(paths):
        old=qualified/path if generated is not None and path in generated[1] else source/path
        if not old.is_file() or old.is_symlink():raise ValueError('Tracked source must be regular')
        new=destination/path;new.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(old,new);source_hashes[path]=sha(old)
        if path == P3_NOTICE_PATH:
            metadata = new.stat()
            row = {'type':'file', 'mode':metadata.st_mode & 0o7777, 'bytes':metadata.st_size, 'sha256':sha(new)}
            if build_only_member(path, row=row):
                new.unlink()
                raise ValueError('The copied P3 supplier notice differs from the pinned documentation.')
    if any(excluded_from_runtime(p.relative_to(destination).as_posix(),source_helper_only=public_dependencies) for p in destination.rglob('*')):raise ValueError('Not-shipped source reached the release')
    for name in dependencies:
        shutil.copytree(qualified/name,destination/name,symlinks=True)
    shutil.copy2(qualified.parent/'release-inventory.json',destination/'qualified-input-inventory.json')
    if evidence is not None and sha(destination/'qualified-input-inventory.json') != evidence.inventory_sha256:
        raise ValueError('The copied qualified dependency evidence changed.')
    if profile is not None and profile['schema'] in (2,3):
        write_json(destination/('qualification-build.json' if profile['schema']==2 else 'identity-build.json'),profile['qualification' if profile['schema']==2 else 'identity'])
        write_json(destination/'scripts/release-profiles'/(profile['releaseID']+'.json'),profile)
    runtime=destination/'.zeroos-runtime';runtime.mkdir(mode=0o700)
    if p3_package_selected(profile):assemble_p3_artifacts(source,product_hashes,profile['productInventorySha256'],p3_artifacts,runtime,signed=signed)
    observer_source=destination/'server/native/coding-check-helper.c';observer_name='coding-recovery-observer-'+sha(observer_source)
    shutil.copy2(qualified/'.zeroos-runtime'/observer_name,runtime/observer_name)
    build_gate, volume_identity = install_compiled_helpers(destination, runtime, prepared_helpers)
    shutil.copytree(frontend,destination/'frontend',symlinks=True)
    helper=destination/'native/frontend/zeroos-frontend';helper.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(qualified/'native/frontend/zeroos-frontend',helper)
    write_json(destination/'frontend-service.json',{'schema':1,'digest':manifest['digest'],'helperSha256':sha(helper)})
    if personal_caddy is not None and (not profile or ('personalPreview' not in profile and 'personalAccess' not in profile)):raise ValueError('Unselected Personal binary')
    def build_assets():
        build_personal_assets(source, destination, profile['productCommit'], dependencies['node_modules'])

    if profile and 'personalPreview' in profile:
        from personal_preview import assemble
        assemble(destination,profile,personal_caddy,build_assets)
    if profile and 'personalAccess' in profile:
        from personal_preview import assemble_access
        assemble_access(destination,profile,personal_caddy,build_assets,expected_caddy=signed['personal-caddy'] if signed else None)
    backend={'schema':1,'releaseID':release_id,'launcherSha256':sha(destination/'scripts/launcher.py'),
             **python_manifest_fields(profile)}

    if profile is not None and profile['schema']==3:backend['identityPolicySha256']=sha(destination/'identity-build.json')
    if profile and 'personalPreview' in profile:backend['personalPreviewSha256']=sha(destination/'personal-preview.json')
    if profile and 'personalAccess' in profile:backend['personalAccessSha256']=sha(destination/'personal-access.json')
    write_json(destination/'backend-release.json',backend)
    if profile is not None:
        write_json(destination/'product-source-inventory.json',product_hashes)
        from self_fix_source import READER,write_bundle
        if READER in product_hashes:write_bundle(source,destination,profile,product_hashes)
    # Reuse existing inventory primitives for full runtime/dependency mode/link equality.
    for name, expected in dependencies.items():
        if inventory(destination/name, destination) != expected:
            raise ValueError('Copied qualified closure changed')
    if not all(sha(destination/p)==digest and sha(qualified/p if generated is not None and p in generated[1] else source/p)==digest for p,digest in source_hashes.items()):raise ValueError('Source changed during assembly')
    resolve_owned_node(destination);resolve_frontend(destination)
    binding={'releaseID':release_id,'backendManifestSha256':sha(destination/'backend-release.json'),'frontendDigest':manifest['digest'],'helperSha256':sha(helper),'observerSha256':sha(runtime/observer_name),'sourceHashes':source_hashes,'qualifiedInputInventorySha256':profile['qualifiedInventorySha256'] if profile and profile['schema'] in (2,3) else RUN20_INVENTORY_SHA}
    binding['buildGate']=build_gate
    binding['volumeIdentity']=volume_identity
    if profile is not None:
        if any(excluded_from_runtime(path,source_helper_only=public_dependencies) for path in product_hashes):raise ValueError('Not-shipped source in the product inventory')
        if any(sha(destination/path)!=digest for path,digest in product_hashes.items()):raise ValueError('Packaged product source changed')
        binding.update(productSourceCommit=profile['productCommit'],productSourceTree=profile['productTree'],productSourceHashes=product_hashes,releaseProfile=profile)
    return binding

def _release_inventory_value(rows):
    return {'schema':1,'files':rows,'digest':inventory_digest(rows)}


def release_inventory_bytes(rows):
    return _json_text(_release_inventory_value(rows)).encode()


def write_release_inventory(root,path):
    value=_release_inventory_value(inventory(root));write_json(path,value);return value

def _pristine_inventory(root, fresh_package_fd):
    if fresh_package_fd is not None:
        return inventory(root, check_opened_sizes=True)
    return inventory(root)


def verify_release(root,path,*,profile=None,context='pristine',_fresh_package_fd=None):
    if context not in ('pristine','post-use'):raise ValueError('Unknown release verification context')
    artifacts=None
    if _fresh_package_fd is not None and (context!='pristine' or not profile or
            Path(root)!=Path(path).parent/'releases'/profile['releaseID'] or
            Path(path).name!='release-inventory.json'):
        raise ValueError('The Fresh release is outside the held read-only package.')
    if context=='post-use':
        # Same owner used by Doctor. Never hash/read operational log payloads.
        from zeroos_doctor import real_path,proof_rows,preflight_runtime
        from native_installation import immutable_runtime
        root=real_path(root,'directory','RUNTIME_MISSING');path=real_path(path,'file','PROOF_MISSING')
        if path.stat().st_size>16*1024*1024:raise ValueError('Release inventory exceeds bound')
        before=path.read_bytes();rows=proof_rows(before);expected=json.loads(before)
        artifacts=preflight_runtime(root,rows);immutable_runtime(root,path)
        if path.read_bytes()!=before:raise ValueError('Release inventory changed during verification')
        actual=expected['files']
    else:
        root=Path(root).resolve(strict=True);expected=json.loads(Path(path).read_text())
        actual=_pristine_inventory(root, _fresh_package_fd)
        if actual!=expected['files'] or inventory_digest(actual)!=expected['digest']:raise ValueError('Release byte/mode/link inventory mismatch')
    return _verify_release_profile(root, expected, actual, profile, context, artifacts,
                                   _fresh_package_fd=_fresh_package_fd)


def _verify_release_profile(root, expected, actual, profile, context, artifacts, *, _fresh_package_fd=None):
    """Verify release bindings after the caller has verified the full inventory."""
    backend=json.loads((root/'backend-release.json').read_text())
    if sha(root/'scripts/launcher.py')!=backend['launcherSha256']:raise ValueError('Launcher pin mismatch')
    if profile is not None:
        profile=validate_profile(profile)
        if set(backend)!=({'schema','releaseID','launcherSha256'} | set(python_manifest_fields(profile)) | ({'identityPolicySha256'} if profile['schema']==3 else set()) | ({'personalPreviewSha256'} if 'personalPreview' in profile else set()) | ({'personalAccessSha256'} if 'personalAccess' in profile else set())) or backend['schema']!=1 or backend['releaseID']!=profile['releaseID'] or any(backend.get(key)!=value for key,value in python_manifest_fields(profile).items()):
            raise ValueError('Backend manifest mismatch')
        if sha(root/'scripts/launcher.py')!=profile['launcherSha256'] or sha(root/'scripts/controller_intents.py')!=profile['controllerIntentsSha256']:
            raise ValueError('Critical launcher source pin mismatch')
        hashes=json.loads((root/'product-source-inventory.json').read_text())
        if source_inventory_digest(hashes)!=profile['productInventorySha256']:raise ValueError('Product source inventory pin mismatch')
        if _fresh_package_fd is not None:
            # This action's pristine inventory already measured each regular file.
            # The issuer pins the package and stamps its namespace around this call.
            if (context!='pristine' or root.name!=profile['releaseID'] or root.parent.name!='releases' or
                    not os.path.samestat(os.fstat(_fresh_package_fd),root.parent.parent.lstat()) or
                    not os.fstatvfs(_fresh_package_fd).f_flag & os.ST_RDONLY):
                raise ValueError('The Fresh release is outside the held read-only package.')
            measured={row['path']:row['sha256'] for row in actual if row['type']=='file'}
            if any(p not in measured or measured[p]!=digest for p,digest in hashes.items()):
                raise ValueError('Packaged product source changed')
        elif any((root/p).is_symlink() or sha(root/p)!=digest for p,digest in hashes.items()):raise ValueError('Packaged product source changed')
        signed=personal_inventory_pins(profile,actual)
        if p3_package_selected(profile):verify_p3_artifacts(root,hashes,profile['productInventorySha256'],root/'.zeroos-runtime',signed=signed)
        from self_fix_source import BUNDLE,READER,verify_bundle
        if READER in hashes:verify_bundle(root,profile,hashes)
        elif os.path.lexists(root/BUNDLE):raise ValueError('Unselected self-fix source bundle')
    if profile and 'personalPreview' in profile:
        from personal_preview import select,CADDY_SHA
        selected=select(root,profile['identity'],backend)
        if selected is None or {k:selected[k] for k in ('schema','address','personalReplies') if k in selected}!=profile['personalPreview'] or any(selected[k]!=profile[k] for k in ('productCommit','productTree','productInventorySha256')) or sha(root/'.zeroos-runtime/personal-caddy')!=CADDY_SHA:raise ValueError('Personal package binding changed')
    if profile and 'personalAccess' in profile:
        from personal_preview import select_access,CADDY_SHA
        selected=select_access(root,profile['identity'],backend)
        if selected is None or {k:selected[k] for k in ('schema','address','personalReplies') if k in selected}!=profile['personalAccess'] or any(selected[k]!=profile[k] for k in ('productCommit','productTree','productInventorySha256')) or sha(root/'.zeroos-runtime/personal-caddy')!=(signed['personal-caddy'] if signed else CADDY_SHA):raise ValueError('Personal package binding changed')
    for relative,pin in python_pins(profile).items():
        if sha(root/relative)!=pin:raise ValueError('Python pin mismatch')
    resolve_owned_node(root);frontend=resolve_frontend(root)
    if frontend['digest']!=(RUN24_DIGEST if profile is None else profile['frontendDigest']) or sha(frontend['helper'])!=(profile['frontendHelperSha256'] if profile and profile['schema'] in (2,3) else HELPER_SHA):raise ValueError('Paired frontend/helper mismatch')
    if profile and profile['schema'] in (2,3):
        if load_profile(root/'scripts/release-profiles'/(profile['releaseID']+'.json'))!=profile:raise ValueError('Qualification reader profile differs')
        if profile['schema']==2:
            if json.loads((root/'qualification-build.json').read_text())!=profile['qualification']:raise ValueError('Qualification composition binding differs')
        else:
            from identity_selection import policy
            if policy(root)!=profile['identity']:raise ValueError('Required Identity composition binding differs')
        if sha(root/'qualified-input-inventory.json')!=profile['qualifiedInventorySha256']:raise ValueError('Qualification closure proof differs')
    result={'releaseID':backend['releaseID'],'frontendDigest':frontend['digest'],'inventoryDigest':expected['digest'],'entries':len(actual),'launcherSha256':backend['launcherSha256']}
    if (root/'shared/contracts/contentLayout.json').exists() or (root/'content-layout-capabilities.json').exists():
        from content_layout import reader_capability
        result['contentReader']=reader_capability(root)
    if context=='post-use':result.update(verificationContext=context,immutableEntries='PASS',operationalArtifacts=artifacts)
    return result
