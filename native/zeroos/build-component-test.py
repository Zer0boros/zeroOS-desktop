#!/usr/bin/env python3
"""Create and ad-hoc sign a disposable offline component qualification app."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'scripts'))
from bundle_signing import seal_app
from component_update_worker import APP_NAME, COMPONENTS, QUALIFICATION, require_private_directory
from installer_fixture_scope import COMPONENT_ROOT, TREE, component_scope_swift
from installer_component_artifacts import COMPONENT_PINS, load_component_pin
from installer_owned_python import stage_owned_python
from desktop_release import write_json, write_release_inventory


# Fixed import closure of the test backends and the existing release-inventory reader.
WORKER_MODULES = {
    'backup_inventory', 'bundle_signing', 'checkpoint_binding', 'component_update_worker',
    'content_layout', 'desktop_release', 'doctor_environment', 'doctor_history', 'doctor_ready',
    'environment_contract', 'external_data_root', 'frontend_resources', 'identity_selection',
    'installer_component_artifacts', 'installer_component_retention', 'installer_fixture_scope', 'installer_owned_python',
    'installer_startup', 'installer_transaction', 'installer_zvid',
    'key_helper_pin', 'launch_profiles', 'local_signing', 'native_installation', 'owned_runtime',
    'personal_imagine_content', 'personal_media_content', 'personal_preview', 'personal_provision',
    'portable_backup_inventory', 'portable_creation', 'private_connection', 'qualification',
    'raw_log_retention', 'release_preflight', 'restore_promotion', 'rollback_kit', 'rollback_python',
    'system_map', 'zeroos_doctor',
}


def build(output):
    output = Path(output).absolute()
    if (output.parent != TREE or not COMPONENT_ROOT.fullmatch(output.name)
            or output.exists() or output.is_symlink() or os.getuid() == 0):
        raise ValueError('Use a fresh, private /private/tmp/zeroos-component-test-* folder.')
    output.mkdir(mode=0o700)
    info = require_private_directory(output)
    app = output/APP_NAME
    executable = app/'Contents/MacOS/ComponentTest'
    executable.parent.mkdir(parents=True)
    resources = app/'Contents/Resources'
    worker = resources/'worker'
    worker.mkdir(parents=True)
    for name in sorted(WORKER_MODULES | set(COMPONENTS.values())):
        original = ROOT/'scripts'/(name+'.py')
        if not original.is_file() or original.is_symlink():
            raise ValueError('The closed component worker source is incomplete.')
        shutil.copyfile(original, worker/original.name)

    release = resources/'offline/release'
    release.mkdir(parents=True)
    for relative in COMPONENT_PINS.values():
        target = release/relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT/relative, target)
    python = json.loads((release/COMPONENT_PINS['mlx']).read_bytes())['python']
    stage_owned_python(release,python['version'],python['sha256'])
    proof = release.parent/'release.inventory.json'
    write_release_inventory(release, proof)
    digest = sha256(proof.read_bytes()).hexdigest()
    for component in COMPONENTS:
        load_component_pin(release, digest, component)
    write_json(resources/'component-test.json',
               {'profile': QUALIFICATION, 'root': [info.st_dev, info.st_ino], 'inventorySha256': digest})
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': 'local.zeroos.component-test', 'CFBundleName': 'zeroOS Component Test',
        'CFBundleDisplayName': 'zeroOS Component Test', 'CFBundleExecutable': 'ComponentTest',
        'CFBundlePackageType': 'APPL', 'CFBundleVersion': '1', 'CFBundleShortVersionString': '0.1',
        'LSMinimumSystemVersion': '13.0', 'NSPrincipalClass': 'NSApplication',
    }))
    scope = output/'ComponentScopeRules.swift'
    scope.write_text(component_scope_swift(), encoding='utf-8')
    subprocess.run(['/usr/bin/xcrun', 'swiftc', '-swift-version', '5', '-parse-as-library',
                    '-target', 'arm64-apple-macos13.0', '-module-cache-path', str(output/'swift-cache'),
                    '-file-prefix-map', str(ROOT)+'=.', '-framework', 'AppKit', '-framework',
                    'LocalAuthentication', '-framework', 'Security', '-D', 'ZEROOS_COMPONENT_TEST',
                    str(scope), str(ROOT/'native/zeroos/ComponentFixtureScope.swift'), str(ROOT/'native/zeroos/ComponentTest.swift'),
                    '-o', str(executable)], check=True)
    seal_app(app)
    print('Signed disposable component test app.')
    return app


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    build(args.output)
