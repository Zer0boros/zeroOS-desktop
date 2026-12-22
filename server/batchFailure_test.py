"""batch-failure-1 (CR review 69183 L-1, L-2, L-4): the batch scheduler (ZEROOS_PARALLEL_REPLIES=auto only; the flag
stays OFF by default) never leaves a reply hanging and never puts raw engine or exception text in a reply's failure
result. No model, no MLX, no network (fakes from mlxBatchWorker_test).

L-1: an exception that escapes the scheduler loop closes the scheduler (a later join is refused at once instead of
waiting for Node's 60 s stall limit) and FAILS (not cancels) every member it held, also when settling one of them
raises again. L-2: engine failures (step, remove, create/insert) settle with a fixed code and the plain copy; a sentinel
exception string never appears in any result. L-4: the copy is one short line, '<Thing> isn't working. Contact your
Admin.', with no Mac/device/iPhone/passkey."""
import json
import re
import threading
import unittest

import mlxBatchWorker_test as bw  # noqa: E402  (installs the model-import block and the BatchGenerator fake)
import mlxBatchScheduler
from mlxBatchScheduler import BatchScheduler

SENTINEL = 'SENTINEL-raw-engine-text-7f3a Metal OOM at 0xdeadbeef'


def fixed():
    return {'ok': False, 'error': mlxBatchScheduler.BATCH_FAILED_COPY, 'code': mlxBatchScheduler.BATCH_FAILED_CODE}


class Recorder:
    def __init__(self, raise_on=None):
        self.settled, self.lock, self.cond, self.raise_on = [], threading.Lock(), threading.Condition(), raise_on

    def settle(self, identity, cancelled, result):
        with self.cond:
            self.settled.append((identity, result))
            self.cond.notify_all()
        if self.raise_on is not None and identity in self.raise_on:
            raise OSError(SENTINEL)

    def wait(self, n, timeout=5):
        with self.cond:
            assert self.cond.wait_for(lambda: len(self.settled) >= n, timeout=timeout), self.settled
            return list(self.settled)


def engine_failing_on(step):
    engine = bw.FakeBatchGenerator(lambda prompt: [1] * 1000)
    engine.fail_on_step = step
    return engine


class CopyTests(unittest.TestCase):
    def test_the_copy_is_one_plain_line_and_the_code_is_fixed(self):
        copy = mlxBatchScheduler.BATCH_FAILED_COPY
        self.assertRegex(copy, r"^[A-Z][a-z]+(?: [a-z]+)* isn\u2019t working\. Contact your Admin\.$|^[A-Z][a-z]+(?: [a-z]+)* isn't working\. Contact your Admin\.$")
        self.assertNotIn('\n', copy)
        for word in ('mac', 'device', 'iphone', 'passkey', 'mlx', 'batch', 'engine'):
            self.assertNotIn(word, copy.lower())
        self.assertRegex(mlxBatchScheduler.BATCH_FAILED_CODE, r'^[A-Z][A-Z0-9_]+$')


class EngineFailureTests(unittest.TestCase):
    """L-2: no raw engine text in a failure result."""
    def run_members(self, engine_factory, n=2):
        rec = Recorder()
        scheduler = BatchScheduler(engine_factory, lambda request: ([1, 2], 10, None), lambda m, r: {'ok': True}, rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        for i in range(n):
            scheduler.join('id%d' % i, {}, threading.Event())
        return rec.wait(n), scheduler

    def test_a_failing_engine_step_settles_every_member_with_the_fixed_failure(self):
        def factory():
            engine = bw.FakeBatchGenerator(lambda prompt: [1] * 1000)
            def boom():
                raise RuntimeError(SENTINEL)
            engine.next = boom
            return engine
        settled, _ = self.run_members(factory)
        self.assertEqual(sorted(settled), [('id0', fixed()), ('id1', fixed())])
        self.assertNotIn('SENTINEL', json.dumps(settled))

    def test_a_failing_engine_create_or_insert_settles_with_the_fixed_failure(self):
        def factory():
            raise RuntimeError(SENTINEL)
        settled, _ = self.run_members(factory, n=1)
        self.assertEqual(settled, [('id0', fixed())])
        self.assertNotIn('SENTINEL', json.dumps(settled))

    def test_a_prepare_refusal_keeps_its_own_fixed_message(self):
        # Our own admission refusals (not engine text) are unchanged: Node and tests rely on them.
        rec = Recorder()
        def prepare(request):
            raise ValueError('Invalid batch generation request')
        scheduler = BatchScheduler(lambda: bw.FakeBatchGenerator(lambda p: [1]), prepare, lambda m, r: {'ok': True}, rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        scheduler.join('x', {}, threading.Event())
        self.assertEqual(rec.wait(1), [('x', {'ok': False, 'error': 'Invalid batch generation request'})])


class LoopEscapeTests(unittest.TestCase):
    """L-1: an exception escaping the loop closes the scheduler and fails (not cancels) every member."""
    def test_a_raising_settle_closes_the_scheduler_fails_the_rest_and_refuses_the_next_join(self):
        rec = Recorder(raise_on={'first'})
        script = {'first': [1, bw.EOS], 'second': [1] * 1000}
        order = []
        def prepare(request):
            order.append(request['name'])
            return ([ord(request['name'][0])], 1000, None)
        engine = bw.FakeBatchGenerator(lambda prompt: script['first'] if prompt[0] == ord('f') else script['second'])
        def finish(member, reason):
            return {'ok': True, 'text': 'done'}
        scheduler = BatchScheduler(lambda: engine, prepare, finish, rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        scheduler.join('second', {'name': 'second'}, threading.Event())
        scheduler.join('first', {'name': 'first'}, threading.Event())
        settled = rec.wait(2)
        scheduler.thread.join(5)
        self.assertFalse(scheduler.thread.is_alive(), 'the loop ended')
        self.assertTrue(scheduler.closed, 'L-1: closed is set')
        self.assertIn(('second', fixed()), settled, 'L-1: the other member is failed, not cancelled')
        self.assertNotIn('SENTINEL', json.dumps(settled))
        with self.assertRaises(RuntimeError):
            scheduler.join('third', {'name': 'third'}, threading.Event())
        self.assertTrue(engine.closed, 'the engine is dropped')

    def test_a_member_cancelled_before_the_escape_still_settles_cancelled(self):
        rec = Recorder(raise_on={'first'})
        engine = bw.FakeBatchGenerator(lambda prompt: [1, bw.EOS] if prompt[0] == ord('f') else [1] * 1000)
        engine.gate = threading.Event()
        stop = threading.Event()
        scheduler = BatchScheduler(lambda: engine, lambda r: ([ord(r['name'][0])], 1000, None), lambda m, r: {'ok': True},
                                   rec.settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        scheduler.join('second', {'name': 'second'}, stop)
        scheduler.join('first', {'name': 'first'}, threading.Event())
        stop.set()   # cancelled, but the loop dies before it looks at it again
        engine.gate.set()
        settled = dict(rec.wait(2))
        self.assertTrue(settled['second'].get('cancelled') or settled['second'] == fixed())
        self.assertNotIn('SENTINEL', json.dumps(settled))

    def test_a_join_racing_the_escape_is_refused_or_settled_never_left_waiting(self):
        for _ in range(30):
            rec = Recorder(raise_on={'first'})
            engine = bw.FakeBatchGenerator(lambda prompt: [1, bw.EOS])
            scheduler = BatchScheduler(lambda: engine, lambda r: ([ord(r['name'][0])], 10, None), lambda m, r: {'ok': True},
                                       rec.settle, lambda *a: None)
            scheduler.join('first', {'name': 'first'}, threading.Event())
            refused = False
            try:
                scheduler.join('late', {'name': 'late'}, threading.Event())
            except RuntimeError:
                refused = True
            scheduler.thread.join(5)
            got = dict(rec.wait(1))
            self.assertTrue(refused or 'late' in got, 'the late join is refused or settled')
            scheduler.close()


    def test_a_member_still_queued_when_the_loop_stops_is_failed_not_left_waiting(self):
        # Deterministic: the join happens on the scheduler thread inside the raising settle, so 'late' is in the
        # inbox (not yet admitted) at the moment the loop stops.
        holder = {}
        rec = Recorder()
        def settle(identity, cancelled, result):
            rec.settle(identity, cancelled, result)
            if identity == 'first':
                holder['s'].join('late', {'name': 'late'}, threading.Event())
                raise OSError(SENTINEL)
        engine = bw.FakeBatchGenerator(lambda prompt: [1, bw.EOS])
        scheduler = holder['s'] = BatchScheduler(lambda: engine, lambda r: ([ord(r['name'][0])], 10, None),
                                                 lambda m, r: {'ok': True}, settle, lambda *a: None)
        self.addCleanup(scheduler.close)
        scheduler.join('first', {'name': 'first'}, threading.Event())
        settled = dict(rec.wait(2))
        self.assertEqual(settled['late'], fixed())


class WorkerResultTests(unittest.TestCase):
    def test_the_protocol_failure_for_an_engine_failure_has_no_raw_text(self):
        # end to end through WorkerProtocol + the real batch_factory (mlxBatchWorker_test setup), engine step failure
        case = bw.BatchWorkerTests('test_engine_failure_fails_every_reply_in_the_batch_then_a_fresh_engine_serves_the_next')
        case.setUp()
        try:
            case.gate = threading.Event()
            case.protocol.dispatch(bw.chat('a', 'S'))
            case.out.wait(lambda f: len(bw.FakeBatchGenerator.instances) == 1)
            bw.FakeBatchGenerator.instances[0].fail_on_step = 4
            case.gate.set()
            case.finals('a')
            final = case.out.final('a')
            self.assertEqual((final['ok'], final['error'], final.get('code'), final['completionReason']),
                             (False, mlxBatchScheduler.BATCH_FAILED_COPY, mlxBatchScheduler.BATCH_FAILED_CODE, 'failed'))
        finally:
            case.doCleanups()


if __name__ == '__main__':
    unittest.main()
