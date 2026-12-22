"""Opt-in actual immutable release fixtures. No apps/services/ports/model execution."""
import inspect
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'scripts'))
import desktop_release as builder
from frontend_resources import write_manifest

# Independent accepted R2 pins; never derived from the candidate being verified.
PROFILE = {'schema': 1, 'releaseID': 'zeroos-run52-20261010',
    'productCommit': '16d1ccfa294560ed61109a230d199d9c806214ac',
    'productTree': '600574a5c9cccb82eeac3e936d2b410e8923eb83',
    'frontendDigest': '717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d',
    'launcherSha256': '5973cdf5d9bdc8e592a4f71acb862a6ab0506491eca74a39e9abda66d2bd4c80',
    'controllerIntentsSha256': '6a9265a02408beff5543ca4778ec5e924aeaea682b00463edfc0c85080dbcb0b',
    'productInventorySha256': '205d1ac34fd9c03bbafa33c6d7fa0143794d64afd7b84845d1f842e1aabe31b8',
    'buildVersion': '52'}

@unittest.skipUnless(os.environ.get('ZEROOS_QUALIFIED_INPUT') and os.environ.get('ZEROOS_TEST_FRONTEND'),
    'explicit qualified runtime and isolated frontend inputs required')
class MatchedReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='matched-release-fixture-')
        cls.root = Path(cls.temporary.name).resolve()
        cls.release = cls.root / 'release'
        cls.proof = cls.root / 'inventory.json'

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def ensure_release(self):
        if not self.release.exists():
            kwargs = {'profile': PROFILE} if 'profile' in inspect.signature(builder.assemble_release).parameters else {}
            try:
                self.binding = builder.assemble_release(ROOT, Path(os.environ['ZEROOS_QUALIFIED_INPUT']),
                    Path(os.environ['ZEROOS_TEST_FRONTEND']), self.release, PROFILE['releaseID'], **kwargs)
            except ValueError as error:
                self.fail('Source-pinned R2 frontend must assemble without weakening legacy pins: ' + str(error))
            builder.write_release_inventory(self.release, self.proof)

    def verify(self, release, proof):
        kwargs = {'profile': PROFILE} if 'profile' in inspect.signature(builder.verify_release).parameters else {}
        return builder.verify_release(release, proof, **kwargs)

    def clone(self):
        self.ensure_release()
        temporary = tempfile.TemporaryDirectory(prefix='matched-tamper-fixture-')
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        shutil.copytree(self.release, root / 'release', symlinks=True)
        shutil.copyfile(self.proof, root / 'inventory.json')
        return root / 'release', root / 'inventory.json'

    def test_a_actual_current_source_profile_assembles_and_verifies(self):
        self.ensure_release()
        result = self.verify(self.release, self.proof)
        self.assertEqual(result['frontendDigest'], PROFILE['frontendDigest'])
        self.assertEqual(result['releaseID'], 'zeroos-run52-20261010')
        self.assertEqual(builder.sha(self.release / 'scripts/controller_intents.py'), PROFILE['controllerIntentsSha256'])

    def test_default_legacy_profile_refuses_current_digest(self):
        self.ensure_release()
        with self.assertRaises(ValueError):
            builder.verify_release(self.release, self.proof)

    def test_changed_frontend_asset_refuses_even_with_regenerated_internal_manifests(self):
        release, proof = self.clone()
        asset = release / 'frontend/index.html'; asset.write_bytes(asset.read_bytes() + b'\n<!-- tampered -->\n')
        manifest = write_manifest(release / 'frontend')
        service = json.loads((release / 'frontend-service.json').read_text()); service['digest'] = manifest['digest']
        builder.write_json(release / 'frontend-service.json', service)
        builder.write_release_inventory(release, proof)
        with self.assertRaises(ValueError): self.verify(release, proof)

    def test_wrong_launcher_refuses_even_with_rewritten_backend_and_inventory(self):
        release, proof = self.clone()
        launcher = release / 'scripts/launcher.py'; launcher.write_bytes(launcher.read_bytes() + b'\n# wrong launcher\n')
        backend = json.loads((release / 'backend-release.json').read_text()); backend['launcherSha256'] = builder.sha(launcher)
        builder.write_json(release / 'backend-release.json', backend); builder.write_release_inventory(release, proof)
        with self.assertRaises(ValueError): self.verify(release, proof)

    def test_wrong_intent_helper_refuses_even_with_rewritten_inventory(self):
        release, proof = self.clone()
        helper = release / 'scripts/controller_intents.py'; helper.write_bytes(helper.read_bytes() + b'\n# wrong helper\n')
        builder.write_release_inventory(release, proof)
        with self.assertRaises(ValueError): self.verify(release, proof)

    def test_wrong_manifest_release_id_refuses_even_with_rewritten_inventory(self):
        release, proof = self.clone()
        backend = json.loads((release / 'backend-release.json').read_text()); backend['releaseID'] = 'unrelated-release'
        builder.write_json(release / 'backend-release.json', backend); builder.write_release_inventory(release, proof)
        with self.assertRaises(ValueError): self.verify(release, proof)

    def test_substituted_backend_source_refuses_even_with_rewritten_inventory(self):
        release, proof = self.clone()
        backend = release / 'server/index.ts'; backend.write_bytes(backend.read_bytes() + b'\n// substituted backend\n')
        builder.write_release_inventory(release, proof)
        with self.assertRaises(ValueError): self.verify(release, proof)

    def test_wrong_frontend_helper_refuses_even_with_rewritten_inventory(self):
        release, proof = self.clone()
        helper = release / 'native/frontend/zeroos-frontend'; helper.write_bytes(helper.read_bytes() + b'wrong helper')
        service = json.loads((release / 'frontend-service.json').read_text()); service['helperSha256'] = builder.sha(helper)
        builder.write_json(release / 'frontend-service.json', service); builder.write_release_inventory(release, proof)
        with self.assertRaises(ValueError): self.verify(release, proof)

@unittest.skipUnless(os.environ.get('ZEROOS_TEST_PAIR'), 'explicit built pair required')
class FinalBundleEvidenceTests(unittest.TestCase):
    def test_delivered_viewer_manifest_describes_final_sealed_bytes(self):
        pair = Path(os.environ['ZEROOS_TEST_PAIR'])
        manifest = json.loads((pair / 'viewer-build-manifest.json').read_text())
        app = pair / 'ZER0.app'
        actual = {str(p.relative_to(app)): {'size': p.stat().st_size, 'sha256': builder.sha(p)}
            for p in app.rglob('*') if p.is_file()}
        self.assertEqual(manifest['files'], actual)
        self.assertEqual(manifest['signing'], 'LOCAL_ADHOC_STRICT_PASS; no Developer ID signing or notarization')
        self.assertIn('compilerSignedFiles', manifest)

if __name__ == '__main__': unittest.main()
