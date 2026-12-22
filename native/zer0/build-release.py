#!/usr/bin/env python3
"""Assemble a source-independent frontend RC from built assets. Never launch/install/stage a backend."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import re
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
from frontend_resources import write_manifest, verify_frontend  # noqa: E402
import key_helper_pin  # noqa: E402
import preview_identity

APP_SOURCES = ['PreviewProfile.swift','QualificationGuard.swift','FrontendHost.swift','ReleaseLocation.swift','ConnectionDiagnostics.swift','SessionHost.swift','QuitPolicy.swift','DockPresentation.swift','DockActivityBridge.swift','DockKeepAwake.swift','DockNotifications.swift',
               'DictationPolicy.swift','LocalDictation.swift','DictationBridge.swift','ThemePresentation.swift',
               'ApplicationMenus.swift','ChromePresentation.swift','PairingKeyStore.swift','PairingKeyBridge.swift','CodingDeveloperTools.swift','WindowHost.swift','InstallerQuitRequest.swift','ZER0App.swift']
# Pre-signed helper: copied byte-for-byte, never compiled or signed by packaging (docs/zer0-key-helper.md).
KEY_HELPER_SOURCES = ['native/zer0-key-helper/KeyHelperPolicy.swift','native/zer0-key-helper/KeyHelperKeychain.swift','native/zer0-key-helper/KeyHelperPeer.swift','native/zer0-key-helper/main.swift']
ICON_ENTRIES = {f'icon_{size}x{size}{suffix}.png':size * scale
                for size in [16,32,128,256,512] for suffix,scale in [('',1),('@2x',2)]}
ICON_CHUNKS = dict(zip(['icp4','ic11','icp5','ic12','ic07','ic13','ic08','ic14','ic09','ic10'], ICON_ENTRIES))
ICON_NATIVE_CHUNKS = {**ICON_CHUNKS, 'ic04': 'icon_16x16.png', 'ic05': 'icon_32x32.png'}

def sha256(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def json_bytes(value): return (json.dumps(value, sort_keys=True, indent=2) + '\n').encode()
def write_json(path, value): path.write_bytes(json_bytes(value))

def validate_output(path):
    path = Path(path).resolve()
    if path == ROOT or ROOT in path.parents: raise ValueError('Release output must be outside the checkout')
    return path

def appearances():
    source = (ROOT / 'src/lib/zeroos/appearance.ts').read_text()
    values, _ = json.JSONDecoder().raw_decode(source.split('export const APPEARANCES =',1)[1].lstrip())
    entries = [{'id':item['id'], 'name':item['name']} for item in values]
    ids = [item['id'] for item in entries]
    if not entries or len(set(ids)) != len(ids) or 'steel' not in ids: raise ValueError('Appearance collection invalid')
    return entries

# Equal to ZEROOS_MACOS_FLOOR_TEXT in native/zeroos/InstallerEntryActions.h (205 X31, checked by a test).
PUBLIC_MACOS_FLOOR = '26.2'

def deployment_target(minimum_macos):
    if minimum_macos == '13.0':
        return 'arm64-apple-macos13.0'
    if minimum_macos in ('26.0', PUBLIC_MACOS_FLOOR):
        return 'arm64-apple-macos' + minimum_macos
    raise ValueError('Viewer macOS target invalid')


def bundle_info(build_version='19', *, minimum_macos='13.0'):
    deployment_target(minimum_macos)
    if not isinstance(build_version,str) or not re.fullmatch(r'[1-9][0-9]{0,8}',build_version):raise ValueError('Bundle build version invalid')
    entries = appearances()
    info = {'CFBundleIdentifier':'local.zeroos.zer0.development','CFBundleName':'ZER0','CFBundleDisplayName':'ZER0',
            'CFBundleExecutable':'ZER0','CFBundlePackageType':'APPL','CFBundleVersion':build_version,'CFBundleShortVersionString':'0.1',
            'CFBundleIconFile':'ZER0.icns','LSMinimumSystemVersion':'13.0','NSPrincipalClass':'NSApplication',
            'NSHighResolutionCapable':True,'ZER0AppearanceIDs':[item['id'] for item in entries],'ZER0Appearances':entries,
            'NSMicrophoneUsageDescription':'ZER0 uses the microphone only while your explicitly started local dictation is active. Audio is processed on this computer and is not saved.',
            'NSSpeechRecognitionUsageDescription':'ZER0 converts microphone input into editable draft text using installed English speech recognition that runs on this computer. No cloud fallback or automatic Send.',
            'NSAppTransportSecurity':{'NSAllowsLocalNetworking':True,'NSAllowsArbitraryLoadsInWebContent':True}}
    info['LSMinimumSystemVersion'] = minimum_macos
    return info


# Installed (non-preview) ZER0 only: the release team is compiled in as a generated constant, so the app requires the
# Apple-anchored Developer ID K1 helper of that team. Without a team the local helper requirement is unchanged.
RELEASE_SIGNING_SOURCE='ZER0ReleaseSigning.swift'

def release_signing_source(team):
    if type(team) is not str or not re.fullmatch('[A-Z0-9]{10}',team):raise ValueError('Release signing team invalid')
    return ('enum ZER0ReleaseSigning {\n    static let team = "'+team+'"\n}\n').encode()

def compile_swift(sources, output, cache, module, frameworks=(), *, preview=False, minimum_macos='13.0', release_signing=None):
    subprocess.run(['/usr/bin/xcrun','swiftc','-swift-version','5','-target',deployment_target(minimum_macos),'-O',
                    '-module-name',module,'-module-cache-path',str(cache), *preview_identity.compile_flags(preview),
                    *(['-D','ZEROOS_RELEASE_TEAM'] if release_signing else []),
                    '-file-prefix-map',str(ROOT)+'=.', '-debug-prefix-map',str(ROOT)+'=.',
                    *[arg for framework in frameworks for arg in ['-framework',framework]],
                    *preview_identity.compile_inputs(ROOT,[str(Path('native/zer0')/source) for source in sources],preview,cache),
                    *([str(release_signing)] if release_signing else []),'-o',str(output)],check=True)

def file_inventory(root):
    return {file.relative_to(root).as_posix():{'size':file.stat().st_size,'sha256':sha256(file)}
            for file in sorted(root.rglob('*')) if file.is_file()}

def png_size(data):
    if data[:8] != b'\x89PNG\r\n\x1a\n' or data[12:16] != b'IHDR': raise ValueError('Icon PNG invalid')
    return struct.unpack('>II',data[16:24])

def write_icns(iconset, output):
    # Let macOS select each representation's encoding. PNG bytes in icp4/icp5
    # decode as RGB noise on this host even though their PNG dimensions are valid.
    if {p.name for p in iconset.iterdir()} != set(ICON_ENTRIES):
        raise ValueError('Iconset inventory mismatch')
    for name, size in ICON_ENTRIES.items():
        if png_size((iconset / name).read_bytes()) != (size, size):
            raise ValueError('Iconset size mismatch')
    subprocess.run(['/usr/bin/iconutil', '-c', 'icns', str(iconset), '-o', str(output)], check=True)


def verify_icns(icon):
    # Native encoding includes ARGB small icons and metadata, not only PNG chunks.
    data = Path(icon).read_bytes()
    if data[:4] != b'icns' or len(data) < 8 or struct.unpack('>I', data[4:8])[0] != len(data):
        raise ValueError('ICNS invalid')
    offset = 8; seen = set(); metadata = False; chunks = []
    while offset < len(data):
        if len(data) - offset < 8: raise ValueError('ICNS chunk invalid')
        tag = data[offset:offset+4].decode('ascii')
        size = struct.unpack('>I', data[offset+4:offset+8])[0]
        if size < 8 or offset + size > len(data): raise ValueError('ICNS chunk invalid')
        if tag == 'info':
            if metadata: raise ValueError('ICNS metadata duplicated')
            metadata = True
        elif tag in ICON_NATIVE_CHUNKS:
            name = ICON_NATIVE_CHUNKS[tag]
            if name in seen: raise ValueError('ICNS representation duplicated')
            seen.add(name)
        else: raise ValueError('ICNS representation invalid')
        chunks.append(tag)
        offset += size
    if seen != set(ICON_ENTRIES): raise ValueError('ICNS representations incomplete')
    with tempfile.TemporaryDirectory(prefix='zeroos-icon-verify-') as temporary:
        decoded = Path(temporary) / 'decoded.iconset'
        try:
            subprocess.run(['/usr/bin/iconutil', '-c', 'iconset', str(icon), '-o', str(decoded)], check=True, capture_output=True)
        except subprocess.CalledProcessError as error:
            raise ValueError('System ICNS decode failed') from error
        if {p.name for p in decoded.iterdir()} != set(ICON_ENTRIES):
            raise ValueError('System ICNS decode inventory mismatch')
        for name, size in ICON_ENTRIES.items():
            if png_size((decoded / name).read_bytes()) != (size, size):
                raise ValueError('System ICNS decode size mismatch')
    return chunks


def build_dock_artwork(renderer, resources):
    """Derive the approved fixed artwork and rotating rim from the one static icon."""
    svg = (ROOT / 'native/zer0/assets/ZER0-icon.svg').read_text()
    groups = list(re.finditer(r'  <g>.*?</g>', svg, re.S))
    if len(groups) != 1: raise ValueError('One Concept D rim layer required')
    group = groups[0]
    defs = re.search(r'<defs>.*?</defs>', svg, re.S)
    if defs is None: raise ValueError('Icon definitions unavailable')
    layers = {'base': svg[:group.start()] + svg[group.end():],
              'rim': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">' + defs.group() + group.group() + '</svg>'}
    with tempfile.TemporaryDirectory(prefix='zer0-dock-art-') as scratch:
        for name, source in layers.items():
            path = Path(scratch) / (name + '.svg'); path.write_text(source)
            target = Path(resources) / ('ZER0-dock-' + name + '.png')
            subprocess.run([str(renderer), str(path), str(target)], check=True)
            if png_size(target.read_bytes()) != (1024, 1024): raise ValueError('Dock artwork dimensions invalid')

def verify_bundle(app,*,build_version='19',preview_pin=None,minimum_macos='13.0'):
    app = Path(app).resolve(strict=True)
    if any(file.is_symlink() for file in app.rglob('*')): raise ValueError('Bundle symlink forbidden')
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    expected_info=bundle_info(build_version, minimum_macos=minimum_macos)
    if preview_pin is not None:expected_info=preview_identity.bundle_info(expected_info,'ZER0.app',preview_pin)
    if info != expected_info: raise ValueError('Bundle metadata differs from release contract')
    resources = app / 'Contents/Resources'
    release = json.loads((resources / 'zer0-release.json').read_bytes())
    if set(release) != {'schema','releaseID','frontendDigest'} or release['schema'] != 2:
        raise ValueError('Viewer manifest invalid')
    if not isinstance(release['releaseID'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',release['releaseID']): raise ValueError('Viewer release ID invalid')
    if not isinstance(release['frontendDigest'],str) or not re.fullmatch(r'[0-9a-f]{64}', release['frontendDigest']): raise ValueError('Expected frontend digest invalid')
    expected_paths={'Contents/Info.plist','Contents/MacOS/ZER0','Contents/Resources/zer0-release.json','Contents/Resources/ZER0.icns','Contents/Resources/ZER0-dock-base.png','Contents/Resources/ZER0-dock-rim.png',key_helper_pin.HELPER_RELATIVE}
    if set(file_inventory(app)) != expected_paths: raise ValueError('Unexpected runtime resources in attach-only viewer')
    if preview_pin is None:key_helper_pin.verify_app_helper(app,key_helper_pin.load_pin(ROOT / key_helper_pin.SOURCE_PIN))
    else:preview_identity.verify_embedded(app,preview_pin)
    for name in ('base', 'rim'):
        if png_size((resources / ('ZER0-dock-' + name + '.png')).read_bytes()) != (1024, 1024): raise ValueError('Dock artwork invalid')
    executable = app / 'Contents/MacOS/ZER0'
    if not executable.is_file() or not executable.stat().st_mode & 0o111: raise ValueError('App executable absent')
    chunks = verify_icns(resources / 'ZER0.icns')
    inventory = file_inventory(app)
    # The builder's own home folder (never a literal user path) must not leak into the bundle.
    builder_home = (str(Path.home()).rstrip('/') + '/').encode() if str(Path.home()).rstrip('/') else b'\0no-home\0'
    for relative in inventory:
        data=(app / relative).read_bytes()
        if builder_home in data or b'/private/tmp/' in data or b'/tmp/zeroos-' in data:
            raise ValueError('Development absolute path in bundle: '+relative)
    return dict(frontendDigest=release['frontendDigest'],resourceCount=0,icnsChunks=chunks,files=inventory,
                serviceAuthority='ATTACH_ONLY_NO_START_OR_STOP')

def build_release(frontend, output_parent, release_id,*,build_version='19',preview_helper=None,minimum_macos='13.0',signing_team=None):
    release_signing=release_signing_source(signing_team) if signing_team is not None else None
    if release_signing and preview_helper is not None:raise ValueError('Preview builds never take a release signing team')
    target = deployment_target(minimum_macos)
    slot=next((item for item in preview_identity.SLOTS if build_version == item.build), preview_identity.LEGACY)
    preview_pin=preview_identity.helper_info(preview_helper,ROOT,slot=slot) if preview_helper is not None else None
    if preview_pin is not None and (build_version!=slot.build or minimum_macos!='13.0'):raise ValueError('Preview build mismatch')
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',release_id): raise ValueError('Invalid release ID')
    output_parent = validate_output(output_parent)
    frontend = Path(frontend).resolve(strict=True)
    if output_parent == frontend or frontend in output_parent.parents: raise ValueError('Output cannot be inside built frontend')
    if ROOT == frontend or ROOT in frontend.parents: raise ValueError('Built frontend must be external')
    # Validate a disposable copy before creating any candidate artifact.
    with tempfile.TemporaryDirectory(prefix='zer0-release-preflight-') as scratch:
        copied=Path(scratch).resolve() / 'frontend'
        shutil.copytree(frontend,copied,symlinks=True)
        write_manifest(copied)
    if sys.platform != 'darwin': raise ValueError('Release compiler requires macOS')
    output_parent.mkdir(parents=True,exist_ok=True)
    out=Path(tempfile.mkdtemp(prefix='zeroos-zer0-run19-artifacts-',dir=output_parent)).resolve()
    app=out / 'ZER0.app'; mac=app / 'Contents/MacOS'; resources=app / 'Contents/Resources'
    mac.mkdir(parents=True); resources.mkdir()
    info = bundle_info(build_version, minimum_macos=minimum_macos)
    with (app / 'Contents/Info.plist').open('wb') as stream: plistlib.dump(preview_identity.bundle_info(info,'ZER0.app',preview_pin) if preview_pin else info,stream)
    shutil.copytree(frontend,out / 'matched-frontend',symlinks=True)
    manifest=write_manifest(out / 'matched-frontend')
    # Work/cache lives outside the app and is never a runtime dependency.
    with tempfile.TemporaryDirectory(prefix='zer0-release-tools-') as scratch:
        work=Path(scratch).resolve()
        generated=None
        if release_signing:
            generated=work / 'release-signing' / RELEASE_SIGNING_SOURCE
            generated.parent.mkdir(); generated.write_bytes(release_signing)
        compile_swift(APP_SOURCES,mac / 'ZER0',work / 'module-app','ZER0',['AppKit','WebKit','Speech','AVFoundation','UserNotifications'],preview=slot if preview_pin else None, minimum_macos=minimum_macos, release_signing=generated)
        # Each mode verifies its own signed helper; preview must not depend on unused installed bytes.
        helper_pin=key_helper_pin.committed_pin(ROOT) if preview_pin is None else None
        helpers=app / 'Contents/Helpers'; helpers.mkdir()
        if preview_pin:shutil.copy2(Path(preview_helper)/'zer0-key-helper',app / key_helper_pin.HELPER_RELATIVE)
        else:shutil.copy2(ROOT / key_helper_pin.SOURCE_BINARY,app / key_helper_pin.HELPER_RELATIVE)
        if preview_pin:preview_identity.verify_embedded(app,preview_pin)
        else:key_helper_pin.verify_app_helper(app,helper_pin,codesign=True)
        compile_swift(['assets/render-icon.swift'],work / 'render-icon',work / 'module-icon','ZER0Icon',['AppKit'])
        build_dock_artwork(work / 'render-icon', resources)
        # Closed-app ICNS: zeroOS colours, no rim. Running Dock artwork above still derives from the blue master.
        proof=out / 'icon-proof'; proof.mkdir(); shutil.copy2(ROOT / 'native/zer0/assets/ZER0-closed-icon.svg',proof / 'ZER0-closed-icon.svg')
        subprocess.run([str(work / 'render-icon'),str(proof / 'ZER0-closed-icon.svg'),str(proof / 'ZER0-icon-1024.png')],check=True)
        iconset=proof / 'ZER0.iconset'; iconset.mkdir()
        for name,size in ICON_ENTRIES.items():
            subprocess.run([str(work / 'render-icon'),str(proof / 'ZER0-icon-1024.png'),str(iconset / name),str(size)],check=True)
        write_icns(iconset,resources / 'ZER0.icns')
        verify_icns(resources / 'ZER0.icns')
    shutil.copy2(resources / 'ZER0.icns',proof / 'ZER0.icns')
    release=dict(schema=2,releaseID=release_id,frontendDigest=manifest['digest'])
    write_json(resources / 'zer0-release.json',release)
    verification=verify_bundle(app,build_version=build_version,preview_pin=preview_pin,minimum_macos=minimum_macos)
    write_json(out / 'frontend-manifest.json',manifest)
    write_json(out / 'release-build-manifest.json',dict(schema=1,target=target,version='0.1',build=build_version,
        releaseID=release_id,**verification,iconProof=file_inventory(proof),
        sourceHashes={str(path.relative_to(ROOT)):sha256(path) for path in
            [ROOT / 'native/zer0' / source for source in APP_SOURCES + ['assets/render-icon.swift','assets/ZER0-icon.svg','assets/ZER0-closed-icon.svg']] +
            [ROOT / path for path in [*([key_helper_pin.SOURCE_BINARY] if preview_pin is None else []),key_helper_pin.SOURCE_PIN,'scripts/key_helper_pin.py',*KEY_HELPER_SOURCES]] +
            [ROOT / 'native/zer0/build-release.py',ROOT / 'scripts/frontend_resources.py',ROOT / 'scripts/launcher.py',ROOT / 'src/components/zeroos/Mark.tsx',ROOT / 'src/zer0/identity/ZER0Orb.tsx',ROOT / 'src/zer0/styles.css',ROOT / 'src/lib/zeroos/appearance.ts']},
        signing='Compiler/linker local signature only; no Developer ID signing or notarization',
        runtimeExecution='NOT RUN; build and immutable inspection only',
        **({'releaseSigning':{'team':signing_team,'generatedSha256':hashlib.sha256(release_signing).hexdigest()}} if release_signing else {})))
    return app

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend',type=Path)
    parser.add_argument('--output-parent',type=Path,default=Path(tempfile.gettempdir()))
    parser.add_argument('--release-id')
    parser.add_argument('--verify-app',type=Path)
    parser.add_argument('--build-version',default='19')
    args=parser.parse_args()
    if args.verify_app:
        print(json.dumps(verify_bundle(args.verify_app,build_version=args.build_version),sort_keys=True,indent=2)); return
    if not args.frontend or not args.release_id: parser.error('--frontend and --release-id are required for assembly')
    print(build_release(args.frontend,args.output_parent,args.release_id,build_version=args.build_version))

if __name__ == '__main__': main()
