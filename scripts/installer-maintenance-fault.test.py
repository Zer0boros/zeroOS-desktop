"""Focused checks behind the explicit native disposable journal matrix."""
import os
from pathlib import Path
import signal
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import installer_maintenance_engine as journal
import installer_maintenance_fault_fixture as fault
from installer_maintenance_transport import Process


class FaultFixtureTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory(prefix='zeroos-maintenance-test-fault-',dir='/private/tmp')
        self.addCleanup(directory.cleanup)
        self.root=Path(directory.name)
        self.transaction='a'*32
        self.key=b'x'*32

    def test_matrix_uses_the_exact_known_forward_stamp_and_reverse_boundaries(self):
        self.assertEqual(fault.FRONTIERS,(*journal.FORWARD,'stamp-before-ack',*journal.REVERSE))
        self.assertEqual(len(fault.FRONTIERS),len(set(fault.FRONTIERS)))
        self.assertEqual(fault.stage_fault('crash:data-restored'),'broken-target')
        self.assertEqual(fault.stage_fault('crash:doors-opening'),'opened')
        self.assertEqual(fault.stage_fault('crash:stamp-before-ack'),'crash-stamp-before-ack')
        self.assertEqual(fault.stage_fault('owner-killed'),'owner-killed')
        with self.assertRaisesRegex(ValueError,'Unknown disposable journal fault'):
            fault.crash_frontier('crash:not-a-boundary')

    def test_kill_hooks_observe_published_journal_before_interruption(self):
        receipt=self.root/'journal.json'
        plan=SimpleNamespace(transaction=self.transaction)

        def run(_plan,_grant,_key):
            journal.place_record(receipt,{'event':'approved'})
            owner._advance({},'space-checked')

        def advance(_record,stage):
            journal.replace_record(receipt,{'event':stage})

        owner=SimpleNamespace(_advance=advance,_path=lambda _tx:receipt,run=run)
        for boundary in ('approved','space-checked'):
            with self.subTest(boundary=boundary):
                def kill(pid,sig):
                    self.assertEqual((pid,sig),(os.getpid(),signal.SIGKILL))
                    self.assertEqual(journal.read_object(receipt),{'event':boundary})
                    raise InterruptedError()
                with patch.object(fault.os,'kill',side_effect=kill) as interrupted:
                    with self.assertRaises(InterruptedError):
                        fault.run_until_interrupted(owner,plan,{},self.key,boundary)
                    interrupted.assert_called_once()
                receipt.unlink()

    def test_process_receipt_requires_matching_root_scope_exact_roles_and_mac(self):
        old=Process(12345,os.getuid(),(123,456),'/path/to/test-node',12345,12345)
        writer=Process(23456,os.getuid(),(234,567),'/path/to/test-writer',23456,23456)
        name=fault.PROCESS_RECEIPTS[0]
        fault.keep_processes(self.root,name,self.transaction,self.key,
                             old=fault.process_record(old,54321),writer=fault.process_record(writer))
        self.assertEqual(fault.read_processes(self.root,name,self.transaction,self.key),
                         {'old':(old,54321),'writer':(writer,None)})
        for mismatch,key in (('b'*32,self.key),(self.transaction,b'z'*32)):
            with self.assertRaises(journal.CutoverRefusal):
                fault.read_processes(self.root,name,mismatch,key)
        doc=journal.read_object(self.root/name)
        doc['body']['roles']['old']['start'][0]+=1
        journal.replace_record(self.root/name,doc)
        with self.assertRaises(journal.CutoverRefusal):
            fault.read_processes(self.root,name,self.transaction,self.key)

    def test_retirement_refuses_changed_birth_facts_without_signaling(self):
        prior=Process(12345,os.getuid(),(123,456),'/path/to/test-node',12345,12345)
        changed=Process(prior.pid,prior.uid,(123,457),prior.executable,prior.group,prior.session)
        with patch.object(fault,'group_gone',return_value=False), \
                patch.object(fault,'inspect_process',side_effect=[prior,changed]), \
                patch.object(fault,'listener_owned',return_value=True), \
                patch.object(fault.os,'killpg') as signal_group:
            with self.assertRaisesRegex(journal.CutoverRefusal,'changed before retirement'):
                fault.retire_prior(prior,54321)
            signal_group.assert_not_called()


if __name__=='__main__':
    unittest.main()
