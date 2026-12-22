from contextlib import nullcontext
from dataclasses import replace
import os
from pathlib import Path
import shutil
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

from installer_checkpoint_set import verify_witness
from installer_cutover import SignedUpdateRequest
from installer_enrolled_cutover import EnrolledCutover, layout as enrolled_layout
from installer_update_scope import _scope_mac
from installer_maintenance_engine import (
    CutoverRefusal, DisposableCutover, FORWARD, MARKER, Plan, canonical, digest, grant_for_fixture,
    place_record, read_object, replace_record,
)
import installer_maintenance_engine as maintenance_engine


class Interrupted(BaseException):
    pass


def file(path, value):
    path.write_bytes(value)
    path.chmod(0o600)


class FixtureCheckpoint:
    def __init__(self, driver, root, transaction):
        self.driver=driver
        self.root=root
        self.slot=root/('sealed-'+transaction)

    def prepare(self, *, assert_quiet, read_witness, expected_witness):
        assert_quiet()
        verify_witness(read_witness,expected_witness)
        self.slot.mkdir(mode=0o700)
        place_record(self.slot/'witness.json',expected_witness)
        for name in ('data','config'):
            shutil.copytree(self.root/name,self.slot/name,symlinks=True)
        self.driver.steps.append('sealed')

    def binding(self, *, originals=None):
        return digest((self.slot/'witness.json').read_bytes()+(self.slot/'data/message').read_bytes())

    def verify_witness(self, witness):
        verify_witness(witness,read_object(self.slot/'witness.json'))

    def restore(self, *, assert_quiet):
        assert_quiet()
        if (self.root/'moved-original').exists():
            raise ValueError('unknown config identity')
        for name in ('data','config'):
            leaf=self.root/name
            displaced = self.slot / ('failed-' + name)
            if displaced.exists():
                # Keep the first displaced tree when exercising the replay after data-restored.
                displaced = Path(tempfile.mkdtemp(dir=self.slot)) / name
            leaf.rename(displaced)
            shutil.copytree(self.slot/name,leaf,symlinks=True)
        self.driver.steps.append('data-restored')


class Driver:
    def __init__(self, root):
        self.root=root
        self.steps=[]
        self.fault=None
        self.running=False
        self.old_running=True
        self.stamp=None
        self.stamp_path=None
        self.allowed=False
        self.witness_value={'trust':'a'*64,'vpn':'b'*64}

    def rollback_configuration_custody(self, checkpoint, expected_binding):
        # This synthetic engine port uses its fixture's maintenance lease.
        return nullcontext(lambda: None)

    def require_readable_model_library(self, target):
        # This port's synthetic releases use only the verified-absence case.
        if target not in (self.old_hash, self.new_hash) or os.path.lexists(self.config/'model-library.json'):
            raise ValueError('Unexpected Model Library in this maintenance fixture.')

    def check_space(self, needed):
        if self.fault=='space':
            raise ValueError('room')
        if self.fault=='replace-config-before-seal' and 'space' in self.steps:
            config=self.root/'config'
            config.rename(self.root/'moved-original')
            shutil.copytree(self.root/'moved-original',config)
        self.steps.append('space')

    def stop(self):
        self.steps.append('stop')
        self.old_running=False
        if self.fault=='stop-interrupted':
            raise Interrupted()

    def assert_quiet(self):
        if self.running or self.old_running or self.fault=='foreign-writer':
            raise ValueError('not quiet')

    def witness(self):
        if self.fault=='witness-unavailable' and 'closed' in self.steps:
            raise OSError('private witness observation unavailable')
        return self.witness_value

    def migrate(self, plan):
        self.steps.append('migrate')
        file(self.root/'data/message',b'candidate migration')
        file(self.root/'config/prefs',b'new config')
        if self.fault=='replace-config':
            config=self.root/'config'
            config.rename(self.root/'moved-original')
            shutil.copytree(self.root/'moved-original',config)
        if self.fault=='migration-crash':
            raise Interrupted()

    def check_apps_space(self, plan):
        self.steps.append('apps-space')
        if self.fault=='apps-space' or self.fault=='apps-space-after-stop' and 'stop' in self.steps:
            raise ValueError('room for three app generations')

    def start_closed(self, plan, stamp, door=None):
        self.assert_quiet()
        self.running=True
        self.stamp=stamp
        self.stamp_path=(self.root/'data' if door is None else door)/('.zeroos-maintenance-door-'+plan.transaction)
        self.steps.append('closed')
        if self.fault=='start-failed':
            raise ValueError('startup crashed')
        return self

    def challenge(self, facts):
        if not self.running or self.allowed:
            raise ValueError('unsafe')
        if self.fault=='proof':
            raise ValueError('bad proof')
        if self.fault=='witness-change':
            self.witness_value={'trust':'c'*64,'vpn':'d'*64}
        return digest(canonical(facts))

    def open(self, attestation):
        if not self.running or self.allowed:
            raise ValueError('unsafe')
        if self.fault=='late-stamp':
            raise ValueError('reply deadline')
        if self.fault=='unknown-stamp':
            file(self.stamp_path,b'malformed stamp')
            raise Interrupted()
        file(self.stamp_path,self.stamp)
        self.allowed=True
        if self.fault=='stamp-crash':
            file(self.root/'data/message',b'client write after stamp')
            raise Interrupted()
        self.steps.append('open')
        return digest(self.stamp)

    def retire(self):
        if self.running and self.fault=='late-stamp':
            file(self.stamp_path,self.stamp)
            file(self.root/'data/message',b'late client write')
        self.steps.append('retire')
        self.running=self.old_running=self.allowed=False

    def verify_previous(self, plan):
        assert read_object(self.root/'current.json')=={'release':plan.previous}
        self.steps.append('old-verified')


class CutoverTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(dir='/private/tmp',prefix='zeroos-maintenance-test-')
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name).resolve()
        for name in ('data','config','releases'):
            (self.root/name).mkdir(mode=0o700)
        records=[b'previous manifest',b'target manifest']
        self.shas=[digest(value) for value in records]
        for payload,sha in zip(records,self.shas):
            slot=self.root/'releases'/sha
            slot.mkdir(mode=0o700)
            file(slot/'release.json',payload)
        place_record(self.root/'current.json',{'release':self.shas[0]})
        file(self.root/'data/message',b'old data')
        file(self.root/'config/prefs',b'old config')
        self.driver=Driver(self.root)
        self.key=b't'*32
        self.engine=DisposableCutover(self.root,self.driver,lambda root,tx:FixtureCheckpoint(self.driver,root,tx),
                                      receipt_key=self.key)
        self.plan=Plan('d'*32,*self.shas,*['1'*64,'2'*64,'3'*64,'4'*64,'a'*64,'b'*64],100)
        self.grant=grant_for_fixture(self.root,self.plan,self.key)

    def apply(self):
        return self.engine.run(self.plan,self.grant,self.key)

    def assert_previous(self):
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[0]})
        self.assertEqual((self.root/'data/message').read_bytes(),b'old data')
        self.assertEqual((self.root/'config/prefs').read_bytes(),b'old config')

    def test_commit_and_replay_refusal(self):
        self.assertEqual(self.apply()['state'],'committed')
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})
        self.engine.assert_normal_start_allowed()
        self.assertEqual(self.engine.recover(self.plan.transaction)['state'],'committed')
        with self.assertRaises(CutoverRefusal):
            self.apply()

    def test_failed_post_commit_release_retires_the_stage_without_discarding_writes(self):
        def fail_after_partial_release(_restricted):
            self.assertTrue(self.driver.running)
            file(self.root/'data/message',b'post-commit write')
            raise OSError('the second listener could not open')

        with patch.object(self.engine,'_activate_committed',side_effect=fail_after_partial_release):
            report=self.apply()

        self.assertEqual((report['state'],report['reason']),('committed-offline','activation'))
        self.assertTrue(report['stamped'])
        self.assertEqual(report['events'][-1],'committed')
        self.assertFalse(self.driver.running)
        self.assertIn('retire',self.driver.steps)
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})
        self.assertEqual((self.root/'data/message').read_bytes(),b'post-commit write')
        self.engine.assert_normal_start_allowed()
        self.driver.running=True
        self.assertEqual(self.engine.recover(self.plan.transaction),report)
        self.assertTrue(self.driver.running,'replaying a terminal commit does not retire a later ordinary start')

    def test_unproven_retirement_keeps_committed_stage_pending_until_recovery(self):
        with (patch.object(self.engine,'_activate_committed',side_effect=OSError('open failed')),
              patch.object(self.driver,'retire',side_effect=OSError('retirement unknown')),
              self.assertRaisesRegex(OSError,'retirement unknown')):
            self.apply()

        report=self.engine.report(self.plan.transaction)
        self.assertEqual((report['state'],report['reason']),('committed-recovery-required','activation'))
        self.assertTrue(report['stamped'])
        self.assertTrue(self.driver.running)
        self.assertTrue((self.root/'pending.json').is_file())
        self.assertTrue((self.root/'data'/MARKER).is_file())
        with self.assertRaisesRegex(CutoverRefusal,'requires recovery'):
            self.engine.assert_normal_start_allowed()
        self.assertEqual(self.engine.recover()['state'],'committed-offline')
        self.assertFalse(self.driver.running)
        self.engine.assert_normal_start_allowed()

    def test_crash_after_durable_commit_retires_pending_stage_before_clear(self):
        with (patch.object(self.engine,'_activate_committed',side_effect=Interrupted()),
              self.assertRaises(Interrupted)):
            self.apply()
        self.assertTrue(self.driver.running)
        self.assertTrue((self.root/'pending.json').is_file())
        self.assertEqual(self.engine.recover()['state'],'committed')
        self.assertFalse(self.driver.running)
        self.engine.assert_normal_start_allowed()

    def test_interrupted_fence_clear_does_not_invent_or_discard_verified_handoff(self):
        def complete_handoff(_restricted):
            self.driver.retire()
            self.driver.assert_quiet()
            return True

        def interrupt_clear(_record):
            (self.root/'data'/MARKER).unlink()
            raise Interrupted()

        with (patch.object(self.engine,'_activate_committed',side_effect=complete_handoff),
              patch.object(self.engine,'_clear',side_effect=interrupt_clear), self.assertRaises(Interrupted)):
            self.apply()

        report=self.engine.report(self.plan.transaction)
        self.assertEqual((report['state'],report['reason']),('committed','handoff'))
        with self.assertRaisesRegex(CutoverRefusal,'requires recovery'):
            self.engine.assert_normal_start_allowed()
        self.assertEqual(self.engine.recover(self.plan.transaction),report)
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})
        self.assertEqual((self.root/'data/message').read_bytes(),b'candidate migration')
        self.engine.assert_normal_start_allowed()

    def test_malformed_approval_does_not_stop_old_release(self):
        self.grant['mac']='c'*64
        with self.assertRaises(CutoverRefusal):
            self.apply()
        self.assertEqual(self.driver.steps,[])
        self.assert_previous()

    def test_space_refusal_is_before_writers_stop(self):
        self.driver.fault='space'
        self.assertEqual(self.apply()['state'],'aborted')
        self.assertEqual(self.driver.steps,[])
        self.assert_previous()

    def test_stop_intent_replays_without_claiming_clean_retirement(self):
        self.driver.fault='stop-interrupted'
        with self.assertRaises(Interrupted):
            self.apply()
        self.assertEqual(self.engine.report(self.plan.transaction)['state'],'stopping')
        self.assertEqual(self.engine.recover()['state'],'aborted')
        self.assertIn('retire',self.driver.steps)
        self.assert_previous()

    def _interrupt_apps_restored(self, after):
        self.driver.fault = 'proof'
        advance = self.engine._advance
        def interrupt(record, stage, *args, **kwargs):
            if stage == 'apps-restored' and not after:
                raise Interrupted()
            advance(record, stage, *args, **kwargs)
            if stage == 'apps-restored' and after:
                raise Interrupted()
        with patch.object(self.engine, '_advance', side_effect=interrupt):
            with self.assertRaises(Interrupted):
                self.apply()
        self.assertEqual(self.engine._read(self.plan.transaction)[0]['events'][-1],
                         'apps-restored' if after else 'data-restored')

    def test_interrupt_before_restored_frontier_rechecks_then_completes(self):
        self._interrupt_apps_restored(False)
        with patch.object(self.engine, '_verify_previous_pair', wraps=self.engine._verify_previous_pair) as witness:
            self.assertEqual(self.engine.recover()['state'], 'rolled-back')
        witness.assert_called_once_with(self.plan)
        self.assert_previous()

    def test_interrupt_after_restored_frontier_checks_again_before_health(self):
        self._interrupt_apps_restored(True)
        with patch.object(self.engine, '_verify_previous_pair', wraps=self.engine._verify_previous_pair) as witness:
            self.assertEqual(self.engine.recover()['state'], 'rolled-back')
        witness.assert_called_once_with(self.plan)
        self.assert_previous()

    def test_failed_attestation_restores_data_then_apps_then_old_health(self):
        self.driver.fault='proof'
        result=self.apply()
        self.assertEqual(result['state'],'rolled-back')
        self.assertEqual(result['reason'],'attestation')
        self.assertEqual(result['events'][-5:],['rollback-started','data-restored','apps-restored','old-verified','rolled-back'])
        self.assertEqual(self.driver.steps[-2:],['data-restored','old-verified'])
        self.assert_previous()

    def test_witness_change_rolls_back_and_reports_warning(self):
        self.driver.fault='witness-change'
        result=self.apply()
        self.assertEqual(result['state'],'rolled-back')
        self.assertEqual(result['warnings'],['trust-changed','vpn-changed'])
        self.assertEqual(result['events'][-5:],['rollback-started','data-restored','apps-restored','old-verified','rolled-back'])
        self.assertEqual(self.driver.witness_value,{'trust':'c'*64,'vpn':'d'*64})
        self.assert_previous()
        self.assertEqual(self.engine.recover(self.plan.transaction),result)

    def test_unavailable_witness_reports_only_closed_warning_and_completes_rollback(self):
        self.driver.fault='witness-unavailable'
        result=self.apply()
        self.assertEqual((result['state'],result['warnings']),('rolled-back',['witness-unavailable']))
        self.assertNotIn('private witness',str(result))
        self.assert_previous()

    def test_power_loss_during_migration_is_repeatably_rolled_back(self):
        self.driver.fault='migration-crash'
        with self.assertRaises(Interrupted):
            self.apply()
        self.assertEqual(self.engine.report(self.plan.transaction)['state'],'apps-swapped')
        with self.assertRaises(CutoverRefusal):
            self.engine.assert_normal_start_allowed()
        first=self.engine.recover()
        self.assertEqual(first['state'],'rolled-back')
        self.assertEqual(self.engine.recover(self.plan.transaction),first)
        self.assert_previous()

    def test_forged_stamp_stops_recovery_without_discarding_data(self):
        self.driver.fault='unknown-stamp'
        with self.assertRaises(Interrupted):
            self.apply()
        with self.assertRaisesRegex(CutoverRefusal,'durable open stamp'):
            self.engine.recover()
        self.assertTrue((self.root/'pending.json').exists())
        self.assertEqual((self.root/'data/message').read_bytes(),b'candidate migration')

    def test_valid_stamp_after_lost_ack_preserves_new_client_writes(self):
        self.driver.fault='stamp-crash'
        with self.assertRaises(Interrupted):
            self.apply()
        self.assertEqual(self.engine.report(self.plan.transaction)['state'],'doors-opening')
        self.assertEqual(self.engine.recover()['state'],'committed')
        self.assertEqual((self.root/'data/message').read_bytes(),b'client write after stamp')

    def test_stamp_must_be_observed_after_retiring_writers(self):
        self.driver.fault='late-stamp'
        result=self.apply()
        self.assertEqual(result['state'],'committed')
        self.assertEqual((self.root/'data/message').read_bytes(),b'late client write')

    def test_identical_replacement_config_cannot_become_the_checkpoint(self):
        self.driver.fault='replace-config-before-seal'
        with self.assertRaisesRegex(CutoverRefusal,'protected cutover directory'):
            self.apply()
        self.assertNotIn('sealed',self.driver.steps)
        self.assertNotIn('closed',self.driver.steps)
        self.assertEqual(self.engine.report(self.plan.transaction)['state'],'checkpoint-pending')
        self.assert_previous()

    def test_identical_replacement_config_cannot_enter_maintenance(self):
        self.driver.fault='replace-config'
        with self.assertRaisesRegex(ValueError,'unknown config identity'):
            self.apply()
        self.assertNotIn('closed',self.driver.steps)
        self.assertFalse((self.root/'data'/('.zeroos-maintenance-door-'+self.plan.transaction)).exists())
        self.assertEqual(self.engine.report(self.plan.transaction)['state'],'rollback-started')

    def test_preexisting_stamp_refuses_before_stopping(self):
        file(self.root/'data'/('.zeroos-maintenance-door-'+self.plan.transaction),b'would be stale')
        with self.assertRaisesRegex(CutoverRefusal,'unknown open stamp'):
            self.apply()
        self.assertEqual(self.driver.steps,[])
        self.assertFalse((self.root/'maintenance-history').exists())

    def test_checkpoint_replacement_never_authorizes_restore(self):
        self.driver.fault='migration-crash'
        with self.assertRaises(Interrupted):
            self.apply()
        file(self.root/('sealed-'+self.plan.transaction)/'data/message',b'tampered snapshot')
        with self.assertRaisesRegex(CutoverRefusal,'authenticated journal'):
            self.engine.recover()
        self.assertEqual((self.root/'data/message').read_bytes(),b'candidate migration')

    def test_forged_journal_cannot_change_recovery_direction(self):
        self.driver.fault='migration-crash'
        with self.assertRaises(Interrupted):
            self.apply()
        journal=self.root/'maintenance-history'/(self.plan.transaction+'.json')
        row=read_object(journal)
        row['stamp']='e'*64
        replace_record(journal,row)
        with self.assertRaisesRegex(CutoverRefusal,'journal authentication'):
            self.engine.recover()
        self.assertEqual((self.root/'data/message').read_bytes(),b'candidate migration')

    def test_pending_marker_without_matching_journal_never_starts(self):
        place_record(self.root/'data'/MARKER,{'transaction':'a'*32,'binding':'c'*64})
        with self.assertRaises(CutoverRefusal):
            self.engine.assert_normal_start_allowed()
        with self.assertRaises(FileNotFoundError):
            self.engine.recover()
        self.assertTrue((self.root/'data'/MARKER).is_file())
        self.assert_previous()

    def test_no_restore_follows_unknown_app_slot_or_busy_writer(self):
        self.driver.fault='migration-crash'
        with self.assertRaises(Interrupted):
            self.apply()
        self.driver.fault='foreign-writer'
        with self.assertRaisesRegex(ValueError,'not quiet'):
            self.engine.recover()
        self.assertEqual((self.root/'data/message').read_bytes(),b'candidate migration')
        replace_record(self.root/'current.json',{'release':'f'*64})
        self.driver.fault=None
        with self.assertRaises(FileNotFoundError):
            self.engine.recover()
        self.assertNotIn('old-verified',self.driver.steps)
        self.assertEqual((self.root/'data/message').read_bytes(),b'candidate migration')


class MissingAppsJournalTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-missing-apps-journal-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        for name in ('data', 'config', 'releases'):
            (self.root/name).mkdir(mode=0o700)
        self.driver = SimpleNamespace(root=self.root, data=self.root/'data', config=self.root/'config',
                                      checkpoint=None, slots={'runtime': self.root/'releases/new'})
        enrolled_layout(self.root, create=True)
        volume = SimpleNamespace(identity=lambda fd: [7, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [7, path.lstat().st_ino])
        self.engine = EnrolledCutover(self.driver, b'k'*32, volume, 'a'*64)
        self.tx = uuid.UUID('c'*32)
        self.driver.tx = self.tx.hex
        self.helper = '9'*64+':'+'8'*40
        self.plan = Plan(self.tx.hex, 'a'*64, 'b'*64, *[n*64 for n in '123456'], 32,
                         action='update-apps-absent')

    def write_attempt(self, plan, *, events=None, reason=None, scope_changes=None):
        request = SignedUpdateRequest(plan.action, str(self.tx)+'.json',
                                      (self.root/'incoming', plan.target, self.helper),
                                      (None, plan.previous, self.helper), schema=4)
        scope = {'schema': 3, 'transaction': self.tx.hex, 'action': plan.action,
                 'packages': [list(request.incoming[1:]), list(request.previous[1:])],
                 'selected': {'data': str(self.driver.data), 'config': str(self.driver.config),
                              'zvid': [False, None]}}
        scope.update(scope_changes or {})
        path = self.engine.history/(self.tx.hex+'.scope')
        self.write(path, {'body': scope, 'mac': _scope_mac(self.engine.scope_key, scope)})
        root = self.engine._root_identity()
        approval, stamp = '1'*64, '2'*64
        journal = {'schema': 2, 'plan': plan.__dict__, 'scope': self.engine._directory_scope(), 'root': root,
                   'stamp': stamp, 'approval': approval, 'reason': reason, 'events': events or ['approved'],
                   'binding': digest(canonical([plan.__dict__, root, approval, stamp])),
                   'checkpoint': '3'*64 if events and 'checkpointed' in events else None}
        journal['mac'] = self.engine._journal_mac(journal)
        self.write(self.engine._path(self.tx.hex), journal)
        return request

    def write(self, path, body):
        if path.exists():
            replace_record(path, body)
        else:
            place_record(path, body)

    def test_only_the_enrolled_variant_reader_accepts_either_authenticated_action(self):
        for plan in (self.plan, replace(self.plan, action='place-apps', target=self.plan.previous, migration_bytes=0)):
            with self.subTest(action=plan.action):
                request = self.write_attempt(plan)
                original = self.engine._path(self.tx.hex).read_bytes()
                journal, read_plan = self.engine.read_missing_apps_journal(request)
                self.assertEqual(read_plan, plan)
                self.assertEqual(journal['events'], ['approved'])
                self.assertEqual(self.engine._path(self.tx.hex).read_bytes(), original)
                with self.assertRaises(CutoverRefusal):
                    plan.validate()
                with self.assertRaises(CutoverRefusal):
                    self.engine._read(self.tx.hex)

    def test_equal_ordinary_or_forward_and_placement_with_migration_or_distinct_pins_refuse(self):
        equal = replace(self.plan, target=self.plan.previous)
        with self.assertRaises(CutoverRefusal):
            replace(equal, action='update').validate()
        for plan in (equal, replace(equal, action='place-apps'),
                     replace(self.plan, action='place-apps', migration_bytes=0),
                     replace(self.plan, evidence='7'*64)):
            request = self.write_attempt(plan)
            with self.subTest(plan=plan), self.assertRaises(CutoverRefusal):
                self.engine.read_missing_apps_journal(request)

    def test_journal_requires_exact_request_attempt_pins_scope_action_and_mac(self):
        request = self.write_attempt(self.plan)
        for mismatched in (replace(request, schema=3), replace(request, action='place-apps'),
                           replace(request, receipt=str(uuid.UUID('d'*32))+'.json'),
                           replace(request, previous=(None, self.plan.previous, 'a'*64+':'+'b'*40)),
                           replace(request, incoming=(request.incoming[0], 'e'*64, self.helper))):
            with self.subTest(request=mismatched), self.assertRaises(CutoverRefusal):
                self.engine.read_missing_apps_journal(mismatched)
        request = self.write_attempt(self.plan, scope_changes={'action': 'place-apps'})
        with self.assertRaises(CutoverRefusal):
            self.engine.read_missing_apps_journal(request)
        request = self.write_attempt(self.plan)
        for path in (self.engine._path(self.tx.hex), self.engine.history/(self.tx.hex+'.scope')):
            row = read_object(path)
            self.write(path, {**row, 'mac': '0'*64})
            with self.subTest(path=path.name), self.assertRaises(CutoverRefusal):
                self.engine.read_missing_apps_journal(request)
            self.write(path, row)

    def test_variant_journal_accepts_only_forward_prefix_or_pre_marker_abort(self):
        for events, reason in ((list(FORWARD), 'handoff'), (list(FORWARD[:8]), None),
                               (['approved', 'aborted'], 'space'), (['approved', 'aborted'], 'interrupted'),
                               (['approved', 'aborted'], 'stop')):
            request = self.write_attempt(self.plan, events=events, reason=reason)
            with self.subTest(events=events, reason=reason):
                row, _ = self.engine.read_missing_apps_journal(request)
                self.assertEqual(row['events'], events)
        for events, reason in ((['approved', 'space-checked', 'aborted'], 'space'),
                               (['approved', 'aborted'], 'doors'), (['approved', 'aborted'], None),
                               ([*FORWARD[:8], 'rollback-started'], 'interrupted')):
            request = self.write_attempt(self.plan, events=events, reason=reason)
            with self.subTest(events=events, reason=reason), self.assertRaises(CutoverRefusal):
                self.engine.read_missing_apps_journal(request)

    def test_authenticated_abort_cannot_mask_a_pending_marker(self):
        request = self.write_attempt(self.plan, events=['approved', 'aborted'], reason='interrupted')
        for marker in (self.engine.pending, self.driver.data/MARKER):
            place_record(marker, {'transaction': self.tx.hex})
            with self.subTest(marker=marker.name), self.assertRaises(CutoverRefusal):
                self.engine.read_missing_apps_journal(request)
            self.assertTrue(marker.exists())
            marker.unlink()

    def start_fixture(self):
        plan = self.plan
        request = SignedUpdateRequest(plan.action, str(self.tx)+'.json',
                                      (self.root/'incoming', plan.target, self.helper),
                                      (None, plan.previous, self.helper), schema=4)
        self.driver.slots.update({'controller': self.root/'zeroOS.app', 'viewer': self.root/'ZER0.app'})
        self.driver.receipt = self.engine.history.parent/'publications'/request.receipt
        self.driver.require_custody = nullcontext
        self.driver.incoming = {'releaseID': 'replacement'}
        self.staged = self.root/'.zeroos-stage-fixture'
        self.driver.staged = {'controller': self.staged/'zeroOS.app',
                              'runtime': self.root/'staged-runtime'/'release'}
        self.observed = []
        self.data_path = self.driver.data/'workspace.txt'
        self.data_path.write_bytes(b'owner fixture')
        original = (self.data_path.stat().st_ino, self.data_path.read_bytes())

        def prove(actual_request, actual_plan, approval):
            self.assertEqual((actual_request, actual_plan, approval), (request, plan, '1'*64))
            self.assertEqual((self.data_path.stat().st_ino, self.data_path.read_bytes()), original)
            self.observed.append('proved')

        def stage():
            self.assertTrue((self.engine.history/(self.tx.hex+'.scope')).exists())
            self.assertFalse(self.engine._path(self.tx.hex).exists())
            self.staged.mkdir()
            self.observed.append('staged')
            return self.staged

        def discard(staged):
            self.assertEqual(staged, self.staged)
            self.assertFalse(self.engine.pending.exists())
            self.assertEqual(read_object(self.engine._path(self.tx.hex))['events'], ['approved'])
            staged.rmdir()
            self.observed.append('discarded')

        self.preparation = SimpleNamespace(stamp=canonical({'transaction': plan.transaction, 'token': 'e'*64}),
            verify=Mock(side_effect=prove),
            has_space=Mock(return_value=True), stage=Mock(side_effect=stage), discard=Mock(side_effect=discard))
        self.progress = SimpleNamespace(poll=Mock(return_value=False), close=Mock(), accept=Mock())
        return request

    def run_boundary(self, request):
        return self.engine.run_missing_apps(request, self.plan, '1'*64, self.preparation, self.progress)

    def test_initial_space_or_cancel_writes_no_scope_journal_or_stage(self):
        request = self.start_fixture()
        for cancel, room, reason in ((True, True, 'interrupted'), (False, False, 'space')):
            self.progress.poll.return_value = cancel
            self.preparation.has_space.return_value = room
            with self.subTest(reason=reason):
                result = self.run_boundary(request)
                self.assertEqual((result['state'], result['reason']), ('not-started', reason))
                self.assertEqual(list(self.engine.history.iterdir()), [])
                self.assertFalse(self.engine.pending.exists())
                self.preparation.stage.assert_not_called()

    def test_after_scope_process_loss_holds_without_a_second_staging_or_abort(self):
        request = self.start_fixture()
        self.preparation.stage.side_effect = Interrupted
        with self.assertRaises(Interrupted):
            self.run_boundary(request)
        self.assertTrue((self.engine.history/(self.tx.hex+'.scope')).exists())
        self.assertFalse(self.engine._path(self.tx.hex).exists())
        with self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.preparation.stage.assert_called_once()
        self.preparation.discard.assert_not_called()
        self.progress.accept.assert_not_called()

    def test_reopened_scope_or_stage_holds_even_if_the_new_stream_already_requests_cancel(self):
        request = self.start_fixture()
        self.progress.poll.return_value = True
        scope = self.engine.history/(self.tx.hex+'.scope')
        place_record(scope, {'unverified': True})
        with self.assertRaisesRegex(CutoverRefusal, 'Keep zeroOS closed'):
            self.run_boundary(request)
        self.assertTrue(scope.exists())
        scope.unlink()
        self.staged.mkdir()
        with self.assertRaisesRegex(CutoverRefusal, 'Keep zeroOS closed'):
            self.run_boundary(request)
        self.assertTrue(self.staged.is_dir())
        self.progress.poll.assert_not_called()
        self.preparation.stage.assert_not_called()
        self.preparation.discard.assert_not_called()

    def test_last_poll_aborts_only_after_same_run_stage_is_removed_and_journal_is_durable(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, True]
        def accepted():
            self.assertFalse(self.staged.exists())
            row, _ = self.engine.read_missing_apps_journal(request)
            self.assertEqual(row['events'], ['approved', 'aborted'])
        self.progress.accept.side_effect = accepted
        result = self.run_boundary(request)
        self.assertEqual((result['state'], result['reason']), ('aborted', 'interrupted'))
        self.assertFalse(self.engine.pending.exists())
        self.progress.accept.assert_called_once()
        self.progress.close.assert_not_called()
        self.assertEqual(self.data_path.read_bytes(), b'owner fixture')

    def test_initial_checkpoint_sibling_prevents_offer_consumption_or_staging(self):
        request = self.start_fixture()
        self.progress.poll.return_value = True
        for role, parent in (('data', self.driver.data.parent), ('config', self.driver.config.parent)):
            path = parent/('.zeroos-maintenance-'+self.tx.hex+'-'+role)
            path.mkdir()
            with self.subTest(role=role), self.assertRaises(CutoverRefusal):
                self.run_boundary(request)
            self.assertTrue(path.is_dir())
            self.assertEqual(list(self.engine.history.iterdir()), [])
            self.preparation.stage.assert_not_called()
            self.progress.poll.assert_not_called()
            path.rmdir()

    def test_incomplete_private_disposition_never_publishes_aborted(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, True]
        self.preparation.discard.side_effect = None
        with self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.assertTrue(self.staged.is_dir())
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.progress.accept.assert_not_called()

    def test_checkpoint_scratch_after_cleanup_keeps_approval_open(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, True]
        scratch = self.driver.config.parent/('.zeroos-maintenance-'+self.tx.hex+'-config')
        def discard(staged):
            staged.rmdir()
            scratch.mkdir()
        self.preparation.discard.side_effect = discard
        with self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.assertTrue(scratch.is_dir())
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.progress.accept.assert_not_called()

    def test_known_local_stop_at_last_poll_finishes_the_verified_live_abort(self):
        request = self.start_fixture()
        # This is an ordinary caught interruption in the live observation, before
        # any marker call. The original process, locks, stage and evidence survive.
        from installer_enrolled_cutover import MissingAppsLocalStop
        self.progress.poll.side_effect = [False, MissingAppsLocalStop('disposable local stop')]
        result = self.run_boundary(request)
        self.assertEqual((result['state'], result['reason'], result['stamped']), ('aborted', 'stop', False))
        row = read_object(self.engine._path(self.tx.hex))
        self.assertEqual(row['events'], ['approved', 'aborted'])
        self.assertEqual(row['reason'], 'stop')
        self.assertFalse(self.staged.exists())
        self.assertFalse(self.engine.pending.exists())
        self.progress.accept.assert_not_called()

    def test_last_poll_requires_readable_approved_evidence_before_spending_private_stage(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, True]
        # An unavailable read is sufficient to check call order. No file is changed.
        self.preparation.discard.side_effect = CutoverRefusal('disposable discard observation')
        with patch.object(self.engine, 'read_missing_apps_journal', side_effect=OSError('unavailable receipt')), \
                self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.preparation.discard.assert_not_called()
        self.assertTrue(self.staged.is_dir())
        self.assertFalse(self.engine.pending.exists())
        self.progress.accept.assert_not_called()

    def test_receipt_must_still_match_immediately_before_terminal_write(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, True]
        read = self.engine.read_missing_apps_journal
        observations = []
        def unavailable_after_discard(incoming):
            observations.append(self.staged.exists())
            if not self.staged.exists():
                raise OSError('disposable receipt read unavailable')
            return read(incoming)
        with patch.object(self.engine, 'read_missing_apps_journal', side_effect=unavailable_after_discard), \
                self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.assertEqual(observations, [True, False])
        self.assertEqual(read(request)[0]['events'], ['approved'])
        self.progress.accept.assert_not_called()

    def test_mismatched_approved_row_cannot_select_discard(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, True]
        read = self.engine.read_missing_apps_journal
        def different(incoming):
            row, plan = read(incoming)
            return {**row, 'approval': '2'*64}, plan
        with patch.object(self.engine, 'read_missing_apps_journal', side_effect=different), self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.preparation.discard.assert_not_called()
        self.assertTrue(self.staged.is_dir())
        self.progress.accept.assert_not_called()

    def test_uncertain_last_poll_is_neither_cancel_nor_local_stop(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, InterruptedError('unknown syscall result')]
        with self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.preparation.discard.assert_not_called()
        self.progress.accept.assert_not_called()

    def test_unknown_capacity_remains_held_under_the_original_approval(self):
        request = self.start_fixture()
        self.preparation.has_space.side_effect = [True, OSError('unavailable capacity')]
        with self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.preparation.discard.assert_not_called()
        self.progress.accept.assert_not_called()

    def test_unrecognized_poll_value_never_authorizes_cancel(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, 'unexpected']
        with self.assertRaises(CutoverRefusal):
            self.run_boundary(request)
        self.preparation.discard.assert_not_called()
        self.progress.accept.assert_not_called()

    def test_last_space_shortfall_keeps_approval_if_private_cleanup_cannot_be_proved(self):
        request = self.start_fixture()
        self.preparation.has_space.side_effect = [True, False]
        self.preparation.discard.side_effect = CutoverRefusal('Unsafe replacement')
        with self.assertRaisesRegex(CutoverRefusal, 'Keep zeroOS closed'):
            self.run_boundary(request)
        self.assertTrue(self.staged.is_dir())
        self.assertFalse(self.engine.pending.exists())
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.progress.accept.assert_not_called()

    def test_after_pending_write_never_polls_or_uses_ordinary_recovery(self):
        request = self.start_fixture()
        self.progress.poll.side_effect = [False, False, True]
        self.preparation.has_space.side_effect = [True, True, False]
        with patch.object(self.engine, '_recover', side_effect=AssertionError('ordinary recovery')) as recover:
            with self.assertRaisesRegex(CutoverRefusal, 'Keep zeroOS closed'):
                self.run_boundary(request)
        recover.assert_not_called()
        self.assertTrue(self.engine.pending.is_file())
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.assertEqual(self.progress.poll.call_count, 2)
        self.assertEqual(self.preparation.has_space.call_args_list, [call(True), call(False), call(False)])
        self.progress.close.assert_called_once()
        self.progress.accept.assert_not_called()
        self.preparation.discard.assert_not_called()

    def test_ambiguous_marker_failure_keeps_approved_scope_and_stage(self):
        request = self.start_fixture()
        def uncertain(path, value):
            place_record(path, value)
            if path == self.engine.pending:
                raise OSError('Unknown write result')
        with patch('installer_enrolled_cutover.place_record', side_effect=uncertain):
            with self.assertRaisesRegex(CutoverRefusal, 'Keep zeroOS closed'):
                self.run_boundary(request)
        self.assertTrue(self.engine.pending.is_file())
        self.assertTrue(self.staged.is_dir())
        self.assertEqual(self.engine.read_missing_apps_journal(request)[0]['events'], ['approved'])
        self.preparation.discard.assert_not_called()
        self.progress.accept.assert_not_called()


def tree_state(path):
    """Every entry's kind, bytes digest, inode and modification time, directories included."""
    state={}
    for folder, directories, files in os.walk(path):
        for name in ['.', *directories, *files]:
            entry=Path(folder) if name=='.' else Path(folder)/name
            info=entry.lstat()
            if os.path.islink(entry):
                content=os.readlink(entry)
            elif entry.is_file():
                content=digest(entry.read_bytes())
            else:
                content=None
            state[str(entry.relative_to(path))]=(info.st_mode, info.st_ino, info.st_mtime_ns, content)
    return state


# B3b (lead decision A2): the target AI runtime enters its content-addressed folder before any app move.
APPS_ONLY_FRONTIERS=('approved','space-checked','stopping','old-stopped','quiet-verified','runtime-placing',
                     'runtime-placed','apps-swapping','apps-swapped','maintenance-armed','maintenance-entered','checks-passed','doors-opening',
                     'doors-open','committed')


class AppsOnlyCutoverTests(unittest.TestCase):
    """B2: the 205 apps-only Update never writes, copies or restores household data."""

    def setUp(self):
        base=CutoverTests('test_commit_and_replay_refusal')
        base.setUp()
        self.addCleanup(base.doCleanups)
        self.root, self.driver, self.key, self.shas=base.root, base.driver, base.key, base.shas
        (self.root/'data/nested').mkdir(mode=0o700)
        file(self.root/'data/nested/record',b'nested household record')
        os.symlink('message',self.root/'data/link')
        self.engine=self.make_engine()
        self.plan=Plan('d'*32,*self.shas,*['1'*64,'2'*64,'3'*64,'4'*64,'a'*64,'b'*64],0,action='update-apps')
        self.grant=grant_for_fixture(self.root,self.plan,self.key)
        self.data_before=tree_state(self.root/'data')
        self.config_before=tree_state(self.root/'config')
        previous_start=patch.object(maintenance_engine.Cutover,'_check_previous_start',
                                    side_effect=AssertionError('the old API must not start'))
        self.previous_start=previous_start.start()
        self.addCleanup(previous_start.stop)

    def make_engine(self):
        def no_checkpoint(*_args):
            raise AssertionError('The apps-only update must not prepare a data checkpoint.')
        return maintenance_engine.DisposableAppsOnlyCutover(self.root,self.driver,no_checkpoint,receipt_key=self.key)

    def apply(self):
        return self.engine.run(self.plan,self.grant,self.key)

    @property
    def control_stamp(self):
        return self.root/'doors'/('.zeroos-maintenance-door-'+self.plan.transaction)

    def assert_household_untouched(self):
        self.assertEqual(tree_state(self.root/'data'),self.data_before)
        self.assertEqual(tree_state(self.root/'config'),self.config_before)
        self.assertEqual([path.name for path in self.root.iterdir() if path.name.startswith('.zeroos-maintenance-')],[])
        self.assertEqual([path.name for path in self.root.iterdir() if path.name.startswith('sealed-')],[])
        self.assertFalse((self.root/'data'/MARKER).exists())
        self.previous_start.assert_not_called()

    def assert_previous_selected(self):
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[0]})

    def assert_off(self):
        self.assertFalse(self.driver.running)
        self.assertFalse(self.driver.old_running)

    def test_plan_grammar_is_separate_from_the_legacy_update(self):
        self.plan.validate_update_apps()
        with self.assertRaises(CutoverRefusal):
            self.plan.validate()
        legacy=replace(self.plan,action='update')
        legacy.validate()
        for changed in (legacy, replace(self.plan,migration_bytes=1), replace(self.plan,evidence='e'*64),
                        replace(self.plan,target=self.plan.previous)):
            with self.subTest(plan=changed), self.assertRaises(CutoverRefusal):
                changed.validate_update_apps()
        self.assertEqual(maintenance_engine.APPS_ONLY_FORWARD,APPS_ONLY_FRONTIERS)
        self.assertEqual(maintenance_engine.APPS_ONLY_REVERSE,('rollback-started','apps-restored','old-verified','rolled-back'))
        self.assertNotIn('checkpoint-pending',maintenance_engine.APPS_ONLY_FORWARD)
        self.assertEqual(FORWARD[5:7],('checkpoint-pending','checkpointed'))

    def test_commit_writes_no_checkpoint_marker_or_stamp_in_household_data(self):
        result=self.apply()
        self.assertEqual((result['state'],result['stamped'],result['reason']),('committed',True,None))
        self.assertEqual(result['events'],list(APPS_ONLY_FRONTIERS))
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})
        self.assertTrue(self.control_stamp.is_file())
        self.assertFalse((self.root/'pending.json').exists())
        self.assertNotIn('migrate',self.driver.steps)
        self.assertEqual(self.driver.steps.count('apps-space'),2)
        self.assert_household_untouched()
        self.assert_off()
        self.engine.assert_normal_start_allowed()
        self.assertEqual(self.engine.recover(self.plan.transaction),result)
        with self.assertRaises(CutoverRefusal):
            self.apply()
        self.assert_household_untouched()

    def test_space_shortfall_refuses_before_stopping_or_any_move(self):
        self.driver.fault='apps-space'
        with patch.object(self.engine,'_select',side_effect=AssertionError('moved')):
            result=self.apply()
        self.assertEqual((result['state'],result['reason'],result['events']),('aborted','space',['approved','aborted']))
        self.assertEqual(self.driver.steps,['apps-space'])
        self.assertTrue(self.driver.old_running)
        self.assert_previous_selected()
        self.assertFalse(self.control_stamp.exists())
        self.assertFalse((self.root/'pending.json').exists())
        self.assert_household_untouched()

    def test_space_shortfall_after_clean_off_aborts_before_the_first_move(self):
        self.driver.fault='apps-space-after-stop'
        with patch.object(self.engine,'_select',side_effect=AssertionError('moved')):
            result=self.apply()
        self.assertEqual((result['state'],result['reason']),('aborted','space'))
        self.assertEqual(result['events'],[*APPS_ONLY_FRONTIERS[:5],'aborted'])
        self.assert_previous_selected()
        self.assert_off()
        self.assertFalse((self.root/'pending.json').exists())
        self.assert_household_untouched()

    def test_restricted_check_failures_roll_back_apps_only_and_end_off(self):
        for fault,reason in (('start-failed','start'),('proof','attestation'),('witness-change','attestation')):
            with self.subTest(fault=fault):
                self.setUp()
                self.driver.fault=fault
                result=self.apply()
                self.assertEqual((result['state'],result['reason'],result['stamped']),('rolled-back',reason,False))
                self.assertEqual(result['events'][-4:],['rollback-started','apps-restored','old-verified','rolled-back'])
                self.assertNotIn('data-restored',result['events'])
                self.assertNotIn('data-restored',self.driver.steps)
                self.assert_previous_selected()
                self.assert_off()
                self.assertFalse(self.control_stamp.exists())
                self.assertFalse((self.root/'pending.json').exists())
                self.assert_household_untouched()
                self.assertEqual(self.engine.recover(self.plan.transaction),result)
                self.engine.assert_normal_start_allowed()

    def interrupt_at(self, frontier):
        advance=type(self.engine)._advance

        def interrupt(engine, record, stage, *args, **kwargs):
            advance(engine, record, stage, *args, **kwargs)
            if stage==frontier:
                raise Interrupted()

        place=maintenance_engine.place_record

        def place_then_interrupt(path, value):
            place(path, value)
            if frontier=='approved' and path.parent==self.root/'maintenance-history':
                raise Interrupted()

        with patch.object(type(self.engine),'_advance',interrupt), \
                patch.object(maintenance_engine,'place_record',place_then_interrupt):
            with self.assertRaises(Interrupted):
                self.apply()

    def test_crash_at_every_frontier_recovers_apps_only_idempotently(self):
        forward_from=APPS_ONLY_FRONTIERS.index('doors-open')
        for frontier in (*APPS_ONLY_FRONTIERS,'rollback-started','apps-restored','old-verified'):
            with self.subTest(frontier=frontier):
                self.setUp()
                if frontier in ('rollback-started','apps-restored','old-verified'):
                    self.driver.fault='proof'
                self.interrupt_at(frontier)
                self.assertEqual(self.engine.report(self.plan.transaction)['state'],frontier)
                with self.assertRaises(CutoverRefusal):
                    self.engine.assert_normal_start_allowed()
                # A new process observes the same durable state. Both service owners died with the old one.
                self.driver.running=False
                self.driver.old_running=False
                steps=len(self.driver.steps)
                self.engine=self.make_engine()
                first=self.engine.recover()
                index=APPS_ONLY_FRONTIERS.index(frontier) if frontier in APPS_ONLY_FRONTIERS else None
                if index is not None and index>=forward_from:
                    self.assertEqual(first['state'],'committed')
                    self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})
                elif index is not None and index<APPS_ONLY_FRONTIERS.index('apps-swapping'):
                    self.assertEqual(first['state'],'aborted')
                    self.assertNotIn('rollback-started',first['events'])
                    self.assert_previous_selected()
                else:
                    self.assertEqual(first['state'],'rolled-back')
                    self.assertEqual(first['events'][-1:],['rolled-back'])
                    self.assertNotIn('data-restored',first['events'])
                    self.assert_previous_selected()
                self.assertNotIn('closed',self.driver.steps[steps:])
                self.assert_off()
                self.assertFalse((self.root/'pending.json').exists())
                self.assert_household_untouched()
                self.assertEqual(self.make_engine().recover(self.plan.transaction),first)
                self.make_engine().assert_normal_start_allowed()

    def test_control_stamp_decides_direction_and_a_household_stamp_is_ignored(self):
        def stamp_then_crash(driver, attestation):
            file(driver.stamp_path,driver.stamp)
            raise Interrupted()

        with patch.object(Driver,'open',stamp_then_crash):
            with self.assertRaises(Interrupted):
                self.apply()
        self.assertEqual(self.driver.stamp_path,self.control_stamp)
        self.driver.running=False
        self.assertEqual(self.make_engine().recover()['state'],'committed')
        self.assert_household_untouched()

        self.setUp()
        with patch.object(Driver,'open',side_effect=Interrupted()):
            with self.assertRaises(Interrupted):
                self.apply()
        household=self.root/'data'/('.zeroos-maintenance-door-'+self.plan.transaction)
        file(household,self.driver.stamp)
        self.driver.running=False
        result=self.make_engine().recover()
        self.assertEqual((result['state'],result['stamped']),('rolled-back',False))
        self.assert_previous_selected()
        self.assertEqual(household.read_bytes(),self.driver.stamp)

    def test_preexisting_control_stamp_refuses_before_stopping(self):
        (self.root/'doors').mkdir(mode=0o700)
        file(self.control_stamp,b'would be stale')
        with self.assertRaisesRegex(CutoverRefusal,'unknown open stamp'):
            self.apply()
        self.assertEqual(self.driver.steps,[])
        self.assertFalse((self.root/'maintenance-history').exists())

    def test_foreign_pending_record_or_legacy_journal_is_refused(self):
        place_record(self.root/'pending.json',{'scope':'disposable-maintenance-v1','transaction':'a'*32,'binding':'c'*64})
        with self.assertRaises(CutoverRefusal):
            self.apply()
        self.assertEqual(self.driver.steps,[])
        self.assertFalse((self.root/'maintenance-history').exists())
        (self.root/'pending.json').unlink()

        legacy_plan=Plan('e'*32,*self.shas,*['1'*64,'2'*64,'3'*64,'4'*64,'a'*64,'b'*64],100)
        legacy=DisposableCutover(self.root,self.driver,lambda root,tx:FixtureCheckpoint(self.driver,root,tx),
                                 receipt_key=self.key)
        self.driver.fault='migration-crash'
        with self.assertRaises(Interrupted):
            legacy.run(legacy_plan,grant_for_fixture(self.root,legacy_plan,self.key),self.key)
        self.driver.fault=None
        self.driver.running=False
        pending=(self.root/'pending.json').read_bytes()
        steps=list(self.driver.steps)
        for transaction in (None,legacy_plan.transaction):
            with self.subTest(transaction=transaction), self.assertRaises(CutoverRefusal):
                self.make_engine().recover(transaction)
        self.assertEqual((self.root/'pending.json').read_bytes(),pending)
        self.assertEqual(self.driver.steps,steps)
        self.assertEqual(legacy.report(legacy_plan.transaction)['state'],'apps-swapped')

    def test_pending_record_of_another_transaction_blocks_apps_only_recovery(self):
        self.interrupt_at('apps-swapped')
        replace_record(self.root/'pending.json',{'scope':'disposable-maintenance-v1','transaction':'a'*32,'binding':'c'*64})
        self.driver.running=False
        with self.assertRaisesRegex(CutoverRefusal,'Another or unknown'):
            self.make_engine().recover(self.plan.transaction)
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})

    def test_legacy_engine_never_adopts_an_apps_only_journal(self):
        self.interrupt_at('apps-swapped')
        legacy=DisposableCutover(self.root,self.driver,lambda root,tx:FixtureCheckpoint(self.driver,root,tx),
                                 receipt_key=self.key)
        with self.assertRaises(CutoverRefusal):
            legacy.recover(self.plan.transaction)
        self.assertEqual(read_object(self.root/'current.json'),{'release':self.shas[1]})
        self.assert_household_untouched()

    def test_legacy_census_reads_settled_apps_only_journals_without_adopting_them(self):
        """Review C1: a settled apps-only journal must not block every later normal start or update."""
        legacy=lambda: DisposableCutover(self.root,self.driver,lambda root,tx:FixtureCheckpoint(self.driver,root,tx),
                                         receipt_key=self.key)
        self.assertEqual(self.apply()['state'],'committed')
        legacy().assert_normal_start_allowed()
        with self.assertRaises(CutoverRefusal):
            legacy().recover(self.plan.transaction)
        self.setUp()
        self.driver.fault='proof'
        self.assertEqual(self.apply()['state'],'rolled-back')
        legacy().assert_normal_start_allowed()
        self.setUp()
        self.interrupt_at('apps-swapped')
        with self.assertRaises(CutoverRefusal):
            legacy().assert_normal_start_allowed()

    def test_census_refuses_a_settled_journal_of_another_maintenance_root(self):
        """Review R4 (mutant M16): a settled journal binds its maintenance root in either grammar."""
        legacy=DisposableCutover(self.root,self.driver,lambda root,tx:FixtureCheckpoint(self.driver,root,tx),
                                 receipt_key=self.key)
        self.assertEqual(self.apply()['state'],'committed')
        for engine in (self.make_engine(),legacy):
            engine.assert_normal_start_allowed()
            with self.subTest(engine=type(engine).__name__), \
                    patch.object(engine,'_root_identity',return_value=[1,1]), self.assertRaises(CutoverRefusal):
                engine.assert_normal_start_allowed()

    def test_scope_record_spends_the_transaction_before_its_journal(self):
        """Review R4 (mutant M21): a loss after the scope record leaves no journal without a scope."""
        journal=self.root/'maintenance-history'/(self.plan.transaction+'.json')
        seen=[]

        def publish(plan,placement):
            seen.append(journal.exists())
            raise Interrupted()

        with patch.object(self.engine,'_publish_apps_scope',side_effect=publish), self.assertRaises(Interrupted):
            self.apply()
        self.assertEqual(seen,[False])
        self.assertFalse(journal.exists())
        self.assertFalse((self.root/'pending.json').exists())
        self.assertEqual(self.driver.steps,[])
        self.assert_previous_selected()
        self.assert_household_untouched()

    def test_journal_grammar_refuses_states_recovery_never_writes(self):
        """Review C4: no abort after the first move; no rollback before it."""
        grammar=maintenance_engine._validate_apps_only_events
        swap=APPS_ONLY_FRONTIERS.index('apps-swapping')
        for end in range(1,swap+1):
            grammar([*APPS_ONLY_FRONTIERS[:end],'aborted'])
        for end in range(swap+1,len(APPS_ONLY_FRONTIERS)+1):
            with self.subTest(aborted_after=APPS_ONLY_FRONTIERS[end-1]), self.assertRaises(CutoverRefusal):
                grammar([*APPS_ONLY_FRONTIERS[:end],'aborted'])
        for end in range(1,swap+1):
            with self.subTest(rollback_after=APPS_ONLY_FRONTIERS[end-1]), self.assertRaises(CutoverRefusal):
                grammar([*APPS_ONLY_FRONTIERS[:end],'rollback-started'])
        for end in range(swap+1,APPS_ONLY_FRONTIERS.index('doors-opening')+2):
            grammar([*APPS_ONLY_FRONTIERS[:end],*maintenance_engine.APPS_ONLY_REVERSE])
        with self.assertRaises(CutoverRefusal):
            grammar([*APPS_ONLY_FRONTIERS,'rollback-started'])

    def test_changed_selector_before_the_first_move_refuses_recovery(self):
        """Review C5: before apps-swapping only the previous release can be selected."""
        for frontier in APPS_ONLY_FRONTIERS[:APPS_ONLY_FRONTIERS.index('apps-swapping')]:
            with self.subTest(frontier=frontier):
                self.setUp()
                self.interrupt_at(frontier)
                self.driver.running=False
                self.driver.old_running=False
                replace_record(self.root/'current.json',{'release':self.shas[1]})
                journal=(self.root/'maintenance-history'/(self.plan.transaction+'.json')).read_bytes()
                pending=(self.root/'pending.json').exists()
                with self.assertRaisesRegex(CutoverRefusal,'unexpected app change'):
                    self.make_engine().recover(self.plan.transaction)
                self.assertEqual((self.root/'maintenance-history'/(self.plan.transaction+'.json')).read_bytes(),journal)
                self.assertEqual((self.root/'pending.json').exists(),pending)
                self.assert_household_untouched()

    def test_production_classes_use_the_apps_only_owner(self):
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        for name in ('run','_recover','_clear','_pending_commit'):
            self.assertIs(getattr(EnrolledAppsOnlyCutover,name),getattr(maintenance_engine.AppsOnlyCutover,name))
        # B3: every engine, recovery or history reader, finds an update-apps stamp in control storage.
        self.assertIs(EnrolledAppsOnlyCutover._stamp_path,maintenance_engine.Cutover._stamp_path)
        self.assertTrue(issubclass(EnrolledAppsOnlyCutover,EnrolledCutover))
        self.assertIs(EnrolledCutover.run,maintenance_engine.Cutover.run)


class AppsOnlyProductionPortTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory(dir='/private/tmp',prefix='zeroos-maintenance-test-port-')
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name).resolve()
        self.plan=Plan('d'*32,'1'*64,'2'*64,*['3'*64,'4'*64,'5'*64,'6'*64,'a'*64,'b'*64],0,action='update-apps')

    def test_closed_stage_publishes_the_stamp_only_in_the_control_directory(self):
        from installer_production_issuer import ClosedStage
        data, doors=self.root/'data', self.root/'doors'
        for folder in (data,doors):
            folder.mkdir(mode=0o700)
        owner=SimpleNamespace(data=data,facts=lambda: self.plan.facts)
        controller=Mock()
        controller.check.return_value=True
        api=Mock()
        api.closed.return_value=True
        stamp=b'{"exact":"stamp"}\n'
        stage=ClosedStage(owner,controller,api,self.plan,stamp,door=doors)
        proof=stage.challenge(self.plan.facts)
        self.assertEqual(stage.open(proof),digest(stamp))
        self.assertEqual((doors/('.zeroos-maintenance-door-'+self.plan.transaction)).read_bytes(),stamp)
        self.assertEqual(list(data.iterdir()),[])
        controller.verify_stamp_before_publication.assert_called_once_with(stamp)

    def test_three_generation_space_check_budgets_the_staged_generation(self):
        import installer_production_issuer as issuer
        staged={}
        for role in ('runtime','controller','viewer'):
            folder=self.root/('staged-'+role)
            folder.mkdir()
            file(folder/'payload',b'x'*65536)
            staged[role]=folder
        staged['inventory']=self.root/'staged-inventory.json'
        file(staged['inventory'],b'{}')
        staged['zvid']=self.root/'absent-zvid.app'
        # B4a: the space rule also looks for this transaction's private runtime copy (absent here).
        driver=SimpleNamespace(staged=staged,root=self.root/'no-support'/'zeroOS',tx=self.plan.transaction)
        Usage=lambda free: SimpleNamespace(total=2**40,used=0,free=free)
        with patch.object(issuer.shutil,'disk_usage',return_value=Usage(2**40)) as usage:
            issuer.InstalledDriver.check_apps_space(driver,self.plan)
        self.assertTrue(usage.called)
        with patch.object(issuer.shutil,'disk_usage',return_value=Usage(4096)):
            with self.assertRaisesRegex(CutoverRefusal,'not enough space'):
                issuer.InstalledDriver.check_apps_space(driver,self.plan)
        with patch.object(issuer.shutil,'disk_usage',return_value=Usage(2**40)):
            with self.assertRaises(CutoverRefusal):
                issuer.InstalledDriver.check_apps_space(driver,replace(self.plan,migration_bytes=1))
            with self.assertRaises(CutoverRefusal):
                issuer.InstalledDriver.check_apps_space(driver,replace(self.plan,action='update'))

    def test_space_check_refuses_when_a_required_staged_part_is_missing(self):
        """Review C6: every required part of the new generation must be staged; only ZVID is optional."""
        import installer_production_issuer as issuer
        staged={}
        for role in ('runtime','controller','viewer'):
            folder=self.root/('staged-'+role)
            folder.mkdir()
            file(folder/'payload',b'x'*4096)
            staged[role]=folder
        staged['inventory']=self.root/'staged-inventory.json'
        file(staged['inventory'],b'{}')
        staged['zvid']=self.root/'absent-zvid.app'
        Usage=lambda free: SimpleNamespace(total=2**40,used=0,free=free)
        with patch.object(issuer.shutil,'disk_usage',return_value=Usage(2**40)):
            issuer.InstalledDriver.check_apps_space(SimpleNamespace(staged=staged,root=self.root/'no-support'/'zeroOS',tx=self.plan.transaction),self.plan)
            for role in ('runtime','controller','viewer','inventory'):
                with self.subTest(missing=role), self.assertRaises(CutoverRefusal):
                    absent={**staged,role:self.root/('absent-'+role)}
                    issuer.InstalledDriver.check_apps_space(SimpleNamespace(staged=absent,root=self.root/'no-support'/'zeroOS',tx=self.plan.transaction),self.plan)
            with self.assertRaises(CutoverRefusal):
                issuer.InstalledDriver.check_apps_space(SimpleNamespace(staged={},root=self.root/'no-support'/'zeroOS',tx=self.plan.transaction),self.plan)


if __name__=='__main__':
    unittest.main()
