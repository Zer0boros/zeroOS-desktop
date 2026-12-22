"""Disposable checks for Finder's single attempt and its authenticated result."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import plistlib
import runpy
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import installer_finder as finder
from installer_cutover import dispatch_signed_update, DispatchStatus
from installer_issuer_runtime import ISSUER_INFO, issuer_entry


class FinderTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-finder-',dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)
        self.root = self.home/finder.installer.SUPPORT
        self.root.mkdir(parents=True,mode=0o700)
        self.package = (self.home/'incoming','1'*64,'helper')
        self.previous = (self.home/'previous','2'*64,'helper')
        self.name = finder.receipt_for(self.package,self.previous,0)
        self.incoming = {'releaseID':'candidate','releaseProfile':{'buildVersion':'69203'}}
        self.prior = {'releaseID':'previous','releaseProfile':{'buildVersion':'69202'}}
        self.attempt = finder.FinderAttempt(self.home,self.home/'Applications',self.package,self.previous,
                                            self.incoming,self.prior)
        self.plan = {'path':'update','status':'plan-only','installedBuild':'69202','incomingBuild':'69203','blockers':[]}
        self.empty = {'state':'not-started','reason':None}

    def test_receipt_depends_on_release_pair_and_retry_not_delivery_location(self):
        self.assertEqual(self.name,finder.receipt_for((self.home/'moved',*self.package[1:]),self.previous,0))
        self.assertNotEqual(self.name,finder.receipt_for(self.package,self.previous,1))
        self.assertNotEqual(self.name,finder.receipt_for(self.previous,self.package,0))
        self.assertEqual(finder.uuid.UUID(self.name[:-5]).version,5)

    def test_offer_lost_damaged_or_stale_cannot_dispatch(self):
        with (patch.object(self.attempt,'outcome',return_value=self.empty),
              patch.object(finder,'current_plan',return_value=self.plan),
              patch.object(finder.installer_apply,'_verified_apply_inputs') as check):
            first = self.attempt.display('check',None,42)
            path = finder.offer_file(self.root,self.package,self.previous)
            path.unlink()
            second = self.attempt.display('update',first['token'],42)
            self.assertEqual(second['state'],'ready')
            self.assertNotEqual(first['token'],second['token'])
            path.write_text('broken')
            with self.assertRaises(ValueError):
                self.attempt.display('update',second['token'],42)
            check.assert_not_called()

    def test_explicit_update_consumes_previous_offer_before_new_dispatch(self):
        refusal = finder.installer_apply.SignedUpdateFailure(Path(self.name),
            {'state':'not-started','message':'This update did not start.'})
        with (patch.object(self.attempt,'outcome',return_value=self.empty),
              patch.object(finder,'current_plan',return_value=self.plan),
              patch.object(finder.installer_apply,'_verified_apply_inputs',return_value=(self.home,self.home,self.incoming,self.prior)),
              patch.object(finder.installer_apply,'_apply_signed',side_effect=refusal) as dispatch):
            first = self.attempt.display('check',None,42)
            self.assertEqual(self.attempt.display('update',first['token'],42)['state'],'stopped')
            second = self.attempt.display('update',first['token'],42)
            self.assertEqual(second['state'],'ready')
            self.assertNotEqual(first['token'],second['token'])
            dispatch.assert_called_once_with(self.home,self.home/'Applications',self.package,self.previous,None,
                                            self.incoming,self.prior,finder_receipt=self.name,finder_guard=42)

    def test_abort_reads_next_signed_attempt_before_offering_another(self):
        aborted = {'state':'aborted','reason':'checkpoint','warnings':['vpn-changed']}
        with (patch.object(self.attempt,'outcome',side_effect=[aborted,self.empty]) as outcomes,
              patch.object(finder,'current_plan',return_value=self.plan)):
            ready = self.attempt.display('check',None,42)
            self.assertEqual(ready['action'],'update')
            self.assertIn('could not confirm',ready['detail'])
            self.assertEqual([call.args[0] for call in outcomes.call_args_list],
                             [self.name,finder.receipt_for(self.package,self.previous,1)])

    def test_verified_commit_and_actual_selection_both_required_for_open(self):
        finished = {'state':'committed-stage-retired','reason':'handoff','stamped':True}
        lock = self.root/'installation.lock'
        lock.touch(mode=0o600)
        with (patch.object(self.attempt,'outcome',return_value=finished),patch.object(finder,'selected',return_value=False),
              patch.object(finder.subprocess,'run') as launch):
            self.assertEqual(self.attempt.display('open',self.name,42)['state'],'uncertain')
            launch.assert_not_called()
        with (patch.object(self.attempt,'outcome',return_value=finished),patch.object(finder,'selected',return_value=True)):
            with finder.lock_descriptions((lock,),create_missing=False):
                self.assertNotIn('action',self.attempt.display('check',None,42))
            self.assertEqual(self.attempt.display('check',None,42)['action'],'open')

    def test_unknown_or_recorded_nonopenable_result_never_becomes_an_update(self):
        for report, title in [(None,'unconfirmed'),({'state':'committed-offline'},'offline'),
                              ({'state':'rolled-back-offline'},'rolled back'),({'state':'recovery-required'},'recovery')]:
            with self.subTest(report=report),patch.object(self.attempt,'outcome',return_value=report):
                result = self.attempt.display('update','bad',42)
                self.assertIn(title,result['title'])
                self.assertEqual(result['receipt'],self.name)
                self.assertNotIn('action',result)

    def test_real_detached_child_holds_guard_even_if_coordinator_exits_before_journal(self):
        entry = issuer_entry(self.package[0])
        entry.parent.mkdir(parents=True)
        # This harmless child acknowledges immediately and holds its inherited
        # descriptor until released. It never reads the real installation.
        entry.write_text("""#!/usr/bin/python3
import json, os, sys, time
from pathlib import Path
row = json.load(sys.stdin)
print(json.dumps({'receipt':row['receipt']}),flush=True)
while not (Path(__file__).parent/'finish').exists():
    time.sleep(.02)
""")
        entry.chmod(0o700)
        offer = {'cutover':{'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'3'*64}}
        children = []
        original = subprocess.Popen
        def start(*args,**kwargs):
            child = original(*args,**kwargs)
            children.append(child)
            return child
        try:
            with (finder.single_finder_writer(self.root) as guard,
                  patch('installed_controller_handoff.verified_issuer',return_value='2'*64),
                  patch('installer_cutover.subprocess.Popen',side_effect=start)):
                status = dispatch_signed_update(self.package,offer,self.previous,action='update',receipt=self.name,finder_guard=guard)
                self.assertEqual(status,DispatchStatus.ACKNOWLEDGED)
            with self.assertRaises(BlockingIOError),finder.single_finder_writer(self.root):
                self.fail('A reopen acquired the live child’s lock.')
        finally:
            (entry.parent/'finish').touch()
            for child in children:
                child.wait(timeout=10)
        with finder.single_finder_writer(self.root) as guard:
            self.assertTrue(os.path.samestat(self.root.stat(),os.fstat(guard)))

    def test_detached_process_reads_cancel_from_the_frozen_payload(self):
        from installer_update_progress import decode_progress

        source = Path(__file__).resolve().parents[1]
        payload = runpy.run_path(str(source/'scripts/installer-entry-build.py'))['_payload'](
            source, qualification=False)
        tail = 'raise SystemExit(__import__(ENTRY).main(sys.argv[1:], **options))'
        self.assertEqual(payload.count(tail), 1)
        # Exercise the generated import closure and real inherited descriptor
        # without a native build or a real install. Only the business entry is
        # replaced at the point where the native launcher would call it.
        probe = '''
from installer_cutover import read_signed_update_request
from installer_update_progress import inherited_progress, writable_progress
from installer_production_issuer import _acknowledge
req = read_signed_update_request(sys.stdin.buffer)
progress = inherited_progress(req.action, writable_progress)
assert progress is not None and progress.poll() and not progress.poll()
progress.recorded('approved')
progress.recorded('aborted')
_acknowledge(req)
'''
        entry = issuer_entry(self.package[0])
        entry.parent.mkdir(parents=True)
        entry.write_text('#!/usr/bin/python3 -I\n' + payload.replace(tail, probe))
        entry.chmod(0o700)
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        os.write(write_end, b'\x01')
        os.close(write_end)
        offer = {'cutover':{'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'3'*64}}
        events = []
        launch = subprocess.Popen

        def start(*args, **kwargs):
            child = launch(*args, **kwargs)
            self.addCleanup(child.wait, timeout=10)
            return child

        with (finder.single_finder_writer(self.root) as guard,
              patch('installed_controller_handoff.verified_issuer',return_value='2'*64),
              patch('installer_cutover.subprocess.Popen',side_effect=start)):
            status = dispatch_signed_update(self.package,offer,self.previous,action='update',receipt=self.name,
                finder_guard=guard,cancel_fd=read_end,progress_frame=lambda raw:events.append(decode_progress(raw)))
        self.assertIs(status, DispatchStatus.ACKNOWLEDGED)
        self.assertEqual(events, [('stage','approved'),('stage','aborted'),('event','cancel-accepted')])

    def test_pre_journal_cancel_reaches_the_durable_not_started_screen(self):
        source = str(Path(__file__).resolve().parent)
        entry = issuer_entry(self.package[0])
        entry.parent.mkdir(parents=True)
        self.previous[0].mkdir()
        entry.write_text(f'''#!/usr/bin/python3 -I
import sys
sys.path.insert(0, {source!r})
import installer_production_issuer as issuer
issuer._packages = lambda request: (None, None, None, None)
issuer._running_entry = lambda request, incoming: None
issuer.MacAuthority = object
def pre_journal_cancel(*args, update_progress, **kwargs):
    assert update_progress.poll()
    return {{'state':'not-started'}}
issuer._bootstrap = pre_journal_cancel
raise SystemExit(issuer.main(sys.argv[1:]))
''')
        entry.chmod(0o700)
        self.incoming['cutover'] = {'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'3'*64}
        launch = subprocess.Popen
        children = []
        def start(*args, **kwargs):
            child = launch(*args, **kwargs)
            children.append(child)
            self.addCleanup(child.wait, timeout=10)
            return child

        for reason, expected in ((None,'did not start'), ('preparation','stopped while preparing')):
            with self.subTest(reason=reason):
                read_end, write_end = os.pipe()
                try:
                    os.write(write_end, b'\x01')
                finally:
                    os.close(write_end)
                self.addCleanup(os.close, read_end)
                self.attempt.cancel_fd = read_end
                with (finder.single_finder_writer(self.root) as guard,
                      patch.object(self.attempt,'outcome',return_value=self.empty),
                      patch.object(finder,'current_plan',return_value=self.plan),
                      patch.object(finder.installer_apply,'_verified_apply_inputs',
                                   return_value=(self.home,self.home,self.incoming,self.prior)),
                      patch.object(finder.installer_apply,'_read_signed_outcome',
                                   return_value={**self.empty,'reason':reason}),
                      patch('release_preflight.installed_release',return_value=(self.prior,None,None)),
                      patch('installed_controller_handoff.verified_issuer',return_value='2'*64),
                      patch('installer_cutover.subprocess.Popen',side_effect=start)):
                    offer = self.attempt.display('check',None,guard)
                    result = self.attempt.display('update',offer['token'],guard)
                self.assertEqual(children[-1].wait(timeout=10), 0)
                self.assertEqual(result['state'],'stopped')
                self.assertIn(expected,result['detail'])
                self.assertNotIn('action',result)

    def test_blocked_finder_versions_and_next_step_match_its_controls(self):
        cases = [
            (['PREVIOUS_PACKAGE_NOT_INSTALLED'],None,'requires the installed apps from build 69202'),
            (['PREVIOUS_INSTALL_UNVERIFIED','LIVE_UPDATES_DISABLED'],None,'This update requires build 69202.'),
            (['NO_FREE_SPACE'],'69202','Package build 69203'),
        ]
        for reasons, current, expected in cases:
            plan = dict(self.plan, status='blocked',blockers=reasons,installedBuild=current)
            with (self.subTest(reasons=reasons),patch.object(self.attempt,'outcome',return_value=self.empty),
                  patch.object(finder,'current_plan',return_value=plan),patch.object(finder,'selected',return_value=False)):
                result = self.attempt.display('check', None, 42)
                self.assertEqual(result['state'],'blocked')
                self.assertNotIn('action',result)
                self.assertIn(expected,result['detail'])
                self.assertNotIn('selected',result['detail'])
                self.assertNotIn('Update to build',result['detail'])

    def test_mixed_finder_blockers_keep_each_reason_and_eligible_copy_stays_positive(self):
        mixed = dict(self.plan,status='blocked',blockers=['PREVIOUS_INSTALL_UNVERIFIED','NO_FREE_SPACE','OFF_NOT_PROVEN'])
        with (patch.object(self.attempt,'outcome',return_value=self.empty),
              patch.object(finder,'selected',return_value=False),
              patch.object(finder,'current_plan',side_effect=[mixed,self.plan])):
            blocked = self.attempt.display('check',None,42)
            self.assertIn('This update requires build 69202.',blocked['detail'])
            self.assertIn(finder.BLOCKERS['NO_FREE_SPACE'],blocked['detail'])
            self.assertIn(finder.BLOCKERS['OFF_NOT_PROVEN'],blocked['detail'])
            self.assertNotIn('action',blocked)
            ready = self.attempt.display('check',None,42)
            self.assertEqual(ready['action'],'update')
            self.assertIn('Installed build 69202. Update to build 69203.',ready['detail'])

    def test_expired_or_early_approval_explains_its_date_without_offering_update(self):
        plan = dict(self.plan,status='blocked',blockers=['LIVE_UPDATES_DISABLED'])
        grant = {'issuedAt':1_000_000,'expiresAt':1_000_000+48*3600}
        cases = [
            (None, finder.BLOCKERS['LIVE_UPDATES_DISABLED']),
            (grant['expiresAt'], 'could only be used until'),
            (grant['issuedAt']-1, 'can’t be used yet'),
            (grant['issuedAt']+60, finder.BLOCKERS['LIVE_UPDATES_DISABLED']),
        ]
        for now, expected in cases:
            self.attempt.authorization = None if now is None else grant
            with (self.subTest(now=now),patch.object(self.attempt,'outcome',return_value=self.empty),
                  patch.object(finder,'current_plan',return_value=plan),patch.object(finder,'selected',return_value=False),
                  patch.object(finder.time,'time',return_value=now or 0)):
                result = self.attempt.display('update','unused',42)
                self.assertEqual(result['state'],'blocked')
                self.assertNotIn('action',result)
                self.assertIn(expected,result['detail'])
                self.assertIn('Installed build 69202. Package build 69203.',result['detail'])
        self.attempt.authorization = grant
        refused = finder.installer_apply.LiveUpdateDisabled('fallback text')
        with (patch.object(self.attempt,'outcome',return_value=self.empty),
              patch.object(finder,'current_plan',return_value=self.plan),
              patch.object(finder,'offer_token',return_value='a'*64),patch.object(finder,'replace_record'),
              patch.object(finder.installer_apply,'_verified_apply_inputs',side_effect=refused),
              patch.object(finder.time,'time',return_value=grant['expiresAt']+5)):
            late = self.attempt.display('update','a'*64,42)
            self.assertEqual(late['title'],'This update could not be authorized')
            self.assertIn('could only be used until',late['detail'])

    def test_bounded_walk_does_not_dispatch_after_repeated_aborts(self):
        with patch.object(self.attempt,'outcome',return_value={'state':'aborted'}) as outcomes:
            result = self.attempt.display('update','unused',42)
            self.assertEqual(result['state'],'blocked')
            self.assertNotIn('action',result)
            self.assertEqual(outcomes.call_count,finder.MAX_ATTEMPTS)
            self.assertEqual(result['detail'], 'Keep zeroOS closed.')
            self.assertTrue(result['receipt'].endswith('.json'))

    def test_progress_bytes_precede_the_final_result_and_require_an_opt_in(self):
        grant = b'synthetic grant'
        authorization = {'previous':list(self.previous[1:]),'machineDigest':'test','machineSalt':'test'}
        incoming = dict(self.incoming,activationGrantSHA256=finder.sha256(grant).hexdigest())
        committed = {'state':'committed-stage-retired','reason':'handoff','stamped':True}
        token = b'a'*64
        entry = issuer_entry(self.package[0])
        entry.parent.mkdir(parents=True)
        (entry.parent.parent/'Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        offer = finder.offer_file(self.root,self.package,self.previous)
        finder.place_record(offer,{'generation':'1'*32})

        def packages(_request, *, incoming_verified=None):
            if incoming_verified is not None:
                incoming_verified()
            return self.home,self.home/'Applications',incoming,self.prior

        cases = [
            ('check',b'progress\n',self.empty,committed,b'\x01\x02\x03\x04','ready',False),
            ('update',b'progress\n'+token,self.empty,committed,b'\x01\x02\x03\x04\x05\x06\x07','installed',True),
            ('update',b'progress\n'+b'b'*64,self.empty,committed,b'\x01\x02\x03\x04','ready',False),
            ('update',b'progress\n'+token,self.empty,{'state':'aborted'},b'\x01\x02\x03\x04\x05\x06','uncertain',True),
            ('open',b'progress\n'+self.name.encode(),committed,committed,b'\x01\x02\x03','installed',False),
            ('check',b'',self.empty,committed,b'','ready',False),
            ('update',token,self.empty,committed,b'','installed',True),
        ]
        for action,request,receipt,outcome,frames,expected,dispatched in cases:
            with self.subTest(action=action,request=request,outcome=outcome,receipt=receipt):
                stream = io.BytesIO()
                stdout = io.TextIOWrapper(stream,encoding='utf-8',write_through=True)
                with (redirect_stdout(stdout),
                      patch.object(finder.sys,'stdin',SimpleNamespace(buffer=io.BytesIO(request))),
                      patch.object(finder,'inspect_process',return_value=SimpleNamespace(executable=str(entry))),
                      patch('installer_finder_delivery.resolve',return_value=(self.package,self.previous)),
                      patch.object(finder,'_decode',return_value=authorization),
                      patch.object(finder,'mac_binding',return_value='test'),
                      patch.object(finder,'_packages',side_effect=packages),
                      patch.object(finder,'_running_entry'),
                      patch.object(finder,'current_plan',return_value=self.plan),
                      patch.object(finder,'offer_token',return_value=token.decode()),
                      patch.object(finder.FinderAttempt,'outcome',return_value=receipt),
                      patch.object(finder.FinderAttempt,'installed_screen',return_value={'state':'installed','action':'open'}),
                      patch.object(finder.installer_apply,'_verified_apply_inputs',return_value=(self.home,self.home,incoming,self.prior)),
                      patch.object(finder.installer_apply,'_apply_signed',return_value=(None,outcome)) as dispatch,
                      patch.object(finder.os,'write',side_effect=lambda fd,data: stream.write(data)) as write):
                    self.assertEqual(finder.serve(action,'synthetic signer',grant),0)
                self.assertEqual([call.args for call in write.call_args_list],[(1,bytes([stage])) for stage in frames])
                written = stream.getvalue()
                self.assertEqual(written[:len(frames)],frames)
                self.assertEqual(json.loads(written[len(frames):])['state'],expected)
                self.assertEqual(dispatch.call_count,int(dispatched))

    def test_progress_cannot_interrupt_the_worker_when_the_window_closes(self):
        with patch.object(finder.os,'write',side_effect=BrokenPipeError) as write:
            finder._progress(True,6)
        write.assert_called_once_with(1,b'\x06')


if __name__=='__main__':
    unittest.main()
