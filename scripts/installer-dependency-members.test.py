"""Exercise the normal release assembler on separately qualified offline dependency trees."""
import hashlib
import importlib.util
import json
import os
import subprocess
from pathlib import Path
import unittest
from unittest import mock

import desktop_release

fixture = importlib.util.spec_from_file_location('release_assembly_fixture',
    Path(__file__).with_name('reports-out-of-build.test.py'))
assembly = importlib.util.module_from_spec(fixture)
fixture.loader.exec_module(assembly)


class DependencyMembers(unittest.TestCase):
    def setUp(self):
        assembly.Assembly.create_tracked_source(self, assembly.SHIPPED + assembly.PRODUCT + assembly.PACKAGING)
        self.qualified = self.base / 'closure/release'
        self.profile = assembly.Assembly.profile(self, assembly.mint.product_hashes(self.source, self.commit))

    def file(self, relative):
        path = self.qualified / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('ordinary disposable dependency\n')
        return path

    def record(self):
        for name in ('runtime', 'node_modules'):
            (self.qualified / name).mkdir(parents=True, exist_ok=True)
        from installer_owned_native_paths import RELEASE_NATIVE
        root = 'runtime/python/Python.framework/Versions/3.12/'
        pins = {name:desktop_release.sha(self.file(root+name)) for name in RELEASE_NATIVE}
        launcher = self.file('runtime/python/bin/zeroos-python')
        self.profile['ownedPython'] = dict(version='3.12.14',team='ZEROOSTEST',native=pins,
                                           launcherSha256=desktop_release.sha(launcher))
        rows = desktop_release.inventory(self.qualified)
        # 205 X22: the qualified inventory is the plain pinned rows; no privacy-scan receipt rides along.
        return desktop_release._release_inventory_value(rows)

    def public_assembly(self, record, *, expected_pin=None):
        raw = json.dumps(record, sort_keys=True, indent=2).encode() + b'\n'
        self.profile.update(buildVersion='69204', qualifiedInventorySha256=expected_pin or hashlib.sha256(raw).hexdigest())
        real_assemble = desktop_release.assemble_release
        def supply_approved_inputs(source, qualified, frontend, destination, release_id, **kwargs):
            (qualified.parent / 'release-inventory.json').write_bytes(raw)
            return real_assemble(source, qualified, frontend, destination, release_id, **kwargs)
        with mock.patch.object(desktop_release, 'assemble_release', supply_approved_inputs):
            return assembly.Assembly.assemble(self, self.profile)

    def assert_preflight_refusal(self, record=None, **options):
        with self.assertRaisesRegex(ValueError, 'qualified dependency'):
            self.public_assembly(self.record() if record is None else record, **options)
        self.assertFalse((self.base / 'pair/releases' / self.profile['releaseID']).exists())

    def test_restore_reader_ships_from_git_and_matches_restore_qualification(self):
        repo = Path(__file__).resolve().parents[1]
        helper = 'scripts/qualify-zeroos-restore.ts'
        contract = 'shared/contracts/contentLayout.json'
        readers = json.loads((repo/contract).read_bytes())['readerFiles']
        for name in [contract,'content-layout-capabilities.json',*readers]:
            dest = self.source/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes((repo/name).read_bytes())
        subprocess.run(['git','add','.'],cwd=self.source,check=True)
        subprocess.run(['git','commit','-qm','Track the production restore reader'],cwd=self.source,
                       env=assembly.ENV,check=True)
        self.commit = subprocess.check_output(['git','rev-parse','HEAD'],cwd=self.source,text=True).strip()
        self.tree = subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=self.source,text=True).strip()
        self.profile = assembly.Assembly.profile(self,assembly.mint.product_hashes(self.source,self.commit))
        self.profile['frontendHelperSha256'] = hashlib.sha256(b'helper').hexdigest()
        destination,binding = self.public_assembly(self.record())
        blob = subprocess.check_output(['git','show',self.commit+':'+helper],cwd=self.source)
        with self.subTest(check='Git blob at its approved path'):
            self.assertEqual((destination/helper).read_bytes(),blob)
            self.assertEqual(binding['productSourceHashes'][helper],hashlib.sha256(blob).hexdigest())
        with self.subTest(check='packaged reader capability and restore fingerprint'):
            manifest = self.base/'pair/release-inventory.json'
            desktop_release.write_release_inventory(destination,manifest)
            with mock.patch.object(desktop_release,'resolve_owned_node'), \
                    mock.patch.object(desktop_release,'resolve_frontend',return_value={
                        'digest':self.profile['frontendDigest'],'helper':destination/'native/frontend/zeroos-frontend'}):
                verified = desktop_release.verify_release(destination,manifest,profile=self.profile)
            expected = subprocess.check_output([os.environ['ZEROOS_QUALIFICATION_NODE'],
                '--import',str(repo/'node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',
                "import {contentReaderFingerprint} from './server/contentLayout.ts'; console.log(contentReaderFingerprint())"],
                cwd=repo,text=True,timeout=60).strip()
            self.assertEqual(verified['contentReader']['readerFingerprint'],expected)
            self.assertEqual(verified['contentReader']['capabilitySha256'],
                             desktop_release.sha(destination/'content-layout-capabilities.json'))

    def test_vendor_cannot_supply_a_copy_of_the_restore_helper(self):
        from installer_runtime_members import release_tool_member
        self.assertFalse(release_tool_member('scripts/qualify-zeroos-restore.ts'))
        for path in ('Scripts/Qualify-ZeroOS-Restore.ts','server/scripts/qualify-zeroos-restore.ts',
                     'scripts/../scripts/qualify-zeroos-restore.ts'):
            with self.subTest(path=path):
                self.assertTrue(release_tool_member(path))
        self.file('node_modules/disposable/scripts/qualify-zeroos-restore.ts')
        self.assert_preflight_refusal()

    def test_build_only_dependency_refuses_even_if_its_exact_row_is_recorded(self):
        source = self.file('runtime/helpers/installer_s4_controller.py')
        self.assert_preflight_refusal()
        self.assertTrue(source.is_file())

    def test_vite_cache_refused_before_viewer_build_even_with_matching_inventory(self):
        self.file('node_modules/.vite/deps/_metadata.json')
        manifest = self.qualified.parent / 'release-inventory.json'
        desktop_release.write_release_inventory(self.qualified, manifest)
        self.profile['qualifiedInventorySha256'] = desktop_release.sha(manifest)
        with mock.patch.object(desktop_release, 'resolve_owned_node',
                               side_effect=AssertionError('Cache reached the runtime resolver')):
            with self.assertRaisesRegex(ValueError, 'Vite cache'):
                desktop_release.verify_qualified(self.qualified, self.profile)

    def test_rejects_development_metadata_even_with_a_matching_supplier(self):
        marker = self.file('node_modules/example/.cache/vite/compiled.js')
        with self.assertRaisesRegex(ValueError, 'development data'):
            self.public_assembly(self.record())
        self.assertTrue(marker.is_file())
        self.assertFalse((self.base / 'pair/releases' / self.profile['releaseID']).exists())

    def test_dependency_debris_and_source_only_files_are_never_runtime_inputs(self):
        for marker in ('.git/index','.cache/store','.DS_Store','.env.local','__pycache__/module.pyc',
                       '.agents/skills/skill.md','npm-debug.log','tmp.tsbuildinfo','.eslintcache'):
            path='node_modules/example/'+marker
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, 'development data'):
                desktop_release.reject_build_debris(path)
            self.assertTrue(desktop_release.excluded_from_runtime('src/'+marker),marker)
        for member in ('native/zer0/assets/README.md','native/zeroos/README.md','scripts/environment-contracts/README.md',
                       'native/zer0/README.md','.gitignore','server/ruling16Guard.allowlist.txt',
                       'SERVER/RULING16GUARD.ALLOWLIST.TXT'):
            self.assertTrue(desktop_release.excluded_from_runtime(member))
            self.assertTrue(desktop_release.excluded_from_product_inventory(member))
        for required in ('docs/FAQ.md','docs/security/INVARIANTS.md','docs/third-party/npm/saxes/LICENSE',
                         'README.md','THIRD-PARTY-NOTICES.md','server/document-fonts/NOTICE.md','.npmrc',
                         'server/ruling16Guard.allowlist.txt.bak','docs/server/ruling16Guard.allowlist.txt'):
            self.assertFalse(desktop_release.excluded_from_runtime(required),required)
        for member in ('node_modules/vite/index.js','node_modules/real/.env.example','node_modules/tsx/dist/index.js',
                       'node_modules/agent/.agents-guide.md','node_modules/typer/.cachetools/readme.md'):
            desktop_release.reject_build_debris(member)

    def test_direct_public_assembly_refuses_even_an_approved_vite_cache(self):
        cache = self.file('node_modules/.vite/deps/_metadata.json')
        with self.assertRaisesRegex(ValueError, 'Vite cache'):
            self.public_assembly(self.record())
        with self.assertRaisesRegex(ValueError, 'Vite cache'):
            desktop_release.reject_build_debris('node_modules/vendor/.vite/deps/_metadata.json')
        self.assertTrue(cache.is_file())
        self.assertFalse((self.base / 'pair/releases' / self.profile['releaseID']).exists())

    def test_direct_assembly_refuses_empty_vite_temp_even_without_external_evidence(self):
        cache = self.qualified / 'node_modules/.VITE-Temp'
        cache.mkdir(parents=True)
        with self.assertRaisesRegex(ValueError, 'Vite cache'):
            assembly.Assembly.assemble(self, self.profile)
        self.assertTrue(cache.is_dir())
        self.assertFalse((self.base / 'pair/releases' / self.profile['releaseID']).exists())

    def test_needed_upstream_names_match_the_approved_bytes(self):
        wanted = ('node_modules/@peculiar/asn1-x509-attr/build/cjs/attr_spec.js',
                  'node_modules/safe-regex-test/index.js', 'node_modules/vite/index.js',
                  'node_modules/.vite-extra/index.js', 'node_modules/.vite-temp2/index.js',
                  'node_modules/vendor/.vite/index.js')
        for name in wanted:
            self.file(name)
        destination, _ = self.public_assembly(self.record())
        for name in wanted:
            self.assertEqual((destination / name).read_bytes(), (self.qualified / name).read_bytes())

    def test_unlisted_project_test_in_dependency_namespace_refuses(self):
        record = self.record()
        self.file('node_modules/sample/project-feature.test.js')
        self.assert_preflight_refusal(record)

    def test_tracked_project_file_cannot_claim_qualified_dependency_provenance(self):
        planted = 'node_modules/vendor/ordinary.test.js'
        assembly.Assembly.create_tracked_source(self, assembly.SHIPPED + assembly.PRODUCT + assembly.PACKAGING + [planted])
        self.qualified = self.base / 'closure/release'
        self.profile = assembly.Assembly.profile(self, assembly.mint.product_hashes(self.source, self.commit))
        source = self.file(planted)
        source.write_bytes((self.source / planted).read_bytes())
        self.assert_preflight_refusal()

    def test_public_assembly_requires_exactly_the_plain_pinned_inventory(self):
        receipt = {'version': 1, 'kind': 'qualified-dependency-privacy-scan', 'status': 'PASS',
                   'reportSHA256': hashlib.sha256(b'old privacy-scan receipt').hexdigest()}
        for change in ('old-scan-receipt', 'unknown-field', 'other-digest', 'missing-digest', 'external-pin'):
            with self.subTest(change=change):
                record = self.record()
                options = {}
                if change == 'old-scan-receipt':
                    record['dependencyPrivacyScan'] = dict(receipt, qualifiedFilesSHA256=record['digest'])
                elif change == 'unknown-field':
                    record['extra'] = 1
                elif change == 'other-digest':
                    record['digest'] = 'e' * 64
                elif change == 'missing-digest':
                    del record['digest']
                else:
                    options['expected_pin'] = 'a' * 64
                self.assert_preflight_refusal(record, **options)

    def test_changed_approved_file_and_missing_file_refuse(self):
        leaf = self.file('node_modules/project/library.js')
        record = self.record()
        leaf.write_text('different bytes')
        self.assert_preflight_refusal(record)
        leaf.unlink()
        self.assert_preflight_refusal(record)

    def test_dependency_link_to_a_nonshipping_qualification_directory_refuses(self):
        self.file('qualification-inputs/plain.js')
        alias = self.qualified / 'node_modules/sample/data'
        alias.parent.mkdir(parents=True)
        alias.symlink_to('../../qualification-inputs', target_is_directory=True)
        self.assert_preflight_refusal()

    def test_normal_links_and_test_named_production_api_keep_exact_contents(self):
        normal = self.file('node_modules/vendor/lib/test/production.js')
        self.file('runtime/python/Python.framework/Versions/3.12/lib/python3.12/unittest/case.py')
        link = self.qualified / 'node_modules/example.js'
        link.symlink_to(normal.relative_to(link.parent))
        destination, _ = self.public_assembly(self.record())
        shipped = destination / 'node_modules/example.js'
        self.assertEqual(os.readlink(shipped), os.readlink(link))
        self.assertEqual(shipped.read_bytes(), normal.read_bytes())
        self.assertTrue((destination / 'runtime/python/Python.framework/Versions/3.12/lib/python3.12/unittest/case.py').is_file())

    def test_historical_private_assembly_reopens_the_original_inventory_format(self):
        original = self.file('node_modules/safe-regex-test/index.js')
        destination, _ = assembly.Assembly.assemble(self, self.profile)
        self.assertEqual((destination / original.relative_to(self.qualified)).read_bytes(), original.read_bytes())

    def test_qualified_nonpath_fields_links_and_complete_coverage_are_exact(self):
        from installer_dependency_evidence import admit_dependency_evidence
        leaf = self.file('node_modules/vendor/ordinary.js')
        alias = leaf.with_name('entry.js')
        alias.symlink_to(leaf.name)
        record = self.record()
        raw = json.dumps(record).encode()
        evidence = admit_dependency_evidence(raw, hashlib.sha256(raw).hexdigest())
        name = alias.relative_to(self.qualified).as_posix()
        row = dict(evidence.row(name))
        evidence.check_row(name, {**row, 'path': 'projected/entry.js'})
        for field, replacement in (('mode', 0), ('bytes', False), ('sha256', 'e' * 64), ('target', 'other.js')):
            with self.subTest(field=field), self.assertRaises(ValueError):
                evidence.check_row(name, {**row, field: replacement})
        with self.assertRaises(ValueError):
            evidence.check_release_rows([*record['files'], row])
        with self.assertRaises(ValueError):
            evidence.check_release_rows({('different' if n['path'] == name else n['path']): n for n in record['files']})

    def test_copied_receipt_remains_the_independently_approved_artifact(self):
        real_copy = desktop_release.shutil.copy2
        def changed_copy(source, destination, *args, **kwargs):
            result = real_copy(source, destination, *args, **kwargs)
            if Path(destination).name == 'qualified-input-inventory.json':
                Path(destination).write_bytes(b'changed qualification receipt')
            return result
        with mock.patch.object(desktop_release.shutil, 'copy2', changed_copy):
            with self.assertRaisesRegex(ValueError, 'qualified dependency'):
                self.public_assembly(self.record())

    def test_dependency_bytes_still_match_before_publication(self):
        normal = self.file('node_modules/sample/production.js')
        copytree = desktop_release.shutil.copytree
        def changed_copy(source, destination, *args, **kwargs):
            copied = copytree(source, destination, *args, **kwargs)
            if Path(source) == self.qualified / 'node_modules':
                (Path(destination) / 'sample/production.js').write_text('different fixture bytes')
            return copied
        with mock.patch.object(desktop_release.shutil, 'copytree', changed_copy):
            with self.assertRaisesRegex(ValueError, 'Copied qualified closure changed'):
                assembly.Assembly.assemble(self, self.profile)
        self.assertEqual(normal.read_text(), 'ordinary disposable dependency\n')


if __name__ == '__main__':
    unittest.main()
