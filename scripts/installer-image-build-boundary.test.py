"""Rehearse the disk image tool, signing and publication boundaries on disposable files."""
from contextlib import ExitStack, redirect_stderr
from hashlib import sha256
from io import StringIO
import os
from pathlib import Path
import plistlib
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch

import installer_official_package_build as build


class ImageBuildBoundaryTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.stage = self.root/'stage'
        self.stage.mkdir()
        self.out = self.root/'rehearsal.unsigned-test.dmg'
        self.inv = object()
        self.trace = []
        self.body = b'public compressed image fixture'
        self.format = 'UDZO'

        def prepare(source, private, inventory):
            self.assertEqual(source, self.stage)
            self.assertIs(inventory, self.inv)
            private.mkdir()
            (private/'Install zeroOS.app').mkdir()
            self.trace.append('prepare')

        def mounted(candidate, private_work, inventory, image_tool):
            self.assertIs(inventory, self.inv)
            self.assertEqual(candidate.read_bytes(), self.body)
            self.assertFalse(self.out.exists())
            self.trace.append('mounted')
            return 1

        def remove(private):
            import shutil
            self.assertNotEqual(private,self.stage)
            shutil.rmtree(private)
        module = types.SimpleNamespace(prepare_stage=prepare, verify_mounted_image=mounted, remove_stage=remove)
        stack.enter_context(patch.dict(sys.modules, {'installer_image_build_inventory':module}))
        self.inventory_module = module
        stack.enter_context(patch.object(build, '_check_image_stage', side_effect=lambda path:self.trace.append('stage')))
        stack.enter_context(patch.object(build, '_image_tool', side_effect=self.image_tool))
        self.log = stack.enter_context(redirect_stderr(StringIO()))

    def image_tool(self, *args, work=None):
        self.trace.append(args[0])
        if args[0] == 'create':
            self.create_args = args
            Path(args[-1]).write_bytes(self.body)
        if args[0] == 'convert':
            self.assertEqual(args[2:5], ('-format', 'UDZO', '-o'))
            Path(args[-1]).write_bytes(Path(args[1]).read_bytes())
        if args[0] == 'info':
            return plistlib.dumps({'images':[]})
        if args[0] == 'imageinfo':
            return plistlib.dumps({'Format':self.format})
        return b''

    def rehearse(self, output=None):
        return build.build_unsigned_test_image(self.stage, output or self.out,
                                               inventory=self.inv, unsigned_test_build=True)

    def test_explicit_unsigned_test_build_is_logged_and_mounted_before_publication(self):
        self.assertEqual(self.rehearse(), sha256(self.body).hexdigest())
        self.assertEqual(self.trace, ['prepare','stage','create','convert','imageinfo','mounted'])
        self.assertEqual(self.create_args[self.create_args.index('-volname') + 1], 'Install zeroOS - unsigned test build')
        self.assertEqual(self.log.getvalue().strip(), 'unsigned test build')
        self.assertEqual(self.out.read_bytes(), self.body)

    def test_checksum_tools_leave_the_held_candidate_untouched(self):
        # The platform checksum verb records metadata even when the file bytes are unchanged.
        def checksum_tool(*args, work=None):
            if args[0] == 'verify':
                candidate = Path(args[-1])
                state = candidate.stat()
                os.utime(candidate, ns=(state.st_atime_ns,state.st_mtime_ns))
                self.assertNotEqual(candidate.stat().st_ctime_ns,state.st_ctime_ns)
            return self.image_tool(*args,work=work)
        with patch.object(build,'_image_tool',side_effect=checksum_tool):
            self.assertEqual(self.rehearse(),sha256(self.body).hexdigest())
        self.assertNotIn('verify', self.trace)
        self.assertIn('mounted',self.trace)

    def test_held_candidate_ctime_change_refuses_even_when_the_bytes_match(self):
        mounted = self.inventory_module.verify_mounted_image
        def observed(candidate,*args):
            count = mounted(candidate,*args)
            before = candidate.stat()
            os.utime(candidate,ns=(before.st_atime_ns,before.st_mtime_ns))
            after = candidate.stat()
            self.assertNotEqual(after.st_ctime_ns,before.st_ctime_ns)
            self.assertEqual((after.st_mtime_ns,after.st_mode,after.st_size,after.st_ino),
                             (before.st_mtime_ns,before.st_mode,before.st_size,before.st_ino))
            return count
        self.inventory_module.verify_mounted_image = observed
        with self.assertRaises(ValueError):
            self.rehearse()
        self.assertFalse(self.out.exists())

    def test_second_held_digest_must_match_after_mounted_verification(self):
        import installer_release_image as release_image
        measure = release_image._measure
        observations = []
        def comparison(stream):
            digest = measure(stream)
            observations.append((os.fstat(stream.fileno()).st_ino,digest,'mounted' in self.trace))
            return '0'*64 if observations[-1][2] else digest
        with patch.object(release_image,'_measure',side_effect=comparison), self.assertRaises(ValueError):
            self.rehearse()
        expected = sha256(self.body).hexdigest()
        self.assertEqual([(h,mounted) for _,h,mounted in observations],[(expected,False),(expected,True)])
        self.assertEqual(observations[0][0],observations[1][0])
        self.assertFalse(self.out.exists())

    def test_release_rejects_an_ordinary_non_dmg_destination_before_platform_work(self):
        from installer_public_signing import PUBLIC_ROLES
        from installer_signing_trust import SigningDescriptor
        signing = SigningDescriptor('developer-id',tuple(PUBLIC_ROLES.items()),team='FIXTURE123')
        target = self.root/'approved-package.txt'
        with patch.object(build,'_verify_image_outer') as signer, self.assertRaises(ValueError):
            build.build_unsigned_image(self.stage,target,inventory=self.inv,expected_signing=signing)
        self.assertFalse(target.exists())
        self.assertFalse(self.trace)
        signer.assert_not_called()

    def test_ticket_validation_invokes_stapler_with_the_exact_staged_bundle(self):
        from subprocess import CalledProcessError, DEVNULL
        outer = self.stage/'Install zeroOS.app'
        command = ['/usr/bin/xcrun','stapler','validate',str(outer)]
        with patch.object(build.subprocess,'run') as run:
            build._check_stapled_ticket(outer)
            run.assert_called_once_with(command,stdin=DEVNULL,capture_output=True,
                                        check=True,timeout=60,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
            run.side_effect = CalledProcessError(1,command)
            with self.assertRaises(CalledProcessError):
                build._check_stapled_ticket(outer)

    def test_cleanup_refuses_a_private_attachment_still_reported_after_detach(self):
        work_path = []
        detached = []
        def hdiutil(*args,work=None):
            if args[0] == 'create':
                work_path.append(work)
                (work/'incomplete.dmg').write_bytes(b'public')
                raise ValueError('ordinary interrupted create')
            if args[0] == 'detach':
                detached.append(args[-1])
                return b''
            self.assertEqual(args[0],'info')
            return plistlib.dumps({'images':[{'image-path':str(work/'incomplete.dmg'),
                                              'system-entities':[{'dev-entry':'/dev/disk991'}]}]})
        with patch.object(build,'_image_tool',side_effect=hdiutil), self.assertRaisesRegex(ValueError,'reconciliation'):
            self.rehearse()
        self.assertEqual(detached,['/dev/disk991'])
        self.assertTrue((work_path[0]/'incomplete.dmg').is_file())
        self.assertFalse(self.out.exists())

    def test_release_requires_independent_signing_and_test_marker_belongs_only_to_rehearsal(self):
        with self.assertRaises(ValueError):
            build.build_unsigned_image(self.stage,self.root/'official.dmg',inventory=self.inv)
        with self.assertRaises(TypeError):
            build.build_unsigned_image(self.stage,self.root/'official.dmg',inventory=self.inv,unsigned_test_build=True)
        with self.assertRaises(ValueError):
            build.build_unsigned_test_image(self.stage,self.out,inventory=self.inv)
        with self.assertRaises(ValueError):
            self.rehearse(self.root/'official.dmg')
        self.assertEqual(self.trace, [])
        self.assertFalse(self.out.exists())

    def test_wrong_format_and_empty_candidate_leave_no_final_output(self):
        self.format = 'UDRO'
        with self.assertRaises(ValueError): self.rehearse()
        self.assertFalse(self.out.exists())
        self.format, self.body = 'UDZO', b''
        with self.assertRaises(ValueError): self.rehearse()
        self.assertFalse(self.out.exists())

    def test_stage_destination_and_non_dmg_destination_refuse_before_platform_work(self):
        for path in (self.stage/'bad.unsigned-test.dmg', self.root/'rehearsal.txt'):
            with self.assertRaises(ValueError): self.rehearse(path)
            self.assertFalse(path.exists())
        self.assertEqual(self.trace, [])

    def test_new_destination_during_verification_is_never_replaced(self):
        original = self.inventory_module.verify_mounted_image
        def verify(*args):
            count = original(*args)
            self.out.write_bytes(b'other completed output')
            return count
        self.inventory_module.verify_mounted_image = verify
        with self.assertRaises(FileExistsError): self.rehearse()
        self.assertEqual(self.out.read_bytes(), b'other completed output')

    def test_directory_sync_failure_removes_only_the_artifact_still_owned_by_this_build(self):
        import stat
        sync = os.fsync
        for competing in (False,True):
            self.out = self.root/('foreign.unsigned-test.dmg' if competing else 'own.unsigned-test.dmg')
            failed = []
            def final_sync(fd):
                if stat.S_ISDIR(os.fstat(fd).st_mode) and not failed:
                    failed.append(True)
                    self.assertEqual(self.out.read_bytes(), self.body)
                    if competing:
                        other = self.root/'another-complete-image'
                        other.write_bytes(b'other completed output')
                        other.replace(self.out)
                    raise OSError('ordinary directory sync failure')
                sync(fd)
            with self.subTest(competing=competing), patch.object(os,'fsync',side_effect=final_sync):
                with self.assertRaisesRegex(OSError,'directory sync failure'):
                    self.rehearse()
                self.assertEqual(failed,[True])
                if competing:
                    self.assertEqual(self.out.read_bytes(), b'other completed output')
                else:
                    self.assertFalse(self.out.exists())

    def test_verified_candidate_is_the_same_file_that_is_published(self):
        original = self.inventory_module.verify_mounted_image
        def verify(candidate, *args):
            count = original(candidate,*args)
            replacement = candidate.with_name('replacement')
            replacement.write_bytes(b'other ordinary image')
            replacement.replace(candidate)
            return count
        self.inventory_module.verify_mounted_image = verify
        with self.assertRaises(ValueError): self.rehearse()
        self.assertFalse(self.out.exists())

    def test_signed_mode_requires_both_the_existing_outer_verifier_and_stapled_ticket(self):
        from installer_update_policy import grant_path
        from installer_signing_trust import ROLES, read_manifest_signing
        from rollback_kit import encoded
        from installer_public_signing import PUBLIC_ROLES
        role_map = {**{r:'example.fixture.' + str(i) for i,r in enumerate(ROLES)}, **PUBLIC_ROLES}
        manifest = {'schema':3,'signing':{'schema':2,'kind':'developer-id','team':'FIXTURE123',
                    'entitlementProfile':'1'*64,'identifiers':role_map}}
        expected = read_manifest_signing(manifest)
        outer = self.stage/'Install zeroOS.app'
        payload = outer/'Contents/Resources/Installer/payload'
        payload.mkdir(parents=True)
        path = payload/'installation-package.json'
        path.write_bytes(encoded(manifest))
        self.assertFalse(grant_path(payload).exists())
        other = {**manifest, 'signing': {**manifest['signing'], 'team':'OTHERT1234'}}
        path.write_bytes(encoded(other))
        with patch.object(build, '_check_stapled_ticket') as ticket:
            with self.assertRaisesRegex(ValueError, 'signing line differs'):
                build._verify_image_outer(outer,expected)
            ticket.assert_not_called()
        path.write_bytes(encoded(manifest))
        with patch.object(build, 'verify_official_artifact') as signature, patch.object(build, '_check_stapled_ticket') as ticket:
            build._verify_image_outer(outer,expected)
            signature.assert_called_once_with(expected,expected,'outer',outer)
            ticket.assert_called_once_with(outer)
            signature.side_effect = ValueError('ordinary signature refusal')
            with self.assertRaises(ValueError): build._verify_image_outer(outer,expected)
            self.assertEqual(ticket.call_count,1)
            signature.side_effect = None
            ticket.side_effect = ValueError('ordinary ticket refusal')
            with self.assertRaises(ValueError): build._verify_image_outer(outer,expected)

    def test_release_refuses_an_unrelated_outer_role_before_staging(self):
        from installer_public_signing import PUBLIC_ROLES
        from installer_signing_trust import SigningDescriptor
        roles = {**PUBLIC_ROLES, 'outer':'example.fixture.other.outer'}
        expected = SigningDescriptor('developer-id', tuple(roles.items()), team='FIXTURE123')
        with self.assertRaises(ValueError):
            build.build_unsigned_image(self.stage,self.root/'official.dmg',inventory=self.inv,expected_signing=expected)
        self.assertEqual(self.trace,[])

    def test_release_checks_the_private_stage_signature_before_imaging(self):
        from installer_signing_trust import SigningDescriptor
        from installer_public_signing import PUBLIC_ROLES
        expected = SigningDescriptor('developer-id', tuple(PUBLIC_ROLES.items()),team='FIXTURE123')
        def refuse(outer,line):
            self.trace.append('signature')
            self.assertIs(line,expected)
            self.assertNotEqual(outer.parent, self.stage)
            raise ValueError('ordinary ticket refusal')
        with patch.object(build,'_verify_image_outer',side_effect=refuse), self.assertRaises(ValueError):
            build.build_unsigned_image(self.stage,self.root/'official.dmg',inventory=self.inv,expected_signing=expected)
        self.assertEqual(self.trace,['prepare','stage','signature'])
        release_output = self.root/'official.dmg'
        self.assertFalse(release_output.exists())
        self.trace.clear()
        with patch.object(build, '_verify_image_outer',side_effect=lambda *unused:self.trace.append('signature')):
            self.assertEqual(build.build_unsigned_image(self.stage,release_output,inventory=self.inv,
                                                        expected_signing=expected),sha256(self.body).hexdigest())
        self.assertEqual(self.trace,['prepare','stage','signature','create','convert','imageinfo','mounted'])
        self.assertFalse(self.log.getvalue())

    def test_cli_consumes_the_external_inventory_and_explicit_rehearsal_switch(self):
        from contextlib import redirect_stdout
        raw = b'public expected inventory'
        expected = sha256(raw).hexdigest()
        file = self.root/'inventory.json'
        file.write_bytes(raw)
        def load(snapshot, pin, *, qualified_inventory, qualified_inventory_sha256):
            self.assertEqual((snapshot, pin), (raw, expected))
            self.assertIsNone(qualified_inventory)
            self.assertIsNone(qualified_inventory_sha256)
            return self.inv
        self.inventory_module.load_inventory = load
        args = [str(self.stage),str(self.out),'--inventory',str(file),'--inventory-sha256',expected]
        with redirect_stdout(StringIO()) as output:
            build._main(['build-unsigned-test-image',*args,'--unsigned-test-build'])
        self.assertIn(sha256(self.body).hexdigest(),output.getvalue())
        with self.assertRaises(ValueError):
            build._main(['build-unsigned-image',*args])

    def test_create_timeout_detaches_the_private_image_before_removing_work(self):
        drive = []
        work_path = []
        def tool(*args,work=None):
            if args[0] == 'create':
                work_path.append(work)
                backing = work/'writable-intermediate.dmg'
                backing.write_bytes(b'public working image')
                drive.append({'image-path':str(backing),'system-entities':[{'dev-entry':'/dev/disk991'}]})
                raise ValueError('The disk image tool timed out.')
            if args[0] == 'detach':
                self.assertEqual(args[-1],'/dev/disk991')
                drive.clear()
                return b''
            self.assertEqual(args[0],'info')
            return plistlib.dumps({'images':drive})
        with patch.object(build,'_image_tool',side_effect=tool), self.assertRaisesRegex(ValueError,'timed out'):
            self.rehearse()
        self.assertEqual(drive,[])
        self.assertFalse(work_path[0].exists())
        self.assertFalse(self.out.exists())

    def test_unconfirmed_detach_retains_private_work_without_publication(self):
        work_path = []
        def tool(*args,work=None):
            if args[0] == 'create':
                work_path.append(work)
                raise ValueError('ordinary cancellation')
            raise ValueError('image status unavailable')
        with patch.object(build,'_image_tool',side_effect=tool), self.assertRaisesRegex(ValueError,'reconciliation'):
            self.rehearse()
        self.assertTrue(work_path[0].is_dir())
        self.assertFalse(self.out.exists())

    def test_abort_cleanup_detaches_only_backing_images_in_the_private_build(self):
        work = self.root/'private-work'
        work.mkdir()
        own = work/'builder-intermediate.dmg'
        own.touch()
        groups = [dict([('image-path',str(p)),('system-entities',[{'dev-entry':dev}])])
                  for p,dev in ((own,'/dev/disk991'),(self.root/'other.dmg','/dev/disk992'))]
        detached = []
        def tool(*args, work=None):
            if args[0] == 'info':
                return plistlib.dumps({'images':groups})
            detached.append(args[-1])
            groups.pop(0)
            return b''
        with patch.object(build,'_image_tool',side_effect=tool):
            build._detach_private_images(work)
        self.assertEqual(detached, ['/dev/disk991'])


class ImageToolDeadlineTests(unittest.TestCase):
    def test_timeout_stops_the_tool_and_its_private_worker(self):
        with tempfile.TemporaryDirectory() as name:
            work = Path(name)
            marker = work/'finished'
            child = 'import pathlib,sys,time; time.sleep(1.3); pathlib.Path(sys.argv[1]).touch()'
            parent = 'import sys,subprocess,time; subprocess.Popen([sys.executable,"-c",sys.argv[1],sys.argv[2]]); time.sleep(10)'
            with self.assertRaises(ValueError):
                build._run_image_command([sys.executable,'-c',parent,child,str(marker)],work,0.3)
            time.sleep(1.4)
            self.assertFalse(marker.exists())

    def test_failed_tool_stops_its_worker_even_if_the_worker_closed_its_output(self):
        with tempfile.TemporaryDirectory() as name:
            work = Path(name)
            marker = work/'finished'
            child = 'import pathlib,sys,time; time.sleep(.8); pathlib.Path(sys.argv[1]).touch()'
            parent = ('import sys,subprocess; subprocess.Popen([sys.executable,"-c",sys.argv[1],sys.argv[2]],'
                      'stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); sys.exit(1)')
            with self.assertRaises(ValueError):
                build._run_image_command([sys.executable,'-c',parent,child,str(marker)],work,3)
            time.sleep(.9)
            self.assertFalse(marker.exists())

    def test_every_platform_verb_uses_a_positive_finite_time_limit(self):
        with tempfile.TemporaryDirectory() as name, patch.object(build,'_run_image_command', return_value=b'result') as run:
            work = Path(name)
            for verb in ('create','convert','verify','imageinfo','attach','detach','info'):
                self.assertEqual(build._image_tool(verb,work=work),b'result')
                args, directory, seconds = run.call_args.args
                self.assertEqual(args, ['/usr/bin/hdiutil',verb])
                self.assertEqual(directory,work)
                self.assertTrue(0 < seconds <= 3600)


if __name__ == '__main__':
    unittest.main()
