"""Release-only code and test artifacts that cannot be members of a public runtime."""
import re

NODE_PACKAGING_SLOTS = ('server/releaseNodeDigest.ts', 'runtime-manifest.json', 'server/archiveEngine.lock.json')

_BUILD_ONLY_MODULES = frozenset({
    'component_update_worker', 'installer_69203_start_copy',
    'installer_component_rehearsal', 'installer_image_build_inventory', 'installer_image_privacy',
    'installer_owned_projection', 'installer_owned_signed_python', 'installer_owned_issuer_freeze',
    'installer_owned_release_files', 'installer_owned_unsigned_native', 'installer_owned_sign_release',
    'installer_issuer_freeze', 'installer_j5_probe', 'installer_k1_custody',
    'installer_lock_custody', 'installer_maintenance_gate', 'installer_owner_qualification_entry',
    'installer_official_package_build',
    'installer_privacy_census', 'installer_private_der', 'installer_private_pem', 'installer_public_provenance',
    'installer_owner_dependency_scan', 'installer_release_command', 'installer_release_freeze',
    'installer_release_enrollment_reader', 'installer_release_document', 'installer_release_engine', 'installer_release_native', 'installer_release_issuer', 'installer_release_image',
    'installer_release_members', 'installer_release_publication', 'installer_release_terms', 'installer_release_inputs', 'installer_signature_names',
    'installer_runtime_assembly', 'installer_runtime_reuse',
    'installer_s4_continuity', 'installer_s4_controller', 'installer_s4_emitter',
    'installer_signing_inventory', 'installer_signing_journal', 'installer_signing_receipt',
    'installer_submission_resume', 'preflight-hidden-accounts',
})

# Source-maintenance packaging is separate from delivered runtime assembly.
_RELEASE_PROGRAMS = frozenset({
    'native/zeroos/installerownedpythoncheck.m', 'native/zeroos/installerownedpythonteam.h',
    'scripts/installer-entry-build.py', 'scripts/installer-finder-package.py',
    'scripts/phone-release-package.py', 'scripts/qualification-package.py',
    'scripts/release_profile_mint.py', 'scripts/package-source.sh', 'scripts/repository-privacy.mjs',
    'scripts/build-archive-engine.sh', 'scripts/stage-owned-runtime.py', 'scripts/build-personal.mjs',
    'scripts/provision-archive-engine.mjs', 'scripts/install-order-e2e.py',
    'scripts/portable-restore-qualify.mjs',
    'scripts/personal-provision-qualify.ts', 'scripts/qualify-auto.mjs',
    'scripts/validation-network-probe.mjs', 'scripts/identity-recovery-probe.ts',
    'scripts/post-a03-audit-qualification.ts', 'scripts/x01-qualification.ts',
    'scripts/x09-1-boundaries.ts', 'scripts/x011-mitigation.ts', 'client/phase2duiharness.ts',
    'scripts/s01-startup-capture.py', 'scripts/s01-startup-progress.py', 'scripts/s17-public-preview.py',
    'scripts/s29-raw-log-retention.py', 'scripts/x10-2-launcher-readiness.py',
    'scripts/qk-project-knowledge.ts', 'scripts/qs-semantic-recall.ts',
    'scripts/prepare-coding-preview.py', 'scripts/installer-owner-qualification.py',
    'scripts/content-promotion-probe.py', 'scripts/omlx-benchmark.mjs', 'scripts/omlx-benchmark-direct.mjs',
    'scripts/backup-restore-drill.sh',
    'native/zer0/build-dev.py', 'native/zer0/build-release.py', 'native/zeroos/build-paired.py',
})
_TEST_DIRECTORIES = frozenset({
    'test', 'tests', '__tests__', 'testdata', 'testsupport', 'fixtures', '__fixtures__',
    'spec', 'specs', '__mocks__',
})
_TEST_WORDS = frozenset({'test', 'tests', 'spec', 'fixture', 'fixtures'})
_TEST_TOOL_DIRECTORIES = frozenset({
    'scripts/browser-qualification', 'scripts/users-access-preview', 'scripts/identity-preview',
    'scripts/identity-recovery-preview', 'server/codingharness',
})
_QUALIFICATION_CASE = re.compile(r'scripts/r[0-9]+[a-z]?(?:-[0-9]+[a-z]?)?-[^/]+\.(?:ts|py)$')
_TEST_TOKENS = re.compile(r'[._-]+')
# Production authorities and user-facing Model Tester workloads with fixture terminology.
_RUNTIME_FILES = frozenset({
    'scripts/installer_fixture_scope.py', 'scripts/installer-fixture-scope.mjs',
    'scripts/installer-fixture-scope.d.mts', 'native/zeroos/componentfixturescope.swift',
    'server/modeltesterfixtures.ts', 'server/codingbenchmark/runfixture.ts',
})
_RUNTIME_PYTHON = 'installer_fixture_scope'


# Distribution excludes the GPLv2-with-exceptions fonts from this vendor package.
_PDFJS_EXCLUDED = frozenset({
    'liberationsans-regular.ttf', 'liberationsans-bold.ttf', 'liberationsans-italic.ttf',
    'liberationsans-bolditalic.ttf', 'license_liberation',
})

def release_tool_member(name):
    """These zeroOS release programs cannot ship from any source, including vendor input."""
    parts = name.lower().split('/')
    # The tracked restore reader belongs only at its exact first-party path.
    if parts[-2:] == ['scripts','qualify-zeroos-restore.ts']:
        return name != 'scripts/qualify-zeroos-restore.ts'
    if parts[-4:-1] == ['node_modules','pdfjs-dist','standard_fonts'] and parts[-1] in _PDFJS_EXCLUDED:
        return True
    if 'owned-python-inputs' in parts or any(part.partition('.')[0] in _BUILD_ONLY_MODULES for part in parts):
        return True
    # Match the project-relative script or native program even inside a packaged component.
    return '/'.join(parts[-2:]) in _RELEASE_PROGRAMS or '/'.join(parts[-3:]) in _RELEASE_PROGRAMS


# The 48-file P3 supplier inventory includes this upstream license-header test as documentation.
# Only its verified, non-executable bytes have a place in the assembled release's notices.
P3_NOTICE_PATH = 'docs/third-party/p3-go/dependency-notices/tailscale.com@v1.104.7/license_test.go'
_P3_NOTICE_SHA256 = '6c10979d9859262305f3a9971502aca4a20d9531f71ad2fc5cf66c258d21fd1e'


def build_only_member(name, *, row=None):
    """Classify a first-party path. Only authenticated dependency rows get the vendor policy."""
    if (name == P3_NOTICE_PATH and row is not None and row.get('type') == 'file'
            and type(row.get('mode')) is int and row['mode'] == 0o644
            and type(row.get('bytes')) is int and row['bytes'] == 3429
            and row.get('sha256') == _P3_NOTICE_SHA256):
        return False
    if release_tool_member(name):
        return True
    path = name.lower()
    parts = path.split('/')
    if any(part in _TEST_DIRECTORIES for part in parts):
        return True

    # An app inventory names bundled project resources from Contents/Resources.
    path = ('/' + path).rpartition('/contents/resources/')[2].lstrip('/')
    parts = tuple(path.split('/'))
    leaf = parts[-1]
    stem = leaf.partition('.')[0]
    if path in _RUNTIME_FILES or (stem == _RUNTIME_PYTHON and
            (len(parts) == 1 or parts[:-1] == ('scripts', '__pycache__'))):
        return False
    if '/'.join(parts[:2]) in _TEST_TOOL_DIRECTORIES or _QUALIFICATION_CASE.fullmatch(path):
        return True
    if path.startswith('server/') and len(parts) == 2 and leaf.endswith('.worker.ts'):
        # The repository's server/*.worker.ts units are subprocess fixtures of registered tests.
        return True
    if not _TEST_WORDS.isdisjoint(_TEST_TOKENS.split(leaf)):
        return True
    return (stem.endswith(('fixture', 'fixtures', 'testutils', 'tests')) or
            stem == 'componenttest' or leaf.startswith(('validate-safe', 'test_')))
