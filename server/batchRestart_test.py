"""batch-failure-2 (CR batch-failure-1 LOWs 1-4): the batch scheduler (ZEROOS_PARALLEL_REPLIES=auto only; the flag stays
OFF by default) never strands a member when a settle raises, re-raises interpreter-level exits after its cleanup, and a
scheduler that stopped ends the worker process AFTER every member's failed reply is on the pipe, so Node starts a fresh
worker for the next reply. No model, no MLX, no network (fakes from mlxBatchWorker_test).

LOW 1: on_stopped / WorkerProtocol.batch_stopped (exit 70) after a loop escape; never on a normal close or on a plain
engine failure (that one still recovers in-process with a fresh engine). LOW 2: a raising settle inside _fail_all cannot
stop the others from being failed. LOW 3: KeyboardInterrupt / SystemExit are re-raised after the cleanup; an ordinary
Exception is not (type-only log). LOW 4: direct injections for an engine.remove raise and a settle raise inside the
stop cleanup."""
import io
import json
import sys
import threading
import types
import unittest
from unittest.mock import patch

import mlxBatchWorker_test as bw  # noqa: E402  (installs the model-import block and the BatchGenerator fake)
import mlxBatchScheduler
import mlxWorkerProtocol
from mlxBatchScheduler import BatchScheduler

SENTINEL = 'SENTINEL-raw-engine-text-7f3a Metal OOM at 0xdeadbeef'
COPY = "Chat isn't working. Contact your Admin."


def fixed():
    return {'ok': False, 'error': mlxBatchScheduler.BATCH_FAILED_COPY, 'code': mlxBatchScheduler.BATCH_FAILED_CODE}


class Recorder:
    def __init__(self, raise_on=()):
        self.settled, self.cond, self.raise_on, self.events = [], threading.Condition(), set(raise_on), []

    def settle(self, identity, cancelled, result):
        with self.cond:
            self.settled.append((identity, result))
            self.events.append(('settled', identity))
            self.cond.notify_all()
        if identity in self.raise_on:
            raise OSError(SENTINEL)

    def stopped(self):
        with self.cond:
            self.events.append(('stopped', None))
            self.cond.notify_all()

    def wait(self, predicate, timeout=5):
        with self.cond:
            assert self.cond.wait_for(lambda: predicate(self), timeout=timeout), (self.settled, self.events)
            return dict(self.settled)


def queued_then_started(scheduler, *names):
    """Queue every member BEFORE the loop thread starts, so they are all admitted before the first engine step."""
    scheduler.thread = threading.current_thread()   # join() only queues
    for name in names:
        scheduler.join(name, {'name': name}, threading.Event())
    scheduler.thread = threading.Thread(target=scheduler.run, name='mlx-batch-test', daemon=True)
    scheduler.thread.start()


def prepare(request):
    return ([ord(request['name'][0])], 1000, None)


def long_or_short(prompt):
    return [1, bw.EOS] if prompt[0] == ord('f') else [1] * 1000


class FailAllSettleTests(unittest.TestCase):
    """LOW 2."""
    def test_a_raising_settle_inside_fail_all_still_fails_every_other_member(self):
        rec = Recorder(raise_on={'id0'})
        def factory():
            engine = bw.FakeBatchGenerator(lambda prompt: [1] * 1000)
            def boom():
                raise RuntimeError(SENTINEL)
            engine.next = boom
            return engine
        scheduler = BatchScheduler(factory, prepare, lambda m, r: {'ok': True}, rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        queued_then_started(scheduler, 'id0', 'id1', 'id2')
        settled = rec.wait(lambda r: len(r.settled) >= 3)
        self.assertEqual(settled, {'id0': fixed(), 'id1': fixed(), 'id2': fixed()})
        self.assertNotIn('SENTINEL', json.dumps(rec.settled))
        scheduler.thread.join(5)
        self.assertTrue(scheduler.closed, 'a settle that cannot publish is still fatal for the loop')


class EngineRemoveTests(unittest.TestCase):
    """LOW 4: engine.remove raising (a Stop being applied) fails every member with the fixed result; it does not close
    the scheduler, and the next join gets a fresh engine."""
    def test_a_failing_engine_remove_fails_every_member_and_a_fresh_engine_serves_the_next(self):
        rec = Recorder()
        engines = []
        def factory():
            engine = bw.FakeBatchGenerator(lambda prompt: [1, 2, bw.EOS] if prompt[0] == ord('n') else [1] * 1000)
            if not engines:
                def remove(uids):
                    raise RuntimeError(SENTINEL)
                engine.remove = remove
            engines.append(engine)
            return engine
        scheduler = BatchScheduler(factory, prepare, lambda m, r: {'ok': True, 'text': 'next'}, rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        stop_a = threading.Event()
        scheduler.thread = threading.current_thread()
        scheduler.join('a', {'name': 'a'}, stop_a)
        scheduler.join('b', {'name': 'b'}, threading.Event())
        # Stop 'a' once both are admitted (inside the engine insert of 'b'), so the first loop pass applies it
        original_insert = bw.FakeBatchGenerator.insert
        def insert(engine, prompts, *args, **kwargs):
            uids = original_insert(engine, prompts, *args, **kwargs)
            if engine.uid_count == 2:
                stop_a.set()
            return uids
        patcher = patch.object(bw.FakeBatchGenerator, 'insert', insert)
        patcher.start()
        self.addCleanup(patcher.stop)
        scheduler.thread = threading.Thread(target=scheduler.run, daemon=True)
        scheduler.thread.start()
        settled = rec.wait(lambda r: len(r.settled) >= 2)
        self.assertEqual(settled, {'a': fixed(), 'b': fixed()})
        self.assertNotIn('SENTINEL', json.dumps(rec.settled))
        self.assertTrue(engines[0].closed, 'the failed engine is dropped')
        self.assertFalse(scheduler.closed, 'an engine failure is not a loop escape')
        scheduler.join('n', {'name': 'n'}, threading.Event())
        settled = rec.wait(lambda r: len(r.settled) >= 3)
        self.assertEqual(settled['n'], {'ok': True, 'text': 'next'})
        self.assertEqual(len(engines), 2)


class StopCleanupSettleTests(unittest.TestCase):
    """LOW 4: a settle that raises AGAIN inside the stop cleanup cannot strand the members after it."""
    def test_a_settle_raising_inside_the_stop_cleanup_still_fails_the_rest(self):
        rec = Recorder(raise_on={'first', 'second'})
        engine = bw.FakeBatchGenerator(long_or_short)
        scheduler = BatchScheduler(lambda: engine, prepare, lambda m, r: {'ok': True}, rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        queued_then_started(scheduler, 'second', 'third', 'first')
        settled = rec.wait(lambda r: len(r.settled) >= 3)
        self.assertEqual(settled['second'], fixed())
        self.assertEqual(settled['third'], fixed(), 'the member after the raising settle is still failed')
        scheduler.thread.join(5)
        self.assertTrue(scheduler.closed)
        self.assertNotIn('SENTINEL', json.dumps(rec.settled))


def synchronous(engine, rec, **kwargs):
    """A scheduler whose loop the test runs on its own thread (run() called directly), so the escape is observable."""
    scheduler = BatchScheduler(lambda: engine, prepare, lambda m, r: {'ok': True}, rec.settle, lambda *a: None, **kwargs)
    scheduler.thread = threading.current_thread()   # join() then only queues; no loop thread is started
    return scheduler


class ReRaiseTests(unittest.TestCase):
    """LOW 3."""
    def test_keyboard_interrupt_and_system_exit_are_re_raised_after_every_member_is_failed(self):
        for kind in (KeyboardInterrupt, SystemExit):
            with self.subTest(kind=kind.__name__):
                rec = Recorder()
                engine = bw.FakeBatchGenerator(lambda prompt: [1] * 1000)
                def interrupt():
                    raise kind()
                engine.next = interrupt
                scheduler = synchronous(engine, rec)
                scheduler.join('a', {'name': 'a'}, threading.Event())
                scheduler.join('b', {'name': 'b'}, threading.Event())
                with patch.object(sys, 'stderr', io.StringIO()):
                    with self.assertRaises(kind):
                        scheduler.run()
                self.assertEqual(dict(rec.settled), {'a': fixed(), 'b': fixed()}, 'cleanup ran before the re-raise')
                self.assertTrue(scheduler.closed)
                self.assertTrue(engine.closed)

    def test_an_ordinary_exception_is_not_re_raised_and_only_its_type_is_logged(self):
        rec = Recorder()
        engine = bw.FakeBatchGenerator(lambda prompt: [1] * 1000)
        engine.next = lambda: ([], [types.SimpleNamespace(uid=0, token=SENTINEL, finish_reason=None)])  # int() raises
        scheduler = synchronous(engine, rec)
        scheduler.join('a', {'name': 'a'}, threading.Event())
        err = io.StringIO()
        with patch.object(sys, 'stderr', err):
            scheduler.run()   # returns: a daemon thread's Exception is not re-raised (members failed, worker exits)
        self.assertEqual(dict(rec.settled), {'a': fixed()})
        self.assertIn('[mlx-batch] scheduler stopped: ValueError', err.getvalue())
        self.assertNotIn('SENTINEL', err.getvalue())


class OnStoppedTests(unittest.TestCase):
    """LOW 1 (scheduler side)."""
    def test_on_stopped_runs_once_after_every_member_is_settled(self):
        rec = Recorder(raise_on={'first'})
        engine = bw.FakeBatchGenerator(long_or_short)
        scheduler = BatchScheduler(lambda: engine, prepare, lambda m, r: {'ok': True}, rec.settle, lambda *a: None,
                                   on_stopped=rec.stopped)
        self.addCleanup(scheduler.close)
        scheduler.join('second', {'name': 'second'}, threading.Event())
        scheduler.join('first', {'name': 'first'}, threading.Event())
        rec.wait(lambda r: ('stopped', None) in r.events)
        scheduler.thread.join(5)
        self.assertEqual(rec.events[-1], ('stopped', None))
        self.assertEqual(sorted(e for e in rec.events if e[0] == 'settled'), [('settled', 'first'), ('settled', 'second')])
        self.assertEqual(rec.events.count(('stopped', None)), 1)

    def test_on_stopped_is_not_called_on_a_normal_close_or_a_plain_engine_failure(self):
        rec = Recorder()
        engines = []
        def factory():
            engine = bw.FakeBatchGenerator(lambda prompt: [1, 2, bw.EOS])
            if not engines:
                engine.fail_on_step = 1
            engines.append(engine)
            return engine
        scheduler = BatchScheduler(factory, prepare, lambda m, r: {'ok': True, 'text': 'ok'}, rec.settle,
                                   lambda *a: None, on_stopped=rec.stopped)
        scheduler.join('a', {'name': 'a'}, threading.Event())
        self.assertEqual(rec.wait(lambda r: len(r.settled) >= 1), {'a': fixed()})
        scheduler.join('b', {'name': 'b'}, threading.Event())
        self.assertEqual(rec.wait(lambda r: len(r.settled) >= 2)['b'], {'ok': True, 'text': 'ok'})
        scheduler.close()
        scheduler.thread.join(5)
        self.assertNotIn(('stopped', None), rec.events)


class WorkerExitTests(unittest.TestCase):
    """LOW 1 (worker side), through WorkerProtocol + the real batch_factory (mlxBatchWorker_test setup)."""
    def setUp(self):
        self.case = bw.BatchWorkerTests('test_two_accounts_share_one_batch_and_each_gets_its_own_reply')
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.exits = []
        self.exited = threading.Event()
        protocol = self.case.protocol
        def exit_process(code):
            self.exits.append((code, self.case.out.frames()))
            self.exited.set()
        protocol.exit_process = exit_process
        protocol.stop_grace = 0
        self.stderr = io.StringIO()
        stderr = patch.object(sys, 'stderr', self.stderr)
        stderr.start()
        self.addCleanup(stderr.stop)

    def escape_in_the_running_batch(self, *ids):
        self.case.gate = threading.Event()
        for rid in ids:
            self.case.protocol.dispatch(bw.chat(rid, 'S'))
        self.case.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
        engine = bw.FakeBatchGenerator.instances[0]
        # The step held by the gate completes normally (every dispatched member is queued before it ends); the next
        # step returns a malformed response (no int token), which raises outside the engine-call guard: a loop escape.
        engine.next = lambda: ([], [types.SimpleNamespace(uid=0, token=SENTINEL, finish_reason=None)])
        self.case.gate.set()
        self.assertTrue(self.exited.wait(5), 'the worker asked to exit')

    def test_a_stopped_scheduler_ends_the_worker_after_every_members_failed_reply_is_published(self):
        self.escape_in_the_running_batch('a', 'b')
        [(code, frames)] = self.exits
        self.assertEqual(code, mlxWorkerProtocol.BATCH_STOPPED_EXIT_CODE)
        for rid in ('a', 'b'):
            final = [f for f in frames if f['id'] == rid and f.get('kind') is None]
            self.assertEqual(len(final), 1, 'the reply was on the pipe before the exit')
            self.assertEqual((final[0]['ok'], final[0]['error'], final[0]['code'], final[0]['completionReason']),
                             (False, COPY, 'MLX_BATCH_FAILED', 'failed'))
        self.assertTrue(self.case.protocol.closed)
        self.assertNotIn('SENTINEL', self.case.out.getvalue())
        self.assertNotIn('SENTINEL', self.stderr.getvalue())
        self.assertIn('[mlx-batch] worker exiting for restart', self.stderr.getvalue())

    def test_after_the_exit_a_fresh_worker_on_the_same_model_serves_the_next_batched_chat(self):
        self.escape_in_the_running_batch('a')
        # what Node does on the child's exit: a new worker process (a new WorkerProtocol + scheduler, same loaded model)
        out = bw.Output()
        fresh = mlxWorkerProtocol.WorkerProtocol(out, bw.worker.handle_sync, bw.worker.run_generation,
                                                 batch_factory=bw.worker.batch_factory)
        fresh.exit_process = lambda code: self.fail('the healthy worker must not exit')
        self.addCleanup(fresh.close)
        fresh.dispatch(bw.chat('c', 'A'))
        out.wait(lambda frames: any(f['id'] == 'c' and f.get('kind') is None for f in frames))
        self.assertEqual(out.final('c')['text'], 'bcd')
        self.assertEqual(len(self.exits), 1)

    def test_a_plain_engine_failure_does_not_end_the_worker_and_the_next_chat_recovers_in_process(self):
        self.case.gate = threading.Event()
        self.case.protocol.dispatch(bw.chat('a', 'S'))
        self.case.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
        bw.FakeBatchGenerator.instances[0].fail_on_step = 2
        self.case.gate.set()
        self.case.finals('a')
        self.assertEqual(self.case.out.final('a')['code'], 'MLX_BATCH_FAILED')
        self.case.protocol.dispatch(bw.chat('c', 'A'))
        self.case.finals('c')
        self.assertEqual(self.case.out.final('c')['text'], 'bcd')
        self.assertEqual(self.exits, [], 'no exit: the scheduler keeps serving with a fresh engine')


if __name__ == '__main__':
    unittest.main()
