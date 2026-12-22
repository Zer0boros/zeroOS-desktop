"""Validate expected environment identity from checkout sources only; never inspect a host."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

from desktop_release import validate_profile
import launch_profiles


ROOT = Path(__file__).resolve().parents[1]
CONTRACTS = {'installed': 'installed-run56-v1.json', 'development': 'development-v1.json'}
COMMON_SOURCES = {
    'runtimeManifest': 'runtime-manifest.json',
    'launchProfiles': 'scripts/launch_profiles.py',
    'package': 'package.json',
    'dependencies': 'package-lock.json',
    'launcher': 'scripts/launcher.py',
}
INSTALLED_SOURCES = {
    'installationProfile': 'scripts/installation-profiles/application-support-run55-20261010.json',
    'desktopRelease': 'scripts/desktop_release.py',
    'pythonPins': 'scripts/rollback_python.py',
    'installationTool': 'scripts/native_installation.py',
    'controllerRelease': 'native/zeroos/ControllerRelease.swift',
    'controllerBuilder': 'native/zeroos/build-paired.py',
    'viewerBuilder': 'native/zer0/build-release.py',
    'controllerIntents': 'scripts/controller_intents.py',
}


def object_fields(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= value.keys() or set(value) - set(required) - set(optional):
        raise ValueError('Invalid or missing contract fields')


def digest(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-f]{64}', value):
        raise ValueError('Invalid SHA-256 fingerprint')
    return value


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def provenance(value, release_id, schema=1):
    object_fields(value, ('kind', 'releaseID', 'report', 'checksums', 'packageManifest', 'inventoryArtifact'))
    kind = 'accepted-release-evidence' if schema == 1 else 'staged-release-evidence'
    if value['kind'] != kind or value['releaseID'] != release_id:
        raise ValueError('Anchor provenance/release identity mismatch')
    for key in ('report', 'checksums', 'packageManifest'):
        object_fields(value[key], ('name', 'sha256'))
        if not isinstance(value[key]['name'], str) or not value[key]['name']:
            raise ValueError('Evidence name missing')
        digest(value[key]['sha256'])
    if not isinstance(value['inventoryArtifact'], str) or not value['inventoryArtifact']:
        raise ValueError('Inventory provenance missing')


def validate_contract(value, profile, source_root):
    """Return source-backed expected values. A result says nothing about installed state."""
    if profile not in CONTRACTS:
        raise ValueError('Unsupported explicit environment profile')
    installed = profile == 'installed'
    required = {'schema', 'profile', 'launchProfile', 'sources'}
    if installed:
        required.update(('releaseID', 'anchors'))
    object_fields(value, required, ('optionalResources', 'notes'))
    if type(value['schema']) is not int or value['schema'] not in (1, 2) or value['profile'] != profile:
        raise ValueError('Contract schema/profile mismatch')
    launch_name = 'packaged-desktop' if installed else 'development'
    if value['launchProfile'] != launch_name:
        raise ValueError('Environment/launch profile identity mismatch')
    if 'notes' in value and not isinstance(value['notes'], str):
        raise ValueError('Optional notes must be a string')
    optional = value.get('optionalResources', [])
    if (not isinstance(optional, list) or any(not isinstance(k, str) or k not in ('mlx-runtime', 'models') for k in optional)
            or len(set(optional)) != len(optional)):
        raise ValueError('Invalid optional resources')

    paths = dict(COMMON_SOURCES)
    if installed:
        release_id = value['releaseID']
        if not isinstance(release_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', release_id):
            raise ValueError('Invalid release identity')
        paths.update(INSTALLED_SOURCES)
        if value['schema'] == 2:
            version = re.fullmatch(r'zeroos-(run[1-9][0-9]*-[0-9]{8})', release_id)
            if version is None:
                raise ValueError('Versioned release identity invalid')
            paths['installationProfile'] = 'scripts/installation-profiles/application-support-' + version[1] + '.json'
        paths['releaseProfile'] = 'scripts/release-profiles/' + release_id + '.json'
        object_fields(value['anchors'], ('runtimeInventorySha256', 'provenance'))
        digest(value['anchors']['runtimeInventorySha256'])
        provenance(value['anchors']['provenance'], release_id, value['schema'])
    object_fields(value['sources'], paths)
    root = Path(source_root).resolve(strict=True)
    files = {}
    for key, relative in paths.items():
        ref = value['sources'][key]
        object_fields(ref, ('path', 'sha256'))
        if ref['path'] != relative:
            raise ValueError('Source authority path mismatch: ' + key)
        expected = digest(ref['sha256'])
        path = root / relative
        if path.resolve(strict=True) != path or not path.is_file():
            raise ValueError('Source must be a regular checkout file: ' + key)
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError('Source SHA-256 mismatch: ' + key)
        files[key] = path

    runtime = read_json(files['runtimeManifest'])
    object_fields(runtime, ('schema', 'version', 'platform', 'architecture', 'sha256', 'executable'))
    if type(runtime['schema']) is not int or runtime['schema'] != 1:
        raise ValueError('Runtime manifest schema invalid')
    digest(runtime['sha256'])
    if any(not isinstance(runtime[k], str) or not runtime[k] for k in ('version', 'platform', 'architecture', 'executable')):
        raise ValueError('Runtime manifest identity missing')
    package = read_json(files['package'])
    dependencies = read_json(files['dependencies'])
    if not isinstance(package, dict) or not isinstance(dependencies, dict) or package.get('name') != dependencies.get('name'):
        raise ValueError('Dependency/package identity mismatch')
    # Overrides may supply fixtures, but cannot change the authority whose
    # pure helper this process actually uses or execute alternate Python.
    helper_hash = hashlib.sha256(Path(launch_profiles.__file__).read_bytes()).hexdigest()
    if helper_hash != value['sources']['launchProfiles']['sha256']:
        raise ValueError('Launch profile source differs from imported authority')
    launch = launch_profiles.launch_profile(launch_name)
    result = {'schema': 1, 'profile': profile, 'status': 'PASS', 'scope': 'expected-source-identity-only',
              'roles': list(launch.roles), 'ports': list(launch.ports), 'node': runtime,
              'sources': value['sources'], 'optionalResources': {key: 'NOT_APPLICABLE' for key in optional}}
    if installed:
        release = validate_profile(read_json(files['releaseProfile']))
        layout = read_json(files['installationProfile'])
        object_fields(layout, ('schema', 'layout', 'baseCommit', 'baseTree', 'frontendDigest',
                              'controllerReleaseSourceSha256', 'installationToolSha256'))
        if type(layout['schema']) is not int or layout['schema'] != 1 or layout['layout'] != 'application-support':
            raise ValueError('Installation profile schema/layout mismatch')
        for key in ('baseCommit', 'baseTree'):
            if not isinstance(layout[key], str) or not re.fullmatch(r'[0-9a-f]{40}', layout[key]):
                raise ValueError('Installation source identity invalid')
        for key in ('frontendDigest', 'controllerReleaseSourceSha256', 'installationToolSha256'):
            digest(layout[key])
        if release['releaseID'] != release_id or release['frontendDigest'] != layout['frontendDigest']:
            raise ValueError('Release/installation profile identity mismatch')
        for owner, field, source in ((release, 'launcherSha256', 'launcher'),
                                     (release, 'controllerIntentsSha256', 'controllerIntents'),
                                     (layout, 'installationToolSha256', 'installationTool'),
                                     (layout, 'controllerReleaseSourceSha256', 'controllerRelease')):
            if owner[field] != value['sources'][source]['sha256']:
                raise ValueError('Profile/source identity mismatch: ' + source)
        result.update(releaseID=release_id, buildVersion=release['buildVersion'],
                      frontendDigest=release['frontendDigest'],
                      runtimeInventorySha256=value['anchors']['runtimeInventorySha256'])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', choices=tuple(CONTRACTS), required=True)
    parser.add_argument('--contract', type=Path)
    parser.add_argument('--source-root', type=Path, default=ROOT)
    args = parser.parse_args()
    path = args.contract if args.contract is not None else args.source_root / 'scripts/environment-contracts' / CONTRACTS[args.profile]
    try:
        result = validate_contract(read_json(path), args.profile, args.source_root)
    except (OSError, ValueError, TypeError, RecursionError) as error:
        print('FAIL environment contract: ' + str(error), file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
