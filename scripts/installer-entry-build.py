"""Build the hardened issuer from the exact release-owned Python runtime."""
import argparse
import ast
import base64
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import struct
import subprocess
import tempfile
import zipfile

from native_installation import directory, release_id
from installer_issuer_runtime import (ISSUER_APP, ISSUER_EXECUTABLE, ISSUER_ID, ISSUER_INFO, ISSUER_PROFILE,
                                      ISSUER_RUNTIME, RUNTIME_DIRECTORY, STDLIB, VERSION, file_pin, native_files,
                                      verified_framework, verify_native_files)
from installer_issuer_profile import approved_profile, journal_entitlements, verify_profiled_issuer
from installer_update_policy import GRANT_MEMBER, GRANT_RESOURCE
from installer_public_signing import public_signing_line, require_runtime_members
from validation_network import deny_build_arguments


ROOT = Path(__file__).resolve().parents[1]
ENTRY = 'installer_production_issuer'
UNIFIED_ENTRY = 'installer_unified_entry'
OWNER_ENTRY = 'installer_owner_qualification_entry'
OWNER_ALIASES = {
    'installer_native_fixture':'installer-native-issuer.test.py',
    'installer_issuer_fixture':'installer-production-issuer.test.py',
}


def _payload(source, *, qualification, activation_grant=None, finder_signer=None, fresh=False,
             unified_official=False, release_members=None, official_signing=None):
    # The build command currently selects only the reviewed legacy modes.
    if unified_official and (qualification or fresh or activation_grant is not None or finder_signer is not None):
        raise ValueError('The unified payload cannot carry legacy installer authority.')
    if official_signing is not None:
        if not unified_official:
            raise ValueError('Public signing inputs require the unified issuer payload.')
        public_signing_line(official_signing)
    if release_members is not None:
        if not unified_official:
            raise ValueError('A release description requires the unified issuer payload.')
        from installer_release_description import DESCRIPTION_MEMBER, decode, verify_carried
        if DESCRIPTION_MEMBER not in release_members:
            raise ValueError('The sealed issuer requires its release description.')
        verify_carried(decode(release_members[DESCRIPTION_MEMBER]),
                       {name: raw for name, raw in release_members.items() if name != DESCRIPTION_MEMBER})
    scripts = source/'scripts'
    if unified_official:
        entry = UNIFIED_ENTRY
    else:
        entry = 'installer_fresh' if fresh else OWNER_ENTRY if qualification else ENTRY
    aliases = OWNER_ALIASES if qualification else {}
    remaining = {entry}
    if not (unified_official or qualification or fresh):
        remaining.add('installer_finder')
    modules = {}
    while remaining:
        name = remaining.pop()
        if (unified_official and name == 'installer_official_actions'
                and (official_signing is None or release_members is None)):
            continue
        script = scripts/aliases.get(name,name+'.py')
        if name in modules or not script.is_file():
            continue
        content = script.read_bytes()
        modules[name] = content
        for node in ast.walk(ast.parse(content)):
            if isinstance(node,ast.Import):
                remaining.update(alias.name.split('.')[0] for alias in node.names)
            elif isinstance(node,ast.ImportFrom) and not node.level and node.module:
                remaining.add(node.module.split('.')[0])
    if unified_official:
        require_runtime_members(modules)
    if entry not in modules or qualification and not set(aliases)<=modules.keys():
        raise ValueError('The selected issuer entry closure is incomplete.')
    profiles = {'DENY_BUILD_NETWORK_PROFILE':'deny-build-network.sb'}
    if qualification:
        profiles['LOOPBACK_TEST_PROFILE'] = 'loopback-test-network.sb'
    modules['validation_network_profile'] = ''.join(name+' = '+repr((scripts/leaf).read_text(encoding='utf8'))+'\n'
        for name,leaf in profiles.items()).encode()
    archive = io.BytesIO()
    with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED) as output:
        for name,content in sorted(modules.items()):
            output.writestr(zipfile.ZipInfo(name+'.py'),content,compress_type=zipfile.ZIP_DEFLATED)
        contract = 'shared/contracts/contentLayout.json'
        output.writestr(zipfile.ZipInfo(contract),(source/contract).read_bytes(),compress_type=zipfile.ZIP_DEFLATED)
        if activation_grant is not None:
            output.writestr(zipfile.ZipInfo(GRANT_MEMBER), activation_grant, compress_type=zipfile.ZIP_DEFLATED)
        for name, raw in sorted((release_members or {}).items()):
            output.writestr(zipfile.ZipInfo(name), raw, compress_type=zipfile.ZIP_DEFLATED)
    data = base64.b64encode(archive.getvalue()).decode()
    program = 'DATA='+repr(data)+'\nENTRY='+repr(entry)+'\n'
    if not unified_official:
        program += 'GRANT='+repr(GRANT_MEMBER)+'\nFINDER_SIGNER='+repr(finder_signer)+'\n'
    program += """import base64,io,sys,importlib.abc,importlib.util,zipfile
z=zipfile.ZipFile(io.BytesIO(base64.b64decode(DATA,validate=True)))
members=frozenset(z.namelist())
class InstallerSource(importlib.abc.MetaPathFinder,importlib.abc.Loader):
 def find_spec(self,name,path=None,target=None):
  return importlib.util.spec_from_loader(name,self) if name+'.py' in members else None
 def create_module(self,spec): return None
 def get_data(self,path):
  member='shared/contracts/contentLayout.json'
  if path in (member,'/embedded/'+member): return z.read(member)
  raise FileNotFoundError('Unknown sealed installer resource')
 def exec_module(self,module):
  name=module.__name__+'.py'
  module.__file__='/embedded/scripts/'+name
  exec(compile(z.read(name),module.__file__,'exec'),module.__dict__)
sys.meta_path.insert(0,InstallerSource())
"""
    if unified_official:
        options = ''
        if release_members is not None:
            names = tuple(sorted(release_members))
            program += 'release_members={name:z.read(name) for name in '+repr(names)+'}\n'
            options += ', release_members=release_members'
        if official_signing is not None:
            program += 'official_signing='+repr(json.loads(json.dumps(official_signing, sort_keys=True)))+'\n'
            options += ', official_signing=official_signing'
        return program + 'raise SystemExit(__import__(ENTRY).main(sys.argv[1:]'+options+'))\n'
    return program + """if sys.argv[1:]==['--verify-provisioning-profile']:
 from installer_owner_profile_cms import serve_profile
 raise SystemExit(serve_profile())
if ENTRY=='installer_fresh':
 if sys.argv[1:] not in (['--finder-check'],['--finder-install']): raise SystemExit(2)
 from installer_fresh import serve
 raise SystemExit(serve(sys.argv[1][9:], FINDER_SIGNER))
options={'activation_grant':z.read(GRANT)} if GRANT in members else {}
if ENTRY=='installer_production_issuer' and sys.argv[1:] in (['--finder-check'],['--finder-update'],['--finder-open']):
 from installer_finder import serve
 raise SystemExit(serve(sys.argv[1][9:], FINDER_SIGNER, options.get('activation_grant')))
raise SystemExit(__import__(ENTRY).main(sys.argv[1:], **options))
"""


def _payload_header(source, *, qualification, activation_grant=None, finder_signer=None, fresh=False,
                    unified_official=False, release_members=None, official_signing=None):
    program = _payload(source, qualification=qualification, activation_grant=activation_grant,
                       finder_signer=finder_signer, fresh=fresh, unified_official=unified_official,
                       release_members=release_members, official_signing=official_signing)
    return _program_header(program, qualification=qualification, unified_official=unified_official,
                           official_signing=official_signing)


def _program_header(program, *, qualification, unified_official, official_signing):
    fragments = '\n'.join(json.dumps(program[i:i+1024]) for i in range(0,len(program),1024))
    team = public_signing_line(official_signing).team if official_signing is not None else None
    return (f'#define INSTALLER_OWNER_QUALIFICATION {int(qualification)}\n'
            + ('#define INSTALLER_UNIFIED_PAYLOAD 1\n' if unified_official else '')
            + (f'#define INSTALLER_OFFICIAL_TEAM "{team}"\n' if team is not None else '')
            + '#define INSTALLER_PYTHON_DIRECTORY ' + json.dumps(RUNTIME_DIRECTORY) + '\n'
            + 'static const char INSTALLER_PYTHON_PROGRAM[] =\n' + fragments + ';\n')


def _signature_range(path):
    """Pin the qualified thin arm64 image's exact kernel code signature range."""
    data = path.read_bytes()
    if len(data)<32 or struct.unpack_from('<II',data) != (0xfeedfacf,0x0100000c):
        raise ValueError('The installer Python image is not the pinned arm64 format.')
    count,length = struct.unpack_from('<II',data,16)
    if not 1<=count<=256 or 32+length>len(data):
        raise ValueError('The installer Python load commands are invalid.')
    offset = 32
    signature = None
    for _ in range(count):
        if offset+8>32+length:
            raise ValueError('The installer Python load commands are invalid.')
        kind,size = struct.unpack_from('<II',data,offset)
        if size<8 or offset+size>32+length:
            raise ValueError('The installer Python load commands are invalid.')
        if kind==0x1d:  # LC_CODE_SIGNATURE
            if signature is not None or size!=16:
                raise ValueError('The installer Python signature range is invalid.')
            start,length_signature = struct.unpack_from('<II',data,offset+8)
            if start<32+length or not 0<length_signature<=len(data)-start:
                raise ValueError('The installer Python signature range is invalid.')
            signature = start,length_signature
        offset += size
    if signature is None or offset!=32+length:
        raise ValueError('The installer Python image lacks an exact signature range.')
    return signature


def _native_pins(files, runtime, header, *, public=False):
    from installed_controller_handoff import code_directory_hash
    with header.open('x',encoding='ascii') as table:
        table.write('static const InstallerNativePin installerNativePins[] = {\n')
        for name,(module,source) in files.items():
            copied = runtime/name
            copied.parent.mkdir(mode=0o755,parents=True,exist_ok=True)
            shutil.copyfile(source,copied)
            copied.chmod(0o555 if public else 0o500)
            digest,size = file_pin(copied)
            if (digest,size)!=file_pin(source):
                raise ValueError('The copied installer Python file differs from the release.')
            start,length = _signature_range(copied)
            code_hash = code_directory_hash(copied)
            identity = ','.join('0x'+code_hash[i:i+2] for i in range(0,len(code_hash),2))
            fields = ','.join(json.dumps(s) for s in (name,module,digest))
            table.write(f'{{{fields},{size},{start},{length},{{{identity}}}}},\n')
        table.write('};\n')


def _journal_entitlements(path):
    if path is None:
        raise ValueError('Issuer signing requires independently authorized Keychain entitlements.')
    path = Path(path).absolute()
    if path.resolve(strict=True)!=path:
        raise ValueError('The issuer entitlements are unavailable.')
    pin,size = file_pin(path)
    if not 0<size<=8192:
        raise ValueError('The issuer entitlements are unavailable.')
    raw = path.read_bytes()
    if file_pin(path)!=(pin,size):
        raise ValueError('The issuer entitlements changed.')
    return plistlib.dumps(journal_entitlements(raw),fmt=plistlib.FMT_XML)


def _render_installer_icon(checkout, work, icns):
    """206 Fix 3: the installer shows the zeroOS app icon, rendered from the checkout's own asset and tools."""
    import importlib.util

    spec = importlib.util.spec_from_file_location('installer_icon_tools', checkout/'native/zer0/build-release.py')
    tools = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tools)
    work.mkdir()
    render = work/'render'
    tools.compile_swift(['assets/render-icon.swift'], render, work/'cache', 'ZeroOSIcon', ['AppKit'])
    master = work/'zeroOS-1024.png'
    subprocess.run([str(render), str(checkout/'native/zeroos/assets/zeroOS-icon.svg'), str(master)], check=True,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    iconset = work/'zeroOS.iconset'
    iconset.mkdir()
    for name, size in tools.ICON_ENTRIES.items():
        subprocess.run([str(render), str(master), str(iconset/name), str(size)], check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    tools.write_icns(iconset, icns)
    tools.verify_icns(icns)


def stage_unified_presenter(source, outer, *, official_signing):
    """Build the public Finder shell in a new staging bundle; S6 seals the final contents."""
    from installer_signing_trust import official_requirement

    expected = public_signing_line(official_signing)
    outer = Path(outer)
    checkout = directory(source)
    source = checkout/'native/zeroos'
    if outer.name != 'Install zeroOS.app' or os.path.lexists(outer):
        raise ValueError('Choose a new Install zeroOS.app staging path.')
    parent = directory(outer.parent)
    info = {'CFBundleIdentifier': dict(expected.identifiers)['outer'], 'CFBundleExecutable':'zeroos-installer',
            'CFBundleName':'Install zeroOS', 'CFBundlePackageType':'APPL', 'CFBundleVersion':'1',
            'CFBundleShortVersionString':'1', 'NSPrincipalClass':'NSApplication', 'CFBundleIconFile':'zeroOS.icns'}
    with tempfile.TemporaryDirectory(dir=parent, prefix='.zeroos-presenter-') as scratch:
        stage = Path(scratch)
        header = stage/'InstallerOuterBuild.h'
        header.write_text(''.join('#define ZO_'+role.upper()+'_ROLE '+json.dumps(official_requirement(expected,role))+'\n'
                                  for role in ('outer','carrier','issuer')))
        app = stage/'Install zeroOS.app'
        macos = app/'Contents/MacOS'
        macos.mkdir(parents=True)
        subprocess.run(['/usr/bin/xcrun','clang','-target','arm64-apple-macos13.0','-fobjc-arc','-fblocks',
                        '-Wall','-Werror','-Wno-deprecated-declarations','-Wno-incompatible-pointer-types',
                        '-I',stage,source/'InstallerPublicOuter.m',source/'InstallerPublicPresenter.m',
                        source/'InstallerPublicCheck.m','-framework','AppKit','-framework','Foundation',
                        '-framework','Security','-o',macos/'zeroos-installer'], check=True, stdin=subprocess.DEVNULL)
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
        resources = app/'Contents/Resources'
        resources.mkdir()
        _render_installer_icon(checkout, stage/'icon', resources/'zeroOS.icns')
        # Exclusive destination claim. Only the complete compiled Contents tree is published.
        (macos/'zeroos-installer').chmod(0o755)
        (app/'Contents/Info.plist').chmod(0o644)
        (resources/'zeroOS.icns').chmod(0o644)
        for directory_path in (app/'Contents', macos, resources):
            directory_path.chmod(0o755)
        outer.mkdir(mode=0o755)
        try:
            outer.chmod(0o755)
            (app/'Contents').rename(outer/'Contents')
        except OSError:
            outer.rmdir()
            raise
    return outer


def _stage_unified_payload(source, bundle, release_members, *, official_signing=None, observe=None):
    from installer_release_description import DESCRIPTION_MEMBER

    snapshot = dict(release_members)
    program = _payload(source, qualification=False, unified_official=True, release_members=snapshot,
                       official_signing=official_signing)
    header = _program_header(program, qualification=False, unified_official=True, official_signing=official_signing)
    if observe is not None:
        observe(program)
    resources = directory(bundle/'Contents/Resources')
    # Both authority copies come from the same validated snapshot before signing.
    with (resources/DESCRIPTION_MEMBER).open('xb') as mirror:
        mirror.write(snapshot[DESCRIPTION_MEMBER])
    return header


def _freeze_issuer_stdlib(source, release, framework, work, *, owned=False, runner=None):
    data = work/'stdlib.bin'
    if owned:
        exe = framework/'bin/python3.12'
        freezer = source/'scripts/installer_owned_issuer_freeze.py'
        stdlib = framework/'lib/python3.12'
    else:
        exe = framework/VERSION/'bin/python3.9'
        freezer = source/'scripts/installer_issuer_freeze.py'
        stdlib = framework/STDLIB
    (runner or run)([str(exe), '-I','-B','-S', str(freezer), str(stdlib), str(data), str(work/'installer-entry-stdlib.h')])
    if not owned:
        verified_framework(release)
    assembly = work/'stdlib.s'
    assembly.write_text('.section __TEXT,__py_frozen,regular,no_dead_strip\n'
                        '.globl _zeroos_installer_stdlib\n_zeroos_installer_stdlib:\n'
                        '.incbin '+json.dumps(str(data))+'\n',encoding='ascii')
    return assembly


def _compile_issuer(source, files, runtime, header, assembly, output, *, fresh=False, qualification=False, unified=False,
                    runner=None):
    work = assembly.parent
    _native_pins(files,runtime,work/'installer-entry-native.h',public=unified)
    verify_native_files(runtime,files)
    (work/'installer-entry-pins.h').write_text(header,encoding='ascii')
    (runner or run)(['/usr/bin/xcrun','clang','-target','arm64-apple-macos13.0','-fobjc-arc','-fblocks',
         '-DINSTALLER_FRESH='+str(int(fresh)), '-DINSTALLER_UNIFIED_OFFICIAL='+str(int(unified)),
         '-Wno-deprecated-declarations','-Os','-I',str(work),'-framework','Foundation','-framework','AppKit',
         '-framework','LocalAuthentication','-framework','Security','-Wl,-export_dynamic',
         str(source/'native/zeroos/InstallerEntry.m'),
         *([] if qualification or unified else [str(source/'native/zeroos/InstallerFinder.m')]),
         str(assembly),'-o',str(output)])


def stage_unified_issuer(source, release, bundle, *, release_members, official_signing, engine_version, observe=None):
    """Compile the unsigned public issuer, frozen Python and W4 pins before S5/S6 sealing.

    observe (205 X9) receives the transient engine inputs once, before the temporary folders are removed.
    """
    from installer_release_description import DESCRIPTION_MEMBER
    from installer_signing_trust import parse_build_version

    source, release = directory(source), directory(release)
    bundle = Path(bundle)
    if bundle.name != ISSUER_APP or os.path.lexists(bundle):
        raise ValueError('Choose a new public issuer staging path.')
    parent = directory(bundle.parent)
    if parse_build_version(engine_version) < 2:
        raise ValueError('The public issuer engine is too old.')
    public_signing_line(official_signing)
    if type(release_members) is not dict or DESCRIPTION_MEMBER not in release_members:
        raise ValueError('The signed issuer inputs require a unified release description.')
    with tempfile.TemporaryDirectory(dir=parent, prefix='.zeroos-issuer-') as scratch:
        work = Path(scratch)
        candidate = work/ISSUER_APP
        runtime = candidate/ISSUER_RUNTIME
        runtime.mkdir(parents=True, mode=0o755)
        binary = candidate/ISSUER_EXECUTABLE
        binary.parent.mkdir(mode=0o755)
        captured = {}
        header = _stage_unified_payload(source, candidate, release_members, official_signing=official_signing,
                                        observe=lambda program: captured.update(program=program))
        (candidate/'Contents/Info.plist').write_bytes(plistlib.dumps({**ISSUER_INFO,'CFBundleVersion':engine_version}))
        from installer_owned_signed_python import AREA, FRAMEWORK, issuer_paths, measure_signed_python
        signed = measure_signed_python(release, official_signing)
        backend_path = release/'backend-release.json'
        if file_pin(backend_path)[1]>1024*1024 or json.loads(backend_path.read_bytes()).get('ownedPython') != signed:
            raise ValueError('The issuer and release Python signing bindings differ.')
        framework = release/AREA/FRAMEWORK
        files = issuer_paths(framework, signed)
        # Build children cannot write below /Users. Keep the final bundle staging
        # on its destination volume, and copy in only the completed executable.
        with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-issuer-build-') as build:
            build_dir = Path(build)
            commands = []
            def record(command):
                places = ((str(build_dir), '$BUILD'), (str(work), '$STAGE'), (str(release), '$RELEASE'), (str(source), '$CHECKOUT'))
                normalized = []
                for part in map(str, command):
                    for place, name in places:
                        part = part.replace(place, name)
                    normalized.append(part)
                commands.append(normalized)
                run(command)
            assembly = _freeze_issuer_stdlib(source, release, framework, build_dir, owned=True, runner=record)
            compiled = build_dir/binary.name
            _compile_issuer(source, files, runtime, header, assembly, compiled, unified=True, runner=record)
            shutil.copyfile(compiled, binary)
            if observe is not None:
                from rollback_kit import encoded
                native = source/'native/zeroos'
                observe({**captured,
                         'nativeEntrySource':(native/'InstallerEntry.m').read_bytes(),
                         'nativeFinderSource':(native/'InstallerFinder.m').read_bytes(),
                         'nativeActionTable':(native/'InstallerEntryActions.h').read_bytes(),
                         'buildSettings':encoded({'engineVersion':engine_version, 'commands':commands}),
                         'frozenStdlib':(build_dir/'stdlib.bin').read_bytes(),
                         'frozenStdlibHeader':(build_dir/'installer-entry-stdlib.h').read_bytes(),
                         'nativePinsHeader':(build_dir/'installer-entry-native.h').read_bytes(),
                         'nativeModules':{name:(runtime/name).read_bytes() for name in files}})
        if measure_signed_python(release, official_signing) != signed:
            raise ValueError('The signed release Python changed during issuer assembly.')
        verify_native_files(runtime, files)
        # Frozen bytecode loses the source credits. Keep the matching notices sealed beside the runtime.
        shutil.copytree(release/AREA/'notices',runtime.parent/'python-notices')
        shutil.copyfile(framework/'lib/python3.12/LICENSE.txt',runtime.parent/'python-notices/CPython-LICENSE.txt')
        for directory_path in (candidate/'Contents', binary.parent, runtime.parent, runtime):
            directory_path.chmod(0o755)
        for resource in (candidate/'Contents/Info.plist', runtime.parent/DESCRIPTION_MEMBER):
            resource.chmod(0o644)
        binary.chmod(0o755)
        bundle.mkdir(mode=0o755)
        try:
            bundle.chmod(0o755)
            (candidate/'Contents').rename(bundle/'Contents')
        except OSError:
            bundle.rmdir()
            raise
    return bundle


def _copy_fresh_package(package, target, manifest_sha, helper_identity):
    from native_installation import verify_fresh_package_form, verify_package

    shutil.copytree(package, target, symlinks=True)
    copied = verify_package(target, manifest_sha, helper_identity)
    verify_fresh_package_form(target, copied)


def build(source, release, identifier, output, signing_identity, *, entitlements=None, provisioning_profile=None,
          qualification=False, activation_grant=None, fresh=False, fresh_package=None, fresh_signer=None):
    source,release = directory(source),directory(release)
    identifier = release_id(identifier)
    if fresh and (qualification or activation_grant is not None):
        raise ValueError('Fresh Setup cannot carry qualification or update authority.')
    if fresh_package is not None and not fresh:
        raise ValueError('A fresh payload requires the fresh Setup entry.')
    if fresh_signer is not None and (not fresh or not re.fullmatch('[a-fA-F0-9]{40}',fresh_signer)):
        raise ValueError('The fresh bootstrap requires an independently pinned Developer ID certificate.')
    if fresh_package is not None and fresh_signer is None:
        raise ValueError('Pin the final delivery signer before embedding a fresh payload.')
    if fresh and signing_identity!='-':
        raise ValueError('Distribution signing requires the separately reviewed final signing stage. Prepare the fresh bootstrap ad-hoc first.')
    delivery = None
    if fresh_package is not None:
        from native_installation import verify_fresh_package_form, verify_package
        package_root, package_pin, helper_pin = fresh_package
        package_root = directory(package_root)
        manifest = verify_package(package_root,package_pin,helper_pin)
        verify_fresh_package_form(package_root, manifest)
        if manifest['releaseID']!=identifier:
            raise ValueError('Fresh payload and bootstrap runtime differ.')
        delivery = {'schema':1,'manifestSHA256':package_pin,'keyHelperIdentity':helper_pin}
    if release.name != identifier:
        raise ValueError('The prepared release and issuer identifier differ.')
    output = Path(output).absolute()
    bundle = output.parents[2]
    runtime = bundle/ISSUER_RUNTIME
    if (bundle.name!=ISSUER_APP or output!=bundle/ISSUER_EXECUTABLE or os.path.lexists(bundle)
            or bundle.parent.resolve(strict=True)!=bundle.parent):
        raise ValueError('Choose a fresh installer application bundle.')
    if signing_identity!='-' and (not isinstance(signing_identity,str)
            or not re.fullmatch(r'[a-fA-F0-9]{40}',signing_identity)):
        raise ValueError('The independent Developer ID Application certificate pin is required.')
    if signing_identity=='-' and Path('/private/tmp') not in bundle.parents:
        from installer_fixture_scope import owner_qualification_run
        if not qualification or bundle.parent.name!='authority':
            raise ValueError('Ad-hoc issuer signing is limited to qualification.')
        owner_qualification_run(bundle.parent.parent)
    if (qualification or signing_identity=='-') and (entitlements is not None or provisioning_profile is not None):
        raise ValueError('Preparation and ad-hoc tests cannot add restricted entitlements.')
    if activation_grant is not None and (qualification or signing_identity=='-'):
        raise ValueError('A Mac update authorization requires the production signer.')
    signed_entitlements = _journal_entitlements(entitlements) if signing_identity!='-' else None
    profile_pin = None
    if signed_entitlements is not None:
        if provisioning_profile is None:
            raise ValueError('An approved Developer ID provisioning profile is required.')
        profile_pin,_ = approved_profile(provisioning_profile,journal_entitlements(signed_entitlements))
    framework = verified_framework(release)
    files = native_files(framework)
    finder_identity = ({'finder_signer':fresh_signer.lower()} if fresh_signer is not None else
                       {} if signing_identity=='-' or qualification else {'finder_signer':signing_identity.lower()})
    header = _payload_header(source,qualification=qualification,activation_grant=activation_grant,
                             fresh=fresh, **finder_identity)
    with tempfile.TemporaryDirectory(prefix='zeroos-issuer-build-',dir='/private/tmp') as scratch:
        work = Path(scratch)
        assembly = _freeze_issuer_stdlib(source,release,framework,work)
        runtime.mkdir(mode=0o700,parents=True)
        output.parent.mkdir(mode=0o700)
        (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        if not qualification:
            shutil.copyfile(source/'native/zeroos/assets/zeroOS-icon.svg', bundle/'Contents/Resources/zeroOS-icon.svg')
        if delivery is not None:
            target = bundle/'Contents/Resources/fresh-package'
            _copy_fresh_package(package_root, target, delivery['manifestSHA256'], delivery['keyHelperIdentity'])
            (bundle/'Contents/Resources/fresh-package.json').write_text(json.dumps(delivery,sort_keys=True)+'\n')
        if activation_grant is not None:
            (bundle/GRANT_RESOURCE).write_bytes(activation_grant)
        if profile_pin is not None:
            shutil.copyfile(provisioning_profile,bundle/ISSUER_PROFILE)
            if file_pin(bundle/ISSUER_PROFILE)[0]!=profile_pin:
                raise ValueError('The Developer ID provisioning profile changed during staging.')
        _compile_issuer(source,files,runtime,header,assembly,output,fresh=fresh,qualification=qualification)
        command = ['/usr/bin/codesign','--force','--timestamp=none','--options','runtime',
                   '--identifier',ISSUER_ID,'--sign',signing_identity]
        if signed_entitlements is not None:
            sealed = Path(scratch)/'issuer-entitlements.plist'
            sealed.write_bytes(signed_entitlements)
            command.extend(('--entitlements',str(sealed)))
        run([*command,str(bundle)])
    run(['/usr/bin/codesign','--verify','--strict',str(bundle)])
    if profile_pin is not None:
        verify_profiled_issuer(output,profile_pin)
    from installed_controller_handoff import code_directory_hash
    return code_directory_hash(output)


def run(command):
    completed = subprocess.run(deny_build_arguments(command), stdin=subprocess.DEVNULL,
        capture_output=True,timeout=120,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    if completed.returncode:
        raise ValueError('A required offline issuer build step failed ('+Path(command[0]).name+').')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release',type=Path,required=True)
    parser.add_argument('--release-id',required=True)
    parser.add_argument('--output',type=Path,required=True)
    signing = parser.add_mutually_exclusive_group(required=True)
    signing.add_argument('--issuer-certificate-sha1')
    signing.add_argument('--ad-hoc',action='store_true')
    parser.add_argument('--prepare-owner-qualification',action='store_true')
    parser.add_argument('--prepare-fresh-bootstrap',action='store_true',help='Prepare an ad-hoc fresh Setup bootstrap; not a signed distribution.')
    parser.add_argument('--fresh-signer-sha1',help='Public certificate pin for later MacBook distribution signing; no private-key use.')
    parser.add_argument('--issuer-keychain-entitlements',type=Path)
    parser.add_argument('--issuer-provisioning-profile',type=Path)
    arguments = parser.parse_args()
    try:
        print(build(ROOT,arguments.release,arguments.release_id,arguments.output,'-' if arguments.ad_hoc else arguments.issuer_certificate_sha1,
                    entitlements=arguments.issuer_keychain_entitlements,
                    provisioning_profile=arguments.issuer_provisioning_profile,
                    qualification=arguments.prepare_owner_qualification,fresh=arguments.prepare_fresh_bootstrap,
                    fresh_signer=arguments.fresh_signer_sha1))
    except (OSError,ValueError,subprocess.SubprocessError):
        parser.exit(1,'The separately signed installer entry could not be built.\n')


if __name__=='__main__':
    main()
