"""Pure injected OS-account fixtures; never create an account or touch credentials."""
import pwd
import json, os, tempfile, unittest, socket, io, subprocess, sys
from contextlib import redirect_stderr
from unittest.mock import Mock
from pathlib import Path
from unittest.mock import patch
import qualification as q

class QualificationTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='run65-test-');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve();self.release=self.root/'release';self.release.mkdir()
        self.home=self.root/'home';self.home.mkdir()
        self.account={'uid':os.getuid(),'username':'zeroos-qualification','home':str(self.home)}
        # The excluded account must exist (the guard fails closed without it): any other real account.
        other=next(e.pw_uid for e in sorted(pwd.getpwall(),key=lambda e:e.pw_uid) if e.pw_uid>0 and e.pw_uid!=os.getuid())
        self.policy={'schema':1,'account':'zeroos-qualification','excludedUID':other}
    def enable(self): (self.release/'qualification-build.json').write_text(json.dumps(self.policy))
    def test_default_off(self): self.assertIsNone(q.select(self.release,account=self.account))
    def test_missing_configuration_refuses(self):
        self.enable()
        with self.assertRaises((ValueError,OSError)):q.select(self.release,account=self.account)
    def test_wrong_account_and_home_override_refuse(self):
        self.enable()
        for field,value in [('uid',self.policy['excludedUID']),('username','example'),('home','/Users/example')]:
            a=dict(self.account);a[field]=value
            with self.assertRaises((ValueError,OSError)):q.prepare(self.release,account=a)
        with patch.dict(os.environ,HOME='/private/tmp/fake'):
            with self.assertRaises(ValueError):q.actual_account()
    def test_excluded_account_home_refuses(self):
        # The excluded (Owner) account's home comes from the account database, never a literal path.
        self.assertEqual(q.excluded_home(os.getuid()),pwd.getpwuid(os.getuid()).pw_dir)
        self.assertIsNone(q.excluded_home(2**31-7))
        self.enable()
        with patch.object(q,'excluded_home',return_value=str(self.home)):
            with self.assertRaises(ValueError):q.prepare(self.release,account=self.account)
    def test_excluded_account_missing_or_out_of_range_refuses(self):
        # Fail closed (CR L1): no account entry, or a uid above the 32-bit uid range, refuses.
        self.assertIsNone(q.excluded_home(2**32));self.assertIsNone(q.excluded_home(2**63))
        used={e.pw_uid for e in pwd.getpwall()};missing=next(u for u in range(60000,2**31) if u not in used and u!=os.getuid())
        self.assertIsNone(q.excluded_home(missing))
        for uid in (missing,2**32):
            self.policy['excludedUID']=uid;self.enable()
            with self.assertRaises(ValueError,msg=str(uid)):q.prepare(self.release,account=self.account)
        self.setUp();self.enable()
        with patch.object(q,'excluded_home',return_value=None):
            with self.assertRaises(ValueError):q.prepare(self.release,account=self.account)

    def test_setup_reopen_and_no_reinitialization(self):
        self.enable();root=q.prepare(self.release,account=self.account)
        identity=Path(root)/'identity';identity.mkdir();(identity/'synthetic').write_text('existing')
        q.finish(self.release,account=self.account)
        self.assertEqual(q.select(self.release,account=self.account)['root'],root)
        with self.assertRaises(ValueError):q.prepare(self.release,account=self.account)
        self.assertEqual((identity/'synthetic').read_text(),'existing')
    def test_wrong_root_and_symlinks_refuse(self):
        self.enable();root=q.prepare(self.release,account=self.account);q.finish(self.release,account=self.account)
        config=self.home/'.zeroos/config.json';config.write_text(json.dumps({'dataRoot':'/Users/example/ZeroOS','layoutVersion':1}))
        with self.assertRaises((ValueError,OSError)):q.select(self.release,account=self.account)
        config.unlink();config.symlink_to(self.root/'missing')
        with self.assertRaises((ValueError,OSError)):q.select(self.release,account=self.account)
    def test_owner_policy_and_malformed_marker_refuse(self):
        self.enable();(self.release/'qualification-build.json').write_text('{}')
        with self.assertRaises((ValueError,OSError)):q.select(self.release,account=self.account)
    def test_actual_owner_refuses_without_touching_any_home(self):
        self.enable()
        with self.assertRaises(ValueError):q.select(self.release)
        self.assertEqual(list(self.home.iterdir()),[])
    def test_files_private_at_creation_even_with_permissive_umask(self):
        self.enable();q.prepare(self.release,account=self.account)
        original_dump=json.dump; modes=[]
        def observe(value,handle):
            modes.append(os.fstat(handle.fileno()).st_mode & 0o777)
            return original_dump(value,handle)
        old=os.umask(0)
        try:
            with patch.object(q.json,'dump',side_effect=observe):q.finish(self.release,account=self.account)
        finally:os.umask(old)
        self.assertEqual(modes,[0o600,0o600])
    def test_port_guard_checks_both_families_and_closes_all(self):
        sockets=[]
        def create(family,*args):
            s=Mock();s.family=family;sockets.append(s);return s
        with patch.object(socket,'socket',side_effect=create):q.require_free_ports()
        self.assertEqual([(s.family,s.bind.call_args.args[0]) for s in sockets],
            [(family,(host,port)) for port in (8080,8090,8787) for family,host in
             [(socket.AF_INET,'127.0.0.1'),(socket.AF_INET,'0.0.0.0'),(socket.AF_INET6,'::1'),(socket.AF_INET6,'::')]])
        for s in sockets:
            s.close.assert_called_once();s.listen.assert_not_called();s.connect.assert_not_called()
    def test_ipv6_conflict_refuses_and_closes_without_connect_or_signal(self):
        sockets=[]
        def create(family,*args):
            s=Mock();sockets.append(s)
            if family==socket.AF_INET6:s.bind.side_effect=OSError('occupied')
            return s
        with patch.object(socket,'socket',side_effect=create):
            with self.assertRaisesRegex(ValueError,'port'):q.require_free_ports()
        for s in sockets:s.close.assert_called_once();s.connect.assert_not_called()
    def test_reuse_option_failure_refuses_and_closes_without_probe(self):
        sock=Mock();sock.setsockopt.side_effect=OSError('option unavailable')
        with patch.object(socket,'socket',return_value=sock):
            with self.assertRaisesRegex(ValueError,'port'):q.require_free_ports()
        sock.close.assert_called_once();sock.bind.assert_not_called();sock.connect.assert_not_called()
    def test_launcher_checks_ports_only_when_qualification_selected_before_children(self):
        import launcher
        with patch.object(q,'select',return_value={'root':'synthetic'}),patch.object(q,'require_free_ports',side_effect=ValueError('occupied')),patch.object(launcher,'launch_profile') as profile:
            with self.assertRaisesRegex(ValueError,'occupied'):launcher.main()
            profile.assert_not_called()
    def test_default_off_launcher_does_not_check_qualification_ports(self):
        import launcher
        with patch.object(q,'select',return_value=None),patch.object(q,'require_free_ports') as ports,patch.object(launcher,'launch_profile',side_effect=RuntimeError('stop before normal startup')):
            with self.assertRaisesRegex(RuntimeError,'stop before normal startup'):launcher.main()
            ports.assert_not_called()
    def test_installer_translates_account_refusal(self):
        import native_installation as ni
        with patch.object(q,'context',side_effect=ValueError('wrong account')):
            with self.assertRaises(ni.InstallationError):ni.qualification_destination({'releaseProfile':{'schema':2},'releaseID':'fixture'},self.release,self.home/'Applications',self.home,os.getuid())
    def test_installer_runs_real_destination_gate_and_port_guard(self):
        import native_installation as ni
        with patch.object(q,'context',return_value=(self.account,self.home,self.home/'zeroos-qualification')),patch.object(q,'require_free_ports',side_effect=ValueError('occupied')) as ports:
            with self.assertRaisesRegex(ni.InstallationError,'occupied'):ni.qualification_destination({'releaseProfile':{'schema':2},'releaseID':'fixture'},self.release,self.home/'Applications',self.home,os.getuid())
            ports.assert_called_once()
    def deployment(self):
        return {'schema':2,'layout':'application-support','baseCommit':'a'*40,'baseTree':'b'*40,
                'frontendDigest':'c'*64,'controllerReleaseSourceSha256':'d'*64,'installationToolSha256':'e'*64,
                'deployment':{'kind':'current-account-retained','applications':'/Applications'}}
    def deployment_package(self):
        return {'releaseProfile':{'schema':2,'qualification':{'schema':2}},'releaseID':'fixture',
                'installationProfile':self.deployment(),'localSigning':{'fixture':True}}
    def test_explicit_deployment_preserves_account_and_only_declared_destination(self):
        import native_installation as ni
        value=self.deployment_package()
        with patch.object(q,'context',return_value=(self.account,self.home,self.home/'zeroos-qualification')),patch.object(q,'require_free_ports') as ports:
            ni.qualification_destination(value,self.release,Path('/Applications'),self.home,os.getuid())
            ports.assert_called_once()
            for apps,home,uid in [(self.home/'Applications',self.home,os.getuid()),(Path('/tmp/Applications'),self.home,os.getuid()),(Path('/Applications'),self.root,os.getuid()),(Path('/Applications'),self.home,os.getuid()+1)]:
                with self.assertRaises(ni.InstallationError):ni.qualification_destination(value,self.release,apps,home,uid)
            self.assertEqual(ports.call_count,1)
        self.assertEqual(list(self.home.iterdir()),[])
    def test_deployment_rejects_malformed_unbound_or_unsigned_profiles(self):
        import copy,native_installation as ni
        valid=self.deployment_package()
        variants=[]
        for path,value in [(('installationProfile','schema'),1),(('installationProfile','deployment','applications'),'/tmp'),(('installationProfile','deployment','kind'),'ordinary'),(('releaseProfile','schema'),1),(('releaseProfile','qualification','schema'),1),(('localSigning',),None)]:
            invalid=copy.deepcopy(valid);cursor=invalid
            for key in path[:-1]:cursor=cursor[key]
            cursor[path[-1]]=value;variants.append(invalid)
        invalid=copy.deepcopy(valid);del invalid['installationProfile']['deployment'];variants.append(invalid)
        invalid=copy.deepcopy(valid);invalid['installationProfile']['deployment']['home']='/other';variants.append(invalid)
        with patch.object(q,'context') as context,patch.object(q,'require_free_ports') as ports:
            for invalid in variants:
                with self.subTest(invalid=invalid),self.assertRaises(ni.InstallationError):
                    ni.qualification_destination(invalid,self.release,Path('/Applications'),self.home,os.getuid())
            context.assert_not_called();ports.assert_not_called()
    def test_explicit_deployment_still_checks_actual_account_and_occupied_ports(self):
        import native_installation as ni
        with patch.object(q,'context',side_effect=ValueError('wrong account')),patch.object(q,'require_free_ports') as ports:
            with self.assertRaisesRegex(ni.InstallationError,'wrong account'):ni.qualification_destination(self.deployment_package(),self.release,Path('/Applications'),self.home,os.getuid())
            ports.assert_not_called()
        with patch.object(q,'context',return_value=(self.account,self.home,self.home/'zeroos-qualification')),patch.object(q,'require_free_ports',side_effect=ValueError('occupied')):
            with self.assertRaisesRegex(ni.InstallationError,'occupied'):ni.qualification_destination(self.deployment_package(),self.release,Path('/Applications'),self.home,os.getuid())
    def test_worker_sends_account_refusal_on_validated_pipe_without_running(self):
        import offline_recovery as worker
        channel=Mock()
        with patch.object(worker.sys,'argv',['offline_recovery.py']),patch.object(worker,'Channel',return_value=channel),patch.object(q,'select',side_effect=ValueError('wrong account')),patch.object(worker,'run') as run:
            self.assertEqual(worker.main(),1)
            channel.send.assert_called_once_with({'kind':'refused','message':'wrong account'})
            run.assert_not_called()
    def test_worker_invalid_pipe_has_stderr_reason_and_no_operation(self):
        import offline_recovery as worker
        output=io.StringIO()
        with patch.object(worker.sys,'argv',['offline_recovery.py']),patch.object(worker,'Channel',side_effect=ValueError('invalid pipe')),patch.object(worker,'run') as run,redirect_stderr(output):
            self.assertEqual(worker.main(),1)
            self.assertIn('invalid pipe',output.getvalue());run.assert_not_called()
    def test_worker_actual_pipe_receives_early_refusal(self):
        import offline_recovery as worker
        incoming,writer=os.pipe();reader,outgoing=os.pipe()
        try:
            ins=os.fdopen(os.dup(incoming),'rb');outs=os.fdopen(os.dup(outgoing),'wb')
            with ins,outs,patch.object(worker.sys,'argv',['worker']),patch.object(worker.sys,'stdin',ins),patch.object(worker.sys,'stdout',outs),patch.object(q,'select',side_effect=ValueError('qualification refused')),patch.object(worker,'run') as run:
                self.assertEqual(worker.main(),1);run.assert_not_called()
                self.assertEqual(json.loads(os.read(reader,4096)),{'kind':'refused','message':'qualification refused'})
        finally:
            for fd in (incoming,writer,reader,outgoing):os.close(fd)
    def test_installer_cli_refusal_is_concise(self):
        result=subprocess.run([sys.executable,'-B',str(Path(__file__).with_name('native_installation.py')),'--package',str(self.root/'absent'),'--package-sha','0'*64],capture_output=True,text=True)
        self.assertEqual(result.returncode,1)
        self.assertIn('Installation refused:',result.stderr)
        self.assertNotIn('Traceback',result.stderr)
    def test_current_account_policy_isolates_configuration_without_reset(self):
        self.policy={'schema':2,'account':self.account['username'],'uid':self.account['uid'],'home':str(self.home)};self.enable()
        ordinary=self.home/'.zeroos';ordinary.mkdir();(ordinary/'config.json').write_text('ordinary untouched')
        root=q.prepare(self.release,account=self.account);record=q.finish(self.release,account=self.account)
        self.assertEqual(q.select(self.release,account=self.account),record)
        self.assertEqual(record['configurationDirectory'],str(self.home/'zeroos-qualification/.zeroos'))
        self.assertEqual((ordinary/'config.json').read_text(),'ordinary untouched')
        self.assertEqual(root,str(self.home/'zeroos-qualification/data'))
        with self.assertRaises(ValueError):q.prepare(self.release,account=self.account)
        for field,value in [('uid',self.account['uid']+1),('username','other'),('home',str(self.root))]:
            account=dict(self.account);account[field]=value
            with self.assertRaises(ValueError):q.select(self.release,account=account)
    def test_recovery_reads_selected_config_and_clean_marker_only(self):
        import restore_promotion as rp
        self.policy={'schema':2,'account':self.account['username'],'uid':self.account['uid'],'home':str(self.home)};self.enable()
        q.prepare(self.release,account=self.account);record=q.finish(self.release,account=self.account)
        config=Path(record['configurationDirectory'])
        (config/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean'}))
        with patch.object(q,'actual_account',return_value=self.account):q.select(self.release)
        try:
            self.assertEqual(rp.read_config(self.home)['path'],record['root'])
            rp.require_clean_off(self.home)
            with self.assertRaises(ValueError):q.configuration_directory(self.root)
        finally:q._selected=None
    def test_backup_runtime_uses_selected_config_not_ordinary_config(self):
        import importlib.util,shutil
        source=Path(__file__).resolve().parent
        spec=importlib.util.spec_from_file_location('backup_fixture',source/'restore-promotion.test.py')
        fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
        live=self.root/'live';fixture.checkpoint_root(live)
        stage=self.root/'stage';stage.mkdir();shutil.copytree(live,stage/'ZeroOS');(stage/'ZeroOS/runtime').mkdir()
        normal=self.home/'.zeroos';normal.mkdir();(normal/'ordinary.txt').write_text('must not be copied')
        selected=self.root/'selected-config';selected.mkdir();(selected/'selected.txt').write_text('qualification only')
        (selected/'last-session.json').write_text('{}')
        (selected/'models').mkdir();(selected/'models'/'owner.bin').write_bytes(b'local configuration payload')
        result=subprocess.run(['/bin/bash',str(source/'backup-zeroos-data.sh'),'--include-runtime','--output',str(self.root/'backup')],env=dict(os.environ,HOME=str(self.home),ZEROOS_DATA_ROOT=str(stage/'ZeroOS'),ZEROOS_BACKUP_CONFIG_DIR=str(selected),ZEROOS_BACKUP_ORIGINAL_ROOT=str(live),ZEROOS_BACKUP_STAGING_ROOT=str(stage),ZEROOS_BACKUP_CAPTURED_AT='2026-10-21T12:00:00.000Z'),capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        self.assertEqual((self.root/'backup/.zeroos/selected.txt').read_text(),'qualification only')
        self.assertFalse((self.root/'backup/.zeroos/ordinary.txt').exists())
        self.assertEqual((self.root/'backup/.zeroos/models/owner.bin').read_bytes(),b'local configuration payload')
        self.assertFalse((self.root/'backup/.zeroos/last-session.json').exists())
        self.assertIn('excludedPaths=capture-counts-unavailable;lifecycle-marker:1\n',(self.root/'backup/BACKUP-INFO.txt').read_text())
    def test_current_policy_exact_fields_and_profile_validation(self):
        import desktop_release as d
        base=json.loads((Path(__file__).resolve().parent/'release-profiles/zeroos-run52-20261010.json').read_text())
        self.policy={'schema':2,'account':self.account['username'],'uid':self.account['uid'],'home':str(self.home)};self.enable()
        self.assertEqual(q.policy(self.release),self.policy)
        current=dict(base,schema=2,qualifiedInventorySha256='a'*64,frontendHelperSha256='b'*64,qualification=self.policy)
        self.assertEqual(d.validate_profile(current),current)
        for key,value in [('uid',0),('home','relative'),('account',''),('schema',True)]:
            invalid=dict(self.policy);invalid[key]=value
            (self.release/'qualification-build.json').write_text(json.dumps(invalid))
            with self.assertRaises(ValueError):q.policy(self.release)
    def test_profile_preserves_legacy_and_requires_exact_qualification_pins(self):
        import desktop_release as d
        base=json.loads((Path(__file__).resolve().parent/'release-profiles/zeroos-run52-20261010.json').read_text())
        self.assertEqual(d.validate_profile(base),base)
        current=dict(base,schema=2,qualifiedInventorySha256='a'*64,frontendHelperSha256='b'*64,qualification=self.policy)
        self.assertEqual(d.validate_profile(current),current)
        for key in ['qualifiedInventorySha256','frontendHelperSha256','qualification']:
            invalid=dict(current);invalid.pop(key)
            with self.assertRaises(ValueError):d.validate_profile(invalid)
if __name__=='__main__':unittest.main()
