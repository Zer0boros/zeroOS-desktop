#!/usr/bin/env python3
"""Build an uninstalled local engineering pair. No app/service execution or installation."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
from desktop_release import assemble_release,write_release_inventory,verify_release,sha,write_json,RUN24_DIGEST,load_profile,validate_profile,native_identity_policy,verify_product_source,verify_qualified,validate_p3_package_input
from bundle_signing import seal_app,sections,verify_app
import key_helper_pin
import preview_identity

CONTROLLER_SOURCES=['native/zer0/PreviewProfile.swift','native/zer0/QualificationGuard.swift','native/zer0/ConnectionDiagnostics.swift','native/zer0/FrontendHost.swift','native/zer0/ReleaseLocation.swift','native/zer0/SessionHost.swift','native/zeroos/ControllerRelease.swift','native/zeroos/ControllerHost.swift','native/zeroos/OfflineRecovery.swift','native/zeroos/IdentitySetup.swift','native/zeroos/SetupRequest.swift','native/zeroos/HostEntryClient.swift','native/zeroos/RememberedKeys.swift','native/zeroos/ControllerStartup.swift','native/zeroos/ControllerPresentation.swift','native/zeroos/CoreIdentityView.swift','native/zeroos/PreviewBrowserProfile.swift','native/zeroos/BrowserHandoff.swift','native/zeroos/ControllerWindow.swift','native/zer0/InstallerQuitRequest.swift','native/zeroos/InstallerQuitRequirement.swift','native/zeroos/ControllerApp.swift']
CONTROLLER_SOURCES += ['native/zer0/FrontendServer.swift','native/zeroos/ControllerLockLease.swift','native/zeroos/InstalledMaintenance.swift']

def first_user_python_team(slot, qualified, profile, signing):
    """Only the disposable first-user controller can use a separate runtime signer."""
    if slot != preview_identity.FIRST_USER:
        if signing is not None:
            raise ValueError('A preview runtime signer requires the first-user slot')
        return None
    if signing is None:
        raise ValueError('First-user preview requires the independent runtime signing descriptor')
    from installer_owned_signed_python import measure_signed_python
    binding = measure_signed_python(qualified, signing)
    if binding != profile.get('ownedPython'):
        raise ValueError('First-user preview Python differs from the verified signed runtime')
    return binding['team']


def compile_controller(executable,cache=None,*,preview=False,preview_python_team=None):
    with tempfile.TemporaryDirectory(prefix='zeroos-controller-build-') as temporary:
        cache=Path(cache).resolve() if cache else Path(temporary)/'module-cache'
        runtime_flags = []
        if preview == preview_identity.FIRST_USER:
            if not isinstance(preview_python_team, str) or not re.fullmatch('[A-Z0-9]{10}', preview_python_team):
                raise ValueError('First-user preview requires the verified runtime team')
            policy = Path(temporary)/'FirstUserPythonSigner.swift'
            policy.write_text('enum FirstUserPythonSigner { static let team = "'+preview_python_team+'" }\n')
            runtime_flags = ['-D', 'ZEROOS_FIRST_USER_RUNTIME', str(policy)]
        elif preview_python_team is not None:
            raise ValueError('Unexpected first-user runtime team')
        subprocess.run(['/usr/bin/xcrun','swiftc','-swift-version','5','-O','-target','arm64-apple-macos13.0',*preview_identity.compile_flags(preview),*runtime_flags,'-module-name','ZeroOSController','-module-cache-path',str(cache),'-file-prefix-map',str(ROOT)+'=.','-debug-prefix-map',str(ROOT)+'=.','-framework','AppKit','-framework','QuartzCore','-framework','LocalAuthentication',*preview_identity.compile_inputs(ROOT,CONTROLLER_SOURCES,preview,temporary),'-o',str(executable)],check=True)

def build_icon(proof,icns,cache=None):
    spec=importlib.util.spec_from_file_location('qualified_icon_tools',ROOT/'native/zer0/build-release.py')
    tools=importlib.util.module_from_spec(spec);spec.loader.exec_module(tools)
    proof=Path(proof);proof.mkdir(parents=True)
    shutil.copy2(ROOT/'native/zeroos/assets/zeroOS-icon.svg',proof/'zeroOS-icon.svg')
    with tempfile.TemporaryDirectory(prefix='zeroos-icon-tools-') as temporary:
        work=Path(temporary)
        tools.compile_swift(['assets/render-icon.swift'],work/'render',Path(cache).resolve() if cache else work/'cache','ZeroOSIcon',['AppKit'])
        subprocess.run([str(work/'render'),str(proof/'zeroOS-icon.svg'),str(proof/'zeroOS-1024.png')],check=True)
        iconset=proof/'zeroOS.iconset';iconset.mkdir()
        for name,size in tools.ICON_ENTRIES.items():
            subprocess.run([str(work/'render'),str(proof/'zeroOS-1024.png'),str(iconset/name),str(size)],check=True)
        tools.write_icns(iconset,Path(icns))
        tools.verify_icns(icns)
    shutil.copy2(icns,proof/'zeroOS.icns')

def refresh_native(pair,viewer_package,output,cache=None):
    """Copy qualified artifacts exactly; rebuild only controller presentation/icon."""
    pair=Path(pair).resolve(strict=True);viewer_package=Path(viewer_package).resolve(strict=True);output=Path(output).resolve()
    if output.exists() or output==ROOT or ROOT in output.parents:raise ValueError('Fresh external output required')
    original_controller=pair/'zeroOS.app';viewer=viewer_package/'ZER0.app'
    config=json.loads((original_controller/'Contents/Resources/zeroos-controller.json').read_text())
    if config.get('schema')!=1 or config.get('frontendDigest')!=RUN24_DIGEST or config.get('layout')!='paired-sibling':raise ValueError('Controller compatibility mismatch')
    release_id=config['releaseID']
    if not isinstance(release_id,str) or not release_id or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-' for c in release_id):raise ValueError('Invalid sibling release ID')
    release=pair/'releases'/release_id
    verified=verify_release(release,pair/'release-inventory.json')
    if sha(release/'backend-release.json')!=config['backendManifestSha256']:raise ValueError('Backend binding mismatch')
    inventory=json.loads((viewer_package/'export-inventory.json').read_text())
    listed={name[len('ZER0.app/'):]:entry for name,entry in inventory['files'].items() if name.startswith('ZER0.app/')}
    actual={str(p.relative_to(viewer)) for p in viewer.rglob('*') if p.is_file()}
    if actual!=set(listed) or any(p.is_symlink() for p in viewer.rglob('*')):raise ValueError('Viewer inventory mismatch')
    for name,entry in listed.items():
        p=viewer/name
        if sha(p)!=entry['sha256'] or p.stat().st_size!=entry['bytes'] or p.stat().st_mode & 0o777!=entry['mode']:raise ValueError('Viewer bytes/modes mismatch')
    viewer_config=json.loads((viewer/'Contents/Resources/zer0-release.json').read_text())
    if viewer_config!={'schema':2,'releaseID':'zer0-run24-20261009','frontendDigest':RUN24_DIGEST}:raise ValueError('Viewer compatibility mismatch')
    from bundle_signing import verify_app
    verify_app(original_controller);verify_app(viewer)
    output.mkdir(parents=True)
    destination=output/'releases'/release_id
    shutil.copytree(release,destination,symlinks=True)
    shutil.copy2(pair/'release-inventory.json',output/'release-inventory.json')
    app=output/'zeroOS.app';shutil.copytree(original_controller,app)
    compile_controller(app/'Contents/MacOS/zeroOS',cache)
    build_icon(output/'icon-proof',app/'Contents/Resources/zeroOS.icns',cache)
    seal_app(app)
    shutil.copytree(viewer,output/'ZER0.app');verify_app(output/'ZER0.app') # No viewer reseal.
    if sections(viewer/'Contents/MacOS/ZER0')!=sections(output/'ZER0.app/Contents/MacOS/ZER0'):raise ValueError('Viewer section mismatch')
    for name,entry in listed.items():
        copied=output/'ZER0.app'/name
        if sha(copied)!=entry['sha256'] or copied.stat().st_mode & 0o777!=entry['mode']:raise ValueError('Viewer changed during copy')
    copied=verify_release(destination,output/'release-inventory.json')
    if copied!=verified:raise ValueError('Copied release differs')
    for relative in ['Contents/Info.plist','Contents/Resources/zeroos-controller.json']:
        if (app/relative).read_bytes()!=(original_controller/relative).read_bytes():raise ValueError('Controller binding/identity changed')
    previous=json.loads((pair/'paired-build-manifest.json').read_text())
    manifest=dict(previous,sourceBase=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),controllerSourceHashes={p:sha(ROOT/p) for p in CONTROLLER_SOURCES},
                  assemblyMethod='Native-only refresh; exact Run26 release and sealed Run29 viewer copy',viewerFiles=listed,viewerOriginalFiles=listed,viewerSectionsUnchanged=sections(viewer/'Contents/MacOS/ZER0'),viewerSourceCheckpoint=inventory['sourceCommit'],releaseVerification=copied,
                  controllerSignature='LOCAL_ADHOC_STRICT_PASS',viewerSignature='EXACT_RUN29_LOCAL_ADHOC_STRICT_PASS',notarization='NOT RUN',runtimeExecution='NOT RUN',
                  controllerIconSourceSha256=sha(ROOT/'native/zeroos/assets/zeroOS-icon.svg'))
    write_json(output/'paired-build-manifest.json',manifest)
    return output

def build(qualified,run24,output,release_id):
    output=Path(output).resolve();qualified=Path(qualified).resolve(strict=True);run24=Path(run24).resolve(strict=True)
    if output.exists() or output==ROOT or ROOT in output.parents:raise ValueError('Fresh external output required')
    original_viewer=run24/'ZER0.app'
    viewer_config=json.loads((original_viewer/'Contents/Resources/zer0-release.json').read_text())
    if viewer_config!={'schema':2,'releaseID':'zer0-run24-20261009','frontendDigest':RUN24_DIGEST}:raise ValueError('Exact accepted Run24 viewer identity required')
    # Verify every original viewer byte before copying; metadata is bound by the accepted Run24 export.
    original_inventory=json.loads((run24/'app-manifest.json').read_text())['files']
    if set(str(p.relative_to(original_viewer)) for p in original_viewer.rglob('*') if p.is_file())!=set(original_inventory):raise ValueError('Original viewer inventory differs')
    for relative,entry in original_inventory.items():
        path=original_viewer/relative
        if sha(path)!=entry['sha256'] or path.stat().st_size!=entry['size']:raise ValueError('Original viewer bytes differ')
    output.mkdir(parents=True)
    release=output/'releases'/release_id
    binding=assemble_release(ROOT,qualified,run24/'matched-frontend',release,release_id)
    release_inventory=write_release_inventory(release,output/'release-inventory.json')
    app=output/'zeroOS.app';mac=app/'Contents/MacOS';resources=app/'Contents/Resources';mac.mkdir(parents=True);resources.mkdir()
    info={'CFBundleIdentifier':'local.zeroos.controller.development','CFBundleName':'zeroOS','CFBundleDisplayName':'zeroOS','CFBundleExecutable':'zeroOS','CFBundlePackageType':'APPL','CFBundleVersion':'25','CFBundleShortVersionString':'0.1','CFBundleIconFile':'zeroOS.icns','LSMinimumSystemVersion':'13.0','NSPrincipalClass':'NSApplication','NSHighResolutionCapable':True}
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    write_json(resources/'zeroos-controller.json',{'schema':1,'releaseID':release_id,'backendManifestSha256':binding['backendManifestSha256'],'frontendDigest':RUN24_DIGEST,'layout':'paired-sibling'})
    compile_controller(mac/'zeroOS')
    build_icon(output/'icon-proof',resources/'zeroOS.icns')
    viewer=output/'ZER0.app';shutil.copytree(original_viewer,viewer)
    before=sections(original_viewer/'Contents/MacOS/ZER0')
    seal_app(app);seal_app(viewer)
    after=sections(viewer/'Contents/MacOS/ZER0')
    if before!=after:raise ValueError('Resealing changed accepted viewer sections')
    for relative in ['Contents/Info.plist','Contents/Resources/zer0-release.json','Contents/Resources/ZER0.icns']:
        if (viewer/relative).read_bytes()!=(original_viewer/relative).read_bytes():raise ValueError('Resealing changed accepted viewer resources')
    if set(str(p.relative_to(viewer)) for p in viewer.rglob('*') if p.is_file())!=set(original_inventory)|{'Contents/_CodeSignature/CodeResources'}:raise ValueError('Viewer contains unexpected runtime capability')
    checked=verify_release(release,output/'release-inventory.json')
    manifest={'schema':1,**binding,'releaseInventoryDigest':release_inventory['digest'],'releaseVerification':checked,'controllerSourceHashes':{p:sha(ROOT/p) for p in CONTROLLER_SOURCES},'viewerOriginalFiles':original_inventory,'viewerSectionsUnchanged':before,'controllerSignature':'LOCAL_ADHOC_STRICT_PASS','viewerSignature':'LOCAL_ADHOC_STRICT_PASS','notarization':'NOT RUN','runtimeExecution':'NOT RUN; isolated fixture qualification is recorded separately','layout':'zeroOS.app / ZER0.app / releases/<releaseID>, relocate together','qualifiedRun20Root':str(qualified),'sourceBase':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()}
    write_json(output/'paired-build-manifest.json',manifest)
    return output

# Equal to ZEROOS_MACOS_FLOOR_TEXT in InstallerEntryActions.h (205 X31, checked by a test).
PUBLIC_MACOS_FLOOR = '26.2'

def public_macos_minimum(profile):
    # Historical/preview profiles can have larger numeric build identifiers.
    # A public profile is login-bound at Setup and has already been validated.
    identity = profile.get('identity', {})
    if (identity.get('binding') == 'login-record-v1' and identity.get('scope') == 'production'
            and int(profile['buildVersion']) >= 69204):
        return PUBLIC_MACOS_FLOOR
    return None

def verify_matched_pair(pair,profile,*,require_signed_preview=False,expected=None):
    """Explicit trusted source-bound profile, never inferred from current assets.

    With `expected` (the independent Developer ID line) only a stage-4 production pair is accepted."""
    pair=Path(pair).resolve(strict=True);profile=validate_profile(profile)
    slot=preview_identity.package_slot(profile) if preview_identity.selected(profile) else None
    release=pair/'releases'/profile['releaseID']
    result=verify_release(release,pair/'release-inventory.json',profile=profile)
    manifest=json.loads((pair/'paired-build-manifest.json').read_text())
    if require_signed_preview and (slot is None or manifest.get('previewSigned') is not True):
        raise ValueError('A signed matched preview is required')
    if manifest.get('releaseProfile')!=profile or manifest.get('productSourceCommit')!=profile['productCommit'] or manifest.get('productSourceTree')!=profile['productTree']:
        raise ValueError('Paired source/profile binding mismatch')
    production=_production_evidence(manifest,profile,expected) if expected is not None else None # `expected` is reused below for the binding
    expected={'schema':1,'releaseID':profile['releaseID'],'backendManifestSha256':sha(release/'backend-release.json'),'frontendDigest':profile['frontendDigest'],'layout':'paired-sibling'}
    if profile['schema']==3:expected.update(schema=3,runtimeInventorySha256=sha(release.parent/(profile['releaseID']+'.inventory.json')),controllerIntentsSha256=sha(release/'scripts/controller_intents.py'),controllerStartupSha256=sha(release/'scripts/controller_startup.py'))
    controller=pair/'zeroOS.app';viewer=pair/'ZER0.app'
    if production:
        files=production_controller_files(pair,profile,production['line'],production['minimumEngine'])
        if any((controller/name).read_bytes()!=raw for name,raw in files.items()):raise ValueError('Controller binding mismatch')
    elif json.loads((controller/'Contents/Resources/zeroos-controller.json').read_text())!=expected:raise ValueError('Controller binding mismatch')
    if json.loads((viewer/'Contents/Resources/zer0-release.json').read_text())!={'schema':2,'releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest']}:raise ValueError('Viewer binding mismatch')
    for app,identifier in [(controller,'local.zeroos.controller.development'),(viewer,'local.zeroos.zer0.development')]:
        info=plistlib.loads((app/'Contents/Info.plist').read_bytes())
        if slot:identifier=slot.apps[app.name]
        if production:identifier=dict(production['line'].identifiers)[app.name]
        if info.get('CFBundleIdentifier')!=identifier or info.get('CFBundleVersion')!=profile['buildVersion']:raise ValueError('Bundle version identity mismatch')
        floor = public_macos_minimum(profile)
        if floor and info.get('LSMinimumSystemVersion') != floor:
            raise ValueError('Public app macOS requirement differs')
        if profile['schema']==2 and info.get('ZeroOSQualification')!=profile['qualification']:raise ValueError('Native qualification account binding differs')
        if profile['schema']==3 and info.get('ZeroOSIdentity')!=native_identity_policy(profile['identity']):raise ValueError('Native required Identity binding differs')
        verify_app(app)
        if production:verify_production_app(app,app.name,production['line'])
        if preview_identity.selected(profile) and manifest.get('previewSigned') is True:
            from local_signing import verify_hardened
            preview_identity.verify_requirement(app,identifier)
            verify_hardened(app)
    if preview_identity.selected(profile):
        pin=manifest.get('previewHelper',{})
        if preview_identity.pin_slot(pin)!=slot or pin.get('sourceHashes')!=preview_identity.source_hashes(ROOT,slot):raise ValueError('Preview helper source binding differs')
        preview_identity.verify_embedded(viewer,pin)
        for app in [controller,viewer]:
            info=plistlib.loads((app/'Contents/Info.plist').read_bytes())
            if info.get('ZeroOSPreviewIdentity')!=slot.marker:raise ValueError('Preview marker differs')
            if app==viewer and info.get('ZeroOSPreviewHelperCDHash')!=pin['cdhash']:raise ValueError('Preview helper native pin differs')
    if production:
        import installer_official_helper_pin as official_helper
        official_helper.verify_viewer_helper(viewer,production['pin'],production['line'])
    viewer_manifest=json.loads((pair/'viewer-build-manifest.json').read_text())
    spec=importlib.util.spec_from_file_location('sealed_viewer_inventory',ROOT/'native/zer0/build-release.py')
    viewer_tools=importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer_tools)
    if production:_release_signing_matches(viewer_manifest,production['line'],viewer_tools)
    signing=PRODUCTION_SIGNATURE if production else ('PREVIEW_LOCAL_CERTIFICATE_STRICT_PASS' if preview_identity.selected(profile) and manifest.get('previewSigned') is True else 'LOCAL_ADHOC_STRICT_PASS; no Developer ID signing or notarization')
    if viewer_manifest['files']!=viewer_tools.file_inventory(viewer) or viewer_manifest['signing']!=signing:raise ValueError('Final sealed viewer evidence mismatch')
    if viewer_manifest['sectionsUnchanged']!=sections(viewer/'Contents/MacOS/ZER0'):raise ValueError('Viewer section evidence mismatch')
    if any(sha(release/path)!=digest for path,digest in manifest['sourceHashes'].items()):raise ValueError('Build source inventory changed')
    return result

# Stage 4 of the release (REV5 section 1, L3): Developer ID seal of both product apps over a matched pair built
# above. The previously signed K1 helper (stage 2) is inserted byte-exact before the parent seal; the runtime with
# the owned Python is never touched. Only existing verifiers judge the result. Preview and local paths are unchanged.
PRODUCTION_SIGNATURE='DEVELOPER_ID_STRICT_PASS'
PRODUCTION_APPS=('zeroOS.app','ZER0.app')

def _production_line(expected,profile):
    """Independent Developer ID line whose team is the release team; production profiles only."""
    from installer_public_signing import require_public_line
    expected=require_public_line(expected)
    owned=profile.get('ownedPython')
    if profile['schema']!=3 or preview_identity.selected(profile) or profile['identity'].get('scope')!='production':
        raise ValueError('Developer ID app signing requires a production release profile')
    if not isinstance(owned,dict) or owned.get('team')!=expected.team:
        raise ValueError('The signing team differs from the release team')
    return expected

def production_seal_command(app,role,expected,identity):
    """Exact codesign call for one product app. The identity is the certificate SHA-1 given at run time."""
    from installer_signing_trust import official_requirement
    from local_signing import hardened_entitlements
    if type(identity) is not str or not re.fullmatch('[0-9A-Fa-f]{40}',identity):
        raise ValueError('Production signing needs the Developer ID certificate SHA-1, never ad-hoc or a name')
    if role not in PRODUCTION_APPS:raise ValueError('Not a product app role')
    entitlements=['--entitlements',str(hardened_entitlements(role))] if role=='ZER0.app' else []
    return ['/usr/bin/codesign','--force','--sign',identity,'--timestamp','--options','runtime',*entitlements,
            '--requirements','=designated => '+official_requirement(expected,role),str(app)]

def _seal(command):
    # The Owner chooses Allow at the Keychain prompt for his Developer ID key.
    subprocess.run(command,check=True,stdin=subprocess.DEVNULL,timeout=1800)

def verify_production_app(app,role,expected):
    """The installed package reader's own app check: team requirement, strict seal, runtime flag, entitlements."""
    import installer_official_package as reader
    app=Path(app).absolute()
    if app.name!=role or role not in PRODUCTION_APPS:raise ValueError('Product app role differs')
    reader._verify_app_signature(app,expected,expected)
    require_secure_timestamp(app)

def require_secure_timestamp(app):
    """REV5 9.2: an official seal carries Apple's secure timestamp, as codesign itself reports it."""
    shown=subprocess.run(['/usr/bin/codesign','--display','--verbose=2',str(app)],capture_output=True,text=True,check=True,
                         stdin=subprocess.DEVNULL,timeout=30,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    if len(re.findall(r'^Timestamp=\S',shown.stdout+shown.stderr,re.M))!=1:
        raise ValueError('The app seal has no secure Apple timestamp')

_CONTROLLER_FILE='Contents/Resources/zeroos-controller.json'
_CUTOVER_FILE='Contents/Resources/zeroos-cutover.json'

def production_controller_files(pair,profile,expected,minimum_engine):
    """Installed controller binding and schema-2 cutover, the exact bytes the package reader regenerates."""
    from installed_controller_handoff import decode_official_cutover_binding
    from native_installation import encoded
    release=Path(pair)/'releases'/profile['releaseID'];inventory=sha(Path(pair)/'release-inventory.json')
    if sha(release/'scripts/controller_intents.py')!=profile['controllerIntentsSha256']:raise ValueError('Controller intents differ from the release profile')
    config={'schema':2,'layout':'application-support','releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest'],
            'runtimeInventorySha256':inventory,'backendManifestSha256':sha(release/'backend-release.json'),
            'controllerIntentsSha256':profile['controllerIntentsSha256'],'controllerStartupSha256':sha(release/'scripts/controller_startup.py')}
    cutover=encoded({'schema':2,'releaseID':profile['releaseID'],'inventorySHA256':inventory,'frontendDigest':profile['frontendDigest'],
                     'qualification':False,'issuer':{'identifier':dict(expected.identifiers)['issuer'],'minimumEngine':minimum_engine}})
    decode_official_cutover_binding(cutover) # The controller's own check, including the minimumEngine range.
    return {_CONTROLLER_FILE:encoded(config),_CUTOVER_FILE:cutover}

def _production_evidence(manifest,profile,expected):
    expected=_production_line(expected,profile)
    import installer_official_helper_pin as official_helper
    from installer_maintenance_engine import canonical
    signing=manifest.get('productionSigning')
    if (not isinstance(signing,dict) or set(signing)!={'team','identifiers','keyHelper','sealedFrom','minimumEngine'} or signing['team']!=expected.team
            or signing['identifiers']!={app:dict(expected.identifiers)[app] for app in PRODUCTION_APPS}
            or manifest.get('controllerSignature')!=PRODUCTION_SIGNATURE or manifest.get('viewerSignature')!=PRODUCTION_SIGNATURE):
        raise ValueError('Production signing evidence differs')
    official_helper._pin(canonical(signing['keyHelper']),expected)
    return {'line':expected,'pin':signing['keyHelper'],'minimumEngine':signing['minimumEngine']}

def _signed_helper(viewer,pin):
    """Stage-2 K1 helper and lock: exact bytes, signature and lock named by its pin."""
    import installer_official_helper_pin as official_helper
    helpers=Path(viewer)/'Contents/Helpers';name=Path(key_helper_pin.HELPER_RELATIVE).name
    if helpers.is_symlink() or sorted(p.name for p in helpers.iterdir())!=[name]:raise ValueError('The signed helper staging differs')
    fd=os.open(helpers/name,os.O_RDONLY|os.O_NOFOLLOW)
    try:raw=official_helper._check_file(fd,pin)
    finally:os.close(fd)
    if key_helper_pin.code_signature(raw)!={'identifier':pin['identifier'],'cdhash':pin['cdhash'],'flags':pin['codeDirectoryFlags']}:
        raise ValueError('The signed helper differs from its pin')
    lock=(Path(viewer)/'Contents/Resources'/official_helper.COMPONENT_RESOURCE).read_bytes()
    component=official_helper.read_component(lock)
    if hashlib.sha256(lock).hexdigest()!=pin['componentLockSHA256'] or component.sha256!=pin['sha256'] or component.generation!=pin['helperVersion']:
        raise ValueError('The signed helper lock differs from its pin')
    return raw,lock

def _runtime_digest(pair):
    from rollback_kit import inventory,inventory_digest
    return inventory_digest(inventory(pair/'releases')),sha(pair/'release-inventory.json')

def _release_signing_matches(viewer_manifest,expected,viewer_tools):
    # H1: installed ZER0 requires the K1 helper of the team compiled in by build_release(signing_team=...).
    generated=hashlib.sha256(viewer_tools.release_signing_source(expected.team)).hexdigest()
    if viewer_manifest.get('releaseSigning')!={'team':expected.team,'generatedSha256':generated}:
        raise ValueError('ZER0 was not compiled for the signing team')

def seal_production(pair,output,profile,*,expected,identity,helper_viewer,helper_pin,minimum_engine,enrollment_profile=None):
    """Stage 4 producer. `pair`: a matched pair from build_matched (ad-hoc, verified here). `output`: fresh folder.
    `profile`: the release profile (dict). `expected`: the independent Developer ID line. `identity`: certificate
    SHA-1. `helper_viewer`/`helper_pin`: stage-2 viewer staging and its schema-2 helper pin. `minimum_engine`: the
    approved release input written into the cutover before the single seal. Returns stage evidence."""
    import installer_official_helper_pin as official_helper
    from installer_maintenance_engine import canonical
    from rollback_kit import inventory
    profile=validate_profile(profile);expected=_production_line(expected,profile)
    for role in PRODUCTION_APPS:production_seal_command(Path(role),role,expected,identity)
    pin=official_helper._pin(canonical(helper_pin),expected)
    pair=Path(pair).resolve(strict=True);output=Path(output).resolve()
    if output.exists() or output==ROOT or ROOT in output.parents:raise ValueError('Fresh external output required')
    spec=importlib.util.spec_from_file_location('production_viewer_inventory',ROOT/'native/zer0/build-release.py')
    viewer_tools=importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer_tools)
    _release_signing_matches(json.loads((pair/'viewer-build-manifest.json').read_text()),expected,viewer_tools)
    raw,lock=_signed_helper(Path(helper_viewer).resolve(strict=True),pin)
    verified=verify_matched_pair(pair,profile)
    files=production_controller_files(pair,profile,expected,minimum_engine)
    for role in PRODUCTION_APPS:
        if plistlib.loads((pair/role/'Contents/Info.plist').read_bytes()).get('CFBundleIdentifier')!=dict(expected.identifiers)[role]:
            raise ValueError('App identifier differs from the signing line')
    runtime=_runtime_digest(pair)
    from installer_release_freeze import copy_stage_tree
    copy_stage_tree(pair,output)
    viewer=output/'ZER0.app';helper=viewer/key_helper_pin.HELPER_RELATIVE;resource=viewer/'Contents/Resources'/official_helper.COMPONENT_RESOURCE
    if os.path.lexists(resource) or sorted(p.name for p in helper.parent.iterdir())!=[helper.name]:raise ValueError('Viewer helper layout differs')
    helper.unlink();helper.write_bytes(raw);helper.chmod(0o755);resource.write_bytes(lock)
    if os.path.lexists(output/'zeroOS.app'/_CUTOVER_FILE):raise ValueError('Controller already carries a cutover binding')
    for name,content in files.items():(output/'zeroOS.app'/name).write_bytes(content)
    if int(profile['buildVersion']) >= 69209:
        if enrollment_profile is None:
            raise ValueError('The production controller needs its enrollment reader profile')
        from installer_release_enrollment_reader import build as build_enrollment_reader
        build_enrollment_reader(ROOT, output/'zeroOS.app', expected=expected, identity=identity,
                                profile=enrollment_profile, build=profile['buildVersion'],
                                minimum=public_macos_minimum(profile) or '13.0')
    before={role:((output/role/'Contents/Info.plist').read_bytes(),sections(output/role/'Contents/MacOS'/Path(role).stem)) for role in PRODUCTION_APPS}
    for role in PRODUCTION_APPS:_seal(production_seal_command(output/role,role,expected,identity))
    for role in PRODUCTION_APPS:
        verify_production_app(output/role,role,expected)
        if before[role]!=((output/role/'Contents/Info.plist').read_bytes(),sections(output/role/'Contents/MacOS'/Path(role).stem)):
            raise ValueError('Sealing changed app contents')
    if helper.read_bytes()!=raw or key_helper_pin.code_signature(helper.read_bytes())['cdhash']!=pin['cdhash']:
        raise ValueError('The parent seal changed the signed helper')
    official_helper.verify_viewer_helper(viewer,pin,expected)
    if _runtime_digest(output)!=runtime:raise ValueError('The runtime changed during app sealing')
    viewer_manifest=json.loads((output/'viewer-build-manifest.json').read_text())
    viewer_manifest.update(files=viewer_tools.file_inventory(viewer),sectionsUnchanged=before['ZER0.app'][1],signing=PRODUCTION_SIGNATURE)
    write_json(output/'viewer-build-manifest.json',viewer_manifest)
    manifest=json.loads((output/'paired-build-manifest.json').read_text())
    manifest.update(controllerFiles=inventory(output/'zeroOS.app'),controllerSignature=PRODUCTION_SIGNATURE,viewerSignature=PRODUCTION_SIGNATURE,
                    productionSigning={'team':expected.team,'identifiers':{role:dict(expected.identifiers)[role] for role in PRODUCTION_APPS},
                                       'keyHelper':pin,'sealedFrom':sha(pair/'paired-build-manifest.json'),'minimumEngine':minimum_engine})
    write_json(output/'paired-build-manifest.json',manifest)
    if verify_matched_pair(output,profile,expected=expected)!=verified or manifest.get('releaseVerification')!=verified:
        raise ValueError('The release verification changed during app sealing')
    return {'matchedManifestSha256':sha(output/'paired-build-manifest.json'),'runtimeInventorySha256':runtime[1],
            'team':expected.team,'keyHelper':pin['sha256']+':'+pin['cdhash'],'minimumEngine':minimum_engine}

def build_matched(qualified,output,profile_path,cache=None,*,preview_helper=None,personal_caddy=None,p3_artifacts=None,signing_team=None,preview_runtime_signing=None):
    profile=load_profile(profile_path);output=Path(output).resolve()
    if signing_team is not None and (preview_identity.selected(profile) or preview_helper is not None):raise ValueError('Preview builds never take a release signing team')
    preview=preview_identity.package_slot(profile) if preview_identity.selected(profile) else None
    if preview:
        preview_identity.validate_profile(profile)
        if preview_helper is None:raise ValueError('Preview requires separately signed source-bound helper')
        preview_pin=preview_identity.helper_info(preview_helper,ROOT,slot=preview)
    elif preview_helper is not None:raise ValueError('Preview helper forbidden in installed profile')
    if output.exists() or output==ROOT or ROOT in output.parents:raise ValueError('Fresh external output required')
    product_hashes=verify_product_source(ROOT,profile)
    validate_p3_package_input(ROOT,product_hashes,profile,p3_artifacts)
    qualified=verify_qualified(qualified,profile=profile)
    preview_python_team=first_user_python_team(preview,qualified,profile,preview_runtime_signing)
    from owned_runtime import resolve_owned_node
    from frontend_resources import write_manifest,verify_frontend
    spec=importlib.util.spec_from_file_location('matched_viewer_builder',ROOT/'native/zer0/build-release.py')
    viewer_tools=importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer_tools)
    with tempfile.TemporaryDirectory(prefix='zeroos-matched-build-') as temporary:
        work=Path(temporary).resolve()
        for name in ('home','tmp','vite-cache'):(work/name).mkdir()
        env=dict(os.environ,HOME=str(work/'home'),TMPDIR=str(work/'tmp')+'/',ZEROOS_VALIDATE_SAFE_BUILD_OUTDIR=str(work/'frontend'),ZEROOS_VALIDATE_SAFE_VITE_CACHE=str(work/'vite-cache'))
        subprocess.run([resolve_owned_node(qualified),str(ROOT/'scripts/validate-safe-build.mjs'),'--configLoader=native'],cwd=ROOT,env=env,check=True)
        built=write_manifest(work/'frontend')
        verify_frontend(work/'frontend/manifest.json',profile['frontendDigest'])
        floor = public_macos_minimum(profile)
        viewer=viewer_tools.build_release(work/'frontend',work/'viewer',profile['releaseID'],
            build_version=profile['buildVersion'],preview_helper=preview_helper,minimum_macos=floor or '13.0',
            **({'signing_team':signing_team} if signing_team is not None else {}))
        output.mkdir(parents=True)
        release=output/'releases'/profile['releaseID']
        binding=assemble_release(ROOT,qualified,work/'frontend',release,profile['releaseID'],profile=profile,personal_caddy=personal_caddy,p3_artifacts=p3_artifacts)
        inventory=write_release_inventory(release,output/'release-inventory.json')
        _matched_apps(output,release,profile,binding,inventory,viewer,viewer_tools,cache,profile_path=profile_path,
                      built=built,preview=preview,preview_pin=preview_pin if preview else None,preview_python_team=preview_python_team)
    return output

def _matched_apps(output,release,profile,binding,inventory,viewer,viewer_tools,cache,*,profile_path,built,preview=None,preview_pin=None,preview_python_team=None):
    """App-building portion of a matched pair: both apps over the runtime already at `release`, with its assembly
    `binding` and `inventory` (output/release-inventory.json). Never assembles or changes the runtime."""
    from rollback_kit import inventory as sealed_inventory
    floor = public_macos_minimum(profile)
    app=output/'zeroOS.app';mac=app/'Contents/MacOS';resources=app/'Contents/Resources';mac.mkdir(parents=True);resources.mkdir()
    info={'CFBundleIdentifier':'local.zeroos.controller.development','CFBundleName':'zeroOS','CFBundleDisplayName':'zeroOS','CFBundleExecutable':'zeroOS','CFBundlePackageType':'APPL','CFBundleVersion':profile['buildVersion'],'CFBundleShortVersionString':'0.1','CFBundleIconFile':'zeroOS.icns','LSMinimumSystemVersion':'13.0','NSPrincipalClass':'NSApplication','NSHighResolutionCapable':True}
    if profile['schema']==2:info['ZeroOSQualification']=profile['qualification']
    if profile['schema']==3:
        identity_fields = {'ZeroOSIdentity':native_identity_policy(profile['identity'])}
        if floor:
            identity_fields['LSMinimumSystemVersion'] = floor
        info.update(identity_fields)
    if preview:info=preview_identity.bundle_info(info,'zeroOS.app',slot=preview)
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    if profile['schema']==2:
        viewer_info=plistlib.loads((viewer/'Contents/Info.plist').read_bytes());viewer_info['ZeroOSQualification']=profile['qualification']
        (viewer/'Contents/Info.plist').write_bytes(plistlib.dumps(viewer_info))
    controller_binding={'schema':1,'releaseID':profile['releaseID'],'backendManifestSha256':binding['backendManifestSha256'],'frontendDigest':profile['frontendDigest'],'layout':'paired-sibling'}
    if profile['schema']==3:
        viewer_info=plistlib.loads((viewer/'Contents/Info.plist').read_bytes());viewer_info.update(identity_fields);(viewer/'Contents/Info.plist').write_bytes(plistlib.dumps(viewer_info))
        proof=release.parent/(profile['releaseID']+'.inventory.json');shutil.copy2(output/'release-inventory.json',proof)
        controller_binding.update(schema=3,runtimeInventorySha256=sha(proof),controllerIntentsSha256=sha(release/'scripts/controller_intents.py'),controllerStartupSha256=sha(release/'scripts/controller_startup.py'))
    write_json(resources/'zeroos-controller.json',controller_binding)
    compile_controller(mac/'zeroOS',cache,preview=preview,preview_python_team=preview_python_team);build_icon(output/'icon-proof',resources/'zeroOS.icns',cache)
    before=sections(viewer/'Contents/MacOS/ZER0')
    shutil.copytree(viewer,output/'ZER0.app');seal_app(app);seal_app(output/'ZER0.app')
    if preview:preview_identity.verify_embedded(output/'ZER0.app',preview_pin)
    else:key_helper_pin.verify_app_helper(output/'ZER0.app',key_helper_pin.committed_pin(ROOT),codesign=True) # Parent seal must not touch the helper.
    if before!=sections(output/'ZER0.app/Contents/MacOS/ZER0'):raise ValueError('Viewer sections changed during sealing')
    viewer_manifest=json.loads((viewer.parent/'release-build-manifest.json').read_text())
    viewer_manifest.update(compilerSignedFiles=viewer_manifest['files'],files=viewer_tools.file_inventory(output/'ZER0.app'),sectionsUnchanged=before,signing='LOCAL_ADHOC_STRICT_PASS; no Developer ID signing or notarization')
    write_json(output/'viewer-build-manifest.json',viewer_manifest)
    manifest={'schema':1,**binding,'releaseInventoryDigest':inventory['digest'],'controllerSourceHashes':{p:sha(ROOT/p) for p in CONTROLLER_SOURCES},'viewerSourceHashes':{('native/zer0/'+p):sha(ROOT/'native/zer0'/p) for p in viewer_tools.APP_SOURCES},'packagingSourceHashes':{p:sha(ROOT/p) for p in ['scripts/desktop_release.py','native/zeroos/build-paired.py','native/zer0/build-release.py']},'releaseProfileSha256':sha(profile_path),'frontendResourceCount':len(built['files']),'controllerSignature':'LOCAL_ADHOC_STRICT_PASS','viewerSignature':'LOCAL_ADHOC_STRICT_PASS','notarization':'NOT RUN','runtimeExecution':'NOT RUN','layout':'zeroOS.app / ZER0.app / releases/<releaseID>, relocate together'}
    # Supplemental proof for installed conversion; the legacy paired
    # verifier/profile retain their existing schema and behavior.
    if preview:manifest['previewHelper']=preview_pin
    manifest['controllerFiles']=sealed_inventory(app)
    write_json(output/'paired-build-manifest.json',manifest)
    verified=verify_matched_pair(output,profile)
    manifest['releaseVerification']=verified;write_json(output/'paired-build-manifest.json',manifest)
    return output

def seal_frozen_release(frozen,output,*,expected,identity,helper_viewer,helper_pin,minimum_engine,cache=None,enrollment_profile=None):
    """S9, stage 4 over stage 3: `frozen` is the stage-3 output (releases/<releaseID>, release-inventory.json,
    runtime-binding.json, release-profile.json). Builds both apps over a copy of that exact runtime, its recorded
    binding and inventory (never a second runtime), then hands the pair to seal_production with the stage-2 helper,
    the release team and the approved minimum engine. A frozen runtime that no longer matches its own inventory or
    binding is refused before any app is built. Returns seal_production's evidence."""
    from rollback_kit import encoded
    from frontend_resources import verify_frontend
    frozen=Path(frozen).resolve(strict=True);output=Path(output).resolve()
    if output.exists() or output==ROOT or ROOT in output.parents:raise ValueError('Fresh external output required')
    profile=validate_profile(json.loads((frozen/'release-profile.json').read_bytes()))
    expected=_production_line(expected,profile)
    with tempfile.TemporaryDirectory(prefix='zeroos-stage4-pair-',dir=output.parent) as temporary:
        work=Path(temporary).resolve();pair=work/'pair';release=pair/'releases'/profile['releaseID']
        from installer_release_freeze import copy_stage_tree
        copy_stage_tree(frozen/'releases'/profile['releaseID'],release)
        shutil.copy2(frozen/'release-inventory.json',pair/'release-inventory.json')
        raw=(frozen/'runtime-binding.json').read_bytes();binding=json.loads(raw)
        verify_release(release,pair/'release-inventory.json',profile=profile)
        if (encoded(binding)!=raw or binding.get('releaseID')!=profile['releaseID'] or binding.get('releaseProfile')!=profile
                or binding.get('frontendDigest')!=profile['frontendDigest'] or binding.get('backendManifestSha256')!=sha(release/'backend-release.json')
                or any(sha(release/path)!=digest for path,digest in binding.get('sourceHashes',{}).items())):
            raise ValueError('The stage-3 runtime binding differs from the frozen runtime')
        from installer_runtime_package import _version
        floor = public_macos_minimum(profile) or '13.0'
        descriptor = json.loads((release/'ai-runtime.json').read_bytes())
        if _version(floor) < _version(descriptor['minimumMacOS']):
            raise ValueError('The packaged runtime requires a newer macOS than the apps declare.')
        frontend=verify_frontend(release/'frontend/manifest.json',profile['frontendDigest'])
        spec=importlib.util.spec_from_file_location('frozen_viewer_builder',ROOT/'native/zer0/build-release.py')
        viewer_tools=importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer_tools)
        viewer=viewer_tools.build_release(release/'frontend',work/'viewer',profile['releaseID'],build_version=profile['buildVersion'],
                                          preview_helper=None,minimum_macos=floor,signing_team=expected.team)
        _matched_apps(pair,release,profile,binding,json.loads((pair/'release-inventory.json').read_text()),viewer,viewer_tools,cache,
                      profile_path=frozen/'release-profile.json',built=frontend)
        return seal_production(pair,output,profile,expected=expected,identity=identity,helper_viewer=helper_viewer,
                               helper_pin=helper_pin,minimum_engine=minimum_engine,
                               **({'enrollment_profile':enrollment_profile} if enrollment_profile is not None else {}))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qualified-run20',type=Path);parser.add_argument('--run24-package',type=Path);parser.add_argument('--output',type=Path,required=True);parser.add_argument('--release-id')
    parser.add_argument('--refresh-run26',type=Path);parser.add_argument('--run29-package',type=Path);parser.add_argument('--module-cache',type=Path)
    parser.add_argument('--release-profile',type=Path)
    parser.add_argument('--preview-helper',type=Path)
    parser.add_argument('--preview-runtime-signing',type=Path,help='Independent Developer ID descriptor for the first-user preview runtime')
    parser.add_argument('--personal-caddy',type=Path)
    parser.add_argument('--p3-artifacts',type=Path,help='directory containing the three source-pinned P3 artifacts')
    args=parser.parse_args()
    if args.preview_runtime_signing and not args.release_profile:parser.error('Preview runtime signing requires a matched release profile')
    if args.p3_artifacts and not args.release_profile:parser.error('P3 artifacts require an explicit source-bound release profile')
    if args.personal_caddy and not args.release_profile:parser.error('Personal binary requires an explicit source-bound release profile')
    if args.release_profile:
        if not args.qualified_run20 or args.run24_package or args.run29_package or args.refresh_run26 or args.release_id:parser.error('Matched assembly requires qualified Run20, explicit release profile and fresh output')
        print(build_matched(args.qualified_run20,args.output,args.release_profile,args.module_cache,preview_helper=args.preview_helper,personal_caddy=args.personal_caddy,p3_artifacts=args.p3_artifacts,preview_runtime_signing=json.loads(args.preview_runtime_signing.read_bytes()) if args.preview_runtime_signing else None))
    elif args.refresh_run26:
        if not args.run29_package or args.qualified_run20 or args.run24_package or args.release_id:parser.error('Native refresh requires only Run26/Run29 packages and fresh output')
        print(refresh_native(args.refresh_run26,args.run29_package,args.output,args.module_cache))
    else:
        if not args.qualified_run20 or not args.run24_package or not args.release_id or args.run29_package:parser.error('Legacy assembly requires qualified Run20, Run24 package and release ID')
        print(build(args.qualified_run20,args.run24_package,args.output,args.release_id))
