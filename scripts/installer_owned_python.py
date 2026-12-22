"""Prepare and verify the locally available, pinned CPython 3.12 MLX base.

Only disposable package assembly reads the fixed local inputs. Admission and
runtime copy consume the ordinary signed release inventory and never use Brew.
"""
from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

from installer_fixture_scope import component_test_root
from rollback_kit import inventory_digest

RELEASE_AREA = 'runtime/mlx-python'
CANDIDATE_AREA = '.owned-python'
FRAMEWORK = Path('Python.framework/Versions/3.12')
EXECUTABLE = FRAMEWORK/'bin/python3.12'
VERSION = '3.12.14'
ORIGINAL_BINARY_SHA = '30b2a6bf9706029b609327ca5db722cd458239df96efc87e1f8e37beed49db2e'
_SOURCE = Path('/opt/homebrew/Cellar/python@3.12')/VERSION/'Frameworks'/FRAMEWORK
_SOURCE_SHA = 'fae72d1095903eba6c895c0b51a225c4708b45346473f3df7422b1251377fa3e'
_LIBRARY_ROOT = Path('/opt/homebrew/Cellar')
_LIBS = (
    ('mpdecimal','4.0.1','libmpdec.4.dylib','libmpdec.4.0.1.dylib','2309f791712eeb456b50827279c1ef2b5e85bcbbd1f20445955ea70ea3732805'),
    ('openssl@3','3.6.4','libcrypto.3.dylib','libcrypto.3.dylib','bae675614cd791d37ec35416ea9f87edcc85407d020810504cf458119b63522c'),
    ('openssl@3','3.6.4','libssl.3.dylib','libssl.3.dylib','c6ee373222087cf31bc2f3817537d268b3c23e56b7fadd44bbf5c2317caed349'),
    ('sqlite','3.53.4','libsqlite3.dylib','libsqlite3.3.53.4.dylib','6b8bb64feced74cd0766990ad5e089566be6fec655a6c96d4cc1358325afb35a'),
    ('xz','5.8.3','liblzma.5.dylib','liblzma.5.dylib','606a5184911c876c7446f932685183d8b348f5c9a95f764b01607be0e40b64ea'),
)
_NOTICES = (
    ('mpdecimal','4.0.1','COPYRIGHT.txt'), ('openssl@3','3.6.4','LICENSE.txt'),
    ('sqlite','3.53.4','README.txt'), ('xz','5.8.3','COPYING'), ('xz','5.8.3','COPYING.0BSD'),
    ('xz','5.8.3','COPYING.LGPLv2.1'), ('xz','5.8.3','COPYING.GPLv2'), ('xz','5.8.3','COPYING.GPLv3'),
)
_SKIP = frozenset(('lib/python3.12/site-packages','lib/python3.12/config-3.12-darwin',
                   'lib/python3.12/test','lib/python3.12/idlelib/idle_test'))
_MAGIC = frozenset(('cffaedfe','feedfacf','cafebabe','bebafeca','cafebabf','bfbafeca'))
_SYSTEM = ('/System/Library/','/usr/lib/')
_MAX_PATHS = 12000
_MAX_BYTES = 256 * 1024**2
_VENV_LINKS = {
    'bin/python':'python3.12', 'bin/python3':'python3.12',
    'bin/python3.12':'../'+(Path(CANDIDATE_AREA)/EXECUTABLE).as_posix(),
}


class OwnedPythonError(ValueError):
    pass


def _refuse():
    return OwnedPythonError('The pinned local Python runtime could not be verified.')


def _mode(info):
    return stat.S_IMODE(info.st_mode)


def _identity(info):
    return (info.st_dev,info.st_ino,info.st_uid,info.st_mode,info.st_nlink,info.st_size,info.st_mtime_ns,info.st_ctime_ns)


def _dir(path):
    if path.resolve(strict=True) != path or not stat.S_ISDIR(path.lstat().st_mode):
        raise _refuse()


def _file(path, maximum=_MAX_BYTES):
    if path.resolve(strict=True) != path:
        raise _refuse()
    fd = os.open(path,os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as source:
        pinned = os.fstat(source.fileno())
        if not stat.S_ISREG(pinned.st_mode) or pinned.st_nlink != 1 or pinned.st_size > maximum:
            raise _refuse()
        data = source.read(pinned.st_size+1)
        if (len(data) != pinned.st_size or _identity(os.fstat(source.fileno())) != _identity(pinned)
                or _identity(path.lstat()) != _identity(pinned)):
            raise _refuse()
        return data,_mode(pinned)


def _selected_sources():
    paths = [_SOURCE/'Python', _SOURCE/'bin/python3.12']
    for directory in (_SOURCE/'Resources',_SOURCE/'lib/python3.12'):
        _dir(directory)
        for folder, names, leaves in os.walk(directory,followlinks=False):
            where = Path(folder)
            _dir(where)
            names[:] = sorted(name for name in names if name!='__pycache__'
                              and (where/name).relative_to(_SOURCE).as_posix() not in _SKIP)
            for name in sorted(leaves):
                item = where/name
                if item.relative_to(_SOURCE).as_posix() not in _SKIP:
                    paths.append(item)
    return sorted(paths)


def _input_snapshot(target=None):
    rows,total = [],0
    files = _selected_sources()
    if not files or len(files)>_MAX_PATHS:
        raise _refuse()
    for file in files:
        relative = file.relative_to(_SOURCE)
        data,mode = _file(file)
        total += len(data)
        if total > _MAX_BYTES or mode & 0o7022:
            raise _refuse()
        rows.append({'path':relative.as_posix(),'mode':mode,'bytes':len(data),'sha256':sha256(data).hexdigest()})
        if target is not None:
            _write(target/relative,data,mode)
    return rows


def _write(path, data, mode):
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('xb') as output:
        output.write(data)
    path.chmod(mode)


def _tool(path, *args, text=False):
    return subprocess.run([path,*map(str,args)], check=True, text=text, capture_output=True,
                          timeout=30, env={'PATH':'/usr/bin:/bin'}, stdin=subprocess.DEVNULL).stdout


def _native(file):
    entries=_tool('/usr/bin/otool','-arch','arm64','-L',file,text=True).splitlines()[1:]
    names=[line.strip().split(' (compatibility version',1)[0] for line in entries]
    load=_tool('/usr/bin/otool','-arch','arm64','-l',file,text=True)
    runpaths=re.findall(r'(?m)^\s*cmd LC_RPATH\n\s*cmdsize \d+\n\s*path (.+?) \(offset',load)
    return names,runpaths


def _relocate(directory, aliases):
    found = []
    for file in sorted(directory.rglob('*')):
        if not file.is_file():
            continue
        with file.open('rb') as stream:
            if stream.read(4).hex() not in _MAGIC:
                continue
        loads,rpaths = _native(file)
        is_library = file == directory/'Python' or file.parent == directory/'vendor'
        arguments = []
        for index, name in enumerate(loads):
            if is_library and index == 0:
                arguments.extend(('-id','@rpath/'+file.name))
            elif not name.startswith(_SYSTEM):
                if name not in aliases:
                    raise _refuse()
                arguments.extend(('-change',name,'@loader_path/'+os.path.relpath(aliases[name],file.parent)))
        for rpath in rpaths:
            arguments.extend(('-delete_rpath',rpath))
        if arguments:
            _tool('/usr/bin/install_name_tool',*arguments,file)
            _tool('/usr/bin/codesign','--force','--sign','-','--timestamp=none',file)
        found.append((file,is_library))
    for file,is_library in found:
        loads,rpaths = _native(file)
        if rpaths or is_library and loads[:1] != ['@rpath/'+file.name]:
            raise _refuse()
        for name in loads[1 if is_library else 0:]:
            if name.startswith(_SYSTEM):
                continue
            if not name.startswith('@loader_path/'):
                raise _refuse()
            referenced=(file.parent/name[len('@loader_path/'):]).resolve(strict=True)
            if not referenced.is_relative_to(directory) or not referenced.is_file():
                raise _refuse()
    if not any(file==directory/'bin/python3.12' for file,_ in found):
        raise _refuse()


def stage_owned_python(release, version, executable_sha):
    """Build a sealed candidate resource from the fixed local copy. No runtime caller uses this."""
    release=Path(release)
    if sys.platform!='darwin' or os.uname().machine!='arm64' or version!=VERSION or executable_sha!=ORIGINAL_BINARY_SHA:
        raise _refuse()
    if (len(release.parents)<5 or release.name!='release' or release.parent.name!='offline'
            or release.parent.parent.name!='Resources' or release.parents[2].name!='Contents'
            or release.parents[3].suffix!='.app'):
        raise _refuse()
    component_test_root(release.parents[4])
    _dir(release)
    source_rows=_input_snapshot()
    if inventory_digest(source_rows)!=_SOURCE_SHA or sha256(_file(_SOURCE/'bin/python3.12')[0]).hexdigest()!=executable_sha:
        raise _refuse()
    base=release/RELEASE_AREA
    directory=base/FRAMEWORK
    directory.mkdir(parents=True)
    if _input_snapshot(directory)!=source_rows:
        raise _refuse()
    aliases={str(_SOURCE/'Python'):directory/'Python',
             '/opt/homebrew/opt/python@3.12/Frameworks/Python.framework/Versions/3.12/Python':directory/'Python'}
    for formula,tool_version,name,source_name,digest in _LIBS:
        origin=_LIBRARY_ROOT/formula/tool_version/'lib'/source_name
        content,_=_file(origin)
        if sha256(content).hexdigest()!=digest:
            raise _refuse()
        destination=directory/'vendor'/name
        _write(destination,content,0o755)
        aliases[str(origin)]=destination
        aliases[str(origin.with_name(name))]=destination
        aliases['/opt/homebrew/opt/'+formula+'/lib/'+name]=destination
    for formula,tool_version,name in _NOTICES:
        _write(base/'notices'/formula/name,_file(_LIBRARY_ROOT/formula/tool_version/name,1024**2)[0],0o644)
    _relocate(directory,aliases)
    return base


@dataclass(frozen=True)
class OwnedPython:
    root: Path
    digest: str


def _owned_rows(root):
    _dir(root)
    device=root.lstat().st_dev
    rows,total = [],0
    for folder,names,files in os.walk(root,followlinks=False):
        directory=Path(folder)
        _dir(directory)
        for path in (directory,*[directory/name for name in sorted(files)]):
            info=path.lstat()
            if (len(rows)>=_MAX_PATHS or info.st_uid!=os.getuid() or info.st_dev!=device
                    or _mode(info) & 0o7022):
                raise _refuse()
            relative=path.relative_to(root).as_posix()
            row={'path':relative,'mode':_mode(info)}
            if path==directory:
                row.update(type='directory',bytes=0)
            else:
                data,mode=_file(path,_MAX_BYTES-total)
                total += len(data)
                if mode!=row['mode']:
                    raise _refuse()
                row.update(type='file',bytes=len(data),sha256=sha256(data).hexdigest())
            rows.append(row)
        for name in names:
            _dir(directory/name)
        names.sort()
    return sorted(rows,key=lambda row:row['path'])


def owned_from_inventory(release, rows, version, original_sha):
    """Only the verified, independently pinned release inventory can supply this closure."""
    if RELEASE_AREA not in rows:
        return None
    if version!=VERSION or original_sha!=ORIGINAL_BINARY_SHA:
        raise _refuse()
    folder=release/RELEASE_AREA
    expected=[]
    for name,row in rows.items():
        if name == RELEASE_AREA or name.startswith(RELEASE_AREA+'/'):
            relative=name[len(RELEASE_AREA)+1:] or '.'
            expected.append({**row,'path':relative})
    expected.sort(key=lambda row:row['path'])
    if _owned_rows(folder)!=expected:
        raise _refuse()
    binding=OwnedPython(folder,inventory_digest(expected))
    verify_owned_python(binding)
    return binding


def verify_owned_python(binding):
    if not isinstance(binding,OwnedPython) or inventory_digest(_owned_rows(binding.root))!=binding.digest:
        raise _refuse()
    binary=binding.root/EXECUTABLE
    info=binary.lstat()
    if not stat.S_ISREG(info.st_mode) or not _mode(info) & 0o100:
        raise _refuse()
    return binary


def copy_owned_python(binding, candidate):
    """Put the previously signed resource in this immutable version's own tree."""
    verify_owned_python(binding)
    _dir(candidate)
    local=OwnedPython(candidate/CANDIDATE_AREA,binding.digest)
    shutil.copytree(binding.root,local.root,symlinks=True)
    return verify_owned_python(local)


def _raw_venv_links(candidate, expected):
    _dir(candidate/'bin')
    for name,target in expected.items():
        path=candidate/name
        info=path.lstat()
        if not stat.S_ISLNK(info.st_mode) or info.st_uid!=os.getuid() or os.readlink(path)!=target:
            raise _refuse()
    entry=candidate/CANDIDATE_AREA/EXECUTABLE
    info=entry.lstat()
    if (entry.resolve(strict=True)!=entry or not stat.S_ISREG(info.st_mode)
            or info.st_uid!=os.getuid() or info.st_nlink!=1 or not _mode(info)&0o100):
        raise _refuse()
    if any((candidate/name).resolve(strict=True)!=entry for name in expected):
        raise _refuse()


def make_venv_links_relative(candidate, base):
    """Normalize only CPython's known absolute alias, before capturing the runtime footprint."""
    if base!=candidate/CANDIDATE_AREA/EXECUTABLE:
        raise _refuse()
    expected={**_VENV_LINKS,'bin/python3.12':str(base)}
    _raw_venv_links(candidate,expected)
    link=candidate/'bin/python3.12'
    sibling=candidate/'bin/.owned-python-link'
    sibling.symlink_to(_VENV_LINKS['bin/python3.12'])
    try:
        if os.readlink(link)!=str(base):
            raise _refuse()
        os.replace(sibling,link)
    finally:
        if sibling.is_symlink() and os.readlink(sibling)==_VENV_LINKS['bin/python3.12']:
            sibling.unlink()
    return validated_venv_links(candidate)


def validated_venv_links(candidate):
    """Legacy regular-file fixture venvs have zero approved interpreter symlinks."""
    if not os.path.lexists(candidate/CANDIDATE_AREA):
        return {}
    _dir(candidate/CANDIDATE_AREA)
    _raw_venv_links(candidate,_VENV_LINKS)
    return dict(_VENV_LINKS)
