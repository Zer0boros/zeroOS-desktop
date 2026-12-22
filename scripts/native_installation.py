"""Explicit offline native installation preparation/transaction. Never runs services.

Apply/rollback are later Owner actions. Default CLI only verifies and plans.
No canonical config, lifecycle HTTP, updater, GUI, Dock or security-setting calls.
"""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import shutil
import stat
import subprocess
import uuid

import key_helper_pin
from installer_zvid import ZVID_APP, ZVID_PIN, verify_zvid_bundle

ROOT = Path(__file__).resolve().parents[1]
APPS = ('zeroOS.app', 'ZER0.app')
IDENTIFIERS = ('local.zeroos.controller.development', 'local.zeroos.zer0.development')
SUPPORT = 'Library/Application Support/zeroOS'

class InstallationError(ValueError):
    pass

def sha(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def encoded(value): return (json.dumps(value, sort_keys=True, indent=2)+'\n').encode()
def write(path, value):
    path=Path(path);temporary=path.with_name(path.name+'.tmp-'+str(uuid.uuid4()))
    with temporary.open('xb') as handle:
        handle.write(encoded(value));handle.flush();os.fsync(handle.fileno())
    os.replace(temporary,path)
    # REVIEW2 L3: the rename itself is durable only once its directory is synced.
    parent=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY)
    try:os.fsync(parent)
    finally:os.close(parent)

def regular(path):
    path=Path(path).absolute()
    if path.resolve(strict=True)!=path or not path.is_file():raise InstallationError('Regular release-owned file required')
    return path

def directory(path):
    path=Path(path).absolute()
    if path.resolve(strict=True)!=path or not path.is_dir():raise InstallationError('Real directory without symlink ancestors required')
    return path

def digest(value):
    if not isinstance(value,str) or not re.fullmatch('[0-9a-f]{64}',value):raise InstallationError('Invalid digest')
    return value

def release_id(value):
    if not isinstance(value,str) or not re.fullmatch('[A-Za-z0-9_-]{1,80}',value):raise InstallationError('Invalid release ID')
    return value

def installable_profile(profile):
    """Profiles that may be locally signed and deployed: schema-2 current-account qualification (unchanged), or
    (RB3 phone phase 1) schema-3 required production Identity. A schema-3 preview and personalPreview never install."""
    if not isinstance(profile,dict):return False
    if profile.get('schema')==2:return isinstance(profile.get('qualification'),dict) and profile['qualification'].get('schema')==2
    if not (profile.get('schema')==3 and 'personalPreview' not in profile and isinstance(profile.get('identity'),dict) \
        and profile['identity'].get('scope')=='production' and profile['identity'].get('namespace') is None):return False
    # RB3 phone B1 (FROZEN v2): the production policy must be complete, including its profile-bound workspace (never ~/.zeroos).
    from identity_selection import validate_policy
    try:validate_policy(profile['identity'])
    except ValueError:return False
    return True

LAYOUT_FIELDS={'schema','layout','baseCommit','baseTree','frontendDigest','controllerReleaseSourceSha256','installationToolSha256'}

def deployment_destination(layout,profile,local):
    """Only an independently pinned, explicit layout2 extends qualification placement.

    The runtime remains current-account qualification; no state/profile migration.
    Legacy layout1 packages retain their existing destination rule.
    """
    if not isinstance(layout,dict):raise InstallationError('Invalid installation profile')
    if layout.get('schema',1)==1 and 'deployment' not in layout:return None
    if (set(layout)!=LAYOUT_FIELDS|{'deployment'} or type(layout.get('schema')) is not int or layout['schema']!=2
        or layout.get('layout')!='application-support'
        or layout['deployment']!={'kind':'current-account-retained','applications':'/Applications'}):
        raise InstallationError('Invalid explicit deployment profile')
    for field in ['baseCommit','baseTree']:
        if not isinstance(layout[field],str) or not re.fullmatch('[0-9a-f]{40}',layout[field]):raise InstallationError('Invalid base source')
    for field in ['frontendDigest','controllerReleaseSourceSha256','installationToolSha256']:digest(layout[field])
    if not local or not installable_profile(profile):
        raise InstallationError('Explicit deployment requires locally signed current-account qualification or production Identity')
    return Path('/Applications')

def layout_profile(path):
    value=json.loads(regular(path).read_text())
    fields=LAYOUT_FIELDS|({'deployment'} if value.get('schema')==2 else set())
    if set(value)!=fields or type(value['schema']) is not int or value['schema'] not in (1,2) or value['layout']!='application-support':raise InstallationError('Invalid installation profile')
    for field in ['baseCommit','baseTree']:
        if not isinstance(value[field],str) or not re.fullmatch('[0-9a-f]{40}',value[field]):raise InstallationError('Invalid base source')
    for field in ['frontendDigest','controllerReleaseSourceSha256','installationToolSha256']:digest(value[field])
    if sha(__file__)!=value['installationToolSha256'] or sha(ROOT/'native/zeroos/ControllerRelease.swift')!=value['controllerReleaseSourceSha256']:raise InstallationError('Installation adapter source differs from approved profile')
    return value

def prepare(pair, release_profile, installation_profile, destination, *, matched_manifest_sha, local_signer=None,
            zvid_app=None, installer_entry=None, installer_cdhash=None, sealed_members=None):
    """Convert a verified matched pair whose controller contains this adapter.

    Future matched-source build remains mandatory. An older controller refuses.
    """
    from desktop_release import load_profile
    from bundle_signing import seal_app
    pair=directory(pair);destination=Path(destination).absolute()
    if destination.exists() or destination.is_symlink():raise InstallationError('Fresh package output required')
    digest(matched_manifest_sha)
    if sha(regular(pair/'paired-build-manifest.json'))!=matched_manifest_sha:raise InstallationError('Matched manifest trust anchor differs')
    profile=load_profile(release_profile)
    if 'personalPreview' in profile:raise InstallationError('Personal preview is never installed')
    layout=layout_profile(installation_profile)
    local=None
    if local_signer is not None:
        from local_signing import validate
        local=validate(local_signer.public)
        if not installable_profile(profile):
            raise InstallationError('Local signing is restricted to current-account qualification or production Identity')
    deployment_destination(layout,profile,local)
    if zvid_app is not None and (local is None or profile['schema'] != 3):
        raise InstallationError('zVid requires a signed production package')
    cutover=None
    issuer_app=None
    grant=None
    description=None
    if installer_entry is not None or installer_cdhash is not None:
        if local is None or profile['schema']!=3 or installer_entry is None:
            raise InstallationError('A cutover installer requires a signed production package and its issuer pin')
        from installed_controller_handoff import verified_issuer
        from installer_issuer_profile import verify_profiled_issuer
        from installer_issuer_runtime import ISSUER_RUNTIME, issuer_bundle, verify_portable_runtime
        from installer_update_policy import read_grant
        issuer_app=issuer_bundle(installer_entry)
        cutover={'issuerCDHash':installer_cdhash,'issuerSHA256':verified_issuer(installer_entry,installer_cdhash),
                 'issuerProfileSHA256':verify_profiled_issuer(installer_entry)}
        verify_portable_runtime(issuer_app/ISSUER_RUNTIME,pair/'releases'/profile['releaseID'])
        from installer_release_description import read_resource
        grant=read_grant(issuer_app.parent)
        description=read_resource(issuer_app.parent)
        if (description is None) != (sealed_members is None) or (grant is not None and description is not None):
            raise InstallationError('Installer authority and sealed release description differ.')
        if (grant is not None or description is not None) and zvid_app is not None:
            raise InstallationError('This Mac update authorization does not include zVid.')
    if installer_entry is None and sealed_members is not None:
        raise InstallationError('A sealed description requires a verified issuer.')
    zvid = verify_zvid_bundle(zvid_app) if zvid_app is not None else None
    spec=importlib.util.spec_from_file_location('installation_pair_builder',ROOT/'native/zeroos/build-paired.py')
    builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
    builder.verify_matched_pair(pair,profile)
    binding=json.loads((pair/'paired-build-manifest.json').read_text())
    from rollback_kit import inventory
    # This inventory is produced by the native builder and bound by the
    # independently supplied matched manifest SHA, never learned here.
    if binding.get('controllerFiles')!=inventory(pair/'zeroOS.app'):raise InstallationError('Controller build inventory missing or differs')
    if profile['frontendDigest']!=layout['frontendDigest'] or binding['controllerSourceHashes'].get('native/zeroos/ControllerRelease.swift')!=layout['controllerReleaseSourceSha256']:raise InstallationError('Matched controller lacks approved installed resolver')
    helper_pin=key_helper_pin.committed_pin(ROOT)
    if local is not None and helper_pin['certificateSHA1']!=local['certificateSHA1']:raise InstallationError('Key helper certificate differs from local signing')
    key_helper_pin.verify_app_helper(pair/'ZER0.app',helper_pin)
    destination.mkdir(parents=True)
    identifier=profile['releaseID'];release=pair/'releases'/identifier
    for app in APPS:shutil.copytree(pair/app,destination/app)
    if zvid:
        shutil.copytree(zvid_app,destination/ZVID_APP,symlinks=True)
    shutil.copytree(release,destination/'releases'/identifier,symlinks=True)
    shutil.copy2(pair/'release-inventory.json',destination/'release-inventory.json')
    config={'schema':2,'layout':'application-support','releaseID':identifier,'frontendDigest':profile['frontendDigest'],
            'backendManifestSha256':sha(release/'backend-release.json'),'runtimeInventorySha256':sha(destination/'release-inventory.json'),
            'controllerIntentsSha256':sha(release/'scripts/controller_intents.py'),'controllerStartupSha256':sha(release/'scripts/controller_startup.py')}
    (destination/'zeroOS.app/Contents/Resources/zeroos-controller.json').write_bytes(encoded(config))
    if cutover:
        staged=destination/issuer_app.name
        shutil.copytree(issuer_app,staged,symlinks=True)
        verify_portable_runtime(staged/ISSUER_RUNTIME,release)
        controller_cutover_binding={'schema':1,'releaseID':identifier,'inventorySHA256':config['runtimeInventorySha256'],
                                    'frontendDigest':config['frontendDigest'],'issuerCDHash':installer_cdhash,'qualification':False}
        (destination/'zeroOS.app/Contents/Resources/zeroos-cutover.json').write_bytes(encoded(controller_cutover_binding))
    for app in APPS:
        if local is None:seal_app(destination/app)
        else:
            info_path=destination/app/'Contents/Info.plist'
            info=plistlib.loads(info_path.read_bytes());info['CFBundleIdentifier']=local['applications'][app]
            info_path.write_bytes(plistlib.dumps(info))
            local_signer.seal(destination/app,app)
        # Parent seal (ad-hoc or local) must leave the nested pinned helper byte-identical.
        if app=='ZER0.app':key_helper_pin.verify_app_helper(destination/app,helper_pin,codesign=True)
    manifest={'schema':1 if local is None else 2,'layout':'application-support','releaseID':identifier,'frontendDigest':profile['frontendDigest'],
              'releaseProfile':profile,'installationProfile':layout,'runtimeInventorySha256':sha(destination/'release-inventory.json'),
              'apps':{app:inventory(destination/app) for app in APPS},'matchedManifestSha256':matched_manifest_sha,
              'sourceBinding':{'productCommit':binding['productSourceCommit'],'productTree':binding['productSourceTree'],'controllerSourceHashes':binding['controllerSourceHashes']}}
    if local is not None:manifest['localSigning']=local
    if zvid:manifest['zVid']=zvid
    if cutover:manifest['cutover']=cutover
    if grant is not None:manifest['activationGrantSHA256']=hashlib.sha256(grant).hexdigest()
    if description is not None:manifest['releaseDescriptionSHA256']=hashlib.sha256(description).hexdigest()
    manifest['keyHelper']=helper_pin
    write(destination/'installation-package.json',manifest)
    # Packager self-check: the out-of-band anchor is recorded by the Owner at signing, not here.
    options = {} if sealed_members is None else {'sealed_members': sealed_members}
    verify_package(destination,sha(destination/'installation-package.json'),require_helper_identity=False,**options)
    return destination

def _unique_manifest_object(pairs):
    value = {}
    for key, member in pairs:
        if key in value:
            raise InstallationError('Invalid package manifest')
        value[key] = member
    return value

def _validate_package_manifest(value):
    if not isinstance(value,dict):raise InstallationError('Invalid package manifest')
    keys={'schema','layout','releaseID','frontendDigest','releaseProfile','installationProfile','runtimeInventorySha256','apps','matchedManifestSha256','sourceBinding'}
    if value.get('schema')==2:keys.add('localSigning')
    if 'keyHelper' in value:keys.add('keyHelper') # Absent only for pre-helper packages, which must carry no helper.
    if 'zVid' in value:keys.add('zVid')
    if 'cutover' in value:keys.add('cutover')
    if 'activationGrantSHA256' in value and 'cutover' in value:keys.add('activationGrantSHA256')
    if ('releaseDescriptionSHA256' in value and 'cutover' in value
            and 'activationGrantSHA256' not in value):
        keys.add('releaseDescriptionSHA256')
    if set(value)!=keys or type(value['schema']) is not int or value['schema'] not in (1,2) or value['layout']!='application-support':raise InstallationError('Invalid package manifest')
    if 'releaseDescriptionSHA256' in value:
        digest(value['releaseDescriptionSHA256'])

def verify_release_description_pin(manifest, sealed_member):
    """Check exact member bytes. S3a owns obtaining them from the verified issuer."""
    pin = digest(manifest.get('releaseDescriptionSHA256'))
    if hashlib.sha256(sealed_member).hexdigest() != pin:
        raise InstallationError('Installer release description differs from the package pin.')

def verify_sealed_release_description(package, manifest, sealed_members, *, generated=None, early=None):
    """Match the signed resource, frozen issuer member, and independently pinned package."""
    from installer_app_payload import apps_payload_sha256
    from installer_release_description import DESCRIPTION_MEMBER, decode, read_resource, verify_carried
    from installer_update_policy import _target_matches, grant_path

    if ('cutover' not in manifest or 'activationGrantSHA256' in manifest
            or os.path.lexists(grant_path(package))):
        raise InstallationError('The issuer must have exactly one update authority.')
    if 'zVid' in manifest:
        raise InstallationError('The installer release description cannot include zVid.')
    raw = read_resource(package)
    if raw is None or raw != sealed_members.get(DESCRIPTION_MEMBER):
        raise InstallationError('The release description resource differs from the sealed issuer member.')
    if early is not None and raw != early:
        raise InstallationError('The release description changed after approval.')
    verify_release_description_pin(manifest, raw)
    description = decode(raw)
    if not _target_matches(description, manifest):
        raise InstallationError('The release description target differs from the package.')
    if generated is None:
        generated = {name: regular(Path(package)/'zeroOS.app'/name).read_bytes() for name in (
            'Contents/Resources/zeroos-controller.json', 'Contents/Resources/zeroos-cutover.json')}
    if description['appsPayloadSha256'] != apps_payload_sha256(
            package, verified_apps=manifest['apps'], generated=generated):
        raise InstallationError('The release description app payload differs from the package.')
    verify_carried(description, {name: raw for name, raw in sealed_members.items() if name != DESCRIPTION_MEMBER})
    return raw

def verify_description_start(sealed_members, digest, manifest):
    from installer_release_description import DESCRIPTION_MEMBER, decode

    description = decode(sealed_members[DESCRIPTION_MEMBER])
    start = next((entry for entry in description['starts'] if entry['manifestSHA256'] == digest), None)
    if start is None or any(start[field] != manifest['releaseProfile'].get(field)
                            for field in ('buildVersion', 'productCommit', 'productTree')):
        raise InstallationError('The verified starting release is not listed in this installer.')

def _verify_package_membership(package, manifest, *, cutover):
    from installer_issuer_runtime import ISSUER_APP
    names = {*APPS, 'releases', 'release-inventory.json', 'installation-package.json'}
    if cutover:
        names.add(ISSUER_APP)
    releases = directory(package/'releases')
    if ({entry.name for entry in package.iterdir()} != names
            or {entry.name for entry in releases.iterdir()} != {release_id(manifest['releaseID'])}):
        raise InstallationError('Use a complete installation package with only its verified release.')

def verify_update_package_form(package, manifest):
    if 'cutover' not in manifest:
        raise InstallationError('A complete update package requires a verified issuer.')
    _verify_package_membership(package, manifest, cutover=True)

def verify_fresh_package_form(package, manifest):
    """Enforce the same package membership at carrier build and at fresh Setup."""
    if 'activationGrantSHA256' in manifest:
        raise InstallationError('Fresh Setup cannot use an enrolled update package.')
    if 'cutover' in manifest:
        verify_update_package_form(package, manifest)
    else:
        _verify_package_membership(package, manifest, cutover=False)

def verify_package(package, expected_sha, expected_helper=None, *, require_helper_identity=True,
                   sealed_members=None):
    from desktop_release import verify_release,validate_profile
    from bundle_signing import verify_app
    from rollback_kit import inventory
    package=directory(package);digest(expected_sha)
    manifest=regular(package/'installation-package.json')
    with manifest.open('rb') as stream:
        raw = stream.read(4*1024*1024+1)
    if len(raw)>4*1024*1024 or hashlib.sha256(raw).hexdigest()!=expected_sha:
        raise InstallationError('Independent package SHA differs')
    value=json.loads(raw.decode('utf-8'),object_pairs_hook=_unique_manifest_object)
    _validate_package_manifest(value)
    from installer_release_description import DESCRIPTION_RESOURCE
    has_description = 'releaseDescriptionSHA256' in value
    if not has_description and os.path.lexists(package/DESCRIPTION_RESOURCE):
        raise InstallationError('Unpinned installer release description.')
    if has_description and sealed_members is None:
        raise InstallationError('This installer release description is not supported without its sealed issuer.')
    if not has_description and sealed_members is not None:
        raise InstallationError('The sealed issuer has no release description pin.')
    identifier=release_id(value['releaseID']);profile=validate_profile(value['releaseProfile'])
    if 'personalPreview' in profile:raise InstallationError('Personal preview is never installed')
    local=None
    if value['schema']==2:
        from local_signing import validate
        local=validate(value['localSigning'])
        if not installable_profile(profile):
            raise InstallationError('Local signing is restricted to current-account qualification or production Identity')
    if profile['releaseID']!=identifier or profile['frontendDigest']!=value['frontendDigest'] or set(value['apps'])!=set(APPS):raise InstallationError('Mixed installation package')
    if 'zVid' in value:
        if (value['schema'] != 2 or profile['schema'] != 3 or value['zVid'] != ZVID_PIN
                or verify_zvid_bundle(package/ZVID_APP) != value['zVid']):
            raise InstallationError('zVid differs from the reviewed Studio build')
    elif os.path.lexists(package/ZVID_APP):
        raise InstallationError('Unlisted zVid application in package')
    proof=regular(package/'release-inventory.json')
    if sha(proof)!=digest(value['runtimeInventorySha256']):raise InstallationError('Runtime inventory binding differs')
    release=directory(package/'releases'/identifier)
    verify_release(release,proof,profile=profile)
    config={'schema':2,'layout':'application-support','releaseID':identifier,'frontendDigest':profile['frontendDigest'],
            'backendManifestSha256':sha(release/'backend-release.json'),'runtimeInventorySha256':sha(proof),
            'controllerIntentsSha256':sha(release/'scripts/controller_intents.py'),'controllerStartupSha256':sha(release/'scripts/controller_startup.py')}
    for app,legacy_identity in zip(APPS,IDENTIFIERS):
        identity=legacy_identity if local is None else local['applications'][app]
        bundle=directory(package/app)
        if inventory(bundle)!=value['apps'][app]:raise InstallationError('App inventory differs')
        info=plistlib.loads(regular(bundle/'Contents/Info.plist').read_bytes())
        if info.get('CFBundleIdentifier')!=identity or info.get('CFBundleVersion')!=profile['buildVersion']:raise InstallationError('App identity/version differs')
        if profile['schema']==2 and info.get('ZeroOSQualification')!=profile['qualification']:raise InstallationError('Native qualification account binding differs')
        if profile['schema']==3:
            from desktop_release import native_identity_policy  # Same native form build-paired.py:151 checks.
            if info.get('ZeroOSIdentity')!=native_identity_policy(profile['identity']):raise InstallationError('Native required Identity binding differs')
        if local is None:verify_app(bundle)
        else:
            from local_signing import verify_signed
            verify_signed(bundle,app,local)
    helper(value,package/'ZER0.app',local,expected_helper,require_identity=require_helper_identity)
    if json.loads(regular(package/'zeroOS.app/Contents/Resources/zeroos-controller.json').read_text())!=config:raise InstallationError('Controller installed binding differs')
    from installer_issuer_runtime import ISSUER_APP, ISSUER_RUNTIME, RUNTIME_DIRECTORY, issuer_entry, verify_portable_runtime
    issuer_app=package/ISSUER_APP
    cutover_file=package/'zeroOS.app/Contents/Resources/zeroos-cutover.json'
    if 'cutover' in value:
        from installed_controller_handoff import cutover_binding, verified_issuer
        cutover=value['cutover']
        if not isinstance(cutover,dict) or set(cutover)!={'issuerCDHash','issuerSHA256','issuerProfileSHA256'}:
            raise InstallationError('Installer entry and controller cutover binding differ')
        expected_cutover={'schema':1,'releaseID':identifier,'inventorySHA256':value['runtimeInventorySha256'],
                          'frontendDigest':value['frontendDigest'],'issuerCDHash':cutover['issuerCDHash'],'qualification':False}
        if (local is None or profile['schema']!=3
                or verified_issuer(issuer_entry(package),cutover['issuerCDHash'])!=cutover['issuerSHA256']
                or cutover_binding(package/'zeroOS.app')!=expected_cutover):
            raise InstallationError('Installer entry and controller cutover binding differ')
        from installer_issuer_profile import verify_profiled_issuer
        from installer_update_policy import package_grant_matches, read_grant
        verify_profiled_issuer(issuer_entry(package),digest(cutover['issuerProfileSHA256']))
        verify_portable_runtime(issuer_app/ISSUER_RUNTIME,release)
        generated={'Contents/Resources/zeroos-controller.json':encoded(config),
                   'Contents/Resources/zeroos-cutover.json':encoded(expected_cutover)}
        if has_description:
            verify_update_package_form(package, value)
            verify_sealed_release_description(package, value, sealed_members, generated=generated)
        else:
            grant=read_grant(package)
            if grant is None:
                if 'activationGrantSHA256' in value:
                    raise InstallationError('Missing Mac update authorization.')
            elif not package_grant_matches(grant,value,package,generated):
                raise InstallationError('Mac update authorization differs from the package.')
    elif any(os.path.lexists(path) for path in (cutover_file,issuer_app)):
        raise InstallationError('Unpinned installer cutover entry in package')
    if any(os.path.lexists(package/legacy) for legacy in ('installer-entry',RUNTIME_DIRECTORY)):
        raise InstallationError('Obsolete bare issuer layout cannot authorize an update')
    if json.loads(regular(package/'ZER0.app/Contents/Resources/zer0-release.json').read_text())!={'schema':2,'releaseID':identifier,'frontendDigest':profile['frontendDigest']}:raise InstallationError('Viewer compatibility differs')
    layout=value['installationProfile']
    if deployment_destination(layout,profile,local) is not None:
        if layout['baseCommit']!=value['sourceBinding']['productCommit'] or layout['baseTree']!=value['sourceBinding']['productTree']:
            raise InstallationError('Deployment source identity differs')
        if layout['installationToolSha256']!=sha(regular(release/'scripts/native_installation.py')):
            raise InstallationError('Deployment installer source differs')
    if layout.get('layout')!='application-support' or layout.get('frontendDigest')!=profile['frontendDigest'] or value['sourceBinding']['controllerSourceHashes'].get('native/zeroos/ControllerRelease.swift')!=layout.get('controllerReleaseSourceSha256'):raise InstallationError('Installation source binding differs')
    return value

def helper(value,viewer,local=None,expected_helper=None,*,require_identity=True):
    """Pinned key helper check (package-recorded pin, bound by the independent package SHA, and by the helper
    <sha256>:<cdhash> the Owner recorded out of band when signing it). The out-of-band identity is REQUIRED for
    every helper-era package on the verify/install path (re-review R3); only the packager self-check and the
    rollback of an already-installed package (which installs no helper) skip it.
    Pre-helper (legacy) packages keep their legacy behaviour: no helper is injected or required, and one
    must not be present (Owner decision 4)."""
    try:
        if 'keyHelper' not in value:
            if (Path(viewer)/'Contents/Helpers').exists() or (Path(viewer)/'Contents/Helpers').is_symlink():raise InstallationError('Unpinned helper in pre-helper package')
            if expected_helper is not None:raise InstallationError('Pre-helper package has no key helper to match')
            return None
        if expected_helper is None and require_identity:raise InstallationError('Helper-era package requires --key-helper-identity <sha256>:<cdhash> recorded at signing')
        pin=key_helper_pin.expected_out_of_band(key_helper_pin.validate_pin(value['keyHelper']),expected_helper)
        if local is not None and pin['certificateSHA1']!=local['certificateSHA1']:raise InstallationError('Key helper certificate differs from local signing')
        if local is not None:
            # Helper-era locally signed ZER0 must be hardened (legacy packages are not re-judged).
            from local_signing import verify_hardened
            try:verify_hardened(viewer)
            except ValueError as error:raise InstallationError(str(error)) from error
        return key_helper_pin.verify_app_helper(viewer,pin,codesign=True)
    except key_helper_pin.HelperPinError as error:
        raise InstallationError(str(error)) from error

def targets(applications,home,identifier):
    applications=directory(applications);home=directory(home);identifier=release_id(identifier)
    support=home/SUPPORT
    # Existing ancestors must be real; no outside-home symlink route.
    for parent in [home/'Library',home/'Library/Application Support',support,support/'releases']:
        if parent.exists() or parent.is_symlink():directory(parent)
    return {'runtime':support/'releases'/identifier,'inventory':support/'releases'/(identifier+'.inventory.json'),
            'viewer':applications/'ZER0.app','controller':applications/'zeroOS.app'}

def identity(path):
    value=Path(path).lstat();return [value.st_dev,value.st_ino]

def owner_tree(path,uid):
    if os.getuid()==0:
        gid=pwd.getpwuid(uid).pw_gid
        for file in [Path(path),*Path(path).rglob('*')]:os.chown(file,uid,gid,follow_symlinks=False)
    elif uid!=os.getuid():raise InstallationError('Owner UID differs; admin action required')

def make_owned(path,uid):
    path=Path(path)
    if path.exists() or path.is_symlink():directory(path);return
    if not path.parent.exists():make_owned(path.parent,uid)
    path.mkdir(mode=0o700)
    if os.getuid()==0:os.chown(path,uid,pwd.getpwuid(uid).pw_gid)
    elif uid!=os.getuid():raise InstallationError('Owner UID differs')

@contextmanager
def installation_lock(home,uid):
    support=Path(home)/SUPPORT;make_owned(support,uid);directory(support)
    lock=support/'installation.lock'
    existed=lock.exists() or lock.is_symlink()
    fd=os.open(lock,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        if not existed and os.getuid()==0:os.fchown(fd,uid,pwd.getpwuid(uid).pw_gid)
        details=os.fstat(fd)
        if not stat.S_ISREG(details.st_mode) or details.st_uid!=uid or details.st_nlink!=1:raise InstallationError('Invalid installation lock')
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise InstallationError('Another installation transaction owns the lock')
        yield support
    finally:os.close(fd)

def qualification_destination(value,package,applications,home,uid):
    declared=deployment_destination(value.get('installationProfile',{}),value['releaseProfile'],value.get('localSigning'))
    if value['releaseProfile']['schema']==3 and installable_profile(value['releaseProfile']):
        from identity_selection import bound_account
        from qualification import require_free_ports, real

        policy = value['releaseProfile']['identity']
        try:
            login = bound_account(policy)
            home_path = Path(login['home'])
            if (declared != Path('/Applications') or uid != login['uid'] or Path(home) != home_path
                    or Path(applications) != declared):
                raise InstallationError('Production deployment requires the recorded account and declared Applications destination')
            workspace = real(home_path/policy['workspace'], uid, 'directory')
            real(real(workspace/'.zeroos', uid, 'directory')/'config.json', uid, 'file')
            require_free_ports()
        except (ValueError, OSError) as error:
            raise InstallationError(str(error)) from error
        return
    if value['releaseProfile']['schema']!=2:return
    from qualification import context, require_free_ports
    try:
        account,actual_home,_=context(Path(package)/'releases'/value['releaseID'])
        destination=declared if declared is not None else actual_home/'Applications'
        if uid!=account['uid'] or Path(home)!=actual_home or Path(applications)!=destination:
            raise InstallationError('Qualification deployment requires the bound account/home and declared Applications destination')
        require_free_ports()
    except (ValueError,OSError,KeyError,TypeError) as error:
        raise InstallationError(str(error)) from error

def plan(package,expected_sha,applications,home,*,owner_uid=None,expected_helper=None):
    """Every check install() makes before it takes the lock, in the same order, changing nothing (install order, 69120):
    package verification, the account/workspace/config destination check and the absent targets. The dry run (no --apply)
    runs exactly this, so it cannot pass where the apply refuses before staging."""
    package=directory(package);value=verify_package(package,expected_sha,expected_helper);uid=os.getuid() if owner_uid is None else owner_uid
    qualification_destination(value,package,applications,home,uid)
    slots=targets(applications,home,value['releaseID'])
    if any(p.exists() or p.is_symlink() for p in slots.values()):raise InstallationError('Existing/conflicting/partial installation; no replacement')
    return package,value,uid,slots

def apply_probe(applications,home,uid):
    """Dry run only (install order, 69120): read-only twins of the refusals that --apply can still reach after plan():
    the installation lock (installation_lock) and the staging folders (install(), U23). Nothing is created or written;
    an existing lock is only test-locked and released at once. --apply itself is unchanged and still does the real thing."""
    try:
        support=Path(home)/SUPPORT
        existing=support
        while not (existing.exists() or existing.is_symlink()):existing=existing.parent
        directory(existing)  # make_owned: every existing part must be a real directory
        if not os.access(existing,os.W_OK|os.X_OK):raise InstallationError('Cannot create or use '+str(existing)+' (no write permission)')
        lock=support/'installation.lock'
        if lock.exists() or lock.is_symlink():
            fd=os.open(lock,os.O_RDONLY|os.O_NOFOLLOW)
            try:
                details=os.fstat(fd)
                if not stat.S_ISREG(details.st_mode) or details.st_uid!=uid or details.st_nlink!=1:raise InstallationError('Invalid installation lock')
                try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:raise InstallationError('Another installation transaction owns the lock')
                fcntl.flock(fd,fcntl.LOCK_UN)
            finally:os.close(fd)
        if not os.access(directory(applications),os.W_OK|os.X_OK):
            raise InstallationError('Cannot create the staging folder in '+str(applications)+' (no write permission; U23)')
    except OSError as error:
        raise InstallationError(str(error)) from error

def staging_slots(support,applications,release,token):
    stage_apps=Path(applications)/('.zeroos-stage-'+token);stage_runtime=support/('.zeroos-stage-'+token)
    return {'runtime':stage_runtime/release,'inventory':stage_runtime/'inventory.json',
            'viewer':stage_apps/'ZER0.app','controller':stage_apps/'zeroOS.app'}


def stage_installation(package,value,uid,support,applications,token,expected_helper,*,include_zvid=False):
    """Prepare and verify a matched pair without publishing any installation slot."""
    staged=staging_slots(support,applications,value['releaseID'],token)
    stage_apps=staged['controller'].parent;stage_runtime=staged['runtime'].parent
    created=[]  # REVIEW2 L2: only the stage folders this run created, with their identities
    if os.path.lexists(stage_apps) or os.path.lexists(stage_runtime):raise InstallationError('Staging destination already exists')
    try:
        stage_apps.mkdir();created.append((stage_apps,identity(stage_apps)))
        make_owned(stage_runtime,uid);created.append((stage_runtime,identity(stage_runtime)));make_owned(support/'releases',uid)
        shutil.copytree(package/'releases'/value['releaseID'],staged['runtime'],symlinks=True)
        shutil.copy2(package/'release-inventory.json',staged['inventory'])
        for app in APPS:shutil.copytree(package/app,stage_apps/app)
        if include_zvid:
            staged['zvid']=stage_apps/ZVID_APP
            shutil.copytree(package/ZVID_APP,staged['zvid'],symlinks=True)
            if verify_zvid_bundle(staged['zvid']) != value['zVid']:
                raise InstallationError('Staged zVid changed')
        owner_tree(stage_runtime,uid)
        from rollback_kit import inventory
        for app in APPS:
            if inventory(stage_apps/app)!=value['apps'][app]:raise InstallationError('Staged app changed')
        helper(value,staged['viewer'],value.get('localSigning'),expected_helper)
        from desktop_release import verify_release
        verify_release(staged['runtime'],staged['inventory'],profile=value['releaseProfile'])
    except BaseException as error:
        retained=discard_unpublished_stages(created)
        if not isinstance(error,Exception):raise
        raise InstallationError(str(error)+'; nothing was published; '+('staging retained for inspection: '+', '.join(map(str,retained)) if retained else 'this run\'s staging was removed')) from error
    return staged


def install(package,expected_sha,applications,home,*,owner_uid=None,confirm_off=False,expected_helper=None):
    if not confirm_off:raise InstallationError('Explicit Owner clean-OFF confirmation required; no service probes')
    package,value,uid,slots=plan(package,expected_sha,applications,home,owner_uid=owner_uid,expected_helper=expected_helper)
    if 'zVid' in value:
        raise InstallationError('Use the Part 1 transactional installer for a package that includes zVid')
    with installation_lock(home,uid) as support:
        from installer_transaction import assert_no_pending
        assert_no_pending(support/'installer-history')
        if any(p.exists() or p.is_symlink() for p in slots.values()):raise InstallationError('Existing/conflicting/partial installation; no replacement')
        token=str(uuid.uuid4())
        staged=stage_installation(package,value,uid,support,applications,token,expected_helper)
        receipt=support/('installation-'+token+'.json')
        record={'schema':1,'transaction':token,'packageSha256':expected_sha,'releaseID':value['releaseID'],
                'applications':str(directory(applications)),'home':str(directory(home)),'ownerUID':uid,'state':'prepared',
                'identities':{name:identity(path) for name,path in staged.items()},'published':[]}
        write(receipt,record);owner_tree(receipt,uid)
        try:
            # Runtime/proof before viewer; controller last. No auto launch.
            for name in ['inventory','runtime','viewer','controller']:
                if slots[name].exists() or slots[name].is_symlink():raise InstallationError('Destination changed during publication')
                os.rename(staged[name],slots[name]);record['published'].append(name);record['state']='publishing';write(receipt,record)
            record['state']='installed';write(receipt,record)
        except Exception:
            record['state']='interrupted';write(receipt,record)
            raise InstallationError('Publication interrupted; retained receipt/staging; explicit verified rollback required: '+str(receipt))
        return receipt

def discard_unpublished_stages(created):
    """Remove only the .zeroos-stage-<token> folders this run created before any receipt or publication.
    A folder whose identity changed or is not a real directory is retained, never followed. Returns retained paths."""
    retained=[]
    for path,expected in reversed(created):
        try:
            item=Path(path).lstat()
            if not Path(path).name.startswith('.zeroos-stage-') or not stat.S_ISDIR(item.st_mode) or [item.st_dev,item.st_ino]!=expected:
                retained.append(path);continue
            shutil.rmtree(path)
        except FileNotFoundError:
            continue
        except OSError:
            retained.append(path)
    return retained

def remove_empty_stages(support,applications,token):
    """206 item 16 (INST-206 point 3): after a finished install, remove this attempt's two empty stage folders.

    The only name is .zeroos-stage-<receipt ID> of this attempt. Each parent is opened without following a link and
    must still be the folder given; rmdir removes only an empty directory and never follows a link. Anything else
    stays. Never raises and changes no record: returns the roles ('support', 'applications') left in place."""
    try:
        valid=str(uuid.UUID(token))==token
    except (TypeError,ValueError,AttributeError):
        valid=False
    left=[]
    for role,parent in (('support',support),('applications',applications)):
        if not valid:
            left.append(role);continue
        try:
            fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        except OSError:
            left.append(role);continue
        try:
            if not os.path.samestat(os.fstat(fd),os.lstat(parent)):
                left.append(role);continue
            os.rmdir('.zeroos-stage-'+token,dir_fd=fd)
            os.fsync(fd)
        except FileNotFoundError:
            continue
        except OSError:
            left.append(role)
        finally:
            os.close(fd)
    return left

@contextmanager
def runtime_off(root):
    lock=Path(root)/'.zeroos-runtime/launcher.lock'
    if not lock.exists():yield;return
    fd=os.open(regular(lock),os.O_RDWR|os.O_NOFOLLOW)
    try:
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise InstallationError('Installed launcher still owns runtime; no processes changed')
        yield
    finally:os.close(fd)

def verify_runtime_file_groups(root,groups):
    """Hash only the already type-checked manifest files. Never follow a substituted ancestor."""
    from concurrent.futures import ThreadPoolExecutor

    root_fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    def check(lane):
        for parent,files in lane:
            directory=os.dup(root_fd)
            try:
                for component in parent.parts:
                    child=os.open(component,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=directory)
                    os.close(directory)
                    directory=child
                for name,expected,prior in files:
                    fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory)
                    with os.fdopen(fd,'rb') as source:
                        opened=os.fstat(fd)
                        if (opened.st_dev,opened.st_ino,opened.st_mode)!=(prior.st_dev,prior.st_ino,prior.st_mode):
                            raise InstallationError('Installed runtime file changed before verification')
                        digest=hashlib.sha256()
                        while block:=source.read(1024*1024):digest.update(block)
                        if digest.hexdigest()!=expected:raise InstallationError('Installed runtime bytes changed')
            finally:os.close(directory)
    try:
        # Grouping by parent bounds open descriptors and memory, with four 1 MiB read buffers.
        directories=list(groups.items())
        with ThreadPoolExecutor(max_workers=4) as pool:
            pending=[pool.submit(check,directories[i::4]) for i in range(4)]
            for work in pending:work.result()
    finally:os.close(root_fd)

def immutable_runtime(root,proof,*,parallel_files=False):
    # Rollback preserves opaque operational logs, while validating original assets.
    root=Path(root)
    rows=json.loads(regular(proof).read_text())['files'];allowed={row['path'] for row in rows}
    groups={}
    for row in rows:
        relative=Path(row['path'])
        if parallel_files and (relative.is_absolute() or '..' in relative.parts):
            raise InstallationError('Relative runtime inventory path required')
        p=root/relative;item=p.lstat()
        if stat.S_IMODE(item.st_mode)!=row['mode']:raise InstallationError('Installed runtime mode changed')
        if row['type']=='file':
            if not stat.S_ISREG(item.st_mode):raise InstallationError('Installed runtime bytes changed')
            if parallel_files:groups.setdefault(relative.parent,[]).append((relative.name,row['sha256'],item))
            elif sha(p)!=row['sha256']:raise InstallationError('Installed runtime bytes changed')
        if row['type']=='directory' and not stat.S_ISDIR(item.st_mode):raise InstallationError('Installed runtime directory changed')
        if row['type']=='symlink' and (not p.is_symlink() or os.readlink(p)!=row['target']):raise InstallationError('Installed runtime link changed')
    if parallel_files:verify_runtime_file_groups(root,groups)
    for p in root.rglob('*'):
        name=p.relative_to(root).as_posix()
        if name not in allowed and not (name.startswith('.zeroos-runtime/') or name=='server/__pycache__' or name.startswith('server/__pycache__/')):raise InstallationError('Unexpected runtime content; preserve and inspect before rollback')

def rollback(package,expected_sha,receipt,applications,home,*,confirm_off=False,owner_uid=None):
    if not confirm_off:raise InstallationError('Explicit Owner clean-OFF confirmation required')
    value=verify_package(package,expected_sha,require_helper_identity=False);slots=targets(applications,home,value['releaseID'])  # removal only; installs no helper
    uid=os.getuid() if owner_uid is None else owner_uid
    with installation_lock(home,uid) as support:
        from installer_transaction import assert_no_pending
        assert_no_pending(support/'installer-history')
        receipt=regular(receipt);record=json.loads(receipt.read_text())
        token=str(uuid.UUID(record['transaction']))
        if receipt!=support/('installation-'+token+'.json') or record['packageSha256']!=expected_sha or record['releaseID']!=value['releaseID'] or record['home']!=str(directory(home)) or record['applications']!=str(directory(applications)) or record['ownerUID']!=uid:raise InstallationError('Receipt does not own these destinations')
        archive=support/('rollback-'+token);make_owned(archive,uid);directory(archive)
        stage_apps=Path(applications)/('.zeroos-stage-'+token);stage_runtime=support/('.zeroos-stage-'+token)
        staged={'runtime':stage_runtime/value['releaseID'],'inventory':stage_runtime/'inventory.json','viewer':stage_apps/'ZER0.app','controller':stage_apps/'zeroOS.app'}
        selected={}
        for name in ['inventory','runtime','viewer','controller']:
            candidates=[p for p in [slots[name],staged[name],archive/name] if p.exists() or p.is_symlink()]
            if len(candidates)!=1 or identity(candidates[0])!=record['identities'][name]:raise InstallationError('Transaction target missing, replaced or ambiguous; no files moved')
            selected[name]=candidates[0]
        from rollback_kit import inventory
        for name,app in [('viewer','ZER0.app'),('controller','zeroOS.app')]:
            if inventory(selected[name])!=value['apps'][app]:raise InstallationError('Installed app changed; no rollback moves')
        if sha(regular(selected['inventory']))!=value['runtimeInventorySha256']:raise InstallationError('Installed proof changed')
        immutable_runtime(directory(selected['runtime']),selected['inventory'])
        with runtime_off(selected['runtime']):
            for name in ['controller','viewer','runtime','inventory']:
                if selected[name]!=archive/name:os.rename(selected[name],archive/name)
            record['state']='rolled_back';write(receipt,record)
        return archive # Exact artifacts/logs retained; Owner reopens accepted Run54 pair explicitly.

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package',type=Path,required=True);parser.add_argument('--package-sha',required=True)
    parser.add_argument('--applications',type=Path,default=Path('/Applications'))
    parser.add_argument('--home',type=Path);parser.add_argument('--owner-uid',type=int)
    parser.add_argument('--apply',action='store_true');parser.add_argument('--confirm-off',action='store_true')
    parser.add_argument('--rollback-receipt',type=Path)
    parser.add_argument('--key-helper-identity',help='<sha256>:<cdhash> of the signed key helper, recorded out of band at signing (required for helper-era packages)')
    args=parser.parse_args()
    uid=args.owner_uid if args.owner_uid is not None else os.getuid()
    if uid==0:parser.error('Specify the non-root Owner UID when using admin credentials')
    account=pwd.getpwuid(uid);home=args.home or Path(account.pw_dir)
    if home.absolute()!=Path(account.pw_dir):parser.error('Native installed runtime must use this Owner account home')
    try:
        verify_package(args.package,args.package_sha,args.key_helper_identity,require_helper_identity=not args.rollback_receipt)
        if not args.apply and not args.rollback_receipt:
            # Install dry run = plan(): the same pre-lock checks as --apply, including the schema-3 workspace/config check.
            slots=plan(args.package,args.package_sha,args.applications,home,owner_uid=uid,expected_helper=args.key_helper_identity)[3]
            apply_probe(args.applications,home,uid)  # and the lock/staging refusals, read-only
            print(json.dumps({k:str(v) for k,v in slots.items()},indent=2))
        elif not args.apply:
            print(json.dumps({k:str(v) for k,v in targets(args.applications,home,json.loads((args.package/'installation-package.json').read_text())['releaseID']).items()},indent=2))
        elif args.rollback_receipt:
            print(rollback(args.package,args.package_sha,args.rollback_receipt,args.applications,home,confirm_off=args.confirm_off,owner_uid=uid))
        else:print(install(args.package,args.package_sha,args.applications,home,owner_uid=uid,confirm_off=args.confirm_off,expected_helper=args.key_helper_identity))
    except (ValueError,OSError,KeyError,TypeError) as error:
        parser.exit(1,'Installation refused: '+str(error)+'\n')
