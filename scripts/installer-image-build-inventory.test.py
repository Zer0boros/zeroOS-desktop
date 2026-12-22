"""Public data only. Ordinary clean-host metadata is injected where explicitly named."""
import os
from hashlib import sha256
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from rollback_kit import encoded, inventory, inventory_digest
import installer_image_build_inventory as build
from installer_release_members import verify_clean_build_members


def approved(rows, **inputs):
    raw = encoded(rows)
    return build.load_inventory(raw, sha256(raw).hexdigest(), **inputs)


def dependency_approval(release):
    # Synthetic qualification authority, sealed before composing the outer inventory.
    from rollback_kit import inventory_digest
    rows = inventory(release)
    digest = inventory_digest(rows)
    proof = encoded({'schema': 1, 'files': rows, 'digest': digest})
    (release/'qualified-input-inventory.json').write_bytes(proof)
    return proof, sha256(proof).hexdigest()


class ImageInventoryTests(unittest.TestCase):
    def setUp(self):
        # Create the synthetic public stage under the release command's mask.
        self.addCleanup(os.umask, os.umask(0o022))
        scope = tempfile.TemporaryDirectory()
        self.addCleanup(scope.cleanup)
        self.work = Path(scope.name).resolve()
        self.stage = self.work/'source'
        self.app = self.stage/'Install zeroOS.app'
        self.app.mkdir(parents=True)
        self.data = self.app/'public'
        self.data.write_bytes(b'public')
        self.rows = inventory(self.stage)
        self.pins = approved(self.rows)

    def test_inventory_requires_approved_canonical_input(self):
        raw = encoded(self.rows)
        with self.assertRaises(AttributeError):
            self.pins._rows = {}
        with self.assertRaises(ValueError):
            build.load_inventory(raw,'0'*64)
        with self.assertRaises(ValueError):
            build.load_inventory(raw+b' ',sha256(raw+b' ').hexdigest())
        with self.assertRaises(ValueError):
            build.prepare_stage(self.stage,self.work/'copy',self.rows)

    def test_external_approval_cannot_admit_release_tests_or_host_tools(self):
        for relative in ('Contents/Resources/Build.test.mjs',
                         'Contents/Resources/Installer/payload/releases/public/scripts/installer_image_privacy.py'):
            member = self.app/relative
            member.parent.mkdir(parents=True, exist_ok=True)
            member.write_bytes(b'ordinary release membership sample')
            with self.subTest(relative=relative), self.assertRaises(ValueError):
                approved(inventory(self.stage))
            member.unlink()


    def test_only_exact_non_executable_supplier_notice_enters_release(self):
        relative = 'docs/third-party/p3-go/dependency-notices/tailscale.com@v1.104.7/license_test.go'
        package = self.app/'Contents/Resources/Installer/payload/releases/public'
        notice = package/relative
        notice.parent.mkdir(parents=True)
        data = (Path(__file__).resolve().parents[1]/relative).read_bytes()
        notice.write_bytes(data)
        notice.chmod(0o644)
        pins = approved(inventory(self.stage))
        with patch.object(build,'_observable',return_value=(False, [])):
            copy = self.work/'copy'
            build.prepare_stage(self.stage, copy, pins)
            self.assertEqual((copy/notice.relative_to(self.stage)).read_bytes(), data)
            self.assertEqual(self.inspect(copy, pins), len(pins._members))
        for mode, content in ((0o755, data), (0o644, data+b'changed'), (0o444, data)):
            notice.write_bytes(content)
            notice.chmod(mode)
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                approved(inventory(self.stage))
        notice.unlink()
        for path in [package/relative.replace('v1.104.7','v1.104.0'), self.app/'Contents/Resources'/relative]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            with self.subTest(path=path.relative_to(self.stage)), self.assertRaises(ValueError):
                approved(inventory(self.stage))
            path.unlink()

    def test_ai_members_require_exact_independent_signed_tree(self):
        from installer_signing_inventory import payload_pin
        root = build._RELEASES+'public/ai-runtime'
        folder = self.stage/root
        folder.mkdir(parents=True)
        leaf = folder/'library_test.py'
        leaf.write_bytes(b'A')
        leaf.chmod(0o444)
        folder.chmod(0o555)
        self.addCleanup(folder.chmod, 0o755)
        rows = inventory(self.stage)
        pin = payload_pin(rows, root)
        row = next(r for r in rows if r['path']==root+'/'+leaf.name)
        def edited(**fields):
            return [dict(r, **fields) if r==row else r for r in rows]
        admitted = approved(rows, release_id='public', ai_installed_digest=pin)
        self.assertIn(row['path'], admitted._members)
        prohibited = edited(path=root+'/installer_release_command.py')
        for label, candidate, release, digest, reason in [
            ('missing evidence', rows, 'public', None, 'Missing signed AI runtime evidence'),
            ('wrong release ID', rows, 'other', pin, 'must belong to the approved release'),
            ('extra row', rows+[dict(row,path=root+'/extra')], 'public', pin, 'differs from the signed tree'),
            ('missing row', [r for r in rows if r!=row], 'public', pin, 'differs from the signed tree'),
            ('one changed byte', edited(sha256=sha256(b'B').hexdigest()), 'public', pin, 'differs from the signed tree'),
            ('one changed mode', edited(mode=0o555), 'public', pin, 'differs from the signed tree'),
            ('prohibited tool', prohibited, 'public', payload_pin(prohibited,root), 'Release build tools are not runtime members'),
            ('whole tree missing', self.rows, 'public', pin, 'differs from the signed tree'),
        ]:
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, reason):
                approved(candidate, release_id=release, ai_installed_digest=digest)
        with self.assertRaisesRegex(ValueError, 'must belong to the approved release'):
            approved(edited(path=root+'/plain.py'))

    def test_dependency_root_requires_its_canonical_case(self):
        release = self.app/'Contents/Resources/Installer/payload/releases/public'
        (release/'runtime').mkdir(parents=True)
        proof, pin = dependency_approval(release)
        qualification = {'qualified_inventory': proof, 'qualified_inventory_sha256': pin}
        approved(inventory(self.stage), **qualification)

        (release/'Node_Modules').mkdir()
        with self.assertRaises(ValueError):
            approved(inventory(self.stage), **qualification)

    def test_scanned_pinned_vendor_library_and_no_unlisted_own_file(self):
        release = self.app/'Contents/Resources/Installer/payload/releases/public'
        (release/'runtime').mkdir(parents=True)
        dependency = release/'node_modules/@peculiar/asn1-x509-attr/attr_spec.js'
        dependency.parent.mkdir(parents=True)
        dependency.write_bytes(b'ordinary library data')
        qualified, pin = dependency_approval(release)

        def read(proof=qualified, expected=pin):
            raw = encoded(inventory(self.stage))
            return build.load_inventory(raw, sha256(raw).hexdigest(),
                                        qualified_inventory=proof, qualified_inventory_sha256=expected)

        self.assertIsNotNone(read())
        import installer_official_package_build as builder
        envelope = self.work/'qualified.json'
        envelope.write_bytes(qualified)
        manifest = self.work/'approved.json'
        manifest.write_bytes(encoded(inventory(self.stage)))
        args = ['build-unsigned-test-image', str(self.stage), str(self.work/'sample.unsigned-test.dmg'),
                '--unsigned-test-build', '--inventory', str(manifest),
                '--inventory-sha256', sha256(manifest.read_bytes()).hexdigest()]
        with patch.object(builder, 'build_unsigned_test_image', return_value='sample digest') as emit:
            with patch('builtins.print'):
                builder._main(args + ['--qualified-inventory', str(envelope), '--qualified-inventory-sha256', pin])
            emit.assert_called_once()
            for flags in ([], ['--qualified-inventory', str(envelope)],
                          ['--qualified-inventory', str(release/'qualified-input-inventory.json'),
                           '--qualified-inventory-sha256', pin]):
                with self.subTest(flags=flags), self.assertRaises(ValueError):
                    builder._main(args + flags)
            emit.assert_called_once()
        with self.assertRaises(ValueError):
            read(expected='0'*64)
        with self.assertRaises(ValueError):
            approved(inventory(self.stage))
        planted = dependency.parent/'zeroos-local.js'
        planted.write_bytes(b'first-party file added after qualification')
        with self.assertRaises(ValueError):
            read()
        planted.unlink()
        dependency.write_bytes(b'different bytes with the same classification')
        with self.assertRaises(ValueError):
            read()
        dependency.unlink()
        with self.assertRaises(ValueError):
            read()

    def test_image_inventory_keeps_the_installed_runtime_scope_guard(self):
        member = self.app/'Contents/Resources/Installer/payload/releases/public/scripts/installer_fixture_scope.py'
        member.parent.mkdir(parents=True)
        member.write_bytes(b'ordinary product guard')
        approved(inventory(self.stage))

    def test_clean_copy_and_mounted_policy_match_contents_including_internal_alias(self):
        (self.app/'alias').symlink_to('public')
        pins = approved(inventory(self.stage))
        with patch.object(build,'_observable',return_value=(False, [])):
            copy = self.work/'copy'
            build.prepare_stage(self.stage,copy,pins)
            self.assertEqual(os.readlink(copy/self.app.name/'alias'),'public')
            self.assertEqual((copy/self.app.name/'public').read_bytes(),b'public')
            self.assertEqual(self.inspect(copy,pins),3)

    def inspect(self,root,pins):
        fd = os.open(root,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            return build._inspect_tree(fd,pins,copy_to=None)
        finally:
            os.close(fd)

    def test_pin_mismatch_extra_or_wrong_size_is_refused(self):
        with patch.object(build,'_observable',return_value=(False, [])):
            self.data.write_bytes(b'edited')
            with self.assertRaises(ValueError):
                self.inspect(self.stage,self.pins)
            self.data.write_bytes(b'public')
            sizes = [dict(row,bytes=1) if row['type']=='file' else row for row in self.rows]
            with self.assertRaises(ValueError):
                self.inspect(self.stage,approved(sizes))
            (self.app/'extra').write_bytes(b'public')
            with self.assertRaises(ValueError):
                self.inspect(self.stage,self.pins)

    def test_extra_metadata_on_mounted_root_and_regular_member_refuses(self):
        inode = self.data.stat().st_ino
        for location in ('root','member'):
            def observed(native,fd):
                flagged = (os.fstat(fd).st_ino == (self.stage.stat().st_ino if location=='root' else inode))
                return False, [b'com.apple.provenance'] if flagged else []
            with self.subTest(location=location), patch('installer_release_members.native_attribute_names_and_acl',
                                                       side_effect=observed):
                fd = os.open(self.stage,os.O_DIRECTORY|os.O_NOFOLLOW)
                try:
                    sizes = {p:row['bytes'] for p,row in self.pins._rows.items()}
                    with self.assertRaisesRegex(ValueError,'extended attributes'):
                        verify_clean_build_members(fd,dict(self.pins._members),sizes)
                finally:
                    os.close(fd)

    def test_mounted_volume_root_must_have_mode_0755(self):
        from installer_release_members import verify_clean_build_members
        fd = os.open(self.stage,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            sizes = {p:row['bytes'] for p,row in self.pins._rows.items()}
            with patch('installer_release_members.native_attribute_names_and_acl',return_value=(False,[])):
                self.stage.chmod(0o755)
                self.assertEqual(verify_clean_build_members(fd,dict(self.pins._members),sizes),2)
                self.stage.chmod(0o700)
                with self.assertRaisesRegex(ValueError,'root mode'):
                    verify_clean_build_members(fd,dict(self.pins._members),sizes)
        finally:
            os.close(fd)

    def test_attributed_source_refuses_before_copying_its_regular_bytes(self):
        member = self.data.stat()
        for attr in (b'public.fixture', b'com.apple.provenance'):
            def observed(native,fd):
                return False, [attr] if os.path.samestat(os.fstat(fd),member) else []
            with self.subTest(attr=attr), patch.object(build,'_observable',side_effect=observed), \
                    patch.object(build,'_copy_bytes',wraps=build._copy_bytes) as copy:
                with self.assertRaisesRegex(ValueError,'extended attributes'):
                    build.prepare_stage(self.stage,self.work/'copy',self.pins)
                copy.assert_not_called()
                self.assertFalse((self.work/'copy').exists())

    def test_acl_flags_and_other_source_xattrs_refuse(self):
        for observed in ((True,[]), (False,[b'public.fixture'])):
            with self.subTest(observed=observed), patch.object(build,'_observable',return_value=observed):
                with self.assertRaises(ValueError):
                    build.prepare_stage(self.stage,self.work/'copy',self.pins)
        with self.assertRaisesRegex(ValueError,'flags'):
            build._check_metadata(1,False,[])

    def test_metadata_remains_forbidden_after_private_copy(self):
        source_file = self.data.stat()
        def created_file_attrs(native,fd):
            info = os.fstat(fd)
            copied_file = stat.S_ISREG(info.st_mode) and not os.path.samestat(info,source_file)
            return False, [b'com.apple.provenance'] if copied_file else []
        with patch.object(build,'_observable',side_effect=created_file_attrs):
            with self.assertRaisesRegex(ValueError,'extended attributes'):
                build.prepare_stage(self.stage,self.work/'copy',self.pins)
        self.assertEqual(self.data.read_bytes(),b'public')
        self.assertFalse((self.work/'copy').exists())

    def test_platform_checksum_and_readonly_mount_use_the_verified_private_copy(self):
        candidate = self.work/'candidate.dmg'
        candidate.write_bytes(b'public image fixture')
        workspace = self.work/'inspection'
        workspace.mkdir(0o700)
        calls = []
        def check_copy(*args):
            calls.append(args[0])
            self.assertEqual(args[0],'attach')
            self.assertIn('-readonly',args)
            self.assertIn('-verify',args)
            copy = Path(args[1])
            self.assertIn(workspace,copy.parents)
            self.assertNotEqual(candidate.stat().st_ino,copy.stat().st_ino)
            self.assertEqual(copy.read_bytes(),candidate.read_bytes())
            raise ValueError('fixture checksum refusal')
        with self.assertRaisesRegex(ValueError,'checksum refusal'):
            build.verify_mounted_image(candidate,workspace,self.pins,check_copy)
        self.assertEqual(calls,['attach'])
        self.assertEqual(list(workspace.iterdir()),[])

    def test_inventory_rejects_artifacts_special_kinds_unsafe_modes_and_unapproved_aliases(self):
        for override in ({'path':'Install zeroOS.app/.DS_Store'},{'path':'Install zeroOS.app/._public'},
                         {'type':'fifo'},{'type':'socket'},{'type':'device'},{'mode':0o777},{'mode':0},
                         {'mode':0o444},{'mode':0o555}):
            with self.subTest(override=override), self.assertRaises(ValueError):
                approved([dict(row,**override) if row['type']=='file' else row for row in self.rows])
        # Model the directory reader's file-type observation on inert, ordinary bytes.
        # No FIFO/socket/device is created, opened or passed to the image utility.
        real_stat = os.stat
        for kind in (stat.S_IFIFO,stat.S_IFSOCK,stat.S_IFCHR):
            def observed(name, *args, **kwargs):
                info = real_stat(name,*args,**kwargs)
                if name == 'public' and 'dir_fd' in kwargs:
                    return SimpleNamespace(st_mode=kind|0o644, st_dev=info.st_dev)
                return info
            with self.subTest(kind=kind), patch.object(os,'stat',side_effect=observed), \
                    patch.object(build,'_observable',return_value=(False, [])), self.assertRaises(ValueError):
                self.inspect(self.stage,self.pins)
        for target in ('..','missing'):
            alias = {'type':'symlink','path':'Install zeroOS.app/alias','mode':0o777,
                     'bytes':len(target),'target':target,'sha256':sha256(target.encode()).hexdigest()}
            with self.subTest(target=target), self.assertRaises(ValueError):
                approved(self.rows+[alias])
        # Only in-bundle links with a fully inventoried target are admitted.
        (self.app/'alias').symlink_to('public')
        pins = approved(inventory(self.stage))
        (self.app/'alias').unlink()
        (self.app/'alias').symlink_to('other')
        with patch.object(build,'_observable',return_value=(False, [])), self.assertRaises(ValueError):
            self.inspect(self.stage,pins)

    def test_only_canonical_release_runtime_can_use_its_pinned_readonly_modes(self):
        runtime = self.app/'Contents/Resources/Installer/payload/releases/example/ai-runtime'
        runtime.mkdir(parents=True)
        (runtime/'public').write_bytes(b'data')
        (runtime/'public').chmod(0o444)
        runtime.chmod(0o555)
        try:
            self.assertIsNotNone(approved(inventory(self.stage), release_id='example',
                                         ai_installed_digest=inventory_digest(inventory(runtime))))
        finally:
            runtime.chmod(0o755)
        with self.assertRaises(ValueError):
            approved(inventory(self.stage), release_id='example',
                                         ai_installed_digest=inventory_digest(inventory(runtime)))

    def test_private_readonly_runtime_is_removable_without_changing_the_source(self):
        runtime = self.app/'Contents/Resources/Installer/payload/releases/example/ai-runtime'
        runtime.mkdir(parents=True)
        helper = runtime/'public'
        helper.write_bytes(b'data')
        helper.chmod(0o555)
        runtime.chmod(0o555)
        self.addCleanup(runtime.chmod,0o755)
        with patch.object(build,'_observable',return_value=(False, [])):
            copy = self.work/'copy'
            build.prepare_stage(self.stage,copy,approved(inventory(self.stage), release_id='example',
                                         ai_installed_digest=inventory_digest(inventory(runtime))))
            build.remove_stage(copy)
        self.assertFalse(copy.exists())
        self.assertEqual(runtime.stat().st_mode & 0o777, 0o555)
        self.assertEqual(helper.read_bytes(),b'data')

    def test_only_exact_approved_public_issuer_native_copies_keep_mode_0555(self):
        from installer_issuer_runtime import FRAMEWORK, ISSUER_APP, ISSUER_RUNTIME, STDLIB, VERSION
        package = self.app/'Contents/Resources/Installer/payload'
        native = package/ISSUER_APP/ISSUER_RUNTIME
        framework = package/'releases/example'/FRAMEWORK
        extension = '_struct.cpython-39-darwin.so'
        native.mkdir(parents=True)
        for name, origin in [('Python3',framework/VERSION/'Python3'),
                             (extension,framework/STDLIB/'lib-dynload'/extension)]:
            origin.parent.mkdir(parents=True,exist_ok=True)
            origin.write_bytes(name.encode())
            copy = native/name
            copy.write_bytes(origin.read_bytes())
            copy.chmod(0o555)
        release = package/'releases/example'
        (release/'node_modules').mkdir()
        proof, pin = dependency_approval(release)
        inputs = {'qualified_inventory':proof, 'qualified_inventory_sha256':pin}
        rows = inventory(self.stage)
        pins = approved(rows, **inputs)
        dst = self.work/'copy'
        with patch.object(build,'_observable',return_value=(False, [])):
            build.prepare_stage(self.stage,dst,pins)
        self.assertEqual((dst/(native/extension).relative_to(self.stage)).stat().st_mode & 0o777, 0o555)
        for path in (native/'unlisted.cpython-39-darwin.so',native/'nested'/extension,
                     native.parent/'similar'/extension, native/'ordinary'):
            new_parent = not path.parent.exists()
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(b'public')
            path.chmod(0o555)
            with self.subTest(path=path.name), self.assertRaises(ValueError):
                approved(inventory(self.stage), **inputs)
            path.unlink()
            if new_parent:
                path.parent.rmdir()
            self.assertIsNotNone(approved(inventory(self.stage), **inputs))
        dev = '_testexample.cpython-39-darwin.so'
        for file in (framework/STDLIB/'lib-dynload'/dev, native/dev):
            file.write_bytes(b'public')
        (native/dev).chmod(0o555)
        with self.assertRaises(ValueError):
            approved(inventory(self.stage), **inputs)
        (native/dev).unlink()
        (framework/STDLIB/'lib-dynload'/dev).unlink()
        (native/extension).chmod(0o644)
        (native/extension).write_bytes(b'different public fixture')
        (native/extension).chmod(0o555)
        with self.assertRaises(ValueError):
            approved(inventory(self.stage), **inputs)

    def test_mode_0700_is_confined_to_existing_pinned_release_helper_roles(self):
        release = self.app/'Contents/Resources/Installer/payload/releases/example'
        helpers = release/'.zeroos-runtime'
        helpers.mkdir(parents=True)
        helpers.chmod(0o700)
        source = release/'server/native/coding-djob-gate.c'
        source.parent.mkdir(parents=True)
        source.write_bytes(b'public source fixture')
        name = 'coding-build-gate-'+sha256(source.read_bytes()).hexdigest()
        binary = helpers/name
        binary.write_bytes(b'public compiled fixture')
        binary.chmod(0o700)
        self.assertIsNotNone(approved(inventory(self.stage)))
        for path in (helpers/'unknown', helpers/('coding-build-gate-'+'a'*64), release/name):
            path.write_bytes(b'public')
            path.chmod(0o700)
            with self.subTest(path=path.name), self.assertRaises(ValueError):
                approved(inventory(self.stage))
            path.unlink()

        # The independent image inventory can carry the final signed Caddy digest.
        entries={row['path']:row for row in inventory(self.stage)}
        base=release.relative_to(self.stage).as_posix()
        caddy=base+'/.zeroos-runtime/personal-caddy'
        entries[caddy]=dict(type='file',mode=0o700,sha256='1'*64)
        self.assertNotIn(caddy,build._producer_modes(entries))
        entries[base+'/personal-access.json']={'type':'file'}
        entries[base+'/runtime/python/Python.framework/Versions/3.12/Python']={'type':'file'}
        self.assertEqual(build._producer_modes(entries)[caddy],('file',0o700))
        entries[caddy]['mode']=0o755
        self.assertNotIn(caddy,build._producer_modes(entries))

    def test_existing_destination_cannot_be_replaced(self):
        dst = self.work/'copy'
        dst.mkdir()
        (dst/'public').write_bytes(b'keep')
        with self.assertRaises((ValueError,FileExistsError)):
            build.prepare_stage(self.stage,dst,self.pins)
        self.assertEqual((dst/'public').read_bytes(),b'keep')


if __name__ == '__main__':
    unittest.main()
