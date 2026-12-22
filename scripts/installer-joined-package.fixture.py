"""Disposable input pair for the real package writer and its Fresh/planner consumers.

The pair has no executables or credentials. The native signature/section probes
and portable Python verification have stand-ins. All qualification, preparation
and publication paths supplied by the caller must be inside its disposable root.
"""
from contextlib import contextmanager, ExitStack
from hashlib import sha256
import json
from pathlib import Path
import plistlib
import runpy
import shutil
from types import SimpleNamespace
from unittest.mock import patch

import desktop_release
from installer_app_payload import apps_payload_sha256
from installer_issuer_runtime import ISSUER_APP, ISSUER_INFO, issuer_entry
from installer_release_description import DESCRIPTION_MEMBER
from installer_update_policy import _encoded, _target
import local_signing
import native_installation as native
from rollback_kit import inventory


@contextmanager
def prepared_package(root, policy, *, previous_digest, previous_profile, mapped_release=None):
    """Build a real description-bound package with synthetic OS/runtime inputs."""
    root.mkdir()
    pair = root/'pair'
    release = pair/'releases/new'
    scripts = release/'scripts'
    scripts.mkdir(parents=True)
    adapter = 'native/zeroos/ControllerRelease.swift'
    adapter_pin = native.sha(native.ROOT/adapter)
    tool_name = 'native_installation.py'
    (scripts/tool_name).write_bytes((native.ROOT/'scripts'/tool_name).read_bytes())
    for name in ('launcher.py', 'controller_intents.py', 'controller_startup.py'):
        (scripts/name).write_bytes(b'# fixture\n')
    native.write(release/'identity-build.json', policy)
    native.write(release/'backend-release.json', {'identityPolicySha256': native.sha(release/'identity-build.json')})
    if mapped_release is not None:
        (release/'.zeroos-runtime').mkdir(mode=0o700)
        shutil.copytree(mapped_release/'ai-runtime', release/'ai-runtime', symlinks=True)
        shutil.copy2(mapped_release/'ai-runtime.json', release/'ai-runtime.json')
    proof = pair/'release-inventory.json'
    desktop_release.write_release_inventory(release, proof)
    (release.parent/'new.inventory.json').write_bytes(proof.read_bytes())
    profile = {
        'schema': 3, 'releaseID': 'new', 'buildVersion': '69204', 'identity': policy,
        'productCommit': '4'*40, 'productTree': '5'*40, 'frontendDigest': '6'*64,
        'launcherSha256': native.sha(scripts/'launcher.py'),
        'controllerIntentsSha256': native.sha(scripts/'controller_intents.py'),
        'productInventorySha256': '3'*64, 'qualifiedInventorySha256': '4'*64,
        'frontendHelperSha256': '5'*64,
    }
    frontend = {'releaseID': 'new', 'frontendDigest': profile['frontendDigest']}
    paired_builder = runpy.run_path(str(native.ROOT/'native/zeroos/build-paired.py'))
    minimum_macos = paired_builder['public_macos_minimum'](profile) or '13.0'
    for app, identifier in zip(native.APPS, native.IDENTIFIERS):
        resources = pair/app/'Contents/Resources'
        resources.mkdir(parents=True)
        (resources.parent/'Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier': identifier, 'CFBundleVersion': profile['buildVersion'],
            'ZeroOSIdentity': desktop_release.native_identity_policy(policy),
            'LSMinimumSystemVersion': minimum_macos,
        }))
    native.write(pair/'ZER0.app/Contents/Resources/zer0-release.json', {'schema': 2, **frontend})
    native.write(pair/'zeroOS.app/Contents/Resources/zeroos-controller.json', {
        'schema': 3, **frontend, 'layout': 'paired-sibling', 'runtimeInventorySha256': native.sha(proof),
        'backendManifestSha256': native.sha(release/'backend-release.json'),
        'controllerIntentsSha256': native.sha(scripts/'controller_intents.py'),
        'controllerStartupSha256': native.sha(scripts/'controller_startup.py'),
    })
    native.write(pair/'viewer-build-manifest.json', {
        'files': runpy.run_path(str(native.ROOT/'native/zer0/build-release.py'))['file_inventory'](pair/'ZER0.app'),
        'sectionsUnchanged': {}, 'signing': 'LOCAL_ADHOC_STRICT_PASS; no Developer ID signing or notarization',
    })
    matched = pair/'paired-build-manifest.json'
    native.write(matched, {
        'releaseProfile': profile, 'productSourceCommit': profile['productCommit'],
        'productSourceTree': profile['productTree'], 'controllerFiles': inventory(pair/'zeroOS.app'),
        'sourceHashes': {f'scripts/{tool_name}': native.sha(scripts/tool_name)},
        'controllerSourceHashes': {adapter: adapter_pin},
    })
    profile_path, layout_path = root/'profile.json', root/'layout.json'
    native.write(profile_path, profile)
    native.write(layout_path, {
        'schema': 2, 'layout': 'application-support', 'baseCommit': profile['productCommit'],
        'baseTree': profile['productTree'], 'frontendDigest': profile['frontendDigest'],
        'controllerReleaseSourceSha256': adapter_pin, 'installationToolSha256': native.sha(scripts/tool_name),
        'deployment': {'kind': 'current-account-retained', 'applications': '/Applications'},
    })
    entry = issuer_entry(root)
    entry.parent.mkdir(parents=True)
    entry.write_bytes(b'fixture issuer stand-in')
    (root/ISSUER_APP/'Contents/Resources').mkdir()
    (root/ISSUER_APP/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
    start = {key: previous_profile[key] for key in ('buildVersion', 'productCommit', 'productTree')}
    members = {DESCRIPTION_MEMBER: _encoded({
        'format': 'zeroos-release-description', 'version': 1, 'engine': 1,
        'target': _target(profile, native.sha(proof), native.sha(matched)),
        'appsPayloadSha256': apps_payload_sha256(pair),
        'starts': [{**start, 'manifestSHA256': previous_digest, 'manifest': 'mac', 'adapter': 'local-69203-v1'}],
        'steps': [],
    })}
    stage = runpy.run_path(str(native.ROOT/'scripts/installer-entry-build.py'))['_stage_unified_payload']
    stage(native.ROOT, root/ISSUER_APP, members)

    def verify_synthetic_runtime(location, proof_file, **kwargs):
        if desktop_release.release_inventory_bytes(desktop_release.inventory(location)) != Path(proof_file).read_bytes():
            raise ValueError('Synthetic runtime inventory differs')

    helper = {'certificateSHA1': '1'*40, 'sha256': '2'*64, 'cdhash': '3'*40}
    signer = SimpleNamespace(public=local_signing.descriptor('4'*64, helper['certificateSHA1']),
                             seal=lambda *args: None)
    destination = root/'package'
    with ExitStack() as stack:
        # Keep the actual pair verifier, inventory checks, package writer and
        # subsequent verify_package calls. No test asks a native tool to sign.
        for target, result in {
            'bundle_signing.verify_app': None, 'bundle_signing.sections': {},
            'local_signing.verify_signed': None, 'key_helper_pin.committed_pin': helper,
            'key_helper_pin.verify_app_helper': None, 'native_installation.helper': None,
            'installed_controller_handoff.verified_issuer': native.sha(entry),
            'installer_issuer_profile.verify_profiled_issuer': '7'*64,
            'installer_issuer_runtime.verify_portable_runtime': None,
        }.items():
            stack.enter_context(patch(target, return_value=result))
        stack.enter_context(patch.object(desktop_release, 'verify_release', side_effect=verify_synthetic_runtime))
        native.prepare(pair, profile_path, layout_path, destination, matched_manifest_sha=native.sha(matched),
                       local_signer=signer, installer_entry=entry, installer_cdhash='8'*40, sealed_members=members)
        raw = (destination/'installation-package.json').read_bytes()
        args = destination, sha256(raw).hexdigest(), helper['sha256']+':'+helper['cdhash']
        yield args, json.loads(raw), raw, members
