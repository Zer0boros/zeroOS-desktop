"""Bounded, process-local prefill checkpoints for one Coding Build."""
from copy import deepcopy
from threading import Lock
from typing import NamedTuple

PREFILL_CHUNK = 2048  # mlx-lm 0.32.2 generate_step default; explicit in the experiment.
MAX_RETAINED_BYTES = 384 * 1024 * 1024
TOKEN_RESIDENT_BYTES = 40


class Snapshot(NamedTuple):
    identity: tuple
    tokens: tuple
    layers: list
    size: int


class PrefillTurn:
    chunk_size = PREFILL_CHUNK

    def __init__(self, identity, tokens, layers, entry, cap):
        self.identity = identity
        self.tokens = tokens
        self.layers = layers
        self.entry = entry
        self.cap = cap
        self.reused = len(entry.tokens) if entry else 0
        self.target = ((len(tokens) - 1) // PREFILL_CHUNK) * PREFILL_CHUNK
        self.capture_failed = False
        self.prefill_ms = None
        self.ticket = None

    def capture(self, processed, total):
        # The final callback happens after decode has begun. Only a full
        # prefill chunk at the original uncached boundary can be saved.
        if (self.layers is None or self.capture_failed or not 0 < processed < total
                or self.reused + processed != self.target):
            return
        try:
            size = self.target * TOKEN_RESIDENT_BYTES + sum(layer.nbytes for layer in self.layers)
            if size <= self.cap:
                self.entry = Snapshot(self.identity, tuple(self.tokens[:self.target]), deepcopy(self.layers), size)
        except Exception:
            # Keep the previously validated snapshot when a larger one cannot be captured.
            self.capture_failed = True

    def metrics(self, prefill_ms):
        return {
            "fullTokens": len(self.tokens),
            "reusedTokens": self.reused,
            "prefillMs": prefill_ms,
            "retainedBytes": self.entry.size if self.entry else 0,
        }


class CodingPromptCache:
    def __init__(self, cap=MAX_RETAINED_BYTES):
        self.cap = cap
        self.entry = None
        self.lock = Lock()
        self.closed_scope = None
        self.active = None

    def discard(self):
        with self.lock:
            self.entry = None
            self.active = None

    def drop(self, scope):
        with self.lock:
            self.closed_scope = scope
            if self.active is not None and self.active[0] == scope:
                self.active = None
            if self.entry is not None and self.entry[0].identity[0] == scope:
                self.entry = None

    def begin(self, mode, identity, tokens, make_layers):
        # Move a snapshot to this request before it can be used. Early
        # failures, unrelated callers and closed scopes leave no saved state.
        with self.lock:
            saved, self.entry = self.entry, None
            closed = self.closed_scope == identity[0]
            ticket = object()
            self.active = None if closed else (identity[0], ticket)
        def turn(layers, entry):
            value = PrefillTurn(identity, tokens, layers, entry, self.cap)
            value.ticket = ticket
            return value
        if mode == "fresh" or closed:
            return turn(None, None)
        if saved:
            entry, cancel_event = saved
            if (not cancel_event.is_set() and entry.identity == identity
                    and len(entry.tokens) < len(tokens) and tuple(tokens[:len(entry.tokens)]) == entry.tokens):
                try:
                    return turn(deepcopy(entry.layers), entry)
                except Exception:
                    pass
        layers = None
        if len(tokens) > PREFILL_CHUNK:
            try:
                layers = make_layers()
            except Exception:
                pass
        return turn(layers, None)

    def commit(self, turn, cancel_event):
        with self.lock:
            if self.active != (turn.identity[0], turn.ticket):
                return
            self.active = None
            if turn.entry is not None and not cancel_event.is_set():
                self.entry = (turn.entry, cancel_event)


CODING_PROMPT_CACHE = CodingPromptCache()
