"""Opt-in Run56 actual current reader/promoter; disposable fixtures only."""
import importlib.util
from pathlib import Path
import unittest
import os
import json
import time
import offline_recovery as offline
import restore_promotion as rp

spec=importlib.util.spec_from_file_location('checkpoint',Path(__file__).with_name('identity-checkpoint-promotion.test.py'))
checkpoint=importlib.util.module_from_spec(spec);spec.loader.exec_module(checkpoint)

class OfflinePromotion(checkpoint.CheckpointPromotion):
    def test_native_cancel_keeps_live_root(self):
        seen=[]
        def cancel(record):
            seen.append(record.copy())
            self.assertEqual(record['state'],'staged')
            self.assertTrue(record['stagedInventory'])
            self.assert_live_untouched()
            raise rp.PromotionError('Native cancelled')
        with self.assertRaisesRegex(rp.PromotionError,'Native cancelled'):
            self.run_promote(authorize=cancel)
        self.assertEqual(len(seen),1)
        self.assert_live_untouched()
        self.assertEqual(rp.status(live=self.live,home=self.home)[0]['state'],'abandoned')

    def test_native_apply_uses_actual_promoter(self):
        seen=[]
        def apply(record):
            seen.append(record['operationId'])
            self.assert_live_untouched()
        record=self.run_promote(authorize=apply)
        self.assertEqual(record['state'],'completed')
        self.assertEqual(seen,[record['operationId']])
        self.assertEqual(rp.retained_fingerprint(record),self.before['digest'])  # C08-Q17

    def worker(self, decision='apply', request_change=None, mutate=None, operation_id=None, slow=None):
        incoming,writer=os.pipe();reader,outgoing=os.pipe();hash_started,hash_signal=os.pipe()
        # Tests execute the actual worker in a separate process. Only release
        # qualification is the established hash-bound source-reader seam.
        def verify(path,digest):
            self.assertEqual(Path(path),self.reader)
            for name,value in self.reader_hashes.items():
                if rp.sha(self.reader/name)!=value:rp.refuse('Bound reader changed')
            return {'path':str(self.reader),'releaseID':'synthetic-current-source','productCommit':'source-fixture','inventorySha256':digest}
        pid=os.fork()
        if pid==0:
            os.close(writer);os.close(reader);os.close(hash_started)
            try:
                channel=offline.Channel(incoming,outgoing)
                if slow:
                    # Real pipes/reader/promoter; shorten only remaining decision
                    # time and delay the real final whole-tree hash. No large model.
                    real_time=offline.time
                    class Clock:
                        shift=0
                        def monotonic(self):return real_time.monotonic()+self.shift
                        def time(self):return real_time.time()
                    clock=Clock();offline.time=clock
                    send=channel.send
                    def offer(row):
                        send(row)
                        if row['kind']=='approval':clock.shift=119.8
                    channel.send=offer
                    publish=rp._publish
                    def delayed(*args,**kwargs):
                        inventory=rp.tree_inventory
                        def hashing(path):
                            value=inventory(path)
                            os.write(hash_signal,b'1')
                            time.sleep(.3)
                            if slow=='bytes':(Path(path)/'changed-after-apply').write_text('altered')
                            if slow=='reader':self.reader_hashes['scripts/offline_recovery.py']='0'*64
                            if slow=='root':
                                config=self.home/'.zeroos/config.json';row=json.loads(config.read_text());row['dataRoot']=str(self.live)+'-changed';config.write_text(json.dumps(row))
                            return inventory(path) if slow=='bytes' else value
                        rp.tree_inventory=hashing
                        return publish(*args,**kwargs)
                    rp._publish=delayed
                offline.run(channel,home=self.home,reader=self.reader,ports=self.ports,verify_reader=verify)
                code=0
            except (rp.PromotionError,ValueError,OSError,AssertionError,KeyError,TypeError) as error:
                try:channel.send(offline.refusal(error) if hasattr(offline,'refusal') else {'kind':'refused','message':str(error)})
                except (rp.PromotionError,ValueError,OSError):pass
                code=10
            os._exit(code)
        os.close(incoming);os.close(outgoing);os.close(hash_signal)
        channel=offline.Channel(reader,writer)
        request={'version':1,'action':'promote','backup':str(self.backups['plain']),'readerInventorySha256':'a'*64}
        if operation_id:
            request.pop('backup');request.update(action='recover',operationId=operation_id)
        if request_change:request_change(request)
        channel.send(request)
        offer=channel.receive(time.monotonic()+90)
        if offer['kind']=='approval':
            if not operation_id:self.assert_live_untouched()
            binding=offer['binding'];self.last_binding=binding
            if not operation_id:self.assertEqual(binding['operation']['state'],'staged')
            self.assertEqual(binding['operation']['live']['identity'],self.before_identity)
            self.assertEqual(binding['ownerUID'],os.getuid())
            # Simulated native authentication alone sends no approval.
            time.sleep(.03)
            if not operation_id:self.assert_live_untouched()
            reply={'action':'apply','digest':offer['digest'],'nonce':binding['nonce'],'trustCleared':True}
            if decision=='cancel':reply={'action':'cancel'}
            elif decision=='digest':reply['digest']='b'*64
            elif decision=='nonce':reply['nonce']='c'*43
            elif decision=='trust':reply['trustCleared']=False
            elif decision=='browser':reply['origin']='http://127.0.0.1:8080'
            if mutate:mutate(binding)
            if decision=='late':time.sleep(.3)
            try:
                channel.send(reply)
                if slow and decision in ('eof','stop','replay'):
                    self.assertEqual(os.read(hash_started,1),b'1')
                if decision=='eof':os.close(writer);writer=None
                elif decision=='replay':channel.send(reply)
                elif decision=='stop':channel.send({'action':'cancel'})
            except BrokenPipeError:pass
            receipt=channel.receive(time.monotonic()+90)
        else:receipt=offer
        if writer is not None:os.close(writer)
        os.close(reader);os.close(hash_started)
        _,status=os.waitpid(pid,0);exit_code=os.waitstatus_to_exitcode(status)
        print(json.dumps({'worker_pid':pid,'decision':decision,'exit':exit_code,'receipt':receipt}),flush=True)
        return exit_code,receipt

    def test_worker_actual_pipe_promotes_and_retains(self):
        code,receipt=self.worker()
        self.assertEqual(code,0);self.assertEqual(receipt['state'],'completed')
        self.assertEqual(rp.tree_inventory(receipt['retained']['path'])['digest'],rp.read_only_inventory(self.before['rows'])['digest'])  # C08-Q17: completed copy is sealed read-only
        self.assertEqual((self.live/'conversations/sentinel.txt').read_text(),'checkpoint\n')

    def test_worker_unbound_native_decisions_refuse(self):
        # One operation per fixture; preserve each staged journal for inspection.
        for decision in ['cancel','digest','nonce','trust','browser']:
            with self.subTest(decision=decision):
                code,receipt=self.worker(decision)
                self.assertEqual(code,10);self.assertEqual(receipt['kind'],'refused');self.assert_live_untouched()

    def test_worker_requester_cannot_supply_home_root_or_command(self):
        for field,value in [('home','/other'),('live','/other'),('command','restore'),('origin','http://127.0.0.1:8090')]:
            code,receipt=self.worker(request_change=lambda row:row.update({field:value}))
            self.assertEqual(code,10);self.assertIn('fixed',receipt['message']);self.assert_live_untouched()

    def test_worker_rechecks_bound_config(self):
        def change(binding):
            p=self.home/'.zeroos/config.json';value=json.loads(p.read_text());value['dataRoot']=str(self.live)+'-wrong';p.write_text(json.dumps(value))
        code,receipt=self.worker(mutate=change)
        self.assertEqual(code,10);self.assertIn('configuration changed',receipt['message'])
        self.assertEqual(rp.identity(self.live),self.before_identity)
        self.assertEqual(rp.tree_inventory(self.live)['digest'],self.before['digest'])

    def test_worker_native_recover_actual_journal_frontiers(self):
        for point,expected in [('before-rename-live','abandoned'),('after-rename-live','rolled_back'),('after-rename-staging','completed')]:
            with self.subTest(point=point):
                self.setUp()
                class Interrupted(Exception):pass
                def fault(at):
                    if at==point:raise Interrupted(point)
                with self.assertRaises(Interrupted):self.run_promote(fault=fault)
                record=rp.operations(self.live.parent)[0][1]
                code,receipt=self.worker(operation_id=record['operationId'])
                self.assertEqual(code,0);self.assertEqual(receipt['state'],expected)
                self.assertEqual(self.last_binding['recoveryPlan'],{'abandoned':'abandon','rolled_back':'rollback','completed':'complete'}[expected])
                if expected=='completed':
                    self.assertEqual(rp.tree_inventory(receipt['retained']['path'])['digest'],rp.read_only_inventory(self.before['rows'])['digest'])  # C08-Q17: completed copy is sealed read-only
                else:self.assert_live_untouched()

    def test_cancel_at_final_boundary_prevents_first_rename(self):
        def authorize(record):
            def cancelled():raise rp.PromotionError('Final native cancellation')
            return cancelled
        with self.assertRaisesRegex(rp.PromotionError,'Final native cancellation'):self.run_promote(authorize=authorize)
        self.assert_live_untouched()
        record=rp.operations(self.live.parent)[0][1]
        self.assertEqual(record['state'],'staged')
        recovered=rp.recover(live=self.live,operation_id=record['operationId'],home=self.home,ports=self.ports)
        self.assertEqual(recovered['state'],'abandoned')

    def test_cancel_after_retaining_journal_still_prevents_rename(self):
        cancelled=[False]
        def authorize(record):
            def check():
                if cancelled[0]:raise rp.PromotionError('Cancelled during journal fsync')
            return check
        def fault(at):
            if at=='before-rename-live':cancelled[0]=True
        with self.assertRaisesRegex(rp.PromotionError,'Cancelled during journal fsync'):
            self.run_promote(authorize=authorize,fault=fault)
        self.assert_live_untouched()

    def test_timely_apply_outlives_decision_window(self):
        code,receipt=self.worker(slow='hash')
        self.assertEqual(code,0,receipt);self.assertEqual(receipt['state'],'completed')
        self.assertEqual(rp.tree_inventory(receipt['retained']['path'])['digest'],rp.read_only_inventory(self.before['rows'])['digest'])  # C08-Q17: completed copy is sealed read-only

    def test_late_apply_refuses_with_operation(self):
        code,receipt=self.worker(decision='late',slow='hash')
        self.assertEqual(code,10);self.assert_live_untouched()
        self.assertEqual(receipt['operationId'],self.last_binding['operation']['operationId'])
        self.assertEqual(receipt['journalState'],'abandoned')

    def test_execution_cancellation_and_mutations(self):
        for decision,slow in [('eof','hash'),('stop','hash'),('replay','hash'),('apply','bytes'),('apply','reader'),('apply','root')]:
            with self.subTest(decision=decision,slow=slow):
                self.setUp()
                code,receipt=self.worker(decision=decision,slow=slow)
                self.assertEqual(code,10,receipt)
                self.assertEqual(rp.identity(self.live),self.before_identity)
                self.assertEqual(rp.tree_inventory(self.live)['digest'],self.before['digest'])
                self.assertEqual(receipt['operationId'],self.last_binding['operation']['operationId'])
                self.assertEqual(receipt['journalState'],'staged')

    def test_recover_changed_or_ambiguous_plan_refuses(self):
        for change in ('ambiguous','journal','root'):
            with self.subTest(change=change):
                self.setUp()
                class Interrupted(Exception):pass
                def fault(point):
                    if point=='before-rename-live':raise Interrupted()
                with self.assertRaises(Interrupted):self.run_promote(fault=fault)
                operation,record=rp.operations(self.live.parent)[0]
                def mutate(binding):
                    if change=='journal':
                        path=rp.journal_path(operation);value=json.loads(path.read_text());value['reason']='changed after disclosure';path.write_text(json.dumps(value))
                    else:Path(record['retained']['path']).mkdir()
                if change=='ambiguous':mutate(None)
                code,receipt=self.worker(operation_id=record['operationId'],mutate=None if change=='ambiguous' else mutate)
                self.assertEqual(code,10);self.assertEqual(receipt['operationId'],record['operationId'])
                self.assertEqual(receipt['journalState'],'retaining')
                self.assertEqual(rp.identity(self.live),self.before_identity)
                self.assertEqual(rp.tree_inventory(self.live)['digest'],self.before['digest'])

    def test_failure_receipt_does_not_invent_durability(self):
        for unreadable in (False,True):
            with self.subTest(unreadable=unreadable):
                self.setUp()
                def authorize(record):
                    operation=self.live.parent/('.zeroos-promotion-'+record['operationId'])
                    def fail():
                        if unreadable:rp.journal_path(operation).write_text('unreadable')
                        raise OSError('Injected uncertain durability before first rename')
                    return fail
                with self.assertRaises(OSError) as caught:self.run_promote(authorize=authorize)
                receipt=offline.refusal(caught.exception)
                operation=rp.operations(self.live.parent)[0][0]
                self.assertEqual(receipt['operationId'],operation.name.removeprefix('.zeroos-promotion-'))
                self.assertEqual(receipt['journalState'],None if unreadable else 'staged')
                self.assertIn('unconfirmed',receipt['journalObservation']);self.assert_live_untouched()

if __name__=='__main__':unittest.main(verbosity=2)
