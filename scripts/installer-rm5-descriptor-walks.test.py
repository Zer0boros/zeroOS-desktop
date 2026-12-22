"""RM5 (217 #5): one packaged-runtime classification per official Install, locked checks unchanged.

Reproducer for the repeated fresh_runtime_descriptor walks before installation_lock
(installer_official_actions._confirmed_install -> _checked_destination x2 -> coordinator._fresh_runtime).
Offline, synthetic, no app launch, no approval prompt, no external process.
"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import native_installation as installation
import installer_runtime_package as runtime_package
from installer_public_chooser import CheckResult

MANIFEST = {'releaseID': 'rm5-fixture', 'runtimeInventorySha256': '5'*64,
            'releaseProfile': {'identity': {'workspace': 'rm5-qualification'}}}
RAW = json.dumps(MANIFEST, sort_keys=True).encode()


class _LockProbe:
    """Records whether installation_lock is held whenever the descriptor is computed."""
    def __init__(self):
        self.depth, self.calls = 0, []
        self.original = installation.installation_lock

    @contextmanager
    def lock(self, *args, **kwargs):
        with self.original(*args, **kwargs) as held:
            self.depth += 1
            try:
                yield held
            finally:
                self.depth -= 1

    def descriptor(self, package, manifest):
        self.calls.append(('before' if self.depth == 0 else 'after', manifest['runtimeInventorySha256']))
        return {'installedDigest': 'd'*64}


class OfficialInstallDescriptorCount(unittest.TestCase):
    def run_install(self, *, stamp, manifests=None):
        import installer_official_actions as entry
        import installer_fresh_coordinator as coordinator

        scratch = tempfile.TemporaryDirectory(prefix='rm5-')
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name).resolve()/'home'
        home.mkdir(mode=0o700)
        held = Mock()
        sequence = list(manifests or [MANIFEST])
        def destination_manifest():
            return sequence.pop(0) if len(sequence) > 1 else sequence[0]
        delivery = SimpleNamespace(
            home=home, applications=home/'Apps', applications_fd=None, package=(home/'pkg', hashlib.sha256(RAW).hexdigest(), 'x'),
            _held=held, _admission_stamp=stamp, running_issuer=lambda: {'engine': 5}, signing=None, sealed_members={},
            fresh_destination_manifest=destination_manifest, checked_manifest=lambda package: destination_manifest(),
            target_manifest_bytes=lambda: json.dumps(sequence[0], sort_keys=True).encode())
        probe = _LockProbe()
        seen = []

        def install(service, token, **kwargs):
            # The real coordinator classification, then the real installation lock (nothing else runs).
            seen.append(service._fresh_runtime() is not None)
            with installation.installation_lock(service.home, os.getuid()):
                pass

        def created(path, volume, created_list):
            path.mkdir(mode=0o700)
            created_list.append(path)

        with patch.object(runtime_package, 'fresh_runtime_descriptor', probe.descriptor), \
             patch.object(installation, 'installation_lock', probe.lock), \
             patch('installer_chooser_destination._read_destination', return_value=CheckResult.CHECK_INSTALL), \
             patch('installer_public_chooser.before_applications', return_value=None), \
             patch('installer_apps_update.interrupted_update', return_value=None), \
             patch.object(entry, '_created_folder', side_effect=created), \
             patch.object(entry, '_fresh_offer', return_value=(home/'offer', {'token': 't'*64})), \
             patch.object(entry, '_install_cleanup'), \
             patch.object(coordinator.identity_selection, 'validate_policy',
                          return_value={'schema': 2, 'mode': 'production-required', 'scope': 'production',
                                        'workspace': 'rm5-qualification'}), \
             patch.object(coordinator, 'checked_sha', side_effect=lambda value: hashlib.sha256(delivery.target_manifest_bytes()).hexdigest()), \
             patch.object(coordinator, '_FreshEnrollmentDriver'), \
             patch.object(coordinator._FreshCoordinator, 'install', install):
            self.assertEqual(entry._confirmed_install(delivery, object(), Mock()), 0)
        self.assertEqual(seen, [True])
        self.assertGreaterEqual(held.check_current.call_count, 2)
        return probe.calls

    def test_read_only_admission_classifies_the_packaged_runtime_once_before_the_lock(self):
        calls = self.run_install(stamp=('read-only', 1))
        print(f'RM5 official clean-Mac Install: fresh_runtime_descriptor calls = {len(calls)} {calls}')
        self.assertTrue(all(when == 'before' for when, _ in calls), calls)
        self.assertEqual(len(calls), 1, calls)

    def test_without_read_only_admission_every_site_still_classifies(self):
        calls = self.run_install(stamp=None)
        self.assertEqual(len(calls), 3, calls)

    def test_a_changed_runtime_declaration_is_classified_again(self):
        other = dict(MANIFEST, runtimeInventorySha256='6'*64)
        calls = self.run_install(stamp=('read-only', 1), manifests=[MANIFEST, other])
        self.assertEqual([digest[0] for _, digest in calls], ['5', '6'], calls)


    def test_a_changed_release_id_is_classified_again(self):
        other = dict(MANIFEST, releaseID='rm5-fixture-other')
        calls = self.run_install(stamp=('read-only', 1), manifests=[MANIFEST, other])
        self.assertEqual(len(calls), 2, calls)


here = Path(__file__).parent
placement = runpy.run_path(str(here/'installer-runtime-fresh-placement.test.py'))


class MappedInstallWalkCount(placement['MappedFreshTests']):
    """Packaged, installed and shell tree walks for one mapped Install after the official classification."""

    def test_rm5_walks_per_mapped_install(self):
        import installer_mapped_fresh_publication as mapped
        import installer_fresh_coordinator as coordinator
        from installer_runtime_contents import RUNTIME

        depth, walks = [0], []
        original_lock = installation.installation_lock

        @contextmanager
        def lock(*args, **kwargs):
            with original_lock(*args, **kwargs) as held:
                depth[0] += 1
                try:
                    yield held
                finally:
                    depth[0] -= 1

        def counted(original):
            def walk(parent, name, rows, device, *args, **kwargs):
                kind = ('packaged' if name == RUNTIME else
                        'installed' if re.fullmatch(r'[0-9a-f]{64}', str(name)) else 'shell')
                walks.append((kind, depth[0] > 0))
                return original(parent, name, rows, device, *args, **kwargs)
            return walk

        j = self.joined
        with self.mapped_install() as fixture_service, \
             patch.object(installation, 'installation_lock', lock), \
             patch.object(runtime_package, '_check_tree', counted(runtime_package._check_tree)), \
             patch.object(mapped, '_check_tree', counted(mapped._check_tree)):
            s = fixture_service
            # The official route's one classification (installer_official_actions._checked_destination).
            descriptor = runtime_package.fresh_runtime_descriptor(s.package, s.manifest)
            arguments = (s.home, s.applications, s.package, s.manifest, s.manifest_bytes, s.volume, s.authority,
                         s.reverify_payload)
            options = dict(running_issuer=s.running_issuer, sealed_members=s.sealed_members)
            try:
                service = coordinator._FreshCoordinator(*arguments, runtime_descriptor=descriptor, **options)
            except TypeError:
                service = s  # aaed593: the coordinator cannot accept the admitted classification
            service.install(j.token)
        counts = {(kind, locked): walks.count((kind, locked))
                  for kind in ('packaged', 'installed', 'shell') for locked in (False, True)}
        print(f'RM5 walks per mapped Install (kind, under installation_lock): {counts}')
        # Target: one unlocked packaged classification; every locked check unchanged (F0-F3).
        self.assertEqual(counts, {('packaged', False): 1, ('packaged', True): 5,
                                  ('installed', False): 0, ('installed', True): 4,
                                  ('shell', False): 0, ('shell', True): 4}, counts)


def load_tests(loader, tests, pattern):
    # Only the RM5 cases; the inherited placement fixture tests stay in their own file.
    suite = unittest.TestSuite(loader.loadTestsFromTestCase(OfficialInstallDescriptorCount))
    suite.addTest(MappedInstallWalkCount('test_rm5_walks_per_mapped_install'))
    return suite


if __name__ == '__main__':
    unittest.main()
