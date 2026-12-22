"""Dependency-free, request-owned stdio dispatch used by the MLX worker."""
import json
import os
import queue
import re
import sys
import threading
import time
from dataclasses import dataclass

# Allows the existing 48 MiB API body plus internal envelope/context overhead.
# In particular, preserve the existing 20 MiB decoded Vision payload allowance.
MAX_LINE = 64 * 1024 * 1024


def reserve_protocol_stdout():
    """Keep the original pipe exclusively for envelopes, including native writes.

    Called once at process entry, before library imports or execution threads.
    The duplicate is non-inheritable; ordinary stdout/fd 1 becomes diagnostics.
    """
    sys.stdout.flush()
    output = os.fdopen(os.dup(sys.stdout.fileno()), 'w', encoding='utf-8', buffering=1)
    try:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    except BaseException:
        output.close()
        raise
    sys.stdout = sys.stderr
    return output


# batch-failure-2: the worker's exit status after its batch scheduler stopped (EX_SOFTWARE). Node does not branch on the
# value; any child exit retires the channel and the next reply spawns a fresh worker.
BATCH_STOPPED_EXIT_CODE = 70
BATCH_STOPPED_GRACE_SECONDS = 0.1

COMPLETION_REASONS = ("eos", "length", "cancelled", "failed")
# Only chat adds completionReason, via with_completion_reason at settlement.
CANCELLED_RESULT = {"ok": False, "cancelled": True, "error": "Generation cancelled"}


def with_completion_reason(result):
    """One closed completion reason per terminal chat result; unknown or
    inconsistent values never leave the worker. Success keeps the generator's
    eos|length (absent when no finish signal was observed); failures and
    cancellations are always labelled."""
    reason = result.get("completionReason") if isinstance(result, dict) else "invalid"
    if isinstance(result, dict) and result.get("ok") is True:
        if reason is None or reason in ("eos", "length"):
            return result
    elif isinstance(result, dict):
        expected = "cancelled" if result.get("cancelled") is True else "failed"
        if reason is None or reason == expected:
            return {**result, "completionReason": expected}
    return {"ok": False, "error": "Invalid generation completion reason", "completionReason": "failed"}


@dataclass(frozen=True)
class Identity:
    request_id: str
    operation: str


# parallel-gen-1: while only batched phone replies run, these synchronous operations stay available (a joining
# reply needs its token count; load is a no-op on the resident model). Everything else waits for the batch.
BATCH_COMPATIBLE_SYNC = ('health', 'load', 'count_tokens')
PROGRESS_INTERVAL_SECONDS = 1.0
# live-typing-1: a progress frame that carries new reply text may go out every PREVIEW_INTERVAL_SECONDS; token-count-only
# frames stay at 1 s. smooth-stream-1 (Owner t2378u): 50 ms (was 0.25 s), matching the request entry's own preview
# throttle (previewThrottle.ts), so the phone's typing pacer gets small, frequent pieces. The batch path keeps its own
# interval (mlxBatchScheduler.py). Text in a window is coalesced, never queued or slept on (t2384u), and the last
# visible text is flushed before the final reply (WorkerProtocol.run_generation).
PREVIEW_INTERVAL_SECONDS = 0.05
# live-typing-1: sent once when text already sent is no longer part of the visible reply (a stray closing think tag
# makes everything before it private). Node then drops the preview and saves no partial text for this reply.
TEXT_WITHDRAWN = object()
_THINK_TAGS = ('<think>', '</think>')


def hold_back_tag(raw):
    """Cut a trailing, still incomplete '<think>' or '</think>' (any case) so it is never shown half-typed."""
    start = raw.rfind('<')
    if start < 0:
        return raw
    tail = raw[start:].lower()
    if any(len(tail) < len(tag) and tag.startswith(tail) for tag in _THINK_TAGS):
        return raw[:start]
    return raw


# live-typing-1 R-2 (BA audit affc282): the preview follows the Mac side's think rule exactly (modelProvider.ts via
# shared/contracts/personalReply.ts personalVisibleText: closed blocks out, a left-over opening tag = no safe answer,
# split at the LAST closing tag, JavaScript trim) and fails closed on anything else.
_JS_TRIM = '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+'
_HOLD = object()   # inside an open think block: nothing new may be shown yet
_OFF = object()    # ambiguous (stray or left-over tag): nothing may be shown for the rest of the reply


def final_visible_text(text):
    """Python twin of personalVisibleText (shared/contracts/personalReply.ts): None when there is no safe answer."""
    text = re.sub(r'<think>.*?</think>', '', text or '', flags=re.DOTALL | re.IGNORECASE)
    if re.search(r'<think>', text, flags=re.IGNORECASE):
        return None
    if re.search(r'</think>', text, flags=re.IGNORECASE):
        text = re.split(r'</think>', text, flags=re.IGNORECASE)[-1]
    return re.sub('^' + _JS_TRIM + '|' + _JS_TRIM + '$', '', text)


def preview_visible(raw, rule=final_visible_text):
    """The text a preview may show for `raw` so far, or _HOLD / _OFF (fail closed)."""
    raw = hold_back_tag(raw)
    depth = 0
    for tag in re.finditer(r'<(/?)think>', raw, flags=re.IGNORECASE):
        if tag.group(1):
            if depth == 0:
                return _OFF        # a closing tag with no opening one: what came before (or after) may be private
            depth -= 1
        else:
            depth += 1
    if depth:
        return _HOLD
    text = rule(raw)
    if text is None or re.search(r'</?think', text, flags=re.IGNORECASE):
        return _OFF
    return text


# live-typing-1 (11)/(12), BGE S-1 / BA N-1 (audit 94fce31, option 2): a reply that may start inside reasoning has
# no opening <think> in its output, so nothing tells its reasoning from its answer until a </think> arrives (and a
# lookahead cannot help: every window is free of </think> until the tag arrives). For such a reply the live preview is
# off for the whole reply, which also means nothing is kept if it ends early. The final reply is unchanged.
# rb3-69183 (14), BA 081cf6e note 5: the tag is matched in any case and with spaces inside the brackets ('<think >',
# '< think>', '</ think >'), for both (a) and (b).
_THINK_OPEN = re.compile(r'<\s*think\s*>', re.IGNORECASE)
_THINK_CLOSE = re.compile(r'<\s*/\s*think\s*>', re.IGNORECASE)


def preview_disabled(prompt, template):
    """True (preview and kept partial off) when (a) the rendered prompt ends inside an open think block, or (b) the
    chat template has a think tag but the worker will not pass it the enable_thinking switch (the inverse of
    mlxRuntimeWorker.supports_thinking, :402-406, which needs 'enable_thinking' and an exact '<think>'). A prompt that
    is not text cannot be checked: off (fail closed)."""
    if not isinstance(prompt, str):
        return True
    opened = [m.end() for m in _THINK_OPEN.finditer(prompt)]
    closed = [m.end() for m in _THINK_CLOSE.finditer(prompt)]
    if opened and (not closed or closed[-1] < opened[-1]):
        return True                                                        # (a)
    template = template if isinstance(template, str) else ''               # as supports_thinking: missing = ''
    switch = 'enable_thinking' in template and '<think>' in template        # exactly supports_thinking
    return _THINK_OPEN.search(template) is not None and not switch          # (b)


class ReplyText:
    """live-typing-1: the visible text of one running phone reply, for its progress frames.

    `raw()` returns the generated text so far (complete characters only); `sanitize` is the Mac side's think rule
    (final_visible_text). Visible text = preview_visible(raw), so a preview never shows what the final reply would
    remove, and shows nothing when the text is ambiguous. `take()` returns the new visible text since the last call
    (a delta), None when nothing new is visible, or TEXT_WITHDRAWN once when already-sent text stops being part of
    the visible reply (R-2: also when it becomes empty, an opening tag is left open after it, or a stray tag shows
    up); after that, or after an ambiguous start, it returns None for the rest of the reply."""

    def __init__(self, sanitize, raw, disabled=False):
        self.sanitize = sanitize
        self.raw = raw
        self.sent = ''
        # (12) preview_disabled: no text frame at all for this reply (so nothing can be kept on an early end).
        self.withdrawn = bool(disabled)

    def take(self):
        if self.withdrawn:
            return None
        visible = preview_visible(self.raw() or '', self.sanitize)
        if visible is _HOLD and not self.sent:
            return None   # a think block at the start: nothing shown yet
        if visible is _HOLD or visible is _OFF or not visible or not visible.startswith(self.sent):
            if not self.sent:
                if visible is _OFF:
                    self.withdrawn = True   # ambiguous before anything was shown: show nothing for this reply
                return None
            self.withdrawn = True
            return TEXT_WITHDRAWN
        if len(visible) == len(self.sent):
            return None
        delta, self.sent = visible[len(self.sent):], visible
        return delta


def progress_frame(tokens, text=None):
    frame = {'kind': 'progress', 'generationTokens': max(0, int(tokens))}
    if text is TEXT_WITHDRAWN:
        frame['textWithdrawn'] = True
    elif text:
        frame['text'] = text
    return frame


class WorkerProtocol:
    def __init__(self, output, synchronous, generate, *, public_generate=None, batch_factory=None, admit=None):
        self.output = output
        self.admit = admit
        self.synchronous = synchronous
        self.generate = generate
        # Only a backend-owned qualified public decoder may supply this adapter.
        # The installed MLX worker supplies none: its sanitizers are final-only.
        self.public_generate = public_generate
        self.lock = threading.RLock()
        self.active = None
        self.closed = False
        self.image_queue = queue.Queue(maxsize=1)
        self.image_thread = None
        # parallel-gen-1: batched phone replies (request id -> (identity, cancel event)). Exclusive work
        # (`active`) and batch members never overlap; Node keeps them apart and the worker refuses overlap.
        self.batch_members = {}
        # batch-failure-2: how batch_stopped ends the process (tests replace both).
        self.exit_process = os._exit
        self.stop_grace = BATCH_STOPPED_GRACE_SECONDS
        self.batch = batch_factory(self) if batch_factory is not None else None
        self.batch_limit = getattr(self.batch, 'limit', 32)

    def reply(self, identity, result):
        envelope = {**result, "protocol": 1, "id": identity.request_id, "op": identity.operation}
        with self.lock:
            self.output.write(json.dumps(envelope, ensure_ascii=False) + "\n")
            self.output.flush()

    def run_generation(self, identity, request, cancelled, synchronous=False):
        try:
            # Cancellation before execution must not start a queued image load
            # or generation. Once running, active remains owned until return.
            with self.lock:
                skip = self.closed or cancelled.is_set()
            if skip:
                result = dict(CANCELLED_RESULT)
            elif synchronous:
                result = self.synchronous(request)
            elif identity.operation == 'chat' and request.get('progressFrames') is True:
                emitter = request['_progress_frame'] = self.progress_emitter(identity, cancelled, lambda: self.active == (identity, cancelled))
                result = self.generate(request, cancelled)
                # smooth-stream-1: the visible text typed since the last frame goes out before the final reply (a
                # successful reply only; the emitter's own fence drops it after a Stop or for a stale request).
                if isinstance(result, dict) and result.get('ok') is True:
                    emitter.flush()
            elif identity.operation == 'chat' and request.get('publicPreview') is True and self.public_generate is not None:
                last = ''
                sequence = 0
                sent_at = float('-inf')
                disabled = False
                def emit(text):
                    nonlocal last, sequence, sent_at, disabled
                    with self.lock:
                        if disabled or self.closed or cancelled.is_set() or self.active != (identity, cancelled):
                            return
                        try:
                            valid = isinstance(text, str) and text.startswith(last) and len(text.encode('utf-8')) <= 65536
                        except UnicodeError:
                            valid = False
                        if not valid:
                            disabled = True
                            return
                        last = text
                        now = time.monotonic()
                        if now - sent_at < 0.25:
                            return
                        sequence += 1
                        sent_at = now
                        try:
                            self.reply(identity, {'kind': 'public_preview', 'sequence': sequence, 'text': text})
                        except Exception:
                            disabled = True
                result = self.public_generate(request, cancelled, emit)
            else:
                result = self.generate(request, cancelled)
        except Exception as exc:
            result = {"ok": False, "error": str(exc)}
        with self.lock:
            if self.closed or self.active != (identity, cancelled):
                return
            if cancelled.is_set():
                # No late publication: a reply finished after cancel is discarded.
                result = dict(CANCELLED_RESULT)
            if identity.operation == 'chat':
                result = with_completion_reason(result)
            if self.active is not None and self.active[0] == identity:
                self.active = None
            self.reply(identity, result)

    def progress_emitter(self, identity, cancelled, current):
        """Throttled 'progress' frames (generation token count) for Node's stall limit. live-typing-1: with a
        ReplyText (`text`), a frame also carries the reply's new visible text (a delta), never request text."""
        sent_at = float('-inf')

        latest = [0, None]   # smooth-stream-1: the last token count and ReplyText seen, for flush()

        def emit(tokens, force=False, text=None):
            nonlocal sent_at
            with self.lock:
                if self.closed or cancelled.is_set() or not current():
                    return
                latest[0] = tokens
                if text is not None:
                    latest[1] = text
                now = time.monotonic()
                if not force and now - sent_at < PREVIEW_INTERVAL_SECONDS:
                    return
                update = text.take() if text is not None else None
                if not force and update is None and now - sent_at < PROGRESS_INTERVAL_SECONDS:
                    return
                sent_at = now
                try:
                    self.reply(identity, progress_frame(tokens, update))
                except Exception:
                    pass

        def flush():
            """smooth-stream-1: send any visible text not yet framed (no wait, no frame when nothing is new)."""
            with self.lock:
                if self.closed or cancelled.is_set() or not current() or latest[1] is None:
                    return
                update = latest[1].take()
                if update is None:
                    return
                try:
                    self.reply(identity, progress_frame(latest[0], update))
                except Exception:
                    pass
        emit.flush = flush
        return emit

    def batch_progress(self, identity, cancelled, tokens, text=None):
        with self.lock:
            if self.closed or cancelled.is_set() or self.batch_members.get(identity.request_id) != (identity, cancelled):
                return
            self.reply(identity, progress_frame(tokens, text))

    def batch_settle(self, identity, cancelled, result):
        with self.lock:
            if self.closed or self.batch_members.get(identity.request_id) != (identity, cancelled):
                return
            del self.batch_members[identity.request_id]
            if cancelled.is_set():
                result = dict(CANCELLED_RESULT)
            self.reply(identity, with_completion_reason(result))

    def batch_stopped(self):
        """batch-failure-2 (CR batch-failure-1 LOW 1): the batch scheduler stopped after a loop escape, and every member
        it held already has its failed reply on the pipe. End this process so Node retires it (child exit ->
        WorkerChannel 'worker_exit') and the next phone reply starts a fresh worker on the same downloaded model,
        instead of every later batched reply being refused until a manual restart. Holding the lock means no other
        envelope is half-written; closed stops anything else from publishing. The short grace is on this failure path
        only (never on a normal reply): it lets Node read the members' replies before it sees the exit."""
        with self.lock:
            self.closed = True
            try:
                self.output.flush()
            except Exception:
                pass
            try:
                sys.stderr.write('[mlx-batch] worker exiting for restart\n')
                sys.stderr.flush()
            except Exception:
                pass
            if self.stop_grace:
                time.sleep(self.stop_grace)
            self.exit_process(BATCH_STOPPED_EXIT_CODE)

    def run_image(self):
        # MLX lazy graphs and retained image state never cross execution threads.
        # The queue holds only the one request already reserved by active.
        try:
            while True:
                item = self.image_queue.get()
                if item is None:
                    return
                identity, request, cancelled = item
                self.run_generation(identity, request, cancelled, request['op'] != 'image')
        finally:
            try:
                self.synchronous({'op': 'unload_capability', 'capability': 'image'})
            except Exception:
                # Process retirement is authoritative; teardown cannot publish
                # a reply under an unrelated or already-closed request identity.
                pass

    def close(self):
        with self.lock:
            if self.closed:
                return
            self.closed = True
            if self.active is not None:
                self.active[1].set()
            for _identity, cancelled in self.batch_members.values():
                cancelled.set()
            batch = self.batch
            thread = self.image_thread
            if thread is not None:
                try:
                    self.image_queue.get_nowait()
                except queue.Empty:
                    pass
                self.image_queue.put_nowait(None)
        if batch is not None:
            batch.close()
        if thread is not None:
            # Native work may ignore cancellation. Do not hold stdio/process
            # exit indefinitely or claim it stopped; the parent confirms exit.
            thread.join(timeout=1)

    def dispatch(self, request):
        if not isinstance(request, dict) or request.get("protocol") != 1:
            raise ValueError("Invalid worker request protocol")
        request_id, op = request.get("id"), request.get("op")
        if not isinstance(request_id, str) or not request_id or len(request_id) > 128 or not isinstance(op, str):
            raise ValueError("Invalid worker request identity")
        identity = Identity(request_id, op)
        if self.admit is not None:
            try:
                self.admit(request)
            except (OSError, ValueError, TypeError):
                self.reply(identity, {"ok":False, "error":"A current bound model operation is required."})
                return
        with self.lock:
            if self.closed:
                return
            if op == "cancel":
                target = request.get("targetId")
                if not isinstance(target, str):
                    self.reply(identity, {"ok": False, "error": "Invalid cancellation target"})
                    return
                matched = self.active is not None and self.active[0].request_id == target
                if matched:
                    self.active[1].set()
                member = self.batch_members.get(target)
                if not matched and member is not None:
                    # parallel-gen-1: Stop of one batched reply removes only its uid (scheduler thread).
                    member[1].set()
                    matched = True
                    self.batch.wake()
                self.reply(identity, {"ok": True, "cancelled": matched, "targetId": target})
                return
            if op == 'drop_coding_prompt_cache':
                # Exact cached-state deletion is synchronized by the cache
                # owner and independent of any active generation.
                try:
                    self.reply(identity, self.synchronous(request))
                except Exception as exc:
                    self.reply(identity, {"ok": False, "error": str(exc)})
                return
            if op == 'chat' and request.get('batch') is True:
                if self.batch is None:
                    self.reply(identity, {"ok": False, "error": "MLX batch generation is unavailable"})
                elif self.active is not None:
                    self.reply(identity, {"ok": False, "error": "MLX worker is already generating"})
                elif request_id in self.batch_members:
                    self.reply(identity, {"ok": False, "error": "Duplicate MLX batch request"})
                elif len(self.batch_members) >= self.batch_limit:
                    self.reply(identity, {"ok": False, "error": "MLX batch is full"})
                else:
                    cancelled = threading.Event()
                    self.batch_members[request_id] = (identity, cancelled)
                    try:
                        self.batch.join(identity, dict(request), cancelled)
                    except Exception as exc:
                        del self.batch_members[request_id]
                        self.reply(identity, {"ok": False, "error": str(exc)})
                return
            if self.active is not None or (self.batch_members and op not in BATCH_COMPATIBLE_SYNC):
                self.reply(identity, {"ok": False, "error": "MLX worker is already generating"})
                return
            image_operation = op == 'image' or (
                op in ('load_capability', 'unload_capability') and request.get('capability') == 'image'
            )
            if image_operation or op in ("chat", "vision"):
                cancelled = threading.Event()
                self.active = (identity, cancelled)
                try:
                    if image_operation:
                        if self.image_thread is None:
                            thread = threading.Thread(target=self.run_image, name='mlx-image', daemon=True)
                            thread.start()
                            self.image_thread = thread
                        self.image_queue.put_nowait((identity, dict(request), cancelled))
                    else:
                        thread = threading.Thread(target=self.run_generation, args=(identity, dict(request), cancelled), daemon=True)
                        thread.start()
                except Exception as exc:
                    self.active = None
                    self.reply(identity, {"ok": False, "error": str(exc)})
                return
            try:
                self.reply(identity, self.synchronous(request))
            except Exception as exc:
                self.reply(identity, {"ok": False, "error": str(exc)})

    def serve(self, source):
        try:
            self.read_requests(source)
        finally:
            self.close()

    def read_requests(self, source):
        while True:
            line = source.readline(MAX_LINE + 1)
            if not line:
                return
            try:
                if len(line) > MAX_LINE:
                    raise ValueError("Worker request exceeded protocol limit")
                self.dispatch(json.loads(line))
            except (ValueError, TypeError):
                # No trustworthy identity exists. Parent treats this as fatal;
                # never invent an identity from the current generation.
                self.reply(Identity(None, "protocol_error"), {"ok": False, "error": "Invalid worker request"})
                return
