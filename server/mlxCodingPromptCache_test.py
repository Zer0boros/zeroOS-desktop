"""Model-free checks for exact prefill reuse and isolation."""
import threading
import unittest

from mlxCodingPromptCache import CodingPromptCache, PREFILL_CHUNK


class Layer:
    def __init__(self, nbytes=32):
        self.nbytes = nbytes
        self.state = []


class CodingPromptCacheTests(unittest.TestCase):
    def setUp(self):
        self.bench = CodingPromptCache()
        self.scope = ('task', 'model', 'tokenizer', 'template')
        self.prefix = list(range(PREFILL_CHUNK))
        self.cancel = threading.Event()

    def begin(self, tokens, mode='reuse', scope=None, layer_size=32):
        return self.bench.begin(mode, self.scope if scope is None else scope, tokens,
                                lambda: [Layer(layer_size)])

    def checkpoint(self):
        turn = self.begin([*self.prefix, 10, 11])
        turn.layers[0].state.append('prefill')
        turn.capture(PREFILL_CHUNK, PREFILL_CHUNK + 2)
        turn.layers[0].state.append('decode')
        turn.capture(PREFILL_CHUNK + 2, PREFILL_CHUNK + 2)
        self.bench.commit(turn, self.cancel)

    def test_exact_prefix_and_snapshot_do_not_include_decode_mutations(self):
        self.checkpoint()
        turn = self.begin([*self.prefix, 20, 21])
        self.assertEqual(turn.reused, PREFILL_CHUNK)
        self.assertEqual(turn.layers[0].state, ['prefill'])
        self.assertEqual(turn.metrics(7)['fullTokens'], PREFILL_CHUNK + 2)
        turn.layers[0].state.append('another decode')
        self.bench.commit(turn, self.cancel)
        repeat = self.begin([*self.prefix, 22])
        self.assertEqual(repeat.layers[0].state, ['prefill'])

    def test_mismatched_task_model_tokenizer_template_or_tokens_start_fresh(self):
        for index in range(len(self.scope)):
            self.checkpoint()
            wrong_scope = list(self.scope)
            wrong_scope[index] = 'different'
            turn = self.begin([*self.prefix, 20], scope=tuple(wrong_scope))
            self.assertEqual((turn.reused, turn.entry), (0, None))
        self.checkpoint()
        turn = self.begin([-1, *self.prefix[1:], 20])
        self.assertEqual((turn.reused, turn.entry), (0, None))

    def test_equal_shortened_or_fresh_profile_never_reuse(self):
        for tokens, mode in [(self.prefix, 'reuse'), (self.prefix[:-1], 'reuse'), ([*self.prefix, 20], 'fresh')]:
            self.checkpoint()
            turn = self.begin(tokens, mode)
            self.assertEqual(turn.reused, 0)
            self.assertEqual(turn.metrics(7)['retainedBytes'], 0)
        self.assertIsNone(turn.layers)

    def test_interrupted_and_late_cancelled_calls_discard_checkpoints(self):
        self.checkpoint()
        self.assertEqual(self.begin([*self.prefix, 20]).reused, PREFILL_CHUNK)
        # An exceptional return skips commit.
        self.assertEqual(self.begin([*self.prefix, 21]).reused, 0)
        self.checkpoint()
        self.cancel.set()
        self.assertEqual(self.begin([*self.prefix, 22]).reused, 0)

    def test_drop_only_clears_the_exact_task(self):
        self.checkpoint()
        self.bench.drop('other')
        self.assertEqual(self.begin([*self.prefix, 20]).reused, PREFILL_CHUNK)
        self.checkpoint()
        self.bench.drop('task')
        self.assertEqual(self.begin([*self.prefix, 20]).reused, 0)

    def test_late_commit_cannot_repopulate_dropped_scope(self):
        turn = self.begin([*self.prefix, 10])
        turn.capture(PREFILL_CHUNK, PREFILL_CHUNK + 1)
        self.bench.drop('task')
        self.bench.drop('unrelated')
        self.bench.commit(turn, self.cancel)
        self.assertIsNone(self.bench.entry)
        self.assertIsNotNone(self.begin([*self.prefix, 10], scope=('next', 'model')).layers)

    def test_unsupported_cache_initialization_falls_back_to_fresh(self):
        def unavailable():
            raise RuntimeError('no cache support')
        turn = self.bench.begin('reuse', self.scope, [*self.prefix, 20], unavailable)
        self.assertIsNone(turn.layers)
        self.assertEqual(turn.reused, 0)

    def test_budget_and_boundary_prevent_large_or_decode_snapshots(self):
        turn = self.begin([*self.prefix, 10], layer_size=self.bench.cap)
        turn.capture(PREFILL_CHUNK, PREFILL_CHUNK + 1)
        self.assertIsNone(turn.entry)
        turn = self.begin([*self.prefix, 11])
        turn.capture(PREFILL_CHUNK - 1, PREFILL_CHUNK + 1)
        turn.capture(PREFILL_CHUNK + 1, PREFILL_CHUNK + 1)
        self.assertIsNone(turn.entry)


if __name__ == '__main__':
    unittest.main()
