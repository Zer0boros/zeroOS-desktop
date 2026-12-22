"""Offline profile validation and Owner cleanup, using disposable fixtures only."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import plistlib
import runpy
import secrets
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

import installer_fixture_scope as scope
import installer_j5_probe
from installer_launcher_handoff import HandoffRefusal, wait_for
import installer_previous_api
import installer_production_issuer as production_issuer
import phone_link
from installer_issuer_profile import _profile_matches
from installer_issuer_runtime import ISSUER_INFO, ISSUER_PROFILE, issuer_entry
from installer_maintenance_engine import place_record, read_object, replace_record
from installer_maintenance_transport import Process, ProofError


SOURCE = Path(__file__).resolve().parent
OWNER = runpy.run_path(str(SOURCE/'installer-owner-qualification.py'))
with patch.dict(sys.modules,{'validation_network_profile': SimpleNamespace(LOOPBACK_TEST_PROFILE='fixture-loopback')}):
    OWNER_ENTRY = runpy.run_path(str(SOURCE/'installer_owner_qualification_entry.py'))


class FixtureApiLaunchChecks(unittest.TestCase):
    def setUp(self):
        self.launch_api = runpy.run_path(str(SOURCE/'installer-native-issuer.test.py'))['_launch_api']
        self.command = ['/disposable/runtime/node/bin/node', 'staged-api']
        self.wrapper = '/usr/bin/sandbox-exec'
        self.child = Mock(pid=11226)
        self.child.poll.return_value = None
        self.launch = Mock(return_value=self.child)
        self.wrapper_process = Process(11226,os.getuid(),(1,2),self.wrapper,11226,11226)
        self.node_process = Process(11226,os.getuid(),(1,2),self.command[0],11226,11226)

    def start(self):
        return self.launch_api(self.launch,self.command,{},(9,),
                               loopback_wrapper=lambda command:[self.wrapper,'-p','fixture',*command])

    def test_wrapped_api_is_attributed_only_after_exact_node_exec(self):
        inspect = Mock(side_effect=[self.wrapper_process,ProofError(),self.node_process,self.node_process])
        with patch.dict(self.launch_api.__globals__,{'inspect_process':inspect}):
            child = self.start()
            self.assertIs(child,self.child)
            # This is the issuer's next observation, immediately after spawn returns.
            self.assertEqual(inspect(child.pid),self.node_process)
        self.launch.assert_called_once_with([self.wrapper,'-p','fixture',*self.command],{},(9,))
        self.child.terminate.assert_not_called()

    def test_wrapped_api_refuses_a_changed_process_start_and_reaps_the_child(self):
        replaced = Process(11226,os.getuid(),(1,3),self.command[0],11226,11226)
        inspect = Mock(side_effect=[self.wrapper_process,replaced])
        gone = Mock(return_value=True)
        with patch.dict(self.launch_api.__globals__,{'inspect_process':inspect,'group_gone':gone}):
            with self.assertRaisesRegex(HandoffRefusal,'changed identity'):
                self.start()
        self.child.terminate.assert_called_once_with()
        self.child.wait.assert_called_once_with(timeout=5)
        gone.assert_called_once_with(self.child.pid)

    def test_wrapped_api_times_out_and_reaps_the_child_if_node_never_execs(self):
        inspect = Mock(return_value=self.wrapper_process)
        gone = Mock(return_value=True)
        clock = Mock(side_effect=[0,0,4.01,4.01,4.01])
        with patch.dict(self.launch_api.__globals__,{'inspect_process':inspect,'group_gone':gone}), \
             patch.dict(wait_for.__globals__,{'monotonic':clock,'sleep':Mock()}):
            with self.assertRaises(HandoffRefusal):
                self.start()
        inspect.assert_called_once_with(self.child.pid)
        self.child.terminate.assert_called_once_with()
        self.child.wait.assert_called_once_with(timeout=5)
        gone.assert_called_once_with(self.child.pid)


class PreviousProbeRelayChecks(unittest.TestCase):
    def test_executable_rules_require_the_exact_python_pair(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as temp:
            runtime=Path(temp)
            node=runtime/'node'
            from rollback_python import BASE
            files=(BASE+'/bin/python3.9',
                   BASE+'/Resources/Python.app/Contents/MacOS/Python')
            paths=tuple(runtime/relative for relative in files)
            select=installer_previous_api._python_images
            self.assertEqual(select(runtime,node),(node,node))
            for path in paths:
                path.parent.mkdir(parents=True)
                path.write_bytes(path.name.encode())
                path.chmod(0o500)
            pins={relative:sha256(path.read_bytes()).hexdigest() for path,relative in zip(paths,files)}
            with patch.dict(installer_previous_api.KEYS,pins):
                self.assertEqual(select(runtime,node),paths)
                paths[1].chmod(0o400)
                with self.assertRaises(ValueError):
                    select(runtime,node)
                paths[1].chmod(0o700)
                paths[1].write_bytes(b'changed executable')
                with self.assertRaises(ValueError):
                    select(runtime,node)
                paths[1].unlink()
                with self.assertRaises(ValueError):
                    select(runtime,node)
                paths[1].symlink_to(paths[0])
                with self.assertRaises(ValueError):
                    select(runtime,node)

    def test_only_the_exact_product_probe_is_admitted(self):
        root=Path('/private/tmp')/('zeroos-maintenance-test-'+secrets.token_hex(8))
        root.mkdir(mode=0o700)
        self.addCleanup(shutil.rmtree,root)
        (root/'tmp').mkdir(mode=0o700)
        home=root/'home'
        runtime=home/'previous'
        runtime.mkdir(parents=True,mode=0o700)
        node=runtime/'runtime/node/bin/node'
        node.parent.mkdir(parents=True)
        node.write_bytes(b'fixture Node')
        node.chmod(0o500)
        manifest=runtime/'runtime-manifest.json'
        binding={'schema':1,'version':'v26.4.0','platform':sys.platform,'architecture':'arm64',
                 'sha256':sha256(node.read_bytes()).hexdigest(),'executable':'runtime/node/bin/node'}
        manifest.write_text(json.dumps(binding))
        pin=sha256(manifest.read_bytes()).hexdigest()
        tool=runtime/'node_modules/@esbuild/darwin-arm64/bin/esbuild'
        tool.parent.mkdir(parents=True)
        tool.touch()
        attempts=[]

        def spawned(args, env, **options):
            args=list(map(os.fspath,args))
            row={'op':'launch','cwd':str(options['cwd']),'args':args,'env':env}
            check=installer_j5_probe._request_for
            self.assertEqual(check(row,root,runtime,pin),(args,env))
            replaced_image = ['PYTHON_IMAGE=/usr/bin/true' if value.startswith('PYTHON_IMAGE=') else value for value in args]
            for changed in ({'cwd':str(root)}, {'args':args[:-1]}, {'args':[args[0],'-p','(allow default)',*args]},
                            {'args':replaced_image},
                            {'env':{**env,'HOME':str(root)}}, {'env':{**env,'ZEROOS_API_PORT':'8787'}},
                            {'env':{**env,'TMPDIR':'/private/tmp/zeroos-previous-api-aaaaaaaa'}},
                            {'env':{**env,'PATH':'/private/tmp'}}, {'op':'launch-again'}):
                with self.subTest(changed=list(changed)), self.assertRaises(OSError):
                    check({**row,**changed},root,runtime,pin)
            manifest.write_text(json.dumps({**binding,'version':'v99'}))
            with self.assertRaises(HandoffRefusal):
                check(row,root,runtime,pin)
            attempts.append(True)
            raise OSError('Stop before launching.')

        with patch.object(installer_previous_api.platform,'machine',return_value='arm64'), \
             patch.object(installer_previous_api,'tempfile',installer_j5_probe.previous_probe_tempfiles(root)), \
             patch.object(installer_previous_api,'_probe_port',return_value=49380), \
             patch.object(installer_previous_api,'spawn_owned_service',spawned):
            with self.assertRaisesRegex(installer_previous_api.StartupFailure,'startup-failed'):
                installer_previous_api.check_previous_api(runtime,root/'data',root/'config',home)
        self.assertEqual(attempts,[True])


class ProfileChecks(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc)
        team = 'TESTTEAM'+'01'
        group = team+'.local.zeroos.installer.entry'
        self.entitlements = {'com.apple.application-identifier':group,'com.apple.developer.team-identifier':team,
                             'keychain-access-groups':[group]}
        self.profile = {'TeamIdentifier':[team],'Platform':['OSX'],'ExpirationDate':self.now+timedelta(days=1),
                        'DeveloperCertificates':[b'disposable-certificate-bytes'],
                        'Entitlements':{**self.entitlements,'keychain-access-groups':[team+'.*']}}

    def test_profile_allows_exact_entitlement_under_team_prefix(self):
        self.assertEqual(len(_profile_matches(self.profile,self.entitlements,now=self.now)),1)

    def test_refuses_expired_wrong_team_wrong_platform_or_missing_certificate(self):
        for problem in ({'ExpirationDate':self.now},{'TeamIdentifier':['WRONGTEST'+'0']},
                        {'Platform':['iOS']},{'DeveloperCertificates':[]}):
            with self.subTest(field=next(iter(problem))), self.assertRaisesRegex(ValueError,'does not authorize'):
                _profile_matches({**self.profile,**problem},self.entitlements,now=self.now)

    def test_cleanup_profile_ignores_expiration_but_keeps_authority_checks(self):
        expired = {**self.profile,'ExpirationDate':self.now-timedelta(days=1)}
        with self.assertRaisesRegex(ValueError,'expired'):
            _profile_matches(expired,self.entitlements,now=self.now)
        self.assertEqual(len(_profile_matches(expired,self.entitlements,now=self.now,allow_expired=True)),1)
        with self.assertRaisesRegex(ValueError,'does not authorize'):
            _profile_matches({**expired,'DeveloperCertificates':[]},self.entitlements,now=self.now,allow_expired=True)

    def test_refuses_unrelated_app_or_access_group(self):
        for problems in ({'com.apple.application-identifier':'vendor.other.application'},
                         {'keychain-access-groups':['vendor.other.group']}):
            profile = {**self.profile,'Entitlements':{**self.profile['Entitlements'],**problems}}
            with self.assertRaisesRegex(ValueError,'does not authorize'):
                _profile_matches(profile,self.entitlements,now=self.now)

    def test_j5_refuses_a_missing_profile_before_asking_to_sign(self):
        globals_ = OWNER['sign'].__globals__
        builder = {'_journal_entitlements': lambda _: b'placeholder'}
        choose_signer = Mock()
        with patch.dict(globals_,{'_local_terminal':lambda:{},'_files':lambda _:(
                Path('/fixture'),{'phase':'prepared'}),'journal_entitlements':lambda _: self.entitlements,
                'approved_profile':Mock(side_effect=FileNotFoundError)}), \
             patch.object(globals_['runpy'],'run_path',return_value=builder), \
             patch.object(globals_['getpass'],'getpass',choose_signer):
            with self.assertRaisesRegex(ValueError,'provisioning profile is missing'):
                OWNER['sign'](Path('/fixture'),Path('/private-entitlements'),Path('/missing-profile'))
        choose_signer.assert_not_called()


class OwnerPublication(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory(prefix='zeroos-j5-publication-fixture-',dir='/private/tmp')
        self.addCleanup(area.cleanup)
        self.base = Path(area.name)
        self.root = self.base/'run'
        self.authority = self.root/'authority'
        self.root.mkdir(mode=0o700)
        self.authority.mkdir(mode=0o700)
        self.entry = issuer_entry(self.authority)
        self.progress = self.root/'progress.json'
        self.prepared = {'phase':'prepared','issuer':['mock-cdhash','prepared']}
        self.owner = OWNER['prepare'].__globals__
        patch_owner = patch.dict(self.owner,{'_verify_entry':self.verify,
            'verified_issuer':lambda entry, _cdhash:entry.read_text(),
            'code_directory_hash':lambda _: 'mock-cdhash'})
        patch_owner.start()
        self.addCleanup(patch_owner.stop)

    def make_issuer(self, entry, text):
        entry.parent.mkdir(parents=True)
        (entry.parents[1]/'Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        entry.write_text(text)
        entry.chmod(0o700)

    def verify(self, entry, state, **_):
        if entry.read_text()!=state['issuer'][1]:
            raise ValueError('Fixture bundle pin differs.')
        if 'profileSHA256' in state:
            profile = entry.parents[2]/ISSUER_PROFILE
            if sha256(profile.read_bytes()).hexdigest()!=state['profileSHA256']:
                raise ValueError('Fixture profile pin differs.')
        return entry

    def test_build_targets_scratch_and_publishes_only_the_verified_copy(self):
        work = []

        def build(_source, _runtime, _name, entry, identity, *, qualification):
            self.assertEqual(entry.parents[3].parent,Path('/private/tmp'))
            self.assertFalse(self.entry.exists())
            self.assertTrue(qualification)
            self.assertEqual(identity,'-')
            work.append(entry)
            self.make_issuer(entry,'prepared')
            return 'mock-cdhash'

        with patch.dict(self.owner,{'owner_qualification_parent':lambda:self.base,
            '_named_root':lambda _:self.root,'owner_qualification_run':lambda root:root,
            '_input_release':lambda _:self.base,'release_node':lambda *_:self.base/'node'}), \
             patch.object(self.owner['native_installation'],'sha',return_value='node-pin'), \
             patch.object(self.owner['runpy'],'run_path',return_value={'build':build}):
            self.authority.rmdir()
            OWNER['prepare']('fixture-release')
        self.assertEqual(self.entry.read_text(),'prepared')
        self.assertEqual(read_object(self.progress)['phase'],'prepared')
        self.assertEqual(len(work),1)
        self.assertFalse(work[0].exists())

    def test_publication_does_not_replace_unexpected_or_tampered_targets(self):
        staged = issuer_entry(self.base/'stage')
        self.make_issuer(staged,'prepared')
        self.make_issuer(self.entry,'existing')
        with self.assertRaisesRegex(ValueError,'guarded folder'), OWNER['_publish_issuer'](self.root,staged,self.prepared):
            self.fail('Unexpected destination was accepted')
        self.assertEqual(self.entry.read_text(),'existing')
        staged.write_text('tampered')
        with self.assertRaisesRegex(ValueError,'pin differs'), OWNER['_publish_issuer'](self.root,staged,self.prepared):
            self.fail('Tampered candidate was accepted')
        self.assertEqual(list(self.authority.iterdir()),[self.entry.parents[2]])
        self.assertEqual(self.entry.read_text(),'existing')

    def check_signing(self, preflight, *, receipt_error=None):
        self.make_issuer(self.entry,'prepared')
        place_record(self.progress,self.prepared)
        profile = self.base/'test.provisionprofile'
        profile.write_bytes(b'disposable-profile')
        pin = sha256(profile.read_bytes()).hexdigest()
        staged = []

        def codesign(command, _env, **_):
            bundle = Path(command[-1])
            self.assertEqual(bundle.parent.parent,Path('/private/tmp'))
            self.assertEqual(self.entry.read_text(),'prepared')
            self.assertFalse((self.entry.parents[2]/ISSUER_PROFILE).exists())
            staged.append(bundle)
            issuer_entry(bundle.parent).write_text('signed')

        def native_preflight(entry, _env, command):
            self.assertEqual(entry,self.entry)
            self.assertEqual(command,b'preflight\n')
            self.assertEqual(entry.read_text(),'signed')
            self.assertEqual(read_object(self.progress),self.prepared)
            return {'preflight':preflight}

        def save_progress(path, value):
            if receipt_error=='before':
                raise OSError('Fixture receipt write failed.')
            replace_record(path,value)
            if receipt_error=='after':
                raise OSError('Fixture directory sync failed.')

        with patch.dict(self.owner,{'_local_terminal':lambda:{},'approved_profile':lambda *_:(pin,()),
            'journal_entitlements':lambda _:{},'_exec':codesign,'_signed_command':native_preflight,
            'replace_record':save_progress}), \
             patch.object(self.owner['runpy'],'run_path',return_value={'_journal_entitlements':lambda _:b'plist'}), \
             patch.object(self.owner['getpass'],'getpass',return_value='synthetic-signing-label'), \
             patch('builtins.input',return_value=''):
            if preflight=='PASS' and receipt_error is None:
                OWNER['sign'](self.root,self.base/'test.plist',profile)
            else:
                with self.assertRaisesRegex(ValueError,'could not be signed and admitted'):
                    OWNER['sign'](self.root,self.base/'test.plist',profile)
        self.assertEqual(len(staged),1)
        self.assertFalse(staged[0].exists())
        self.assertEqual(list(self.authority.iterdir()),[self.entry.parents[2]])
        return pin

    def test_sign_stages_then_checks_the_canonical_app_before_saving_progress(self):
        pin = self.check_signing('PASS')
        self.assertEqual(read_object(self.progress)['profileSHA256'],pin)
        self.assertEqual(read_object(self.progress)['phase'],'signed')
        self.assertEqual(self.entry.read_text(),'signed')

    def test_failed_native_preflight_restores_prepared_bytes_and_state(self):
        self.check_signing('FAIL')
        self.assertEqual(self.entry.read_text(),'prepared')
        self.assertFalse((self.entry.parents[2]/ISSUER_PROFILE).exists())
        self.assertEqual(read_object(self.progress),self.prepared)

    def test_failed_progress_write_restores_prepared_bytes(self):
        self.check_signing('PASS',receipt_error='before')
        self.assertEqual(self.entry.read_text(),'prepared')
        self.assertEqual(read_object(self.progress),self.prepared)

    def test_progress_sync_failure_keeps_bundle_matching_the_written_record(self):
        pin = self.check_signing('PASS',receipt_error='after')
        self.assertEqual(self.entry.read_text(),'signed')
        self.assertEqual(read_object(self.progress)['profileSHA256'],pin)
        self.assertEqual(read_object(self.progress)['phase'],'signed')


class OwnerProfileDecoder(unittest.TestCase):
    def test_offline_decoder_refuses_unsigned_and_untrusted_signed_profiles(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-j5-cms-fixture-',dir='/private/tmp') as scratch:
            root = Path(scratch)
            profile = root/'payload.plist'
            profile.write_bytes(plistlib.dumps({'Name':'Untrusted fixture'}))

            def assert_refused(path):
                # Routine validation already runs inside Seatbelt.
                raw = path.read_bytes()
                result = subprocess.run(['/usr/bin/python3','-I','-B','-S',
                    str(SOURCE/'installer_owner_profile_cms.py'),str(path),sha256(raw).hexdigest(),str(len(raw))],
                    capture_output=True,timeout=15)
                self.assertEqual(result.returncode,1)
                self.assertIn(b'Could not authenticate the Apple provisioning profile offline.',result.stderr)
                self.assertEqual(result.stdout,b'')

            assert_refused(profile)
            fixture_key, certificate, cms = (root/name for name in ('key.pem','cert.pem','profile.cms'))

            def openssl(*arguments):
                return subprocess.run(['/usr/bin/openssl',*map(str,arguments)],check=True,
                                      capture_output=True,stdin=subprocess.DEVNULL,timeout=15).stdout

            openssl('req','-x509','-newkey','rsa:2048','-nodes','-subj',
                    '/CN=Apple Mac OS Provisioning Profile Signing','-days','1','-keyout',fixture_key,'-out',certificate)
            openssl('smime','-sign','-binary','-nodetach','-outform','DER','-in',profile,
                    '-signer',certificate,'-inkey',fixture_key,'-out',cms)
            self.assertEqual(openssl('smime','-verify','-noverify','-binary','-inform','DER','-in',cms),
                             profile.read_bytes())
            assert_refused(cms)


class OwnerPrivateRoute(unittest.TestCase):
    RUNNING_STATUS = '{"BackendState":"Running","Self":{"ID":"fixture-node"}}'

    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix='zeroos-j5-route-fixture-',dir='/private/tmp')
        self.addCleanup(work.cleanup)
        self.run = Path(work.name)
        self.entry = issuer_entry(self.run/'authority')
        self.entry.parent.mkdir(parents=True)
        self.entry.touch()
        place_record(self.run/scope.OWNER_LAB_MARKER,{'schema':2})
        self.state = self.run/'progress.json'
        self.authority = Mock()
        self.authority.trust.return_value = 'a'*64
        self.authority.receipt_key.return_value = b't'*32
        self.native = OWNER_ENTRY['_authority_check'].__globals__
        self.driver = OWNER['after_reboot'].__globals__

    def authority_command(self, command, *, boot=b'first'):
        with patch.object(sys,'executable',str(self.entry)), \
             patch.object(sys,'stdin',SimpleNamespace(buffer=BytesIO(command))), \
             patch.dict(self.native,{'issuer_bundle':lambda _:self.entry.parents[2],
                  'owner_qualification_run':lambda run:run,'MacAuthority':lambda:self.authority,'_boot':lambda:boot}):
            return OWNER_ENTRY['_authority_check']()

    def test_probe_classifies_missing_vpn_json_without_opening_the_keychain(self):
        with patch.object(phone_link,'TAILSCALE','/usr/bin/true'), \
             patch.object(phone_link,'_call',return_value=(-5,'')) as probe:
            self.assertEqual(self.authority_command(b'private-route\n'),{'privateRoute':'unavailable'})
            commands = [call.args[0] for call in probe.call_args_list]
            self.assertEqual(commands,[
                ['/usr/bin/sandbox-exec','-p','fixture-loopback','/usr/bin/true','status','--json'],
                ['/usr/bin/sandbox-exec','-p','fixture-loopback','/usr/bin/true','serve','status','--json'],
            ])
        self.authority.trust.assert_called_once()
        self.authority.receipt_key.assert_not_called()

    def test_probe_retains_a_real_observation_and_preserves_trust_failure(self):
        with patch.object(phone_link,'TAILSCALE','/usr/bin/true'), \
             patch.object(phone_link,'_call',side_effect=[(0,self.RUNNING_STATUS),(0,'{}')]):
            self.assertEqual(self.authority_command(b'private-route\n'),{'privateRoute':'observed'})
        self.authority.trust.side_effect = ValueError('Native trust refused.')
        with patch.object(phone_link,'_call') as probe, self.assertRaisesRegex(ValueError,'Native trust refused'):
            self.authority_command(b'private-route\n')
        probe.assert_not_called()

    def test_probe_refuses_empty_malformed_or_disconnected_route_evidence(self):
        for status, serve in [('', '{}'), ('{}','{}'), ('{"BackendState":"Stopped"}','{}'),
                ('{"BackendState":"Running","Self":"invalid"}','{}'),
                ('{"BackendState":"Running","Self":{"ID":""}}','{}'),
                (self.RUNNING_STATUS,''), (self.RUNNING_STATUS,'not-json'), (self.RUNNING_STATUS,'null')]:
            with self.subTest(status=status,serve=serve), patch.object(phone_link,'TAILSCALE','/usr/bin/true'), \
                 patch.object(phone_link,'_call',side_effect=[(0,status),(0,serve)]):
                self.assertEqual(self.authority_command(b'private-route\n'),{'privateRoute':'unavailable'})
        with patch.object(phone_link,'TAILSCALE','/usr/bin/true'), \
             patch.object(self.native['os'].path,'lexists',return_value=False), \
             patch.object(phone_link,'_call') as probe:
            self.assertEqual(self.authority_command(b'private-route\n'),{'privateRoute':'unavailable'})
        probe.assert_not_called()
        self.authority.receipt_key.assert_not_called()

    def test_offline_case_uses_stable_synthetic_route_and_real_trust(self):
        driver = SimpleNamespace(authority=self.authority)
        with patch.object(phone_link,'_call') as probe:
            first = OWNER_ENTRY['_offline_case_witness'](driver)
            self.authority.trust.return_value = 'b'*64
            second = OWNER_ENTRY['_offline_case_witness'](driver)
            self.assertEqual(first['vpn'],second['vpn'])
            self.assertRegex(first['vpn'],r'^[0-9a-f]{64}$')
            self.assertNotEqual(first['trust'],second['trust'])
            self.authority.trust.side_effect = ValueError('Native trust refused.')
            with self.assertRaisesRegex(ValueError,'Native trust refused'):
                OWNER_ENTRY['_offline_case_witness'](driver)
        probe.assert_not_called()

    def test_offline_reboot_witness_leaves_real_route_unavailable(self):
        place_record(self.state,{'privateRouteMode':'unavailable'})
        with patch.object(phone_link,'_call') as probe:
            self.assertEqual(self.authority_command(b'record\n'),
                {'key':'recorded','trust':'observed','vpn':'unavailable'})
            self.assertEqual(self.authority_command(b'read-back\n',boot=b'second'),
                {'key':'same-after-reboot','trust':'same','vpn':'unavailable'})
        probe.assert_not_called()
        self.assertIsNone(read_object(self.run/'private-reboot-challenge.json')['witness']['vpn'])
        self.assertEqual(self.authority.receipt_key.call_count,2)

    def test_missing_or_invalid_case_mode_refuses(self):
        with self.assertRaises(FileNotFoundError):
            OWNER_ENTRY['_private_route_mode'](self.run)
        place_record(self.state,{'privateRouteMode':'bogus'})
        with self.assertRaisesRegex(ValueError,'private-route mode'):
            OWNER_ENTRY['_private_route_mode'](self.run)

    def test_case_dispatch_applies_fallback_under_only_the_unavailable_mode(self):
        place_record(self.state,{'privateRouteMode':'unavailable'})
        case = self.run/'cases'/'zeroos-maintenance-test-2222222222222222'
        entry = issuer_entry(case/'package-candidate')
        entry.parent.mkdir(parents=True)
        entry.touch()
        original = production_issuer.InstalledDriver.witness

        def native_case(**options):
            self.assertTrue(options['measure_witness'])
            method = production_issuer.InstalledDriver.witness
            if read_object(self.state)['privateRouteMode']=='observed':
                self.assertIs(method,OWNER_ENTRY['_observed_case_witness'])
                with self.assertRaisesRegex(ValueError,'previously observed private route is unavailable'):
                    method(SimpleNamespace(authority=self.authority))
                return 0
            self.assertIsNot(method,original)
            self.assertEqual(method(SimpleNamespace(authority=self.authority))['trust'],'a'*64)
            return 0

        with patch.dict(sys.modules,{'installer_native_fixture':SimpleNamespace(_native_main=native_case),
                'installer_issuer_fixture':SimpleNamespace()}), \
             patch.object(sys,'executable',str(entry)), \
             patch.dict(self.native,{'issuer_bundle':lambda _:entry.parents[2],
                 'maintenance_custody_test_root':lambda path:path,'owner_qualification_run':lambda root:root}), \
             patch.object(phone_link,'TAILSCALE','/usr/bin/true'), \
             patch.object(phone_link,'_call',return_value=(-5,'')) as probe:
            for flag in production_issuer.NATIVE_FLAGS:
                self.assertEqual(OWNER_ENTRY['main']([flag]),0)
            probe.assert_not_called()
            replace_record(self.state,{'privateRouteMode':'observed'})
            self.assertEqual(OWNER_ENTRY['main']([production_issuer.NATIVE_FLAGS[0]]),0)
        self.assertEqual(probe.call_count,2)
        self.assertIs(production_issuer.InstalledDriver.witness,original)

    def test_exercise_pins_route_mode_and_receipt_before_each_case(self):
        place_record(self.state,{'phase':'signed','releaseID':'offline','nodeSha256':'node-pin'})
        scenarios = []

        def signed_probe(entry, _env, command):
            self.assertEqual(entry,self.entry)
            self.assertEqual(command,b'private-route\n')
            return {'privateRoute':'unavailable'}

        def exercise_case(case, fixture, label):
            self.assertEqual(case,fixture)
            self.assertEqual(read_object(self.state)['privateRouteMode'],'unavailable')
            self.assertEqual(read_object(self.run/'QUALIFICATION-RESULTS.json')['privateRoute'],'NOT RUN')
            scenarios.append(label)

        def reboot_record(_root, state, _env, command):
            self.assertEqual(state['privateRouteMode'],'unavailable')
            self.assertEqual(command,b'record\n')
            return {'key':'recorded','trust':'observed','vpn':'unavailable'}

        with patch.dict(self.driver,{'_local_terminal':lambda:{},'_pinned_entry':lambda *_:self.entry,
                '_signed_command':signed_probe,'_input_release':lambda _:self.run,
                'release_node':lambda *_:self.run/'node','_exec':Mock(),
                '_case_root':lambda _root,_name:self.run,'_case':exercise_case,'_probe':reboot_record}), \
             patch.object(self.driver['native_installation'],'sha',return_value='node-pin'), \
             patch.object(self.driver['runpy'],'run_path',return_value={'_stage':lambda case,*_,**__:case}), \
             patch.dict(sys.modules,{'installer_packaged_test_layout':SimpleNamespace(
                 build_native_template=lambda *_args,**_kwargs:None)}), \
             patch('builtins.input',return_value=''):
            OWNER['exercise'](self.run)
        self.assertEqual(scenarios,['update','rollback','recovery'])
        self.assertEqual(read_object(self.state)['phase'],'reboot-pending')
        self.assertEqual(read_object(self.state)['privateRouteMode'],'unavailable')
        self.assertEqual(read_object(self.run/'QUALIFICATION-RESULTS.json')['privateRoute'],'NOT RUN')

    def test_reboot_report_only_grades_a_real_comparison(self):
        place_record(self.state,{'phase':'reboot-pending','privateRouteMode':'unavailable'})
        out = self.run/'QUALIFICATION-RESULTS.json'
        place_record(out,{'privateRouteAfterReboot':'NOT RUN'})
        for mode, witness, expected in [('unavailable','unavailable','NOT RUN'),('unavailable','same','NOT RUN'),
                ('observed','unavailable','NOT RUN'),('observed','same','PASS'),('observed','changed','FAIL')]:
            with self.subTest(mode=mode,witness=witness), patch.dict(self.driver,{'_local_terminal':lambda:{},
                '_probe':lambda *_:{'key':'same-after-reboot','trust':'same','vpn':witness}}), \
                 patch('builtins.input',return_value=''):
                replace_record(self.state,{'phase':'reboot-pending','privateRouteMode':mode})
                OWNER['after_reboot'](self.run)
                receipt = read_object(out)
                self.assertEqual(receipt['privateRouteAfterReboot'],expected)
                self.assertNotIn('privateRoute',receipt)


class OwnerCleanup(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory(prefix='zeroos-owner-cleanup-fixture-',dir='/private/tmp')
        self.addCleanup(area.cleanup)
        self.base = Path(area.name)
        self.run = self.base/'zeroos-maintenance-test-1111111111111111'
        self.case = self.run/'cases'/'zeroos-maintenance-test-2222222222222222'
        for folder in (self.run,self.case.parent,self.case):
            folder.mkdir(mode=0o700)
        place_record(self.run/scope.OWNER_LAB_MARKER,OWNER['RUN_MARKER'])
        place_record(self.case/OWNER['CASE_MARKER'],{'schema':1,'scenario':'update'})
        self.other = self.base/'outside'
        self.other.mkdir(mode=0o700)
        self.sentinel = self.other/'keep'
        self.sentinel.touch()
        (self.case/'outside-link').symlink_to(self.other,target_is_directory=True)
        self.receipt = self.base/'qualification-results-1111111111111111.json'
        self.globals = OWNER['cleanup'].__globals__
        self.entitled = Mock(return_value={'cleanup':'done'})
        self.pinned_entry = Mock(return_value=Path('/fixture'))
        self.patch_scope = patch.object(scope,'owner_qualification_parent',return_value=self.base)
        self.patch_scope.start()
        self.addCleanup(self.patch_scope.stop)
        self.patch_owner = patch.dict(self.globals,{'_local_terminal':lambda:{},'_boot_stamp':lambda:'a'*64,
                                     '_signed_command':self.entitled,'_pinned_entry':self.pinned_entry})
        self.patch_owner.start()
        self.addCleanup(self.patch_owner.stop)

    def test_prepared_cleanup_keeps_external_target_and_emits_values_free_receipt(self):
        OWNER['cleanup'](self.run)
        self.assertFalse(self.run.exists())
        self.assertTrue(self.sentinel.is_file())
        receipt = read_object(self.receipt)
        self.assertEqual(receipt['cleanup'],'done')
        self.assertEqual(receipt['qualificationKeychainCleanup'],'NOT RUN')
        self.assertEqual(receipt['rollbackBackup69194']['status'],'NOT RUN')
        self.assertIn('Build 69194 can reject',receipt['rollbackBackup69194']['requirement'])
        self.entitled.assert_not_called()

    def test_signed_cleanup_calls_exact_scoped_command_after_stopped_check(self):
        place_record(self.run/'progress.json',{'phase':'exercising'})
        place_record(self.case/'owner-launch-0.json',{'boot':'b'*64,'pid':None})
        OWNER['cleanup'](self.run)
        self.pinned_entry.assert_called_once_with(self.run,{'phase':'exercising'},for_cleanup=True)
        self.entitled.assert_called_once_with(Path('/fixture'),{},b'cleanup\n')
        self.assertFalse(self.run.exists())
        self.assertEqual(read_object(self.receipt)['qualificationKeychainCleanup'],'done')

    def test_pending_k1_result_refuses_generic_and_force_clean(self):
        result = self.run.parent/('k1-results-'+self.run.name+'.json')
        place_record(result, {'schema':2,'run':self.run.name,'cleanup':'pending'})
        previous = result.read_bytes()
        for force in (False, True):
            with self.subTest(force=force):
                with self.assertRaisesRegex(ValueError,'unfinished cleanup'):
                    OWNER['cleanup'](self.run,force=force)
        self.entitled.assert_not_called()
        self.assertTrue(self.run.is_dir())
        self.assertEqual(result.read_bytes(),previous)

    def test_finder_metadata_and_unstarted_markerless_case_do_not_block_cleanup(self):
        (self.case.parent/'.DS_Store').touch()
        orphan = self.case.parent/'zeroos-maintenance-test-3333333333333333'
        orphan.mkdir(mode=0o700)
        (orphan/'.DS_Store').touch()
        with patch.dict(self.globals,{'_prove_case_stopped':Mock(wraps=OWNER['_prove_case_stopped'])}):
            OWNER['cleanup'](self.run)
            self.globals['_prove_case_stopped'].assert_has_calls([call(self.case),call(orphan)],any_order=True)
        self.assertFalse(orphan.exists())
        self.assertTrue(self.sentinel.exists())

    def test_case_with_unproven_artifacts_or_finder_symlink_is_refused(self):
        orphan = self.case.parent/'zeroos-maintenance-test-3333333333333333'
        orphan.mkdir(mode=0o700)
        foreign = orphan/'unclassified'
        foreign.touch()
        for entry in (foreign,orphan/'.DS_Store'):
            with self.subTest(entry=entry.name):
                if entry!=foreign:
                    foreign.unlink()
                    entry.symlink_to(self.sentinel)
                with self.assertRaisesRegex(ValueError,'case scope or marker check'):
                    OWNER['cleanup'](self.run,force=True)
        self.assertTrue(self.run.exists())
        self.assertTrue(self.sentinel.exists())

    def test_nonempty_markerless_case_needs_recorded_stop_proof(self):
        (self.case/OWNER['CASE_MARKER']).unlink()
        launch = self.case/'owner-launch-0.json'
        place_record(launch,{'boot':'a'*64,'pid':None})
        with self.assertRaisesRegex(ValueError,'may still be running'):
            OWNER['cleanup'](self.run)
        self.assertTrue(self.run.exists())
        launch.unlink()
        place_record(launch,{'boot':'b'*64,'pid':None})
        OWNER['cleanup'](self.run)
        self.assertFalse(self.run.exists())
        self.assertTrue(self.sentinel.exists())

    def test_malformed_launch_stamp_never_counts_as_a_prior_boot(self):
        (self.case/OWNER['CASE_MARKER']).unlink()
        place_record(self.case/'owner-launch-0.json',{'boot':None,'pid':None})
        with patch('builtins.input',side_effect=AssertionError('No prompt before stopped proof')):
            with self.assertRaisesRegex(ValueError,'retirement record is invalid'):
                OWNER['cleanup'](self.run,force=True)
        self.assertTrue(self.run.exists())
        self.assertFalse(self.receipt.exists())

    def test_force_requires_stopped_proof_and_consent_and_records_manual_keychain(self):
        place_record(self.run/'progress.json',{'phase':'exercising'})
        launch = self.case/'owner-launch-0.json'
        place_record(launch,{'boot':'a'*64,'pid':None})
        with patch('builtins.input',side_effect=AssertionError('No prompt before stopped proof')):
            with self.assertRaisesRegex(ValueError,'may still be running'):
                OWNER['cleanup'](self.run,force=True)
        launch.unlink()
        with patch('builtins.input',return_value=''):
            with self.assertRaisesRegex(ValueError,'cancelled'):
                OWNER['cleanup'](self.run,force=True)
        self.assertTrue(self.run.exists())
        with patch('builtins.input',return_value='Force clean'):
            OWNER['cleanup'](self.run,force=True)
        self.pinned_entry.assert_not_called()
        self.entitled.assert_not_called()
        self.assertFalse(self.run.exists())
        self.assertTrue(self.sentinel.exists())
        self.assertEqual(read_object(self.receipt)['qualificationKeychainCleanup'],'manual-required')

    def test_pin_failures_name_the_check_without_a_local_path(self):
        state = {'issuer':['1','2'],'profileSHA256':'3','releaseID':'offline-release'}
        pin = Mock(return_value='2')
        profile = Mock()
        runtime = Mock()
        with patch.dict(self.globals,{'verified_issuer':pin,'verify_profiled_issuer':profile,
                                     'issuer_bundle':lambda _: self.run,'verify_portable_runtime':runtime,
                                     '_input_release':lambda _:self.run}):
            for check, operation in (('signature or fingerprint',pin),('provisioning profile',profile),
                                     ('offline runtime',runtime)):
                with self.subTest(check=check):
                    operation.side_effect = FileNotFoundError(str(self.sentinel))
                    with self.assertRaisesRegex(ValueError,check) as caught:
                        OWNER['_pinned_entry'](self.run,state,for_cleanup=True)
                    self.assertNotIn(str(self.sentinel),str(caught.exception))
                    operation.side_effect = None
        self.assertTrue(self.run.exists())

    def test_refuses_pending_spawn_on_same_boot_before_any_deletion(self):
        place_record(self.case/'owner-launch-0.json',{'boot':'a'*64,'pid':None})
        with self.assertRaisesRegex(ValueError,'may still be running'):
            OWNER['cleanup'](self.run)
        self.assertTrue(self.run.is_dir())
        self.assertFalse(self.receipt.exists())
        self.entitled.assert_not_called()

    def test_refuses_foreign_case_or_non_lab_root(self):
        (self.case.parent/'wrong').mkdir()
        with self.assertRaises(ValueError):
            OWNER['cleanup'](self.run)
        with self.assertRaises((OSError,ValueError)):
            OWNER['cleanup'](self.other)
        self.assertTrue(self.sentinel.is_file())
        self.assertFalse(self.receipt.exists())

    def test_retire_waits_for_exit_and_verifies_group_absence(self):
        child = Mock(pid=11226)
        child.poll.return_value = None
        gone = Mock(return_value=True)
        with patch.dict(self.globals,{'group_gone':gone}):
            OWNER['_retire']([child])
        self.assertEqual(child.method_calls,[call.poll(),call.terminate(),
                                             call.wait(timeout=30)])
        gone.assert_called_once_with(11226)


if __name__=='__main__':
    unittest.main()
