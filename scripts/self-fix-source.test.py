#!/usr/bin/env python3
"""Synthetic offline source witnesses. No live install, source export or keychain."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import self_fix_source as source


class SelfFixSourceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='zeroos-self-fix-source-')
        self.addCleanup(folder.cleanup)
        root = Path(folder.name).resolve(strict=True)
        self.repo = root/'engineering'
        self.repo.mkdir()
        self.package = root/'package'
        self.release = self.package/'releases'/'exact-release'
        self.release.mkdir(parents=True)
        self.path = 'server/chatPresentation.ts'
        self.text = b'export const title = "Release";\n'
        self.unapproved = b'PRIVATE FIXTURE outside the review scope\n'
        source.git(self.repo, 'init', '--quiet', '--template=')
        self.put(self.path, self.text)
        self.put('docs/fixture-private.md', self.unapproved)
        self.put('server/identity.ts', self.unapproved)
        self.commit(self.path, 'docs/fixture-private.md', 'server/identity.ts')
        self.profile = self.pinned_profile()
        # Deliberate checkout changes and private history are outside the export.
        self.put(self.path, b'export const title = "Engineering";\n')
        self.put('server/documentGraphics.ts', b'export const unrelated = true;\n')

    def put(self, name, raw):
        file = self.repo/name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(raw)

    def commit(self, *files):
        source.git(self.repo, 'add', '--', *files)
        source.git(self.repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                   '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Synthetic release')

    def pinned_profile(self, *additional):
        commit = source.git(self.repo, 'rev-parse', 'HEAD').decode().strip()
        tree = source.git(self.repo, 'rev-parse', 'HEAD^{tree}').decode().strip()
        self.hashes = {self.path: source.digest(source.git(self.repo, 'show', commit+':'+self.path)),
                       'server/identity.ts': source.digest(self.unapproved), source.READER: 'e'*64}
        self.hashes.update((name, source.digest(source.git(self.repo, 'show', commit+':'+name))) for name in additional)
        return {'releaseID': 'exact-release', 'productCommit': commit, 'productTree': tree,
                'productInventorySha256': source.digest(source.encode(self.hashes)[:-1])}

    def write(self):
        return source.write_bundle(self.repo, self.release, self.profile, self.hashes)

    def test_exact_git_commit_and_product_inventory_supply_only_reviewable_blobs(self):
        proof = self.write()
        value = json.loads((self.release/source.BUNDLE).read_bytes())
        self.assertEqual(proof, source.verify_bundle(self.release, self.profile, self.hashes))
        self.assertEqual([row['path'] for row in value['files']], [self.path])
        self.assertEqual(value['files'][0]['sha256'], source.digest(self.text))
        self.assertEqual(value['releaseCommit'], self.profile['productCommit'])
        self.assertEqual(value['releaseTree'], self.profile['productTree'])
        self.assertNotIn('docs/fixture-private.md', (self.release/source.BUNDLE).read_text())
        self.assertFalse((self.release/'.git').exists())

    def test_declarations_cannot_enter_the_release_source_projection(self):
        allowed = 'src/components/ui/Button.tsx'
        declarations = ['src/components/ui/Props.d.ts', 'src/components/ui/Theme.D.ts']
        self.put(allowed, b'export const Button = () => null;\n')
        for path in declarations:
            self.put(path, b'export declare const fixture: string;\n')
        self.commit(allowed, *declarations)
        self.profile = self.pinned_profile(allowed, *declarations)
        self.write()
        included = [row['path'] for row in json.loads((self.release/source.BUNDLE).read_bytes())['files']]
        self.assertEqual(included, [self.path, allowed])

    def test_wrong_commit_tree_or_inventory_never_writes_an_artifact(self):
        for profile in ({**self.profile, 'productTree': '0'*40},
                        {**self.profile, 'productInventorySha256': '0'*64},
                        {**self.profile, 'productCommit': self.profile['productTree']}):
            with self.subTest(profile=profile), self.assertRaises(ValueError):
                source.write_bundle(self.repo, self.release, profile, self.hashes)
        self.assertFalse((self.release/source.BUNDLE).exists())

    def test_secret_like_committed_source_refuses_the_entire_export(self):
        self.put(self.path, b'export const password = "fixture never ship";\n')
        self.commit(self.path)
        self.profile = self.pinned_profile()
        with self.assertRaisesRegex(ValueError, 'private-data review'):
            self.write()
        self.assertFalse((self.release/source.BUNDLE).exists())

    def test_modified_source_or_extra_entry_cannot_supply_product_provenance(self):
        self.write()
        bundle = self.release/source.BUNDLE
        value = json.loads(bundle.read_bytes())
        value['files'].append({**value['files'][0], 'path':'src/components/ui/extra.ts'})
        bundle.write_bytes(source.encode(value))
        with self.assertRaisesRegex(ValueError, 'source set differs'):
            source.verify_bundle(self.release, self.profile, self.hashes)
        value['files'].pop()
        value['files'][0]['content'] = 'c2hhbmdlZA=='
        bundle.write_bytes(source.encode(value))
        with self.assertRaisesRegex(ValueError, 'source differs from the release inventory'):
            source.verify_bundle(self.release, self.profile, self.hashes)

    def test_offline_reader_requires_package_and_runtime_inventory_bindings(self):
        proof = self.write()
        bundle = self.release/source.BUNDLE
        hashes = self.release/'product-source-inventory.json'
        hashes.write_bytes(source.encode(self.hashes))
        inventory = self.package/'release-inventory.json'
        rows = [{'path':file.name, 'type':'file', 'sha256': source.digest(file.read_bytes())} for file in [bundle, hashes]]
        inventory.write_bytes(source.encode({'files': rows}))
        manifest = {'schema':2, 'releaseProfile': self.profile, 'runtimeInventorySha256':source.digest(inventory.read_bytes())}
        package_json = self.package/'installation-package.json'
        package_json.write_bytes(source.encode(manifest))
        pin = source.digest(package_json.read_bytes())
        helper = '0'*64 + ':' + '1'*40

        # Fixtures deliberately stand in only for existing native signature verification.
        with patch('native_installation.verify_package', return_value=manifest) as native:
            with self.assertRaisesRegex(ValueError, 'verified signed installation package'):
                source.verify_signed_package(self.package, '0'*64, helper)
            native.assert_not_called()
            observed = source.verify_signed_package(self.package, pin, helper)
            native.assert_called_once_with(self.package, pin, helper)
            self.assertEqual(observed, {'release':str(self.release), **proof})
            inventory.write_bytes(source.encode({'files': rows[:1]}))
            with self.assertRaisesRegex(ValueError, 'Sealed release inventory'):
                source.verify_signed_package(self.package, pin, helper)


if __name__ == '__main__':
    unittest.main()
