"""One source-bound preview profile. No credential reads or runtime profile selector.

Compile/sign functions are explicit packaging operations for the later approved native round;
import, validation and synthetic tests never invoke them.
"""
from pathlib import Path
from dataclasses import dataclass
import hashlib
import json
import plistlib
import re
import stat
import subprocess
import key_helper_pin

MARKER='preview20261031rb3'
NAMESPACE='zeroos-p2-preview-20261031rb3'
BUILD='6911703'
HELPER='local.zeroos.zer0.keyhelper.preview20261031rb3'
APPS={'ZER0.app':'local.zeroos.zer0.preview20261031rb3','zeroOS.app':'local.zeroos.controller.preview20261031rb3'}
CERT='b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77'
SERVICE='local.zeroos.zer0.pairing.preview20261031rb3.v3'
ACCOUNT='zer0-preview20261031rb3-v1'
SOURCES=['native/zer0-key-helper/'+name for name in ['KeyHelperPolicy.swift','KeyHelperPeer.swift','KeyHelperKeychain.swift','main.swift']]

@dataclass(frozen=True)
class Slot:
    marker: str
    namespace: str
    build: str
    helper: str
    viewer: str
    controller: str

    @property
    def apps(self):
        return {'ZER0.app': self.viewer, 'zeroOS.app': self.controller}

LEGACY = Slot(MARKER, NAMESPACE, BUILD, HELPER, APPS['ZER0.app'], APPS['zeroOS.app'])
CODING = Slot('preview20261126outcome', 'zeroos-p2-preview-20261126outcome', '6911706',
              'local.zeroos.zer0.keyhelper.preview20261126outcome', 'local.zeroos.zer0.preview20261126outcome',
              'local.zeroos.controller.preview20261126outcome')

FIRST_USER = Slot('preview20261210first', 'zeroos-p2-preview-20261210first', '6920901',
                 'local.zeroos.zer0.keyhelper.preview20261210first', 'local.zeroos.zer0.preview20261210first',
                 'local.zeroos.controller.preview20261210first')
PLAIN_SLOTS = (CODING, FIRST_USER)
SLOTS = (LEGACY, *PLAIN_SLOTS)

def package_slot(profile):
    if selected(profile):
        for slot in SLOTS:
            if profile['identity'].get('namespace') == slot.namespace and profile.get('buildVersion') == slot.build:
                if slot in PLAIN_SLOTS and ('personalPreview' in profile or 'personalAccess' in profile):
                    raise ValueError('Coding preview must have a plain Identity profile')
                return slot
    raise ValueError('Exact compiled preview namespace/build required')

# Preserve the exact legacy RB3 source and helper pin. Only these three
# reviewed Swift files contain per-build constants, including the Keychain slot.
# Reject source drift before compiling a Coding variant. No runtime selection.
CODING_INPUTS = {'native/zer0/PreviewProfile.swift': (5, 2),
                 'native/zer0-key-helper/KeyHelperPolicy.swift': (5, 1),
                 'native/zeroos/PreviewBrowserProfile.swift': (1, 0)}

def swift_bytes(root, name, slot):
    original = (Path(root) / name).read_bytes()
    if slot not in PLAIN_SLOTS or name not in CODING_INPUTS:
        return original
    old = LEGACY.marker.removeprefix('preview').encode()
    build = LEGACY.build.encode()
    if (original.count(old), original.count(build)) != CODING_INPUTS[name]:
        raise ValueError('Coding compiler identity inputs changed: ' + name)
    return original.replace(old, slot.marker.removeprefix('preview').encode()).replace(build, slot.build.encode())

def compile_inputs(root, names, slot, scratch):
    paths = []
    for name in names:
        if slot in PLAIN_SLOTS and name in CODING_INPUTS:
            generated = Path(scratch) / 'coding-inputs' / name
            generated.parent.mkdir(parents=True, exist_ok=True)
            generated.write_bytes(swift_bytes(root, name, slot))
            paths.append(str(generated))
        else:
            paths.append(str(Path(root) / name))
    return paths

def compile_flags(slot):
    if slot in PLAIN_SLOTS:
        return ['-D', 'ZEROOS_PREVIEW', '-D', 'ZEROOS_CODING_PREVIEW']
    return ['-D', 'ZEROOS_PREVIEW'] if slot else []

def pin_slot(pin):
    for slot in SLOTS:
        if pin.get('profile') == slot.marker:
            return slot
    raise ValueError('Unknown preview helper slot')

def digest(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def requirement(identifier):
    if not any(identifier in [slot.helper, *slot.apps.values()] for slot in SLOTS):raise ValueError('Unknown preview identity')
    return 'identifier "'+identifier+'" and certificate leaf = H"'+CERT+'"'
def verify_requirement(file,identifier):
    expected=requirement(identifier)
    subprocess.run(['/usr/bin/codesign','--verify','--strict','-R='+expected,str(file)],check=True,capture_output=True,stdin=subprocess.DEVNULL)
    result=subprocess.run(['/usr/bin/codesign','-d','-r-',str(file)],check=True,capture_output=True,text=True,stdin=subprocess.DEVNULL)
    actual=[line.split('designated => ',1)[1]for line in (result.stdout+result.stderr).splitlines()if 'designated => 'in line]
    if len(actual)!=1 or re.sub(r'\s+','',actual[0])!=re.sub(r'\s+','',expected):raise ValueError('Preview designated requirement differs')

def selected(profile):
    return profile.get('schema')==3 and profile.get('identity',{}).get('scope')=='preview'
def validate_profile(profile):
    package_slot(profile)
    return profile

def source_hashes(root,slot=LEGACY):return {f:hashlib.sha256(swift_bytes(root,f,slot)).hexdigest() for f in SOURCES}
def helper_info(artifact,root,*,slot=LEGACY,verify_signature=True):
    artifact=Path(artifact)
    if artifact.is_symlink() or not artifact.is_dir():raise ValueError('Preview helper artifact unavailable')
    pin=json.loads((artifact/'preview-helper.json').read_text())
    if set(pin)!={'schema','profile','sha256','cdhash','sourceHashes'} or pin['schema']!=1 or pin['profile']!=slot.marker or pin['sourceHashes']!=source_hashes(root,slot):
        raise ValueError('Preview helper source/profile differs')
    file=artifact/'zer0-key-helper';info=file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or not info.st_mode & 0o100 or info.st_mode & 0o022:raise ValueError('Unsafe preview helper file')
    if digest(file)!=pin['sha256']:raise ValueError('Preview helper bytes differ')
    observed=key_helper_pin.code_signature(file.read_bytes())
    if observed!={'identifier':slot.helper,'cdhash':pin['cdhash'],'flags':key_helper_pin.REQUIRED_FLAGS}:raise ValueError('Preview helper signature identity differs')
    if verify_signature:
        verify_requirement(file,slot.helper)
    return pin

def verify_embedded(app,pin,*,verify_signature=True):
    slot=pin_slot(pin)
    app=Path(app);helpers=app/'Contents/Helpers';file=app/key_helper_pin.HELPER_RELATIVE
    if helpers.is_symlink() or sorted(p.name for p in helpers.iterdir())!=['zer0-key-helper']:raise ValueError('Unexpected preview helper directory')
    st=file.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or st.st_mode & 0o022 or not st.st_mode & 0o100:raise ValueError('Unsafe embedded preview helper')
    if digest(file)!=pin['sha256'] or key_helper_pin.code_signature(file.read_bytes())!={'identifier':slot.helper,'cdhash':pin['cdhash'],'flags':key_helper_pin.REQUIRED_FLAGS}:raise ValueError('Embedded preview helper differs')
    if verify_signature:verify_requirement(file,slot.helper)

def bundle_info(info,app_name,pin=None,*,slot=None):
    slot=slot or (pin_slot(pin) if pin else LEGACY)
    if app_name not in slot.apps or info.get('CFBundleVersion')!=slot.build:raise ValueError('Preview bundle profile mismatch')
    result=dict(info,CFBundleIdentifier=slot.apps[app_name],ZeroOSPreviewIdentity=slot.marker)
    if app_name=='ZER0.app':
        if pin is None:raise ValueError('Preview helper pin required')
        result['ZeroOSPreviewHelperCDHash']=pin['cdhash']
    return result

def build_helper(root,output,signer,*,slot=LEGACY):
    """Explicitly authorized signing only; never launches the helper or uses pairing keys."""
    root=Path(root);output=Path(output)
    if output.exists():raise ValueError('Fresh preview helper output required')
    if signer.public['certificateSHA1']!=CERT:raise ValueError('Preview certificate differs')
    signer.recheck();output.mkdir(parents=True)
    file=output/'zer0-key-helper'
    subprocess.run(['/usr/bin/xcrun','swiftc',*compile_flags(slot),'-swift-version','5','-O','-target','arm64-apple-macos13.0','-file-prefix-map',str(root)+'=.','-debug-prefix-map',str(root)+'=.','-module-name','ZER0PreviewKeyHelper','-module-cache-path',str(output/'cache'),*compile_inputs(root,SOURCES,slot,output),'-o',str(file)],check=True)
    signer.recheck()
    subprocess.run(['/usr/bin/codesign','--force','--sign',CERT,'--keychain',str(signer.keychain),'--timestamp=none','--options','runtime','--identifier',slot.helper,'--requirements','=designated => '+requirement(slot.helper),str(file)],check=True,stdin=subprocess.DEVNULL)
    observed=key_helper_pin.code_signature(file.read_bytes())
    pin={'schema':1,'profile':slot.marker,'sha256':digest(file),'cdhash':observed['cdhash'],'sourceHashes':source_hashes(root,slot)}
    (output/'preview-helper.json').write_text(json.dumps(pin,indent=2)+'\n')
    return helper_info(output,root,slot=slot)

def seal_pair(pair,signer):
    """Separate preview identities; never changes LocalSigner.APPLICATIONS or installed apps."""
    from local_signing import hardened_entitlements,verify_hardened
    pair=Path(pair)
    if pair.resolve()!=pair or pair==Path('/Applications') or Path('/Applications') in pair.parents:raise ValueError('Only an external uninstalled preview pair may be signed')
    manifest=json.loads((pair/'paired-build-manifest.json').read_text())
    slot=package_slot(manifest.get('releaseProfile',{}))
    root=Path(__file__).resolve().parents[1]
    if pin_slot(manifest['previewHelper'])!=slot or manifest.get('previewHelper',{}).get('sourceHashes')!=source_hashes(root,slot):raise ValueError('Preview helper source binding differs')
    verify_embedded(pair/'ZER0.app',manifest['previewHelper'])
    for name,identifier in slot.apps.items():
        app=pair/name;info=plistlib.loads((app/'Contents/Info.plist').read_bytes())
        if info.get('CFBundleIdentifier')!=identifier or info.get('ZeroOSPreviewIdentity')!=slot.marker or info.get('CFBundleVersion')!=slot.build:raise ValueError('Refusing non-preview signing target')
        policy=info.get('ZeroOSIdentity',{})
        if policy.get('scope')!='preview' or policy.get('namespace')!=slot.namespace:raise ValueError('Preview storage differs')
    if signer.public['certificateSHA1']!=CERT:raise ValueError('Preview signing certificate differs')
    for name,identifier in slot.apps.items():
        signer.recheck();app=pair/name
        extra=['--entitlements',str(hardened_entitlements(name))] if name=='ZER0.app' else []
        subprocess.run(['/usr/bin/codesign','--force','--sign',CERT,'--keychain',str(signer.keychain),'--timestamp=none','--options','runtime',*extra,'--requirements','=designated => '+requirement(identifier),str(app)],check=True,stdin=subprocess.DEVNULL)
        verify_requirement(app,identifier)
        verify_hardened(app)

    # Refresh evidence only after both outer seals and unchanged nested-helper proof.
    verify_embedded(pair/'ZER0.app',manifest['previewHelper'])
    from rollback_kit import inventory
    import importlib.util
    spec=importlib.util.spec_from_file_location('preview_viewer_inventory',root/'native/zer0/build-release.py')
    viewer=importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer)
    proof=json.loads((pair/'viewer-build-manifest.json').read_text())
    proof.update(files=viewer.file_inventory(pair/'ZER0.app'),signing='PREVIEW_LOCAL_CERTIFICATE_STRICT_PASS')
    (pair/'viewer-build-manifest.json').write_text(json.dumps(proof,indent=2)+'\n')
    manifest.update(previewSigned=True,controllerFiles=inventory(pair/'zeroOS.app'),controllerSignature='PREVIEW_LOCAL_CERTIFICATE_STRICT_PASS',viewerSignature='PREVIEW_LOCAL_CERTIFICATE_STRICT_PASS')
    (pair/'paired-build-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')

if __name__=='__main__':
    import argparse
    from local_signing import LocalSigner
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation',choices=['build-helper','build-coding-helper','build-first-user-helper','seal-pair'])
    parser.add_argument('--certificate-sha256',required=True)
    parser.add_argument('--target',type=Path,required=True)
    args=parser.parse_args()
    signer=LocalSigner(args.certificate_sha256)
    if args.operation!='seal-pair':build_helper(Path(__file__).resolve().parents[1],args.target,signer,slot={'build-coding-helper':CODING,'build-first-user-helper':FIRST_USER}.get(args.operation,LEGACY))
    else:seal_pair(args.target,signer)
