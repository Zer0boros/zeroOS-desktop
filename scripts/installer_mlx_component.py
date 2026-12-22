"""Side-by-side MLX update for the installer’s disposable native component lane."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import subprocess
import uuid

from installer_component_artifacts import fingerprint, hash_artifact, stable_file, valid_digest, version_tuple
from installer_component_retention import Retained, bind_archive, prune_archives
from installer_fixture_scope import component_test_root
from installer_owned_python import (
    CANDIDATE_AREA, OwnedPython, copy_owned_python, make_venv_links_relative,
    validated_venv_links, verify_owned_python,
)
from installer_transaction import _rename, _sync, _write, rename_excl


_ID = re.compile(r'[a-f0-9]{32}\Z')
_STATES = {'building', 'ready', 'committed', 'reverting', 'rolled-back'}
_FIELDS = {'schema', 'root', 'pin', 'version', 'operation', 'candidate', 'previous', 'previousID', 'previousProof', 'state', 'footprint'}
_SANDBOX = '''(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (subpath (param "CANDIDATE")) (subpath (param "SCRATCH")))
(deny file-read* (subpath (param "REAL_HOME")))
(deny file-read* (subpath "/opt/homebrew"))
(deny file-write* (subpath (param "PYTHON_BASE")))
'''
_PROBE = '''
import importlib.metadata as metadata, json, sys
from pathlib import Path
import mlx.core as mx
import mlx_lm
import transformers
actual = {name: metadata.version(name) for name in json.loads(sys.argv[2])}
assert actual == json.loads(sys.argv[2])
assert Path(sys.prefix) == Path(sys.argv[1]) and sys.prefix != sys.base_prefix
assert mx.metal.is_available()
value = mx.add(mx.array([2, 4]), mx.array([3, 5]), stream=mx.gpu)
mx.eval(value)
assert value.tolist() == [5, 9]
print('MLX_READY')
'''


def _private(path):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != 0o700 or path.resolve(strict=True) != path):
        raise ValueError('The MLX runtime needs a private test folder.')
    return [info.st_dev, info.st_ino]


def _root(root):
    return component_test_root(root)


def _pin_key(pin):
    if pin.component != 'mlx' or pin.python_version is None or not valid_digest(pin.python_sha256):
        raise ValueError('A signed MLX wheel closure is required.')
    if version_tuple(pin.python_version)[:2] != (3, 12):
        raise ValueError('The signed closure requires the supported Python 3.12 base.')
    version_tuple(pin.version)
    rows = sorted((a.name, a.sha256, a.size) for a in pin.artifacts)
    closure = [pin.version, pin.python_version, pin.python_sha256, rows, sorted(pin.wheel_versions)]
    if pin.owned_python is not None:
        closure.append(pin.owned_python.digest)
    return _digest(closure)


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _managed(root, *, create=False):
    parent, target = root/'runtimes', root/'runtimes/mlx'
    for folder in (parent, target):
        if not os.path.lexists(folder):
            if not create:
                return target
            folder.mkdir(mode=0o700)
            _sync(folder.parent)
        if _private(folder)[0] != _private(root)[0]:
            raise ValueError('The MLX runtime and selector must share a volume.')
    return target


def _active(directory):
    link = directory/'current'
    if not os.path.lexists(link):
        return (None, None)
    if not link.is_symlink() or link.lstat().st_uid != os.getuid():
        raise ValueError('An unknown object occupies the MLX selector.')
    version = os.readlink(link)
    version_tuple(version)
    return (version, _private(directory/version))


def _closure(stage, pin):
    if {entry.name for entry in stage.iterdir()} != {a.name for a in pin.artifacts}:
        raise ValueError('The staged MLX wheel set is incomplete.')
    for artifact in pin.artifacts:
        if hash_artifact(stage/artifact.name, expected_size=artifact.size) != artifact.sha256:
            raise ValueError('A staged MLX wheel changed.')


def _base(pin):
    return verify_owned_python(pin.owned_python)


def _record(directory, version):
    return _read_record(directory/('update-'+version+'.json'),version)


def _read_record(path, version=None, *, expected=None):
    with stable_file(path, 4096) as (file, count):
        info = os.fstat(file.fileno())
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
            raise ValueError('The MLX update receipt is unavailable.')
        raw = file.read(count)
        if expected is not None and expected != [[info.st_dev,info.st_ino],hashlib.sha256(raw).hexdigest()]:
            raise ValueError('The archived MLX receipt changed.')
        value = json.loads(raw)
    schema = value.get('schema') if isinstance(value,dict) else None
    if (type(schema) is not int or schema not in (1,2)
            or set(value) != (_FIELDS if schema == 1 else _FIELDS|{'rollbackOrder'})
            or (schema == 2 and (value['state'] != 'rolled-back' or type(value['rollbackOrder']) is not int
                                or not 0 < value['rollbackOrder'] < 2**63))
            or (version is not None and value['version'] != version)
            or value['state'] not in _STATES
            or not valid_digest(value['pin']) or not isinstance(value['operation'], str)
            or not _ID.fullmatch(value['operation']) or not _slot_id(value['root']) or not _slot_id(value['candidate'])
            or (value['footprint'] is not None and not valid_digest(value['footprint']))):
        raise ValueError('The MLX update receipt is invalid.')
    version_tuple(value['version'])
    if value['previous'] is not None:
        version_tuple(value['previous'])
    if ((value['previous'] is None) != (value['previousID'] is None)
            or (value['previous'] is None) != (value['previousProof'] is None)
            or (value['previousProof'] is not None and not valid_digest(value['previousProof']))
            or value['previous'] == value['version'] or (value['previousID'] is not None and not _slot_id(value['previousID']))
            or (value['state'] in ('ready','committed') and value['footprint'] is None)):
        raise ValueError('The MLX update receipt is invalid.')
    return value


def _slot_id(value):
    return isinstance(value,list) and len(value)==2 and all(type(number) is int and number>0 for number in value)


def _receipt(directory, record):
    _write(directory/('update-'+record['version']+'.json'),record)


def _next_rollback_order(directory, root_id):
    """Use the same lock as receipt publication, including retained history."""
    latest = 0
    for path in directory.iterdir():
        if path.name.startswith('update-') and path.suffix == '.json':
            receipt,version,operation = path,path.stem[len('update-'):],None
        elif path.name.startswith('.build-') and _ID.fullmatch(path.name[len('.build-'):]):
            receipt,version,operation = path/'rolled-back-receipt.json',None,path.name[len('.build-'):]
        else:
            continue
        try:
            previous = _read_record(receipt,version)
        except (OSError, ValueError, TypeError, RecursionError):
            continue
        if (previous['schema'] == 2 and previous['root'] == root_id
                and (operation is None or previous['operation'] == operation)):
            latest = max(latest,previous['rollbackOrder'])
    if latest == 2**63-1:
        raise ValueError('The MLX rollback order cannot be extended.')
    return latest+1


def _runtime_tree(path):
    """Hash a bounded, regular-file venv while the test operation holds its lock."""
    device = _private(path)[0]
    links = validated_venv_links(path)
    digest = hashlib.sha256()
    count, total = 0, 0
    for directory, folders, files in os.walk(path, followlinks=False):
        folders.sort()
        parent = Path(directory)
        for name in sorted(folders + files):
            item = parent/name
            info = item.lstat()
            count += 1
            if count > 60_000 or info.st_dev != device or info.st_uid != os.getuid():
                raise ValueError('The new MLX environment exceeds its verification budget.')
            mode = stat.S_IMODE(info.st_mode)
            row = [str(item.relative_to(path)), mode]
            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                total += info.st_size
                if total > 4 * 1024**3:
                    raise ValueError('The new MLX environment exceeds its verification budget.')
                fd = os.open(item, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                with os.fdopen(fd,'rb') as file:
                    if fingerprint(os.fstat(file.fileno())) != fingerprint(info):
                        raise ValueError('The new MLX environment changed.')
                    file_sha = hashlib.sha256()
                    remaining = info.st_size
                    while remaining:
                        block = file.read(min(1024**2, remaining))
                        if not block:
                            raise ValueError('The new MLX environment changed.')
                        file_sha.update(block)
                        remaining -= len(block)
                    if (fingerprint(os.fstat(file.fileno())) != fingerprint(info)
                            or fingerprint(item.lstat()) != fingerprint(info)):
                        raise ValueError('The new MLX environment changed.')
                row.extend(('file',info.st_size,file_sha.hexdigest()))
            elif stat.S_ISDIR(info.st_mode):
                row.append('directory')
            elif stat.S_ISLNK(info.st_mode) and row[0] in links and os.readlink(item) == links[row[0]]:
                row.extend(('link',links[row[0]]))
            else:
                raise ValueError('The new MLX environment contains an unsupported filesystem entry.')
            digest.update(json.dumps(row,separators=(',',':')).encode()+b'\n')
    return digest.hexdigest()


def _proved_selection(root, directory, selection):
    version, identity = selection
    if version is None:
        return None
    record = _record(directory,version)
    path = directory/version
    if (record['state']!='committed' or record['root']!=_private(root)
            or record['candidate']!=identity or record['footprint']!=_runtime_tree(path)):
        raise ValueError('The selected MLX runtime differs from its approved receipt.')
    return record['footprint']


def _build(candidate, scratch, stage, pin):
    base = copy_owned_python(pin.owned_python,candidate)
    home, temp = scratch/'home', scratch/'tmp'
    home.mkdir(mode=0o700)
    temp.mkdir(mode=0o700)
    requirements = scratch/'requirements.txt'
    pins = dict(pin.wheel_versions)
    artifacts = {a.name: a for a in pin.artifacts}
    rows = []
    for distribution, version in sorted(pins.items()):
        prefix = distribution.replace('-','_') + '-' + version + '-'
        [match] = [a for name, a in artifacts.items() if name.startswith(prefix)]
        rows.append(f'{distribution}=={version} --hash=sha256:{match.sha256}')
    requirements.write_text('\n'.join(rows)+'\n')
    env = dict(PATH='/usr/bin:/bin', HOME=str(home), TMPDIR=str(temp), PIP_CONFIG_FILE='/dev/null',
               PIP_NO_INDEX='1', PIP_DISABLE_PIP_VERSION_CHECK='1', HF_HUB_OFFLINE='1',
               TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', DO_NOT_TRACK='1')
    owner_home = pwd.getpwuid(os.getuid()).pw_dir
    runner = ['/usr/bin/sandbox-exec','-D','CANDIDATE='+str(candidate),'-D','SCRATCH='+str(scratch),
              '-D','PYTHON_BASE='+str(candidate/CANDIDATE_AREA),
              '-D','REAL_HOME='+owner_home,'-p',_SANDBOX]

    def run(program, args, timeout):
        with subprocess.Popen([*runner,str(program),*args], cwd=scratch, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True) as process:
            try:
                output, _ = process.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid,signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate()
                raise ValueError('The offline MLX environment or Metal probe timed out.') from None
            if process.returncode != 0:
                raise ValueError('The offline MLX environment or Metal probe did not pass.')
            return output

    run(base,['-I','-B','-S','-m','venv','--symlinks',str(candidate)],90)
    make_venv_links_relative(candidate,base)
    interpreter = candidate/'bin/python'
    run(interpreter,['-I','-B','-m','pip','install','--no-cache-dir','--no-index','--no-deps','--no-compile',
                     '--only-binary=:all:','--require-hashes','--find-links',str(stage),'-r',str(requirements)],180)
    run(interpreter,['-I','-B','-m','pip','check'],45)
    result = run(interpreter,['-I','-B','-c',_PROBE,str(candidate),json.dumps(pins)],45)
    if result.splitlines()[-1:] != [b'MLX_READY']:
        raise ValueError('The offline MLX Metal probe did not return an accepted receipt.')
    verify_owned_python(OwnedPython(candidate/CANDIDATE_AREA,pin.owned_python.digest))


def _select(directory, expected, desired):
    if _active(directory) != expected:
        raise ValueError('The MLX selection changed during this operation.')
    pointer = directory/'current'
    if desired is None:
        pointer.unlink()
    else:
        temp = directory/('.select-'+uuid.uuid4().hex)
        temp.symlink_to(desired)
        if expected[0] is None:
            rename_excl(temp,pointer)
        else:
            os.replace(temp,pointer)
    _sync(directory)


def _rollback(root, directory, record):
    if record['state'] == 'committed':
        raise ValueError('The MLX update has already committed.')
    if record['root'] != _private(root):
        raise ValueError('The MLX recovery cannot use a replaced root.')
    version, operation = record['version'], record['operation']
    previous = (record['previous'],record['previousID'])
    if _proved_selection(root,directory,previous) != record['previousProof']:
        raise ValueError('The previous MLX runtime was replaced.')
    scratch = directory/('.build-'+operation)
    _private(scratch)
    candidate = directory/version
    failed = scratch/'retained-candidate'
    locations = (candidate,scratch/'candidate',failed)
    matches = [path for path in locations if os.path.lexists(path)]
    if len(matches) != 1 or _private(matches[0]) != record['candidate']:
        raise ValueError('The MLX candidate is outside the recorded recovery slots.')
    if record['footprint'] is not None and _runtime_tree(matches[0]) != record['footprint']:
        raise ValueError('The staged MLX environment changed before recovery.')
    observed = _active(directory)
    selected = (version,record['candidate'])
    if observed != previous and (observed != selected or record['state']=='building' or matches[0]!=candidate):
        raise ValueError('An unknown MLX runtime occupies the current selection.')
    if record['state'] == 'rolled-back':
        if observed != previous or matches[0] != failed:
            raise ValueError('The completed MLX recovery changed.')
        return
    record['state'] = 'reverting'
    _receipt(directory,record)
    if observed == selected:
        _select(directory,selected,previous[0])
    if matches[0] != failed:
        _rename(matches[0],failed,record['candidate'])
    if _active(directory) != previous or _private(failed) != record['candidate']:
        raise ValueError('The previous MLX runtime could not be restored.')
    record.update(schema=2,state='rolled-back',rollbackOrder=_next_rollback_order(directory,record['root']))
    _receipt(directory,record)


def _retry_receipt(root, directory, version, key):
    saved = directory/('update-'+version+'.json')
    if not os.path.lexists(saved):
        return None
    record = _record(directory,version)
    if record['state'] != 'rolled-back' or record['pin'] != key:
        raise ValueError('Recover or retain the earlier MLX operation before retrying.')
    _rollback(root,directory,record)  # Recheck the completed frontier without writing.
    return _archive_plan(directory,record)


def _archive_plan(directory, record):
    saved = directory/('update-'+record['version']+'.json')
    with stable_file(saved,4096) as (file, count):
        raw = file.read(count)
        info = os.fstat(file.fileno())
        if json.loads(raw) != record:
            raise ValueError('The earlier MLX recovery receipt changed.')
        identity = [info.st_dev,info.st_ino]
    history = directory/('.build-'+record['operation'])/'rolled-back-receipt.json'
    if os.path.lexists(history):
        raise ValueError('The earlier MLX operation history is occupied.')
    return (history,identity,hashlib.sha256(raw).hexdigest())


def _store_archive(root, directory, record, plan):
    saved = directory/('update-'+record['version']+'.json')
    history,identity,sha = plan
    parent_id = _private(history.parent)
    stamp = [identity,sha]
    if _read_record(saved,expected=stamp) != record:
        raise ValueError('The earlier MLX recovery receipt changed.')
    if record['footprint'] is not None:
        bind_archive(root,'mlx',record['operation'],saved,stamp,
                     history.parent/'retained-candidate',parent_id,record['candidate'])
    _rename(saved,history,identity)


@dataclass(frozen=True)
class Prepared:
    binding: dict
    apply: object


def prepare(root, stage, pin):
    """Bind an approved closure and a disposable scope before native approval."""
    root = _root(root)
    stage = Path(stage)
    stage_id = _private(stage)
    if root not in stage.parents:
        raise ValueError('The staged wheels must belong to the approved test root.')
    root_id, key = _private(root), _pin_key(pin)
    directory, binary = _managed(root), _base(pin)
    previous = _active(directory)
    version = pin.version
    if previous[0] is not None and version_tuple(version) < version_tuple(previous[0]):
        raise ValueError('The signed closure would replace a newer MLX runtime.')
    previous_proof = _proved_selection(root,directory,previous)
    _closure(stage,pin)
    retry = _retry_receipt(root,directory,version,key) if previous[0] != version else None
    approval = {'component':'mlx','version':version,'operation':'update',
                'fingerprint':_digest([root_id,stage_id,key,previous,previous_proof,retry[1:] if retry else None])}

    def apply():
        if _private(root)!=root_id or _private(stage)!=stage_id or _base(pin)!=binary:
            raise ValueError('The MLX update scope changed after approval.')
        _closure(stage,pin)
        owner = _managed(root,create=True)
        if _active(owner) != previous or _proved_selection(root,owner,previous) != previous_proof:
            raise ValueError('The selected MLX runtime changed after approval.')
        candidate = owner/version
        if previous[0] == version:
            record = _record(owner,version)
            if (record['state']=='committed' and record['root']==root_id and record['pin']==key
                    and record['candidate']==previous[1] and record['footprint']==_runtime_tree(candidate)):
                return 'already-current'
            raise ValueError('The current MLX runtime no longer matches its approved version.')
        if os.path.lexists(candidate) or _retry_receipt(root,owner,version,key) != retry:
            raise ValueError('Recover or retain the earlier MLX operation before retrying.')
        if retry is not None:
            _store_archive(root,owner,_record(owner,version),retry)
        operation = uuid.uuid4().hex
        scratch = owner/('.build-'+operation)
        scratch.mkdir(mode=0o700)
        unbuilt = scratch/'candidate'
        unbuilt.mkdir(mode=0o700)
        _sync(scratch)
        record = dict(schema=1,root=root_id,pin=key,version=version,operation=operation,
                      candidate=_private(unbuilt),previous=previous[0],previousID=previous[1],previousProof=previous_proof,
                      state='building',footprint=None)
        _receipt(owner,record)
        try:
            _rename(unbuilt,candidate,record['candidate'])
            _build(candidate,scratch,stage,pin)
            _closure(stage,pin)
            record['footprint'] = _runtime_tree(candidate)
            record['state'] = 'ready'
            _receipt(owner,record)
            _select(owner,previous,version)
            if _active(owner) != (version,record['candidate']):
                raise ValueError('The approved MLX runtime was replaced at selection.')
            record['state'] = 'committed'
            _receipt(owner,record)
        except Exception:
            stored = _record(owner,version)
            if stored['state'] != 'committed':
                _rollback(root,owner,stored)
            raise
        return 'updated'

    return Prepared(approval,apply)


def prepare_recovery(root, pin):
    root = _root(root)
    directory, key = _managed(root), _pin_key(pin)
    record = _record(directory,pin.version)
    if record['state'] == 'committed':
        raise ValueError('The MLX update has already committed.')
    start = _active(directory)
    root_id = _private(root)
    if record['root'] != root_id or record['pin'] != key:
        raise ValueError('The MLX recovery differs from the approved signed operation.')
    approval = {'component':'mlx','version':pin.version,'operation':'recover',
                'fingerprint':_digest([record,start])}

    def apply():
        if _private(root)!=root_id or _record(_managed(root),pin.version)!=record or _active(directory)!=start:
            raise ValueError('The MLX recovery state changed after approval.')
        _rollback(root,directory,record)
        return 'recovered'

    return Prepared(approval,apply)


def selected_python(root):
    """Resolve only a verified disposable selection with the original relative fallback."""
    root = _root(root)
    directory = _managed(root)
    version, identity = _active(directory)
    if version is None:
        return root/'runtime/mlx/bin/python'
    _proved_selection(root,directory,(version,identity))
    selected = directory/version
    interpreter = selected/'bin/python'
    if (not interpreter.is_file() or not os.access(interpreter,os.X_OK)
            or interpreter.is_symlink() and 'bin/python' not in validated_venv_links(selected)):
        raise ValueError('The selected MLX interpreter is unavailable.')
    return interpreter


def prove_previous(root):
    root = _root(root)
    directory = _managed(root)
    selection = _active(directory)
    if selection[0] is None:
        return False
    for path in directory.glob('update-*.json'):
        version = path.name[len('update-'):-len('.json')]
        version_tuple(version)
        if _record(directory,version)['state'] not in ('committed','rolled-back'):
            return False
    return _proved_selection(root,directory,selection) is not None


def prune_retained(root):
    """Prune only sealed historical rolls while the component worker holds its lock."""
    root = _root(root)
    directory = _managed(root)
    if not directory.is_dir():
        return 0
    protected = set()
    active = _active(directory)
    if active[1] is not None:
        protected.add(tuple(active[1]))
    records = []
    for path in directory.glob('update-*.json'):
        version = path.name[len('update-'):-len('.json')]
        version_tuple(version)
        current = _record(directory,version)
        if current['state'] not in ('committed','rolled-back') or current['root'] != _private(root):
            return 0
        records.append(current)
        if current['previousID'] is not None:
            protected.add(tuple(current['previousID']))

    # A newer verified selection already refuses downgrades to these failed
    # versions. Future failed versions retain their normal retry journals.
    superseded = []
    for record in records:
        if (active[0] is not None and record['state'] == 'rolled-back' and record['footprint'] is not None
                and version_tuple(record['version']) < version_tuple(active[0])):
            superseded.append(record)
        else:
            protected.add(tuple(record['candidate']))
    if superseded:
        _proved_selection(root,directory,active)
    for record in superseded:
        identity = tuple(record['candidate'])
        parent = directory/('.build-'+record['operation'])
        try:
            retained = parent/'retained-candidate'
            if (identity not in protected and not os.path.lexists(directory/record['version'])
                    and not os.path.lexists(parent/'candidate') and _private(retained) == record['candidate']
                    and _runtime_tree(retained) == record['footprint']):
                _store_archive(root,directory,record,_archive_plan(directory,record))
                continue
        except (OSError, ValueError):
            # Keep ambiguous rollback state and its existing receipt.
            pass
        protected.add(identity)

    def resolve(operation, certificate):
        parent = directory/('.build-'+operation)
        receipt = parent/'rolled-back-receipt.json'
        if _private(parent) != certificate['parent']:
            return None
        earlier = _read_record(receipt,expected=certificate['receipt'])
        if (earlier['state'] != 'rolled-back' or earlier['operation'] != operation
                or earlier['root'] != certificate['root'] or earlier['candidate'] != certificate['payload']
                or earlier['footprint'] is None or tuple(earlier['candidate']) in protected):
            return None
        return Retained(receipt,parent/'retained-candidate',lambda path:_runtime_tree(path)==earlier['footprint'],
                        rollback_order=earlier.get('rollbackOrder'))

    return prune_archives(root,'mlx',resolve)
