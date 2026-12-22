"""parallel-gen-1: continuous batching for phone chat replies (the Owner, 16 Nov 2026: simplest version).

Dependency-free. One scheduler thread owns one batch engine (mlx-lm 0.32.2
`BatchGenerator` in the worker; a fake in tests). Every engine call (insert,
next, remove, close) happens on that thread, so MLX lazy graphs never cross
threads. Replies join and leave the running batch per uid:

- join: the dispatcher thread queues the reply; the scheduler prepares it
  (prompt tokens, sampler) and inserts it into the engine.
- Stop: the reply's cancel event is set; the scheduler removes only that uid
  and settles it cancelled. The worker and the other replies keep running.
- finish: the engine reports finish_reason "stop" (EOS, token not kept) or
  "length" (token cap, token kept), the same mapping as stream_generate.
- engine failure: every reply in the batch settles failed and the engine is
  dropped; the next join builds a fresh engine on the already-loaded model.

Progress frames (generationTokens) let Node run its 60 s stall limit. They are
throttled per reply (1 s) and sent to every member after every completed engine
step, also while its prompt waits or is being read (S-2): the stall limit
measures the engine, not this reply's share of it.

live-typing-1: with a `text` factory (the worker's ReplyText over the member's own kept tokens), a member's
frame also carries its new visible text (a delta), at most every PREVIEW_INTERVAL_SECONDS (0.25 s). Each reply
decodes only its own tokens, so one account never sees another account's text.

Prompt reading is chunked (mlx-lm 0.32.2 BatchGenerator._next reads at most
prefill_step_size tokens of the head prompt per next() call, generate.py:1828),
so a Stop removes its uid between chunks: one step is at most one
BATCH_PREFILL_STEP chunk plus one decode step for the batch.
"""
import queue
import sys
import threading
import time

# mlx-lm 0.32.2 BatchGenerator completion_batch_size default (decode concurrency 32).
BATCH_CEILING = 32
# Tokens of a prompt read per engine step: the BatchGenerator default and the exclusive path's stream_generate
# default (2048), so one batched step reads no more than the exclusive path already does per chunk.
BATCH_PREFILL_STEP = 2048
PROGRESS_INTERVAL_SECONDS = 1.0
PREVIEW_INTERVAL_SECONDS = 0.25
_EMPTY = object()
# batch-failure-1 (CR 69183 L-2, L-4): an engine failure (step, remove, create/insert) or a scheduler that stopped settles
# a reply with this fixed code and plain copy, never the engine's or the exception's own text. One short line in the
# '<Thing> isn't working. Contact your Admin.' form; Node maps a failed reply to its own pinned phone copy as before.
BATCH_FAILED_CODE = 'MLX_BATCH_FAILED'
BATCH_FAILED_COPY = "Chat isn't working. Contact your Admin."


def batch_failed():
    return {'ok': False, 'error': BATCH_FAILED_COPY, 'code': BATCH_FAILED_CODE}


class BatchMember:
    __slots__ = ('identity', 'request', 'cancelled', 'uid', 'tokens', 'prompt_tokens', 'generated',
                 'progress_at', 'settled', 'text')

    def __init__(self, identity, request, cancelled):
        self.identity = identity
        self.request = request
        self.cancelled = cancelled
        self.uid = None
        self.tokens = []
        self.prompt_tokens = 0
        self.generated = 0
        self.progress_at = float('-inf')
        self.settled = False
        self.text = None


class BatchScheduler:
    """`prepare(request)` returns (prompt_tokens, max_tokens, sampler) or raises.
    `finish(member, finish_reason)` returns the terminal result dict.
    `settle(identity, cancelled, result)` and `progress(identity, cancelled, tokens[, text])` publish.
    `text(tokens)` (optional) returns a per-reply object whose take() gives the new visible text."""

    def __init__(self, engine_factory, prepare, finish, settle, progress, *, clock=time.monotonic,
                 progress_interval=PROGRESS_INTERVAL_SECONDS, text=None, preview_interval=PREVIEW_INTERVAL_SECONDS,
                 on_stopped=None):
        self.engine_factory = engine_factory
        self.prepare = prepare
        self.finish = finish
        self.settle = settle
        self.progress = progress
        self.clock = clock
        self.progress_interval = progress_interval
        self.text = text
        self.preview_interval = preview_interval
        self.inbox = queue.Queue()
        self.engine = None
        self.members = {}      # uid -> BatchMember (scheduler thread only)
        self.thread = None
        self.lock = threading.Lock()
        self.closed = False
        # batch-failure-2 (CR batch-failure-1 LOW 1): called once, on the scheduler thread, after a loop escape has
        # closed the scheduler and settled every member. The worker passes WorkerProtocol.batch_stopped, which ends the
        # process so Node starts a fresh worker for the next reply (no stuck closed batch until a manual restart).
        self.on_stopped = on_stopped

    # Dispatcher side -----------------------------------------------------
    def join(self, identity, request, cancelled):
        with self.lock:
            if self.closed:
                raise RuntimeError('MLX batch is closed')
            if self.thread is None:
                self.thread = threading.Thread(target=self.run, name='mlx-batch', daemon=True)
                self.thread.start()
            # batch-failure-1 (L-1): queued under the lock, so a loop that stops either sees this member when it drains
            # the inbox or the join is refused (closed); no member can be left waiting on a dead loop.
            self.inbox.put(BatchMember(identity, request, cancelled))

    def wake(self):
        """A cancel was set: make an idle loop look at its members again."""
        self.inbox.put(False)

    def close(self, timeout=1):
        with self.lock:
            if self.closed:
                return
            self.closed = True
            thread = self.thread
        self.inbox.put(None)
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=timeout)

    # Scheduler thread ----------------------------------------------------
    def run(self):
        try:
            self._loop()
        except BaseException as exc:
            self._stopped(exc)
            # batch-failure-2 (CR batch-failure-1 LOW 3): KeyboardInterrupt, SystemExit, GeneratorExit and the like are
            # re-raised after the cleanup, so they keep their meaning. An ordinary Exception is NOT re-raised: this is a
            # daemon thread, its members are already failed and the worker is told to exit (on_stopped); a re-raise
            # would only make threading.excepthook print a traceback that carries the exception's own text (L-2).
            if not isinstance(exc, Exception):
                raise
        else:
            # A normal close (close() -> None): live members settle cancelled, as before.
            for member in list(self.members.values()):
                self._done(member, {'ok': False, 'cancelled': True, 'error': 'Generation cancelled'})
            self.members.clear()
            self._drop_engine()

    def _loop(self):
        while True:
            if not self.members:
                if self.engine is not None:
                    self._drop_engine()
                item = self.inbox.get()
                if item is None:
                    return
                self._admit(item)
            while True:
                item = self._poll()
                if item is _EMPTY:
                    break
                if item is None:
                    return
                self._admit(item)
            self._remove_cancelled()
            if self.members:
                self._step()

    def _stopped(self, exc):
        """batch-failure-1 (CR 69183 L-1): an unexpected exception (e.g. a stdout write error while settling) ended the
        loop. Only the exception TYPE is logged (no message: it may carry engine text, L-2)."""
        try:
            sys.stderr.write('[mlx-batch] scheduler stopped: ' + type(exc).__name__ + '\n')
            sys.stderr.flush()
        except Exception:
            pass
        # Close first (under the lock, so no join can queue after the drain), then FAIL every member held or still
        # queued (a member cancelled before is still settled cancelled by the protocol), not cancel them.
        with self.lock:
            self.closed = True
        pending = list(self.members.values())
        while True:
            item = self._poll()
            if item is _EMPTY:
                break
            if item is not None and item is not False:
                pending.append(item)
        self.members.clear()
        self._drop_engine()
        for member in pending:
            try:
                self._done(member, batch_failed())
            except Exception:
                pass   # settling may be what failed; each member is still marked settled
        # batch-failure-2 (LOW 1): only now, with every member's reply published, may the worker end.
        if self.on_stopped is not None:
            try:
                self.on_stopped()
            except Exception:
                pass

    def _poll(self):
        try:
            return self.inbox.get_nowait()
        except queue.Empty:
            return _EMPTY

    def _admit(self, member):
        if member is False or member is None:
            return
        if member.cancelled.is_set():
            self._done(member, {'ok': False, 'cancelled': True, 'error': 'Generation cancelled'})
            return
        try:
            prompt, max_tokens, sampler = self.prepare(member.request)
            member.prompt_tokens = len(prompt)
            if self.text is not None:
                member.text = self.text(member.tokens, member.request)   # rb3-69183 (14): the request carries the gate
        except Exception as exc:
            self._done(member, {'ok': False, 'error': str(exc)})   # our own admission refusals, unchanged
            return
        try:
            if self.engine is None:
                self.engine = self.engine_factory()
            member.uid = self.engine.insert([prompt], [max_tokens], samplers=[sampler])[0]
        except Exception:
            self._done(member, batch_failed())   # batch-failure-1 (L-2): engine text never reaches the result
            return
        self.members[member.uid] = member
        self._progress(member, force=True)

    def _remove_cancelled(self):
        gone = [m for m in self.members.values() if m.cancelled.is_set()]
        if not gone:
            return
        try:
            self.engine.remove([m.uid for m in gone])
        except Exception as exc:
            self._fail_all(exc)
            return
        for member in gone:
            del self.members[member.uid]
            self._done(member, {'ok': False, 'cancelled': True, 'error': 'Generation cancelled'})

    def _step(self):
        try:
            prompt_responses, generation_responses = self.engine.next()
        except Exception as exc:
            self._fail_all(exc)
            return
        for response in generation_responses or ():
            member = self.members.get(response.uid)
            if member is None:
                continue
            member.generated += 1
            if response.finish_reason != 'stop':
                member.tokens.append(int(response.token))
            if response.finish_reason is not None:
                del self.members[member.uid]
                try:
                    result = self.finish(member, response.finish_reason)
                except Exception as exc:
                    result = {'ok': False, 'error': str(exc)}
                self._done(member, result)
        # parallel-gen-1 S-2: every completed step is liveness for EVERY member still in the batch, including one
        # whose prompt waits behind another reply's prompt read (prefill batch 1). Node's 60 s stall limit therefore
        # fires only when the engine itself makes no step for 60 s, never because another account's prompt is long.
        for member in list(self.members.values()):
            self._progress(member)

    def _fail_all(self, exc):
        members = list(self.members.values())
        self.members.clear()
        self._drop_engine()
        failed = None
        for member in members:
            # batch-failure-2 (CR batch-failure-1 LOW 2): one settle that raises (the stdout-write case) cannot stop the
            # others from being failed: these members are no longer in self.members, so nothing else would settle them.
            try:
                self._done(member, batch_failed())   # batch-failure-1 (L-2): was 'MLX batch failed: ' + str(exc)
            except Exception as settle_error:
                if failed is None:
                    failed = settle_error
        if failed is not None:
            # A settle that cannot publish is still fatal for the loop (as before): the escape closes the scheduler,
            # fails anything left, and on_stopped ends the worker. Every member above is already settled.
            raise failed

    def _drop_engine(self):
        engine, self.engine = self.engine, None
        if engine is not None:
            try:
                engine.close()
            except Exception:
                pass

    def _progress(self, member, force=False):
        now = self.clock()
        since = now - member.progress_at
        if not force and since < (self.progress_interval if member.text is None else min(self.preview_interval, self.progress_interval)):
            return
        update = None
        if member.text is not None:
            try:
                update = member.text.take()
            except Exception:
                member.text = None   # text is observation only: a decode failure never touches the reply
        if not force and update is None and since < self.progress_interval:
            return
        member.progress_at = now
        try:
            if update is None:
                self.progress(member.identity, member.cancelled, member.generated)
            else:
                self.progress(member.identity, member.cancelled, member.generated, update)
        except Exception:
            pass

    def _done(self, member, result):
        if member.settled:
            return
        member.settled = True
        self.settle(member.identity, member.cancelled, result)
