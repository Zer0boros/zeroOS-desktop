import json
import os
from pathlib import Path
import pty
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import installer_maintenance_engine as engine
import installer_maintenance_fixture_cli as fixture
from installer_checkpoint_set import CheckpointSet
from installer_maintenance_engine import (
    CutoverRefusal, MARKER, Plan, canonical, digest, place_record, read_object, replace_record,
)
from installer_maintenance_fixture_cli import FixtureDriver, operate_fixture


@unittest.skipUnless(sys.platform=='darwin','The native maintenance fixture requires macOS')
class FixtureTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(dir='/private/tmp',prefix='zeroos-maintenance-test-local-')
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name)
        for component in ('data','config','releases'):
            (self.root/component).mkdir(mode=0o700)
        records={'identity':{'fixture':'service identity'},'pairings':{'fixture':['client-one','client-two']}}
        self.facts={name:digest(canonical(row)) for name,row in records.items()}
        for name,row in records.items():
            place_record(self.root/'data'/(name+'.json'),row)
        self.receipt_key=b'r'*32
        (self.root/'receipt.key').write_bytes(self.receipt_key)
        (self.root/'receipt.key').chmod(0o600)
        self.witness={'trust':'3'*64,'vpn':'4'*64}
        place_record(self.root/'witness.json',self.witness)
        self.old=self.make_release('1'*64,'a'*64)
        place_record(self.root/'current.json',{'release':self.old})
        place_record(self.root/'data/schema.json',{'digest':'1'*64})
        place_record(self.root/'config/config.json',{'fixture': 'old config'})
        os.symlink('pairings.json',self.root/'data'/'portable-link')

    def make_release(self,schema,routes,fault='none'):
        value={'schema':schema,'routes':routes,'fault':fault}
        sha=digest(canonical(value))
        slot=self.root/'releases'/sha
        slot.mkdir(mode=0o700)
        place_record(slot/'release.json',value)
        return sha

    def plan(self,fault='none',action='update'):
        target=self.make_release('2'*64,'b'*64,fault)
        approval='e'*64 if action!='update' else None
        plan=Plan('d'*32,self.old,target,**self.facts,schema='2'*64,
                  routes='b'*64,**self.witness,migration_bytes=100,action=action,evidence=approval)
        value={'schema':1,'scope':'disposable-maintenance-v1','operations':{action:plan.__dict__},
               'receiptKeySha256':digest(self.receipt_key)}
        place_record(self.root/'fixture.json',value)
        return plan,digest(canonical(value))

    def test_real_socket_plus_checkpoint_publish_only_after_stamp(self):
        plan,sha=self.plan()
        result=operate_fixture(self.root,sha,'update',None,lambda *_:True)
        self.assertEqual(result['state'],'committed')
        self.assertTrue(result['stamped'])
        self.assertEqual(read_object(self.root/'current.json'),{'release':plan.target})
        self.assertFalse((self.root/'pending.json').exists())
        self.assertTrue((self.root/'data'/('.zeroos-maintenance-door-'+plan.transaction)).is_file())

    def test_wrong_live_health_restores_selected_previous_file_tree(self):
        plan,sha=self.plan('bad-health')
        previous=(self.root/'data/schema.json').read_bytes()
        result=operate_fixture(self.root,sha,'update',None,lambda *_:True)
        self.assertEqual((result['state'],result['reason'],result['stamped']),('rolled-back','attestation',False))
        self.assertEqual(read_object(self.root/'current.json'),{'release':plan.previous})
        self.assertEqual((self.root/'data/schema.json').read_bytes(),previous)
        self.assertEqual(os.readlink(self.root/'data/portable-link'),'pairings.json')

    def test_real_closed_gate_with_vpn_change_rolls_back_data_settings_and_apps(self):
        plan,sha=self.plan()
        old_data={name:(self.root/'data'/name).read_bytes()
                  for name in ('identity.json','pairings.json','schema.json')}
        old_config=(self.root/'config/config.json').read_bytes()
        changed={**self.witness,'vpn':'5'*64}
        start=FixtureDriver.start_closed

        def change_after_start(driver,plan,stamp):
            session=start(driver,plan,stamp)
            replace_record(driver.root/'witness.json',changed)
            return session

        with patch.object(FixtureDriver,'start_closed',change_after_start):
            result=operate_fixture(self.root,sha,'update',None,lambda *_:True)
        self.assertEqual((result['state'],result['stamped']),('rolled-back',False))
        self.assertEqual(result['warnings'],['vpn-changed'])
        self.assertEqual(result['events'][-4:],['data-restored','apps-restored','old-verified','rolled-back'])
        self.assertEqual(read_object(self.root/'current.json'),{'release':plan.previous})
        for name,contents in old_data.items():
            self.assertEqual((self.root/'data'/name).read_bytes(),contents)
        self.assertEqual((self.root/'config/config.json').read_bytes(),old_config)
        self.assertEqual(read_object(self.root/'witness.json'),changed)
        self.assertFalse((self.root/'pending.json').exists())
        self.assertFalse((self.root/'data'/MARKER).exists())

    def test_unavailable_open_never_publishes_stamp(self):
        plan,sha=self.plan('bad-open')
        result=operate_fixture(self.root,sha,'update',None,lambda *_:True)
        self.assertEqual((result['state'],result['reason'],result['stamped']),('rolled-back','doors',False))
        self.assertEqual(read_object(self.root/'current.json'),{'release':plan.previous})

    def test_failing_start_restores_before_checking_old_release(self):
        plan,sha=self.plan('startup')
        result=operate_fixture(self.root,sha,'update',None,lambda *_:True)
        self.assertEqual((result['state'],result['reason'],result['stamped']),('rolled-back','start',False))
        self.assertEqual(result['events'][-4:],['data-restored','apps-restored','old-verified','rolled-back'])
        self.assertEqual(read_object(self.root/'current.json'),{'release':plan.previous})

    def test_apply_then_code_only_rollback_preserves_later_owner_data(self):
        other=self.make_release('1'*64,'b'*64)
        plan=Plan('d'*32,self.old,other,**self.facts,schema='1'*64,routes='b'*64,**self.witness,
                  migration_bytes=100,action='apply',evidence='1'*64)
        reverse=Plan('e'*32,other,self.old,**self.facts,schema='1'*64,routes='a'*64,**self.witness,
                     migration_bytes=100,action='rollback',evidence='2'*64)
        value={'schema':1,'scope':'disposable-maintenance-v1','operations':{'apply':plan.__dict__,'rollback':reverse.__dict__},
               'receiptKeySha256':digest(self.receipt_key)}
        place_record(self.root/'fixture.json',value)
        proof=digest(canonical(value))
        self.assertEqual(operate_fixture(self.root,proof,'apply',plan.evidence,lambda *_:True)['state'],'committed')
        place_record(self.root/'data/newer.json',{'fixture':'saved after apply'})
        self.assertEqual(operate_fixture(self.root,proof,'rollback',reverse.evidence,lambda *_:True)['state'],'committed')
        self.assertEqual(read_object(self.root/'data/newer.json'),{'fixture':'saved after apply'})
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.old})
        for transaction in (plan.transaction,reverse.transaction):
            self.assertTrue((self.root/'data'/('.zeroos-maintenance-door-'+transaction)).is_file())

    def test_a_real_same_user_open_file_blocks_the_quiet_check(self):
        filename=self.root/'config/config.json'
        code='import sys; f=open(sys.argv[1]); print("ready",flush=True); sys.stdin.read()'
        with subprocess.Popen(['/usr/bin/python3','-I','-B','-c',code,str(filename)],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE) as holder:
            self.assertEqual(holder.stdout.readline(),b'ready\n')
            driver=FixtureDriver(self.root)
            driver.stop()
            try:
                with self.assertRaisesRegex(CutoverRefusal,'store open'):
                    driver.assert_quiet()
            finally:
                holder.communicate(timeout=4)
            driver.assert_quiet()

    def test_detached_configuration_writer_prevents_checkpoint_until_retired(self):
        plan,sha=self.plan()
        filename=self.root/'config/config.json'
        previous=filename.read_bytes()
        code='import os,sys; f=open(sys.argv[1],"r+b"); print(os.getpgrp(),flush=True); sys.stdin.read()'
        with subprocess.Popen(['/usr/bin/python3','-I','-B','-c',code,str(filename)], start_new_session=True,
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE) as writer:
            self.assertEqual(int(writer.stdout.readline()),writer.pid)
            try:
                with self.assertRaisesRegex(CutoverRefusal,'store open'):
                    operate_fixture(self.root,sha,'update',None,lambda *_:True)
                self.assertEqual(read_object(self.root/'current.json'),{'release':self.old})
                self.assertEqual(filename.read_bytes(),previous)
                self.assertFalse((self.root/'data'/MARKER).exists())
            finally:
                writer.communicate(timeout=4)
        driver=FixtureDriver(self.root)
        try:
            state=engine.DisposableCutover(self.root,driver,CheckpointSet,receipt_key=self.receipt_key)
            result=state.recover(plan.transaction)
            self.assertEqual((result['state'],result['stamped']),('aborted',False))
            self.assertFalse((self.root/'pending.json').exists())
            self.assertEqual(filename.read_bytes(),previous)
        finally:
            driver.retire()

    def test_process_kill_at_each_durable_cutover_boundary(self):
        good,good_sha=self.plan()
        original=(self.root/'data/schema.json').read_bytes()
        configuration=(self.root/'config/config.json').read_bytes()
        stages=(*engine.FORWARD,'stamp-before-ack',*engine.REVERSE)
        for stage in stages:
            with self.subTest(stage=stage), tempfile.TemporaryDirectory(
                    dir='/private/tmp',prefix='zeroos-maintenance-test-crash-') as folder:
                root=Path(folder)
                shutil.copytree(self.root,root,dirs_exist_ok=True,symlinks=True)
                if stage in engine.REVERSE:
                    value={'schema':'2'*64,'routes':'b'*64,'fault':'bad-health'}
                    target=digest(canonical(value))
                    slot=root/'releases'/target
                    slot.mkdir(mode=0o700)
                    place_record(slot/'release.json',value)
                    plan=Plan(**{**good.__dict__,'target':target})
                    document=read_object(root/'fixture.json')
                    document['operations']['update']=plan.__dict__
                    replace_record(root/'fixture.json',document)
                    plan_sha=digest(canonical(document))
                else:
                    plan,plan_sha=good,good_sha
                result=subprocess.run(['/usr/bin/python3','-B',str(Path(__file__).resolve()),
                                       '--kill-at',str(root),plan_sha,stage],cwd=root,check=False,
                                      env={'HOME':str(root),'PATH':'/usr/bin:/bin'},capture_output=True,timeout=30)
                self.assertEqual(result.returncode,-signal.SIGKILL,result.stderr.decode())
                driver=FixtureDriver(root)
                # Both simulated service owners lived in the killed process.
                # The fresh observer still has to prove file-descriptor silence.
                driver.stop()
                try:
                    state=engine.DisposableCutover(root,driver,CheckpointSet,receipt_key=self.receipt_key)
                    prior=state.report(plan.transaction)
                    self.assertEqual(prior['state'],'doors-opening' if stage=='stamp-before-ack' else stage)
                    retained=stage in ('stamp-before-ack','doors-open','committed')
                    self.assertEqual(prior['stamped'],retained)
                    if retained:
                        place_record(root/'data/post-stamp.json',{'test':'preserve'})
                    recovered=state.recover(plan.transaction)
                    self.assertEqual(read_object(root/'current.json'),{'release':plan.target if retained else plan.previous})
                    self.assertEqual((root/'config/config.json').read_bytes(),configuration)
                    self.assertFalse((root/'pending.json').exists())
                    self.assertFalse((root/'data'/MARKER).exists())
                    if retained:
                        self.assertEqual(recovered['state'],'committed')
                        self.assertEqual(read_object(root/'data/post-stamp.json'),{'test':'preserve'})
                    else:
                        self.assertIn(recovered['state'],('aborted','rolled-back'))
                        self.assertEqual((root/'data/schema.json').read_bytes(),original)
                    self.assertEqual(state.recover(plan.transaction),recovered)
                finally:
                    driver.retire()

    def test_cli_accepts_exact_apply_command_and_disposable_prompt(self):
        plan,sha=self.plan(action='apply')
        interpreter='/usr/bin/python3'
        script=Path(__file__).resolve().with_name('installer_maintenance_fixture_cli.py')
        args=[interpreter,'-I','-B',str(script),'run',str(self.root),'apply',sha,plan.evidence]
        control,terminal=pty.openpty()
        try:
            with subprocess.Popen(args,stdin=terminal,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                                  cwd=self.root,env={'HOME':str(self.root),'PATH':'/usr/bin:/bin'}) as command:
                os.close(terminal)
                terminal=None
                os.write(control,(digest(canonical(plan.__dict__))[:12]+'\n').encode())
                output,errors=command.communicate(timeout=12)
                self.assertEqual(command.returncode,0,errors.decode())
                self.assertIn(b'Disposable apply',errors)
                self.assertEqual(json.loads(output)['state'],'committed')
        finally:
            os.close(control)
            if terminal is not None:
                os.close(terminal)

    def test_changes_to_private_receipt_key_refuse_before_approval(self):
        plan,sha=self.plan()
        (self.root/'receipt.key').write_bytes(b'w'*32)
        with self.assertRaisesRegex(CutoverRefusal,'receipt key changed'):
            operate_fixture(self.root,sha,'update',plan.evidence,lambda *_:self.fail('approval solicited'))

    def test_no_approval_or_wrong_self_fix_evidence_cannot_create_transaction(self):
        plan,sha=self.plan(action='apply')
        with self.assertRaises(CutoverRefusal):
            operate_fixture(self.root,sha,'apply','f'*64,lambda *_:True)
        with self.assertRaises(CutoverRefusal):
            operate_fixture(self.root,sha,'apply',plan.evidence,lambda *_:False)
        self.assertFalse((self.root/'pending.json').exists())
        self.assertFalse((self.root/'maintenance-history').exists())
        self.assertEqual(read_object(self.root/'current.json'),{'release':plan.previous})


def household_state(path):
    """Kind, bytes digest, inode and modification time of every entry, directories included."""
    state={}
    for folder,directories,files in os.walk(path):
        for name in ['.',*directories,*files]:
            entry=Path(folder) if name=='.' else Path(folder)/name
            info=entry.lstat()
            content=(os.readlink(entry) if os.path.islink(entry) else
                     digest(entry.read_bytes()) if entry.is_file() else None)
            state[str(entry.relative_to(path))]=(info.st_mode,info.st_ino,info.st_mtime_ns,content)
    return state


@unittest.skipUnless(sys.platform=='darwin','The native maintenance fixture requires macOS')
class AppsOnlyFixtureTests(unittest.TestCase):
    """B2: a real disposable tree keeps every data and config entry through commit, rollback and Cancel."""

    make_release = FixtureTests.make_release

    def setUp(self):
        FixtureTests.setUp(self)
        previous_start=patch.object(engine.Cutover,'_check_previous_start',
                                    side_effect=AssertionError('the old API must not start'))
        self.previous_start=previous_start.start()
        self.addCleanup(previous_start.stop)

    def apps_plan(self,root=None,fault='none'):
        root=root or self.root
        value={'schema':'1'*64,'routes':'b'*64,'fault':fault}
        target=digest(canonical(value))
        slot=root/'releases'/target
        if not slot.exists():
            slot.mkdir(mode=0o700)
            place_record(slot/'release.json',value)
        plan=Plan('d'*32,self.old,target,**self.facts,schema='1'*64,routes='b'*64,**self.witness,
                  migration_bytes=0,action='update-apps')
        document={'schema':1,'scope':'disposable-maintenance-v1','operations':{'update-apps':plan.__dict__},
                  'receiptKeySha256':digest(self.receipt_key)}
        if (root/'fixture.json').exists():
            (root/'fixture.json').unlink()
        place_record(root/'fixture.json',document)
        return plan,digest(canonical(document))

    def copy(self):
        folder=tempfile.TemporaryDirectory(dir='/private/tmp',prefix='zeroos-maintenance-test-apps-')
        self.addCleanup(folder.cleanup)
        root=Path(folder.name)
        shutil.copytree(self.root,root,dirs_exist_ok=True,symlinks=True)
        return root

    def assert_untouched(self,root,data,config,transaction):
        self.assertEqual(household_state(root/'data'),data)
        self.assertEqual(household_state(root/'config'),config)
        self.assertFalse((root/'pending.json').exists())
        self.assertFalse((root/'checkpoints').exists())
        self.assertEqual([path.name for path in root.iterdir() if path.name.startswith('.zeroos-maintenance-')],[])
        self.assertFalse((root/'data'/('.zeroos-maintenance-door-'+transaction)).exists())
        self.previous_start.assert_not_called()

    def test_apps_only_commit_rollback_and_cancel_keep_every_household_entry(self):
        from installer_update_progress import UpdateProgress, decode_progress
        for case in ('commit','rollback','cancel','late-cancel'):
            with self.subTest(case=case):
                root=self.copy()
                plan,sha=self.apps_plan(root,'bad-health' if case=='rollback' else 'none')
                data,config=household_state(root/'data'),household_state(root/'config')
                if case in ('cancel','late-cancel'):
                    # 205 S3 B4a: Cancel is honoured only before the first app move; later it finishes safely.
                    moment='quiet-verified' if case=='cancel' else 'maintenance-entered'
                    driver=FixtureDriver(root)
                    cutover=engine.DisposableAppsOnlyCutover(root,driver,CheckpointSet,receipt_key=self.receipt_key)
                    read_end,write_end=os.pipe()
                    self.addCleanup(os.close,read_end)
                    self.addCleanup(os.close,write_end)

                    def send(raw):
                        if decode_progress(raw)==('stage',moment):
                            os.write(write_end,b'\x01')

                    cutover.update_progress=UpdateProgress(read_end,send)
                    key=os.urandom(32)
                    try:
                        result=cutover.run(plan,engine.grant_for_fixture(root,plan,key),key)
                    finally:
                        driver.retire()
                else:
                    result=operate_fixture(root,sha,'update-apps',None,lambda *_:True)
                expected={'commit':('committed',None,True),'rollback':('rolled-back','attestation',False),
                          'cancel':('aborted','interrupted',False),'late-cancel':('committed',None,True)}[case]
                self.assertEqual((result['state'],result['reason'],result['stamped']),expected)
                self.assertNotIn('data-restored',result['events'])
                self.assertEqual(read_object(root/'current.json'),
                                 {'release':plan.target if case in ('commit','late-cancel') else plan.previous})
                self.assertEqual((root/'doors'/('.zeroos-maintenance-door-'+plan.transaction)).is_file(),
                                 case in ('commit','late-cancel'))
                self.assert_untouched(root,data,config,plan.transaction)

    def chained_plan(self,root,previous,routes,transaction,fault='none'):
        value={'schema':'1'*64,'routes':routes,'fault':fault}
        target=digest(canonical(value))
        slot=root/'releases'/target
        if not slot.exists():
            slot.mkdir(mode=0o700)
            place_record(slot/'release.json',value)
        plan=Plan(transaction,previous,target,**self.facts,schema='1'*64,routes=routes,**self.witness,
                  migration_bytes=0,action='update-apps')
        document={'schema':1,'scope':'disposable-maintenance-v1','operations':{'update-apps':plan.__dict__},
                  'receiptKeySha256':digest(self.receipt_key)}
        if (root/'fixture.json').exists():
            (root/'fixture.json').unlink()
        place_record(root/'fixture.json',document)
        return plan,digest(canonical(document))

    def test_two_successive_apps_only_updates_a_to_b_to_c_keep_the_household(self):
        """B3 acceptance on the real disposable tree: A->B commits, B->C rolls back, B->C commits."""
        root=self.copy()
        data,config=household_state(root/'data'),household_state(root/'config')
        a_b,sha=self.chained_plan(root,self.old,'b'*64,'1'*32)
        self.assertEqual(operate_fixture(root,sha,'update-apps',None,lambda *_:True)['state'],'committed')
        failed,sha=self.chained_plan(root,a_b.target,'c'*64,'2'*32,'bad-health')
        self.assertEqual(operate_fixture(root,sha,'update-apps',None,lambda *_:True)['state'],'rolled-back')
        self.assertEqual(read_object(root/'current.json'),{'release':a_b.target})
        b_c,sha=self.chained_plan(root,a_b.target,'c'*64,'3'*32)
        result=operate_fixture(root,sha,'update-apps',None,lambda *_:True)
        self.assertEqual((result['state'],result['stamped']),('committed',True))
        self.assertEqual(read_object(root/'current.json'),{'release':b_c.target})
        for plan in (a_b,failed,b_c):
            self.assert_untouched(root,data,config,plan.transaction)
        self.assertEqual(sorted(path.name for path in (root/'doors').iterdir()),
                         ['.zeroos-maintenance-door-'+'1'*32,'.zeroos-maintenance-door-'+'3'*32])
        # Every engine's census accepts the settled history, and a legacy engine still never adopts it.
        engine.DisposableCutover(root,FixtureDriver(root),CheckpointSet,receipt_key=self.receipt_key).assert_normal_start_allowed()
        engine.DisposableAppsOnlyCutover(root,FixtureDriver(root),CheckpointSet,receipt_key=self.receipt_key).assert_normal_start_allowed()
        with self.assertRaises(CutoverRefusal):
            engine.DisposableCutover(root,FixtureDriver(root),CheckpointSet,receipt_key=self.receipt_key).recover(a_b.transaction)

    def test_apps_only_process_kill_at_each_durable_boundary(self):
        stages=(*engine.APPS_ONLY_FORWARD,'stamp-before-ack',*engine.APPS_ONLY_REVERSE)
        for stage in stages:
            with self.subTest(stage=stage):
                root=self.copy()
                plan,plan_sha=self.apps_plan(root,'bad-health' if stage in engine.APPS_ONLY_REVERSE else 'none')
                data,config=household_state(root/'data'),household_state(root/'config')
                result=subprocess.run(['/usr/bin/python3','-B',str(Path(__file__).resolve()),
                                       '--kill-at',str(root),plan_sha,stage,'update-apps'],cwd=root,check=False,
                                      env={'HOME':str(root),'PATH':'/usr/bin:/bin'},capture_output=True,timeout=30)
                self.assertEqual(result.returncode,-signal.SIGKILL,result.stderr.decode())
                driver=FixtureDriver(root)
                driver.stop()
                try:
                    state=engine.DisposableAppsOnlyCutover(root,driver,CheckpointSet,receipt_key=self.receipt_key)
                    prior=state.report(plan.transaction)
                    self.assertEqual(prior['state'],'doors-opening' if stage=='stamp-before-ack' else stage)
                    retained=stage in ('stamp-before-ack','doors-open','committed')
                    self.assertEqual(prior['stamped'],retained)
                    recovered=state.recover(plan.transaction)
                    self.assertEqual(read_object(root/'current.json'),{'release':plan.target if retained else plan.previous})
                    early=stage in engine.APPS_ONLY_FORWARD[:engine.APPS_ONLY_FORWARD.index('apps-swapping')]
                    self.assertEqual(recovered['state'],'committed' if retained else 'aborted' if early else 'rolled-back')
                    self.assertNotIn('data-restored',recovered['events'])
                    self.assert_untouched(root,data,config,plan.transaction)
                    self.assertEqual(state.recover(plan.transaction),recovered)
                finally:
                    driver.retire()


def _kill_installer_at(root, plan_sha, frontier, action='update'):
    root=engine.fixture_root(root)
    if action=='update-apps':
        frontiers=(*engine.APPS_ONLY_FORWARD,*engine.APPS_ONLY_REVERSE,'stamp-before-ack')
    else:
        frontiers=(*engine.FORWARD,*engine.REVERSE,'stamp-before-ack')
    if action not in ('update','update-apps') or frontier not in frontiers:
        raise ValueError('Expected a disposable crash frontier.')
    advance,place,stamp=engine.DisposableCutover._advance,engine.place_record,fixture.persist_door_stamp
    selected_stamp=getattr(fixture,'persist_selected_door_stamp',None)

    def stop():
        os.kill(os.getpid(),signal.SIGKILL)

    def advance_then_kill(transaction,record,stage,*args,**kwargs):
        advance(transaction,record,stage,*args,**kwargs)
        if frontier==stage:
            stop()

    def place_then_kill(path,record):
        place(path,record)
        if frontier=='approved' and path.parent==root/'maintenance-history':
            stop()

    def stamp_then_kill(*args,**kwargs):
        stamp(*args,**kwargs)
        if frontier=='stamp-before-ack':
            stop()

    def selected_stamp_then_kill(*args,**kwargs):
        selected_stamp(*args,**kwargs)
        if frontier=='stamp-before-ack':
            stop()

    with patch.object(engine.DisposableCutover,'_advance',advance_then_kill), \
            patch.object(engine,'place_record',place_then_kill), \
            patch.object(fixture,'persist_door_stamp',stamp_then_kill), \
            patch.object(fixture,'persist_selected_door_stamp',selected_stamp_then_kill,create=True):
        operate_fixture(root,plan_sha,action,None,lambda *_:True)
    raise RuntimeError('The disposable transaction did not reach the requested crash frontier.')


if __name__=='__main__':
    if len(sys.argv) in (5,6) and sys.argv[1]=='--kill-at':
        _kill_installer_at(*sys.argv[2:])
    else:
        unittest.main()
