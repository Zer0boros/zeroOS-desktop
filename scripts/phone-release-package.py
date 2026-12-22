#!/usr/bin/env python3
"""RB3 phone (the lead's call, AppArchitect 23:54 CET Oct 31): sign and package a schema-3 PRODUCTION release.

The missing step between the v3 minter and the installer. It only chains existing owners, unchanged:
  build-paired.build_matched(..., personal_caddy)          the matched pair (native/zeroos/build-paired.py:173)
  -> a layout-2 installation profile                       same fields as qualification-package.py:73-75
  -> native_installation.prepare(..., local_signer=LocalSigner(<CERT-SHA256>))   native_installation.py:102
and prints the sha256 of <OUT-PKG>/package/installation-package.json (the installer's --package-sha).
It never unlocks a keychain (local_signing.py:1): macOS may prompt the Owner at each seal. No network, no install.
"""
import argparse
import hashlib
import importlib.util
import json
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from desktop_release import load_profile,sha,write_json
from native_installation import prepare, verify_package
from local_signing import LocalSigner
import personal_preview
from identity_selection import valid_workspace

ROOT=Path(__file__).resolve().parents[1]
# Fix 8: a production profile must bind the package to its qualification workspace (identity.workspace, ~/<workspace>).
NO_BINDING_REFUSAL=('No qualification workspace binding: the schema-3 release profile must name identity.workspace '
                    '(~/zeroos-qualification). Re-mint the profile with the workspace. Nothing was built.')
DEPLOYMENT={'kind':'current-account-retained','applications':'/Applications'}

def load_builder():
    spec=importlib.util.spec_from_file_location('phone_release_pair_builder',ROOT/'native/zeroos/build-paired.py')
    builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
    return builder

def caddy_input(path):
    """The pinned Personal Caddy (personal_preview.CADDY_SHA), same condition as personal_preview.py:69, checked before any build."""
    binary=Path(path)
    if binary.is_symlink() or not binary.is_file() or hashlib.sha256(binary.read_bytes()).hexdigest()!=personal_preview.CADDY_SHA:
        raise ValueError('Exact pinned Personal Caddy input required')
    return binary

def no_binding(release_profile):
    """Fix 8: refuse a schema-3 production profile whose identity names no valid qualification workspace, with a clear message."""
    try:raw=json.loads(Path(release_profile).read_text())
    except (OSError,ValueError):return  # load_profile reports unreadable profiles
    identity=raw.get('identity') if isinstance(raw,dict) else None
    if raw.get('schema')==3 and isinstance(identity,dict) and identity.get('scope')=='production' and not valid_workspace(identity.get('workspace')):
        raise ValueError(NO_BINDING_REFUSAL)

def package(qualified,release_profile,output,*,caddy,release_id,cert_sha256,module_cache=None,p3_artifacts=None,zvid_app=None,
            installer_entry=None,installer_cdhash=None,build_installer_entry=False,issuer_keychain_entitlements=None,
            issuer_provisioning_profile=None,issuer_certificate_sha1=None,update_from=None):
    if not release_id:raise ValueError('Explicit --release-id required')
    if not cert_sha256:raise ValueError('Independent --cert-sha256 required (local signing)')
    if not caddy:raise ValueError('Pinned Personal Caddy input required (--caddy)')
    output=Path(output).absolute()
    if output.exists() or output.is_symlink():raise ValueError('Fresh <OUT-PKG> required: output already exists')
    no_binding(release_profile)  # before load_profile, whose policy check only says 'Invalid Identity release policy'
    profile=load_profile(release_profile)
    identity=profile.get('identity')
    if profile.get('schema')!=3:raise ValueError('Schema-3 release profile required, not schema '+str(profile.get('schema')))
    if not isinstance(identity,dict) or identity.get('scope')!='production':raise ValueError('Production-scope release profile required')
    if not valid_workspace(identity.get('workspace')):raise ValueError(NO_BINDING_REFUSAL)
    if profile['releaseID']!=release_id:raise ValueError('Release ID differs from the release profile')
    caddy=caddy_input(caddy)
    if zvid_app is not None:
        from installer_zvid import verify_zvid_bundle
        verify_zvid_bundle(zvid_app)
    cutover={}
    if build_installer_entry and (installer_entry is not None or installer_cdhash is not None):
        raise ValueError('Choose either a new issuer or the independently pinned issuer.')
    authority=(issuer_keychain_entitlements,issuer_provisioning_profile,issuer_certificate_sha1)
    if not (all(value is not None for value in authority) if build_installer_entry else all(value is None for value in authority)):
        raise ValueError('A new issuer requires approved entitlements, a Developer ID profile and an independent Apple certificate pin.')
    if installer_entry is not None or installer_cdhash is not None:
        from installed_controller_handoff import verified_issuer
        if installer_entry is None:
            raise ValueError('The independent installer signature pin requires a signed entry.')
        verified_issuer(installer_entry,installer_cdhash)
        from installer_issuer_profile import verify_profiled_issuer
        verify_profiled_issuer(installer_entry)
        cutover={'installer_entry':installer_entry,'installer_cdhash':installer_cdhash}
    signer=LocalSigner(cert_sha256)  # Public certificate/metadata preflight only; signing happens in prepare.
    prior=None
    if update_from is not None:
        if not build_installer_entry or zvid_app is not None or not all(update_from):
            raise ValueError('A Mac update authorization requires a new production issuer and the exact previous package.')
        from key_helper_pin import committed_pin
        from installer_update_policy import supported_scoped_transition
        prior=verify_package(*update_from)
        if (not supported_scoped_transition(prior['releaseProfile'],profile)
                or prior['releaseProfile'].get('identity')!=identity
                or prior.get('localSigning')!=signer.public or prior.get('keyHelper')!=committed_pin(ROOT)):
            raise ValueError('The previous package does not match the authorized Mac update.')
        from release_profile_mint import verify_update_source_history
        verify_update_source_history(ROOT,prior['releaseProfile'],profile)
    # build_matched refuses an existing output or one inside this repository (build-paired.py:182) before writing anything.
    pair=Path(load_builder().build_matched(qualified,output/'pair',release_profile,module_cache,personal_caddy=caddy,**({'p3_artifacts':p3_artifacts} if p3_artifacts is not None else {})))
    if build_installer_entry:
        spec=importlib.util.spec_from_file_location('installer_entry_builder',ROOT/'scripts/installer-entry-build.py')
        builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
        from installer_issuer_runtime import issuer_entry
        entry=issuer_entry(output)
        options={}
        if prior is not None:
            from installer_app_payload import apps_payload_sha256
            from installer_update_policy import make_scoped_grant
            options['activation_grant']=make_scoped_grant(update_from,prior,profile,sha(pair/'release-inventory.json'),
                                                          sha(pair/'paired-build-manifest.json'),apps_payload_sha256(pair))
        pin=builder.build(ROOT,pair/'releases'/release_id,release_id,entry,issuer_certificate_sha1,
                          entitlements=issuer_keychain_entitlements,provisioning_profile=issuer_provisioning_profile,**options)
        cutover={'installer_entry':entry,'installer_cdhash':pin}
    layout={'schema':2,'layout':'application-support','baseCommit':profile['productCommit'],'baseTree':profile['productTree'],
            'frontendDigest':profile['frontendDigest'],'controllerReleaseSourceSha256':sha(ROOT/'native/zeroos/ControllerRelease.swift'),
            'installationToolSha256':sha(ROOT/'scripts/native_installation.py'),'deployment':dict(DEPLOYMENT)}
    layout_path=output/'installation-profile.json';write_json(layout_path,layout)
    result=Path(prepare(pair,release_profile,layout_path,output/'package',matched_manifest_sha=sha(pair/'paired-build-manifest.json'),local_signer=signer,
                        **({'zvid_app':zvid_app} if zvid_app is not None else {}),**cutover))
    return profile,result,sha(result/'installation-package.json')

def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--qualified',type=Path,required=True,help='<closure>/release from qualification-package.py')
    p.add_argument('--release-profile',type=Path,required=True,help='schema-3 production profile from release_profile_mint.py')
    p.add_argument('--output',type=Path,required=True,help='<OUT-PKG>: a NEW folder outside the repository')
    p.add_argument('--caddy',type=Path,help='pinned Personal Caddy binary (sha256 '+personal_preview.CADDY_SHA+')')
    p.add_argument('--release-id',help='must equal the profile releaseID')
    p.add_argument('--cert-sha256',help='sha256 of the public local signing certificate')
    p.add_argument('--module-cache',type=Path)
    p.add_argument('--p3-artifacts',type=Path,help='directory containing source-pinned P3 artifacts')
    p.add_argument('--zvid-app',type=Path,help='exact locally transferred Studio zVid.app')
    p.add_argument('--installer-entry',type=Path,help='local signed cutover entry')
    p.add_argument('--installer-cdhash',help='independent code-signature pin for the cutover entry')
    p.add_argument('--build-installer-entry',action='store_true',help='build and sign the issuer with the independent Apple signer')
    p.add_argument('--issuer-keychain-entitlements',type=Path,help='approved issuer-specific Keychain entitlements')
    p.add_argument('--issuer-provisioning-profile',type=Path,help='approved Developer ID provisioning profile')
    p.add_argument('--issuer-certificate-sha1',help='independently verified Developer ID Application certificate SHA-1')
    p.add_argument('--update-from',type=Path,help='verified retained package for an authorized update on this Mac only')
    p.add_argument('--update-from-sha',help='independently recorded previous installation manifest SHA-256')
    p.add_argument('--update-from-key-helper',help='independently recorded previous helper identity')
    a=p.parse_args(argv)
    prior=(a.update_from,a.update_from_sha,a.update_from_key_helper)
    try:
        profile,result,digest=package(a.qualified,a.release_profile,a.output,caddy=a.caddy,release_id=a.release_id,cert_sha256=a.cert_sha256,
                                      module_cache=a.module_cache,p3_artifacts=a.p3_artifacts,zvid_app=a.zvid_app,
                                      installer_entry=a.installer_entry,installer_cdhash=a.installer_cdhash,
                                      build_installer_entry=a.build_installer_entry,
                                      issuer_keychain_entitlements=a.issuer_keychain_entitlements,
                                      issuer_provisioning_profile=a.issuer_provisioning_profile,
                                      issuer_certificate_sha1=a.issuer_certificate_sha1,
                                      update_from=prior if any(prior) else None)
    except (ValueError,OSError,KeyError,TypeError) as error:
        p.exit(1,'Production package refused: '+str(error)+'\n')
    print(json.dumps({'releaseID':profile['releaseID'],'productCommit':profile['productCommit']}))
    print(json.dumps({'package':str(result),'packageSHA256':digest}))

if __name__=='__main__':
    main()
