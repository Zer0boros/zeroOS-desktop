"""Official helper lock, held-file signature and starting-release contract on disposable fixtures."""
from hashlib import sha256
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import installer_official_helper_pin as helper
import installer_starting_release as starting
import key_helper_pin as macho
from installer_maintenance_engine import canonical
from installer_signing_trust import official_requirement


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = runpy.run_path(str(ROOT/'scripts/installer-official-helper-pin.test.py'))
RESOURCE = 'zeroos-key-helper-component.json'


class HelperRuntimeTests(unittest.TestCase):
    def test_strict_component_wire_format(self):
        digest = 'a'*64
        fields = dict(schema=1, sha256=digest, generation=4, minimumPeerBuild=69204)
        raw = canonical(fields)
        self.assertEqual(helper.canonical_lock(digest, 4, 69204), raw)
        self.assertEqual(helper.read_component(raw), helper.HelperComponent(digest, 4, 69204))
        invalid = [raw.rstrip(), b' '+raw, raw.replace(b'"schema":1', b'"schema":1,"schema":1'),
                   b' '*1025, canonical(dict(fields, extension=1))]
        for field, values in [('minimumPeerBuild',(0, True, 10**9)), ('schema',(True,2)),
                              ('generation',(3,True)), ('sha256',('abc','A'*64))]:
            invalid.extend(canonical(dict(fields, **{field:value})) for value in values)
        for other in invalid:
            with self.subTest(other=other[:25]), self.assertRaises(helper.HelperRefusal):
                helper.read_component(other)

    def test_manifest_carries_the_closed_pin_under_the_independent_line(self):
        fixture = FIXTURE['OfficialHelperPinTests']()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        starting._validate_official_helper_pin(fixture.pin, fixture.expected)
        for pin in (None, {}, dict(fixture.pin, team='ANOTHERABC'), dict(fixture.pin, unrelated=True)):
            with self.subTest(pin=pin), self.assertRaises(starting.StartRefusal):
                starting._validate_official_helper_pin(pin, fixture.expected)

    def test_absent_unsigned_or_unbound_member_never_yields_an_identity(self):
        fixture = FIXTURE['OfficialHelperPinTests']()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        folder = fixture.viewer/'Contents/Resources'
        folder.mkdir()
        lock = helper.canonical_lock(fixture.digest, 4, 69204)
        fixture.pin['componentLockSHA256'] = sha256(lock).hexdigest()
        genuine = folder/RESOURCE
        decoy = fixture.apps/'helper-pin.json'
        decoy.write_bytes(canonical(fixture.pin))
        viewer = fixture.viewer.resolve()
        # Isolate the helper boundary after an independently qualified viewer signature.
        with patch.object(helper.trust, 'verify_official_artifact'), patch.object(helper, 'observe_signature') as observer:
            with self.assertRaises(helper.HelperRefusal):
                helper.verify_viewer_helper(viewer, fixture.pin, fixture.expected)
            genuine.write_bytes(lock)
            for name in ('missing', 'unsigned', 'different lock'):
                with self.subTest(name=name):
                    if name == 'missing':
                        fixture.helper.unlink()
                    elif name == 'unsigned':
                        fixture.helper.write_bytes(b'unsigned test helper')
                    else:
                        fixture.helper.write_bytes(FIXTURE['SYNT']())
                        genuine.write_bytes(lock.rstrip())
                    before = (genuine.read_bytes(), decoy.read_bytes(), sorted(folder.iterdir()))
                    with self.assertRaises(helper.HelperRefusal):
                        helper.verify_viewer_helper(viewer, fixture.pin, fixture.expected)
                    self.assertEqual((genuine.read_bytes(), decoy.read_bytes(), sorted(folder.iterdir())), before)
            observer.assert_not_called()

    def test_exact_manifest_pin_and_signed_resource_join(self):
        fixture = FIXTURE['OfficialHelperPinTests']()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        viewer = fixture.viewer.resolve()
        folder = viewer/'Contents/Resources'
        folder.mkdir()
        lock = helper.canonical_lock(fixture.digest, 4, 69204)
        (folder/RESOURCE).write_bytes(lock)
        pin = dict(fixture.pin, componentLockSHA256=sha256(lock).hexdigest())
        decoy = viewer.parent/'helper-pin.json'
        seal = helper.HelperSignature(fixture.sealed, True, fixture.digest, fixture.cdhash)
        with patch.object(helper.trust, 'verify_official_artifact') as app, \
                patch.object(helper, 'observe_signature', return_value=seal):
            for decoy_bytes in (b'junk', canonical(pin)):
                decoy.write_bytes(decoy_bytes)
                result = helper.verify_viewer_helper(viewer, pin, fixture.expected)
                self.assertEqual(result, helper.VerifiedHelper(fixture.digest+':'+fixture.cdhash, 69204))
                app.assert_called_with(fixture.expected, fixture.expected, 'ZER0.app', viewer)
                with self.assertRaises(helper.HelperRefusal):
                    helper.verify_viewer_helper(viewer, None, fixture.expected)
                with self.assertRaises(helper.HelperRefusal):
                    helper.verify_viewer_helper(viewer, dict(pin, componentLockSHA256='f'*64), fixture.expected)
                self.assertEqual(decoy.read_bytes(), decoy_bytes)

    def test_held_real_signed_v4_helper_requires_external_developer_id(self):
        # Build the actual in-memory v4 fixture; no execution, certificate or key service.
        expected = FIXTURE['line']()
        official = official_requirement(expected, 'helper')
        fixture_requirement = 'identifier "'+macho.IDENTIFIER+'"'
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            viewer = root/'ZER0.app'
            binary = viewer/macho.HELPER_RELATIVE
            binary.parent.mkdir(parents=True)
            resources = viewer/'Contents/Resources'
            resources.mkdir()
            source = ROOT/'native/zer0-key-helper'
            cache = root/'cache'
            subprocess.run(['/usr/bin/xcrun','swiftc','-D','ZEROOS_KEY_HELPER_V4','-swift-version','5',
                '-target','arm64-apple-macos13.0','-parse-as-library','-module-cache-path',cache,
                '-Xcc','-fmodules-cache-path='+str(cache),source/'KeyHelperPolicy.swift',
                source/'v4/KeyHelperV4Policy.swift',source/'tests/KeyHelperV4MemoryTests.swift','-o',binary],
                capture_output=True, check=True, timeout=100)
            for requirement in (fixture_requirement, official):
                subprocess.run(['/usr/bin/codesign','--force','--sign','-','--timestamp=none','--options','runtime',
                                '--identifier',macho.IDENTIFIER,'--requirements','=designated => '+requirement,binary],
                               check=True, capture_output=True)
                raw = binary.read_bytes()
                facts = macho.code_signature(raw)
                self.assertEqual(facts['flags'], 0x10002)
                with binary.open('rb') as held:
                    accepted = helper.observe_signature(held.fileno(), fixture_requirement)
                    refused = helper.observe_signature(held.fileno(), official)
                self.assertTrue(accepted.satisfies_external)
                self.assertFalse(refused.satisfies_external)
                self.assertEqual(accepted.sha256, sha256(raw).hexdigest())
                self.assertEqual(accepted.cdhash, facts['cdhash'])
                if requirement == official:
                    self.assertEqual(accepted.sealed_requirement, helper.compiled_helper_requirement(expected))
                lock = helper.canonical_lock(accepted.sha256, 4, 69204)
                (resources/RESOURCE).write_bytes(lock)
                pin = dict(schema=2, kind='developer-id', role='helper', team=expected.team,
                           identifier=macho.IDENTIFIER, arch='arm64', helperVersion=4, codeDirectoryFlags=65536,
                           size=len(raw), sha256=accepted.sha256, cdhash=facts['cdhash'],
                           componentLockSHA256=sha256(lock).hexdigest())
                apps = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
                bundle = os.open(viewer, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    with self.assertRaises(helper.HelperRefusal):
                        helper.verify_helper(canonical(pin), expected, lock, apps, bundle,
                                             observe_signature=helper.observe_signature, read_component=helper.read_component)
                finally:
                    os.close(bundle)
                    os.close(apps)
            # Remove the signature from this temporary genuine Mach-O. No helper execution.
            subprocess.run(['/usr/bin/codesign','--remove-signature',binary], check=True, capture_output=True)
            with binary.open('rb') as unsigned, self.assertRaises(helper.HelperRefusal):
                helper.observe_signature(unsigned.fileno(), official)


if __name__ == '__main__':
    unittest.main()
