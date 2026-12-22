"""Offline exact CLT-framework copy/qualification for the b2 workload; no installer.
Host Python/otool are engineering tools. Old backup/restore uses ENTRY only.
"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import rollback_kit as kit

VERSION = '3.9.6 (default, Aug 25 2026, 21:26:21) \n[Clang 21.0.0 (clang-2100.3.34.2)]'
AREA = 'runtime/python'
FRAMEWORK = AREA+'/Python3.framework'
BASE = FRAMEWORK+'/Versions/3.9'
ENTRY = AREA+'/bin/python3'
KEYS = {BASE+'/bin/python3.9':'6e7ae61f68a3838094fc56590f84c52069a97d7816f6bb79e0e85995b340e464',
        BASE+'/Python3':'6d3f7badc96687779a34b0bb10b74800b69cd97f7cda4a39a41a35e5d7175d01',
        BASE+'/Resources/Python.app/Contents/MacOS/Python':'295b2fd03b2b05f12b6f4887d70dbf43e5358173f8eec0909c121c9bdec2756f'}
UNSET = ['PYTHONHOME','PYTHONPATH','PYTHONSTARTUP','PYTHONUSERBASE','PYTHONPLATLIBDIR',
         '__PYVENV_LAUNCHER__','DEVELOPER_DIR','DYLD_LIBRARY_PATH','DYLD_FRAMEWORK_PATH',
         'DYLD_FALLBACK_LIBRARY_PATH','DYLD_FALLBACK_FRAMEWORK_PATH','DYLD_INSERT_LIBRARIES',
         'DYLD_ROOT_PATH','LD_LIBRARY_PATH']
ENVIRONMENT = {'argvFlags':['-I','-B'],'unset':UNSET,'userSite':False,
               'pathOrder':[AREA+'/bin','runtime/node/bin','/usr/bin','/bin','/usr/sbin','/sbin']}
LAUNCHER = ('#!/bin/bash\nset -euo pipefail\n'
            'root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"\n'
            'unset '+ ' '.join(UNSET)+'\n'
            'exec "$root/Python3.framework/Versions/3.9/bin/python3.9" -I -B "$@"\n')
MAGIC = {bytes.fromhex(s) for s in ['feedface','cefaedfe','feedfacf','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca']}

def owned_keys(binding):
    from installer_owned_native_paths import RELEASE_NATIVE
    if (type(binding) is not dict or set(binding)!={'version','team','native','launcherSha256'}
            or binding['version']!='3.12.14' or type(binding['team']) is not str
            or not re.fullmatch('[A-Z0-9]{10}',binding['team'])
            or type(binding['native']) is not dict or set(binding['native'])!=set(RELEASE_NATIVE)):
        raise ValueError('Invalid owned release Python binding.')
    pins = {AREA+'/Python.framework/Versions/3.12/'+name:binding['native'][name] for name in RELEASE_NATIVE}
    pins[AREA+'/bin/zeroos-python'] = binding['launcherSha256']
    if any(type(pin) is not str or not re.fullmatch('[0-9a-f]{64}',pin) for pin in pins.values()):
        raise ValueError('Invalid owned release Python leaf pin.')
    return pins


def release_keys(profile):
    if profile is not None and int(profile['buildVersion'])>=69204:
        return owned_keys(profile.get('ownedPython'))
    return KEYS


def workload_environment(root, home, temporary):
    root=Path(root).resolve()
    return {'PATH':':'.join(str(root/p) if not p.startswith('/') else p for p in ENVIRONMENT['pathOrder']),
            'HOME':str(home),'TMPDIR':str(temporary),'PYTHONDONTWRITEBYTECODE':'1','PYTHONNOUSERSITE':'1'}

def resolve_dependency(name, image, executable, rpaths, area):
    area=Path(area).resolve();image=Path(image);executable=Path(executable)
    if name.startswith(('/System/Library/','/usr/lib/')):
        return {'kind':'system','path':name}
    def expand(value):
        if value.startswith('@loader_path/'):
            return image.parent/value[len('@loader_path/'):]
        if value.startswith('@executable_path/'):
            return executable.parent/value[len('@executable_path/'):]
        return Path(value)
    candidates=[expand(name)]
    if name.startswith('@rpath/'):
        candidates=[expand(p)/name[len('@rpath/'):] for p in rpaths]
    for p in candidates:
        resolved=p.resolve()
        if resolved.is_relative_to(area) and resolved.is_file():
            return {'kind':'kit','path':str(resolved.relative_to(area)),'sha256':kit.digest(resolved.read_bytes())}
    kit.refuse('PYTHON_NATIVE_OUTSIDE_RUNTIME: '+name)

def native_closure(root):
    root=Path(root).resolve();area=kit.location(root,AREA)
    app=kit.location(root,BASE+'/Resources/Python.app/Contents/MacOS/Python')
    binaries=[];parsed={}
    for p in sorted(area.rglob('*')):
        if not p.is_file() or p.is_symlink():continue
        with p.open('rb') as source:magic=source.read(4)
        if magic not in MAGIC:continue
        text=subprocess.check_output(['/usr/bin/otool','-arch','arm64','-l',str(p)],text=True,
                                     env={'PATH':'/usr/bin:/bin'})
        # LC_ID_DYLIB is a name, not a loaded dependency. Survey the qualified arm64 slice.
        blocks=re.split(r'Load command [0-9]+\n',text)[1:]
        commands=[];rpaths=[];install=None
        for block in blocks:
            command=re.search(r'^\s*cmd (LC_\w+)',block,re.M)
            if not command:continue
            kind=command.group(1)
            if kind=='LC_RPATH':
                rpaths.append(re.search(r'^\s*path (.*?) \(offset',block,re.M).group(1))
            elif kind=='LC_ID_DYLIB':
                install=re.search(r'^\s*name (.*?) \(offset',block,re.M).group(1)
            elif kind in ['LC_LOAD_DYLIB','LC_LOAD_WEAK_DYLIB','LC_REEXPORT_DYLIB','LC_LOAD_UPWARD_DYLIB','LC_LAZY_LOAD_DYLIB']:
                commands.append((kind,re.search(r'^\s*name (.*?) \(offset',block,re.M).group(1)))
        parsed[p]=(commands,rpaths,install)
    # Resolve run paths in the actual framework-launcher context, without DYLD overrides.
    inherited=[]
    for p,(_,paths,_) in parsed.items():
        if str(p.relative_to(root)) in KEYS:inherited.extend(paths)
    for p,(commands,rpaths,install) in parsed.items():
        executable=p if str(p.relative_to(root)) in [BASE+'/bin/python3.9',BASE+'/Resources/Python.app/Contents/MacOS/Python'] else app
        resolved_paths=[]
        for value in rpaths:
            # Absolute developer/homebrew rpaths are not accepted even if unused.
            if value.startswith('/') and not value.startswith(('/System/Library/','/usr/lib/')) and not Path(value).resolve().is_relative_to(area):
                kit.refuse('PYTHON_RPATH_OUTSIDE_RUNTIME: '+value)
            resolved_paths.append(value)
        dependencies=[{'command':kind,'name':name,**resolve_dependency(name,p,executable,rpaths+inherited,area)} for kind,name in commands]
        binaries.append({'path':str(p.relative_to(area)),'sha256':kit.digest(p.read_bytes()),
                         'architecture':'arm64','installName':install,'rpaths':resolved_paths,'dependencies':dependencies})
    if not binaries:kit.refuse('PYTHON_NATIVE_CLOSURE_EMPTY')
    return {'architecture':'arm64','machOFiles':len(binaries),'records':binaries,'digest':kit.inventory_digest(binaries)}

def identity(root, extra=None):
    root=Path(root).resolve();env=workload_environment(root,root/'qualification-home',root/'qualification-tmp')
    if extra:env.update(extra)
    code="import sys,json,ctypes;lib=ctypes.CDLL(None);lib._dyld_image_count.restype=ctypes.c_uint32;lib._dyld_get_image_name.argtypes=[ctypes.c_uint32];lib._dyld_get_image_name.restype=ctypes.c_char_p;print(json.dumps(dict(executable=sys.executable,version=sys.version,prefix=sys.prefix,base_prefix=sys.base_prefix,path=sys.path,isolated=sys.flags.isolated,noUserSite=sys.flags.no_user_site,images=[lib._dyld_get_image_name(i).decode() for i in range(lib._dyld_image_count())],moduleFiles={n:m.__file__ for n,m in sys.modules.items() if getattr(m,'__file__',None)})))"
    data=json.loads(subprocess.check_output([str(root/ENTRY),'-c',code],env=env,text=True))
    area=kit.location(root,AREA)
    if data['version']!=VERSION:kit.refuse('PYTHON_VERSION_MISMATCH')
    for value in [data['executable'],data['prefix'],data['base_prefix']]+data['path']:
        if not Path(value).resolve().is_relative_to(area):kit.refuse('PYTHON_IDENTITY_OUTSIDE_RUNTIME')
    for value in data['images']:
        if not value.startswith(('/System/Library/','/usr/lib/')) and not Path(value).resolve().is_relative_to(area):
            kit.refuse('PYTHON_LOADED_IMAGE_OUTSIDE_RUNTIME')
    return data

def stage_python(root, source):
    root=Path(root).resolve(strict=True);source=Path(source).resolve(strict=True);target=root/FRAMEWORK
    if (root/AREA).exists():kit.refuse('PYTHON_STAGE_TARGET_EXISTS')
    before=kit.inventory(source)
    for rel,expected in KEYS.items():
        if kit.digest((source/Path(rel).relative_to(FRAMEWORK)).read_bytes())!=expected:
            kit.refuse('PYTHON_SOURCE_IDENTITY_MISMATCH')
    target.parent.mkdir(parents=True)
    shutil.copytree(source,target,symlinks=True)
    copied=kit.inventory(target)
    if copied!=before or kit.inventory(source)!=before:kit.refuse('PYTHON_SOURCE_COPY_MISMATCH')
    hook=target/'Versions/3.9/lib/python3.9/site-packages/sitecustomize.py'
    if hook.exists():kit.refuse('PYTHON_STAGE_HOOK_EXISTS')
    shutil.copyfile(Path(__file__).with_name('rollback-python-site.py'),hook)
    entry=root/ENTRY;entry.parent.mkdir();entry.write_text(LAUNCHER);entry.chmod(0o755)
    runtime=identity(root);closure=native_closure(root)
    return {'source':str(source),'sourceEntries':len(before),'copiedSourceEntries':len(copied),
            'sourceInventoryDigest':kit.inventory_digest(before),'sourceRegularBytes':sum(e['bytes'] for e in before if e['type']=='file'),
            'sourceModesAndLinksPreserved':True,'runtime':runtime,'nativeClosureDigest':closure['digest']}

def python_binding(root):
    root=Path(root).resolve(strict=True)
    for path,expected in KEYS.items():
        if kit.digest(kit.location(root,path).read_bytes())!=expected:kit.refuse('PYTHON_IDENTITY_MISMATCH')
    entry=kit.location(root,ENTRY)
    if stat.S_IMODE(entry.stat().st_mode)!=0o755 or not os.access(entry,os.X_OK):kit.refuse('PYTHON_ENTRY_UNAVAILABLE')
    if entry.read_text()!=LAUNCHER:kit.refuse('PYTHON_ENTRY_IDENTITY_MISMATCH')
    kit.inventory(kit.location(root,AREA))  # Python links may not escape even to another kit area.
    native=native_closure(root)
    return {**kit.tree_binding(root,AREA),'entry':kit.file_binding(root,ENTRY),'version':VERSION,
            'keys':{path:kit.file_binding(root,path) for path in KEYS},'environment':ENVIRONMENT,
            'nativeClosure':native}

def verify_python(root, binding):
    if binding['version']!=VERSION:kit.refuse('PYTHON_VERSION_MISMATCH')
    if binding['environment']!=ENVIRONMENT or binding['entry']['path']!=ENTRY:kit.refuse('PYTHON_ENVIRONMENT_MISMATCH')
    kit.verify_file(root,binding['entry'],'PYTHON_ENTRY')
    if set(binding['keys'])!=set(KEYS):kit.refuse('PYTHON_IDENTITY_MISMATCH')
    for path,expected in KEYS.items():
        row=binding['keys'][path]
        if row['path']!=path or row['sha256']!=expected:kit.refuse('PYTHON_IDENTITY_MISMATCH')
        kit.verify_file(root,row,'PYTHON_BINARY')
    kit.inventory(kit.location(root,AREA))
    kit.verify_tree(root,binding,'PYTHON')
    native=binding['nativeClosure'];rows=native['records']
    if native['architecture']!='arm64' or native['machOFiles']!=len(rows) or kit.inventory_digest(rows)!=native['digest']:
        kit.refuse('PYTHON_NATIVE_CLOSURE_RECORD_INVALID')
    # Bound Mach-O bytes encode these exact load commands. No host otool runs on workload admission.
    actual={e['path']:e for e in binding['inventory']}
    for row in rows:
        if actual[row['path']]['sha256']!=row['sha256']:kit.refuse('PYTHON_NATIVE_CLOSURE_IDENTITY_MISMATCH')
        for dep in row['dependencies']:
            if dep['kind']=='kit':
                if actual[dep['path']]['sha256']!=dep['sha256']:kit.refuse('PYTHON_NATIVE_CLOSURE_IDENTITY_MISMATCH')
            elif dep['kind']!='system' or not dep['path'].startswith(('/System/Library/','/usr/lib/')):
                kit.refuse('PYTHON_NATIVE_OUTSIDE_RUNTIME')
    return str(kit.location(root,ENTRY))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--kit',type=Path,required=True);parser.add_argument('--source',type=Path,required=True);args=parser.parse_args()
    try:print(json.dumps(stage_python(args.kit,args.source),indent=2))
    except kit.RollbackKitError as error:parser.exit(1,str(error)+'\n')
