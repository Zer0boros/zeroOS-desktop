import hashlib
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

import installer_release_inputs as prep
from installer_release_command import Stop, load_inputs
from installer_runtime_members import release_tool_member


class ReleaseInputs(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        inventory = self.root / 'inventory.json'
        inventory.write_bytes(b'synthetic inventory')
        fixture = runpy.run_path(str(Path(__file__).with_name('installer-release-command.test.py')))
        self.template = fixture['inputs_value']()
        self.pins = self.template.pop('locks')
        self.extra = ('s4PlanDigest','gitBase','p1PackageSHA256','nativeAdapterPackageSHA256',
                      'qualifiedInventorySha256','frontendHelperSha256','frontendDigest','aiRuntimeLockSha256','outerRolePolicySha256','imageRolePolicySha256')
        for field in self.extra:
            self.pins[field] = self.template.pop(field)
        self.pins['helperRelease'] = self.template.pop('helperRelease')
        del self.template['imageInventorySha256']
        self.template['imageInventory'] = str(inventory)
        self.pins.update(source=self.template['source'], imageInventorySha256=hashlib.sha256(inventory.read_bytes()).hexdigest())

    def test_exact_input_round_trip(self):
        self.assertEqual(len(self.pins),17)
        self.assertEqual(set(self.pins),set(self.extra)|{'source','imageInventorySha256','rolePolicy','engineLock','toolchain','productLock',
                                                          'helperRelease'})
        raw = prep.prepare(self.template, json.dumps(self.pins).encode())
        parsed = load_inputs(raw)
        self.assertEqual(parsed['locks'], {k:self.pins[k] for k in prep.LOCKS})
        for field in self.extra:
            self.assertEqual(parsed[field], self.pins[field])
        self.assertEqual(parsed['imageInventorySha256'], self.pins['imageInventorySha256'])

    def test_rejects_bad_approvals(self):
        raw = json.dumps(self.pins)
        for bad in [raw.replace('"source":', '"source":"duplicate","source":'),
                    json.dumps({**self.pins, 'source':'3'*40}), json.dumps({**self.pins, 'rolePolicy':'z'*64}),
                    json.dumps({**self.pins, 'imageInventorySha256':'4'*64}), json.dumps({**self.pins,'extra':0}),
                    json.dumps({k:v for k,v in self.pins.items() if k!='toolchain'}), '[]', ' '*5000]:
            with self.subTest(case=bad[:12]), self.assertRaises((ValueError, Stop)):
                prep.prepare(self.template, bad.encode())

    def test_template_cannot_supply_own_pins(self):
        for key in ('locks','imageInventorySha256','helperRelease',*self.extra):
            with self.assertRaises((ValueError, Stop)):
                prep.prepare({**self.template,key:{}}, json.dumps(self.pins).encode())

    def test_valid_json_at_the_size_cap_and_one_byte_over(self):
        raw = json.dumps(self.pins).encode()
        at_limit = raw.ljust(4096, b' ')
        self.assertEqual(prep.prepare(self.template,at_limit),prep.prepare(self.template,raw))
        with self.assertRaisesRegex(ValueError,'4096'):
            prep.prepare(self.template,at_limit+b' ')

    def test_each_s4_approval_is_required_and_checked(self):
        for field in self.extra:
            missing = self.pins.copy()
            del missing[field]
            for bad in (missing, {**self.pins, field:self.pins[field][:-1]}, {**self.pins, field:None}):
                with self.subTest(field=field), self.assertRaises((ValueError, Stop)):
                    prep.prepare(self.template, json.dumps(bad).encode())

    def test_key_helper_mode_is_a_required_reviewed_approval(self):
        # 205 X32: the helper mode and, for 'frozen', both prior-release digests come from the reviewed approval.
        # B6c-6: the release command reads the helper source tree from Git itself; the approval names no digest.
        frozen = {'mode': 'frozen', 'priorMatchedManifestSha256': '1'*64, 'keptHelperSha256': '2'*64}
        parsed = load_inputs(prep.prepare(self.template, json.dumps({**self.pins, 'helperRelease': frozen}).encode()))
        self.assertEqual(parsed['helperRelease'], frozen)
        missing = {k: v for k, v in self.pins.items() if k != 'helperRelease'}
        for bad in (missing, {**self.pins, 'helperRelease': {'mode': 'frozen'}},
                    {**self.pins, 'helperRelease': {**frozen, 'keptHelperSha256': None}},
                    {**self.pins, 'helperRelease': {**frozen, 'helperSourceSha256': '3'*64}},
                    {**self.pins, 'helperRelease': {'mode': 'other'}}):
            with self.subTest(bad=bad.get('helperRelease')), self.assertRaises((ValueError, Stop)):
                prep.prepare(self.template, json.dumps(bad).encode())

    def test_plan_template_requires_exact_fields_before_assigning_attempt(self):
        from installer_s4_emitter import FIELDS
        template = self.root/'template.json'
        output = self.root/'s4-plan.json'
        fields = dict.fromkeys(FIELDS - {'attempt'}, 'synthetic')
        for bad in ({**fields, 'attempt':'already-assigned'}, {**fields,'extra':True},
                    {k:v for k,v in fields.items() if k != 'sourceCheckpoint'}):
            template.write_text(json.dumps(bad))
            with self.assertRaisesRegex(ValueError,'every field except the attempt'):
                prep.prepare_plan([str(template), str(output)])
            self.assertFalse(output.exists())

    def test_build_only_and_exclusive_output(self):
        from desktop_release import excluded_from_runtime
        self.assertTrue(excluded_from_runtime('scripts/installer_release_command.py'))
        self.assertTrue(excluded_from_runtime('scripts/installer_release_inputs.py'))
        self.assertTrue(release_tool_member('scripts/installer_release_inputs.py'))
        approval = self.root/'approved.json'
        approval.write_text(json.dumps(self.pins))
        template = self.root/'template.json'
        template.write_text(json.dumps(self.template))
        output = self.root/'prepared.json'
        with patch.object(sys,'argv',['prepare',str(approval),str(template),str(output)]), \
                patch('installer_release_issuer.checked_profile') as profile:
            profile.side_effect=ValueError('profile differs')
            with self.assertRaisesRegex(ValueError,'profile differs'):
                prep.main()
            self.assertFalse(output.exists())
            profile.side_effect=None
            prep.main()
            from installer_release_issuer import PROFILE_NAME
            self.assertEqual(profile.call_args.args[0],Path.home()/'zeroOS-release'/PROFILE_NAME)
            self.assertEqual(profile.call_args.args[1].entitlement_profile,self.template['signing']['entitlementProfile'])
            original = output.read_bytes()
            self.assertEqual(load_inputs(original)['source'],self.template['source'])
            with self.assertRaises(FileExistsError):
                prep.main()
            self.assertEqual(output.read_bytes(),original)


class BuildRolePolicy(unittest.TestCase):
    """205 X6 + X22: the committed producer writes the build policies; the build refuses name pins."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)/'work'
        (self.work/'role-inputs').mkdir(parents=True)
        self.tree = Path(temp.name)/'tree'
        (self.tree/'lib').mkdir(parents=True)
        # Match the declared image root even under a private test umask.
        self.tree.chmod(0o755)
        (self.tree/'lib/module.py').write_bytes(b'print(1)\n')
        self.rows = [dict(path='.',type='directory',mode=0o755), dict(path='lib',type='directory',mode=0o755),
                     dict(path='lib/module.py',type='file',mode=0o644,
                          sha256=hashlib.sha256(b'print(1)\n').hexdigest())]

    def plans(self, **given):
        """Supply all three signer plans. A plan the test does not exercise contributes no paths."""
        from contextlib import ExitStack
        stack = ExitStack()
        self.addCleanup(stack.close)
        if 'qualified_runtime' not in given:
            stack.enter_context(patch('installer_release_native.native_plan', return_value={}))
            given['qualified_runtime'] = (self.tree, [])
        if 'source_checkout' not in given:
            stack.enter_context(patch('desktop_release.compiled_helper_input',
                                      side_effect=lambda source, key: (None, '.zeroos-runtime/unplanned-'+key, None)))
            given['source_checkout'] = self.tree.parent/'source'
        if 'ai_lock' not in given:
            stack.enter_context(patch('installer_release_freeze.ai_signing_plan', return_value=([], [], {})))
            given['ai_lock'] = (self.tree.parent/'runtime-lock.json', 'a'*64)
        return given

    def produce(self):
        return {scope: prep.role_policy(self.work, scope, self.tree, self.rows,
                                        'locked-dependency' if not scope else None, 'f'*64, 'zeroos-release-69205',
                                        **(self.plans() if scope else {}))
                for scope in ('', 'outer')}

    def test_outer_and_image_policies_need_all_three_signer_plans(self):
        # Sitting scan item 6 (8 Dec 2026): an omitted plan made that signer's outputs fixed bytes.
        from itertools import combinations
        complete = self.plans()
        names = ('qualified_runtime', 'source_checkout', 'ai_lock')
        for scope in ('outer', 'image'):
            for size in range(len(names)):
                for kept in combinations(names, size):
                    with self.subTest(scope=scope, kept=kept):
                        with self.assertRaisesRegex(ValueError, 'all three signer plans'):
                            prep.role_policy(self.work, scope, self.tree, self.rows, None, 'f'*64,
                                             'zeroos-release-69205', **{name: complete[name] for name in kept})
                        self.assertEqual(sorted(self.work.rglob('*.json')), [])
        for scope in ('outer', 'image'):
            prep.role_policy(self.work, scope, self.tree, self.rows, None, 'f'*64, 'zeroos-release-69205', **complete)
            self.assertTrue((self.work/(scope+'-role-policy.json')).is_file())

    def test_outer_policy_refuses_a_tree_holding_the_stapler_ticket(self):
        # Sitting scan item 1 (8 Dec 2026): stage 7 packs the outer app before the staple adds this file.
        from rollback_kit import inventory
        ticket = self.tree/'Contents/CodeResources'
        ticket.parent.mkdir()
        ticket.write_bytes(b'Apple ticket fixture')
        with self.assertRaisesRegex(ValueError, 'stapler ticket'):
            prep.role_policy(self.work, 'outer', self.tree, inventory(self.tree), None, 'f'*64,
                             'zeroos-release-69205', **self.plans())
        self.assertEqual(sorted(self.work.rglob('*.json')), [])

    def readers(self, pins):
        from types import SimpleNamespace
        from installer_release_freeze import load_roles
        from installer_release_image import _role_policy
        release = SimpleNamespace(workspace=self.work, inputs={'locks':{'rolePolicy':pins['']}})
        return (lambda: load_roles(release, self.rows), lambda: _role_policy(self.work, pins['outer'], 'outer'))

    def test_producer_writes_policies_without_pins_or_scan_limits_and_the_build_accepts_them(self):
        pins = self.produce()
        first = {name: path.read_bytes() for name, path in
                 ((p.name, p) for p in sorted(self.work.rglob('*.json')))}
        for scope, name in (('', 'role-policy.json'), ('outer', 'outer-role-policy.json')):
            policy = json.loads((self.work/name).read_bytes())
            self.assertEqual(hashlib.sha256((self.work/name).read_bytes()).hexdigest(), pins[scope])
            self.assertEqual((policy['version'], policy['identityPins'], 'scanLimits' in policy), (3, [], False))
        dependency, outer = self.readers(pins)
        self.assertEqual(set(dependency()[2]), {'.', 'lib', 'lib/module.py'})
        self.assertEqual(set(outer()[2]), {'lib', 'lib/module.py'})
        # The same committed code recreates the same bytes.
        for path in self.work.rglob('*.json'):
            path.unlink()
        self.assertEqual(self.produce(), pins)
        self.assertEqual({p.name: p.read_bytes() for p in sorted(self.work.rglob('*.json'))}, first)

    def test_producer_preserves_supplier_link_kind_and_link_metadata(self):
        import stat
        from rollback_kit import inventory
        path = 'lib/entry.py'
        link = self.tree/path
        link.symlink_to('module.py')
        self.rows = inventory(self.tree)
        dependency, outer = self.readers(self.produce())
        expected_digest = hashlib.sha256(b'module.py').hexdigest()
        mode = stat.S_IMODE(link.lstat().st_mode)
        self.assertEqual(dependency()[2][path][:3], [mode, link.lstat().st_uid, link.lstat().st_gid])
        self.assertEqual(outer()[2][path], ('link', mode, expected_digest))
        self.assertEqual(outer()[3][path][:5], dependency()[2][path][:5])

    def test_inventory_refuses_links_that_leave_then_return(self):
        from desktop_release import _qualified_dependency_inventories
        from rollback_kit import RollbackKitError, inventory

        (self.tree/'node_modules').mkdir()
        lib = self.tree/'runtime/lib'
        (lib/'nested/deep').mkdir(parents=True)
        module = lib/'module.py'
        module.write_bytes(b'qualified module')
        (lib/'short').symlink_to('../..')
        (lib/'long').symlink_to('nested/deep')
        entry = lib/'entry'
        for target in ('../../../tree/runtime/lib/module.py',
                       'short/../tree/runtime/lib/module.py',
                       'long/../../../../runtime/lib/module.py'):
            with self.subTest(target=target):
                entry.symlink_to(target)
                try:
                    self.assertEqual(entry.resolve(strict=True), module)
                    with self.assertRaisesRegex(RollbackKitError, 'LINK_OUTSIDE_KIT'):
                        inventory(self.tree)
                    with self.assertRaisesRegex(RollbackKitError, 'LINK_OUTSIDE_KIT'):
                        _qualified_dependency_inventories(self.tree, None)
                finally:
                    entry.unlink()

    def test_inventory_and_policy_accept_confined_dependency_chains(self):
        from desktop_release import _qualified_dependency_inventories
        from rollback_kit import inventory

        (self.tree/'node_modules').mkdir()
        (self.tree/'node_modules/module.py').write_bytes(b'qualified module')
        runtime = self.tree/'runtime'
        version = runtime/'Versions/3.12'
        version.mkdir(parents=True)
        (version/'Python').write_bytes(b'synthetic executable')
        (runtime/'Versions/Current').symlink_to('3.12')
        (runtime/'Python').symlink_to('Versions/Current/Python')
        (runtime/'sibling.py').symlink_to('../node_modules/module.py')

        dependency_rows = _qualified_dependency_inventories(self.tree, None)['runtime']
        self.assertEqual({row['target'] for row in dependency_rows if row['type']=='symlink'},
                         {'3.12', 'Versions/Current/Python', '../node_modules/module.py'})
        self.rows = inventory(self.tree)
        dependency, outer = self.readers(self.produce())
        dependency()
        self.assertEqual(outer()[2]['runtime/Python'][0], 'link')

    def test_policy_refuses_unqualified_link_rows(self):
        from rollback_kit import RollbackKitError, inventory

        rows = inventory(self.tree)
        link = self.tree/'lib/entry'
        for target in ('../../tree/lib/module.py', str(self.tree/'lib/module.py'),
                       'missing.py', 'entry'):
            for scope in ('', 'outer'):
                with self.subTest(scope=scope, target=target), tempfile.TemporaryDirectory() as folder:
                    link.symlink_to(target)
                    try:
                        workspace = Path(folder)
                        (workspace/'role-inputs').mkdir()
                        data = target.encode()
                        mode = link.lstat().st_mode & 0o7777
                        row = dict(path='lib/entry', type='symlink', mode=mode, target=target,
                                   bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
                        with self.assertRaises((RollbackKitError, FileNotFoundError)):
                            prep.role_policy(workspace, scope, self.tree, [*rows, row],
                                             'locked-dependency', 'f'*64, 'zeroos-release-69205')
                        self.assertFalse(list(workspace.rglob('*.json')))
                    finally:
                        link.unlink()

    def test_policy_refuses_a_link_row_that_differs_from_inventory(self):
        from rollback_kit import inventory

        (self.tree/'lib/entry').symlink_to('module.py')
        (self.tree/'lib/second.py').write_bytes(b'another confined target')
        rows = inventory(self.tree)
        link = next(row for row in rows if row['path']=='lib/entry')
        changes = {'target': 'second.py', 'sha256': '0'*64,
                   'mode': link['mode'] ^ 0o100, 'bytes': link['bytes']+1}
        for field, replacement in changes.items():
            workspace = self.work/field
            (workspace/'role-inputs').mkdir(parents=True)
            altered = [{**row, field: replacement} if row is link else row for row in rows]
            with self.subTest(field=field):
                with self.assertRaisesRegex(ValueError, 'link differs from its inventory'):
                    prep.role_policy(workspace, 'outer', self.tree, altered, 'locked-dependency',
                                     'f'*64, 'zeroos-release-69205')
                self.assertFalse(list(workspace.rglob('*.json')))

    def test_policy_refuses_a_kind_that_differs_from_the_live_member(self):
        from rollback_kit import inventory

        (self.tree/'lib/entry').symlink_to('module.py')
        rows = inventory(self.tree)
        for path, kind in (('lib/entry', 'file'), ('lib/module.py', 'symlink')):
            workspace = self.work/kind
            (workspace/'role-inputs').mkdir(parents=True)
            altered = [{**row, 'type': kind} if row['path']==path else row for row in rows]
            with self.subTest(path=path):
                with self.assertRaisesRegex(ValueError, 'member changed kind'):
                    prep.role_policy(workspace, 'outer', self.tree, altered, 'locked-dependency',
                                     'f'*64, 'zeroos-release-69205')
                self.assertFalse(list(workspace.rglob('*.json')))

    def test_policy_refuses_link_replaced_between_measurement_and_open(self):
        import os
        from rollback_kit import inventory

        link = self.tree/'lib/entry'
        link.symlink_to('module.py')
        rows = inventory(self.tree)
        real_open = os.open

        def replace_before_open(member, flags):
            if member == link:
                link.rename(self.tree.parent/'original-link')
                link.symlink_to('module.py')
            return real_open(member, flags)

        with patch.object(prep.os, 'open', side_effect=replace_before_open):
            with self.assertRaisesRegex(ValueError, 'member changed'):
                prep.role_policy(self.work, 'outer', self.tree, rows, 'locked-dependency',
                                 'f'*64, 'zeroos-release-69205')
        self.assertFalse(list(self.work.rglob('*.json')))

    def test_producer_never_overwrites_an_existing_policy(self):
        # S2 review finding 6: a second producer run into the same folder is refused, bytes unchanged.
        self.produce()
        first = {p.name: p.read_bytes() for p in sorted(self.work.rglob('*.json'))}
        with self.assertRaises(FileExistsError):
            self.produce()
        self.assertEqual({p.name: p.read_bytes() for p in sorted(self.work.rglob('*.json'))}, first)

    def test_product_and_toolchain_locks_are_the_committed_lock_files(self):
        # 205 X6: productLock = SHA-256 of package-lock.json, toolchain = SHA-256 of runtime-manifest.json.
        checkout = self.tree.parent/'checkout'
        checkout.mkdir()
        (checkout/'package-lock.json').write_bytes(b'{"lockfileVersion": 3}\n')
        (checkout/'runtime-manifest.json').write_bytes(b'{"node": "24.19.0"}\n')
        locks = prep.release_locks(checkout)
        self.assertEqual(locks, {'productLock': hashlib.sha256(b'{"lockfileVersion": 3}\n').hexdigest(),
                                 'toolchain': hashlib.sha256(b'{"node": "24.19.0"}\n').hexdigest()})
        self.assertEqual(prep.release_locks(checkout), locks)
        (checkout/'runtime-manifest.json').write_bytes(b'{"node": "24.20.0"}\n')
        self.assertNotEqual(prep.release_locks(checkout)['toolchain'], locks['toolchain'])
        (checkout/'package-lock.json').unlink()
        with self.assertRaises(FileNotFoundError):
            prep.release_locks(checkout)
        (checkout/'package-lock.json').symlink_to(checkout/'runtime-manifest.json')
        with self.assertRaises(ValueError):
            prep.release_locks(checkout)

    def test_this_releases_profile_is_generated_data_and_the_policy_is_reproducible(self):
        # S2 review finding 2: the release profile file is named by this release's ID; 204's name is not special.
        profiles = 'Contents/Resources/Installer/payload/releases/zeroos-release-69205/scripts/release-profiles/'
        this, old = profiles+'zeroos-release-69205.json', profiles+'zeroos-release-69204.json'
        self.assertEqual(prep.image_role(this, 'zeroos-release-69205'), 'generated-release-data')
        self.assertEqual(prep.image_role(old, 'zeroos-release-69205'), 'product-source')
        old_payload = old.replace('/releases/zeroos-release-69205/', '/releases/zeroos-release-69204/')
        self.assertEqual(prep.image_role(old_payload, 'zeroos-release-69204'), 'generated-release-data')
        (self.tree/profiles).mkdir(parents=True)
        rows = [dict(path='.', type='directory', mode=0o755)]
        for path in reversed(Path(profiles).parents):
            if path != Path('.'):
                rows.append(dict(path=path.as_posix(), type='directory', mode=0o755))
        rows.append(dict(path=profiles.rstrip('/'), type='directory', mode=0o755))
        for path in (this, old):
            (self.tree/path).write_bytes(b'{}')
            rows.append(dict(path=path, type='file', mode=0o644, sha256=hashlib.sha256(b'{}').hexdigest()))
        def produce():
            pin = prep.role_policy(self.work, 'outer', self.tree, rows, None, 'f'*64, 'zeroos-release-69205',
                                   **self.plans())
            return pin, {p.name: p.read_bytes() for p in sorted(self.work.rglob('*.json'))}
        pin, first = produce()
        kinds = {}
        for group in json.loads((self.work/'outer-role-policy.json').read_bytes())['inputSHA256s']:
            value = json.loads((self.work/'role-inputs'/(group+'.json')).read_bytes())
            kinds.update({row['path']: value['kind'] for row in value['mounted']})
        self.assertEqual((kinds[this], kinds[old]), ('generated-release-data', 'product-source'))
        for path in self.work.rglob('*.json'):
            path.unlink()
        self.assertEqual(produce(), (pin, first))

    def native_role_fixture(self, scope, *, fixed_executable=False):
        from installer_release_native import ARCHIVE, ESBUILD, NODE, native_plan
        from rollback_kit import inventory

        release_id = 'zeroos-release-69205'
        prefix = 'Contents/Resources/Installer/payload/releases/'+release_id+'/'
        if scope == 'image':
            prefix = 'Install zeroOS.app/'+prefix
            ticket = self.tree/'Install zeroOS.app/Contents/CodeResources'
            ticket.parent.mkdir(parents=True)
            ticket.write_bytes(b'Apple ticket fixture')
        payload = self.tree/prefix
        fixed = ('runtime/python/bin/python3' if fixed_executable
                 else 'node_modules/@esbuild/darwin-arm64/package.json')
        native = (ARCHIVE, ESBUILD, NODE, 'native/frontend/zeroos-frontend')
        for name in (*native, fixed):
            member = payload/name
            member.parent.mkdir(parents=True, exist_ok=True)
            if name in native or fixed_executable:
                member.write_bytes(bytes.fromhex('cffaedfe')+name.encode())
                member.chmod(0o755)
            else:
                member.write_bytes(b'{}')
        duplicate = self.tree/'unrelated'/ESBUILD
        duplicate.parent.mkdir(parents=True)
        duplicate.write_bytes((payload/ESBUILD).read_bytes())
        approved = inventory(payload)
        self.assertEqual(set(native_plan(payload, approved)), set(native))

        # Build approval from the original bytes. Only one leaf is changed in each exercise.
        pin = prep.role_policy(self.work, scope, self.tree, inventory(self.tree), None, 'f'*64, release_id,
                               **self.plans(qualified_runtime=(payload, approved)))
        return pin, prefix, ESBUILD, fixed, native, duplicate.relative_to(self.tree).as_posix()

    def project_native_roles(self, scope, pin):
        from installer_release_freeze import expected_members
        from installer_release_image import _image_policy, _outer_projection, _project_image_groups
        from rollback_kit import inventory

        if scope == 'outer':
            return _outer_projection(self.work, pin, self.tree, preparing=True)[1]
        _, groups, members, _ = _image_policy(self.work, pin)
        return _project_image_groups(groups, members, expected_members(inventory(self.tree)))

    def check_native_transition(self, scope, change_signed, *, fixed_executable=False):
        pin, prefix, esbuild, fixed, _, _ = self.native_role_fixture(scope, fixed_executable=fixed_executable)
        name = prefix+(esbuild if change_signed else fixed)
        member = self.tree/name
        member.write_bytes(member.read_bytes()+b'changed bytes')
        if not change_signed:
            with self.assertRaisesRegex(ValueError, 'final release image could not be verified'):
                self.project_native_roles(scope, pin)
            return
        projected = self.project_native_roles(scope, pin)
        rows = [row for raw in projected.values() for row in json.loads(raw)['mounted'] if row['path'] == name]
        self.assertEqual([row['sha256'] for row in rows], [hashlib.sha256(member.read_bytes()).hexdigest()])

    def test_outer_reader_admits_freshly_signed_native_bytes(self):
        self.check_native_transition('outer', change_signed=True)

    def test_image_reader_admits_freshly_signed_native_bytes(self):
        self.check_native_transition('image', change_signed=True)

    def test_outer_reader_still_refuses_changed_fixed_dependency_bytes(self):
        self.check_native_transition('outer', change_signed=False)

    def test_image_reader_still_refuses_changed_fixed_dependency_bytes(self):
        self.check_native_transition('image', change_signed=False)

    def test_outer_reader_refuses_changed_executable_outside_native_plan(self):
        self.check_native_transition('outer', change_signed=False, fixed_executable=True)

    def test_image_reader_refuses_changed_executable_outside_native_plan(self):
        self.check_native_transition('image', change_signed=False, fixed_executable=True)

    def test_outer_policy_keeps_native_roles_inside_the_exact_payload(self):
        from installer_release_image import _outer_policy

        pin, prefix, _, fixed, native, duplicate = self.native_role_fixture('outer')
        _, groups, _, _ = _outer_policy(self.work, pin)
        roles = {}
        for raw in groups.values():
            group = json.loads(raw)
            roles.update({row['path']: group['kind'] for row in group['mounted']})
        self.assertEqual({name for name, role in roles.items() if role == 'signed-code'},
                         {prefix+name for name in native})
        self.assertEqual((roles[prefix+fixed], roles[duplicate]), ('locked-dependency', 'locked-dependency'))

    def test_enrollment_reader_signing_roles_are_exact_and_versioned(self):
        for outer in ('', 'Install zeroOS.app/'):
            controller = outer+'Contents/Resources/Installer/payload/zeroOS.app/Contents/'
            reader = controller+'Helpers/EnrollmentReader.app/Contents/'
            members = {
                reader+'MacOS/EnrollmentReader': 'signed-code',
                reader+'_CodeSignature/CodeResources': 'apple-signing-metadata',
                controller+'Resources/enrollment-reader.sha256': 'generated-release-data',
            }
            for name, role in members.items():
                self.assertEqual(prep.image_role(name, 'zeroos-release-69209'), role)
                self.assertEqual(prep.image_role(name, 'local-candidate-69209'), role)
                self.assertEqual(prep.image_role(name, 'zeroos-release-69208'), 'product-source')
                self.assertEqual(prep.image_role(name+'.other', 'zeroos-release-69209'), 'product-source')
            for name in ('Info.plist', 'embedded.provisionprofile', 'MacOS/other'):
                self.assertEqual(prep.image_role(reader+name, 'zeroos-release-69209'), 'product-source')

    def check_signing_output_roles(self, scope):
        from desktop_release import compiled_helper_input
        from installer_release_image import _image_policy, _outer_policy
        from installer_owned_sign_release import python_signing_paths
        from rollback_kit import inventory

        release_id = 'zeroos-release-69205'
        prefix = 'Install zeroOS.app/' if scope == 'image' else ''
        package = prefix+'Contents/Resources/Installer/payload/'
        release = package+'releases/'+release_id+'/'
        issuer = package+'ZeroOSInstaller.app/Contents/Resources/installer-entry-runtime/'
        fake_source = self.tree.parent/'source'
        units = fake_source/'server/native'
        units.mkdir(parents=True)
        for name in ('coding-djob-gate.c', 'zeroos-volume-identity.c'):
            (units/name).write_text('fixture source '+name)
        _, build_gate, _ = compiled_helper_input(fake_source, 'buildGate')
        paths = {
            prefix+'Contents/MacOS/zeroos-installer': 'signed-code',
            issuer+'Python': 'signed-code',
            release+python_signing_paths()['bin/python3.12']: 'signed-code',
            release+'ai-runtime/Python': 'signed-code',
            release+build_gate: 'signed-code',
            release+'runtime-manifest.json': 'generated-release-data',
            release+'server/releaseNodeDigest.ts': 'generated-release-data',
            package+'ZER0.app/Contents/Resources/zeroos-key-helper-component.json': 'generated-release-data',
            prefix+'Contents/_CodeSignature/CodeResources': 'apple-signing-metadata',
            prefix+'Contents/MacOS/other-executable': 'product-source',
            prefix+'Contents/_CodeSignature/other-file': 'product-source',
            release+'subdir/runtime-manifest.json': 'product-source',
            release+'ai-runtime/other-executable': 'product-source',
            release+'runtime/python/bin/python3': 'locked-dependency',
            # Batch 1j review F1: probes for widened Python, profile and compiled-helper roles.
            release+'runtime/python/Python.framework/Versions/3.12/lib/python3.12/lib-dynload/_decoy.cpython-312-darwin.so':
                'locked-dependency',
            package+'ZeroOSInstaller.app/Contents/embedded.provisionprofile': 'product-source',
            release+'.zeroos-runtime/coding-build-gate-'+'0'*64: 'product-source',
        }
        if scope == 'image':
            paths[prefix+'Contents/CodeResources'] = 'apple-signing-metadata'
        else:
            # F1: the outer tree is measured before the staple, so the ticket name has no outer role.
            self.assertEqual(prep.image_role('Contents/CodeResources', release_id), 'product-source')
        for name in paths:
            leaf = self.tree/name
            leaf.parent.mkdir(parents=True, exist_ok=True)
            leaf.write_bytes(b'role fixture')
            leaf.chmod(0o755)
        ai_lock = (self.tree.parent/'runtime-lock.json', 'a'*64)
        ai_plan = ([], [{'path':'Python'}], {})
        with patch('installer_release_freeze.ai_signing_plan', return_value=ai_plan) as load:
            pin = prep.role_policy(self.work, scope, self.tree, inventory(self.tree), None, 'f'*64, release_id,
                                   **self.plans(source_checkout=fake_source, ai_lock=ai_lock))
        load.assert_called_once_with(*ai_lock)
        reader = _image_policy if scope == 'image' else _outer_policy
        _, groups, _, _ = reader(self.work, pin)
        observed = {}
        for raw in groups.values():
            group = json.loads(raw)
            for row in group['mounted']:
                if row['path'] in paths:
                    observed[row['path']] = group['kind']
        self.assertEqual(observed, paths)

    def test_outer_roles_follow_exact_signing_and_generated_outputs(self):
        self.check_signing_output_roles('outer')

    def test_image_roles_follow_exact_signing_and_generated_outputs(self):
        self.check_signing_output_roles('image')

    def test_build_refuses_a_policy_with_a_name_pin_or_scan_limits(self):
        from rollback_kit import encoded
        self.produce()
        for name in ('role-policy.json', 'outer-role-policy.json'):
            policy = json.loads((self.work/name).read_bytes())
            for label, changed in (('pin', {**policy, 'identityPins': [[1, '2'*64]]}),
                                   ('v2 scan limits', {**policy, 'version': 2, 'identityPins': [[1, '2'*64]],
                                                       'scanLimits': dict(rawBytes=2**29, workBytes=2**30, seconds=600)}),
                                   ('v3 scan limits', {**policy, 'scanLimits': dict(rawBytes=1, workBytes=2, seconds=1)})):
                raw = encoded(changed)
                (self.work/name).write_bytes(raw)
                pin = hashlib.sha256(raw).hexdigest()
                dependency, outer = self.readers({'': pin, 'outer': pin})
                with self.subTest(policy=name, case=label), self.assertRaises(ValueError):
                    (dependency if name == 'role-policy.json' else outer)()
            (self.work/name).write_bytes(encoded(policy))


if __name__ == '__main__':
    unittest.main()
