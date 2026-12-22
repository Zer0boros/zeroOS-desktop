"""Synthetic protocol qualification seam; no MLX import or child process."""
import inspect
import io
import json
import threading
import unittest
from mlxWorkerProtocol import WorkerProtocol, Identity


class PublicPreviewTests(unittest.TestCase):
    def run_case(self, qualified, cancel=False, invalid=False):
        self.assertIn('public_generate', inspect.signature(WorkerProtocol).parameters)
        output = io.StringIO()
        private = 'PRIVATE_STAGE_ONE'
        def generate(_request, _cancelled):
            return {'ok': True, 'text': 'final'}
        def public_generate(_request, cancelled, emit):
            # A qualified adapter keeps its private stage outside this sink.
            _thinking = private
            emit('public')
            if cancel:
                cancelled.set()
            emit('replacement' if invalid else 'public answer')
            return {'ok': True, 'text': 'public answer'}
        protocol = WorkerProtocol(output, lambda _r: {}, generate,
                                  public_generate=public_generate if qualified else None)
        identity = Identity('worker:1', 'chat')
        cancelled = threading.Event()
        protocol.active = (identity, cancelled)
        protocol.run_generation(identity, {'op': 'chat', 'mode': 'reasoning', 'publicPreview': True}, cancelled)
        frames = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertNotIn(private, output.getvalue())
        self.assertEqual(sum('kind' not in f for f in frames), 1)
        self.assertTrue(all(f['id'] == 'worker:1' for f in frames))
        return frames

    def test_unqualified_final_only(self):
        self.assertEqual(len(self.run_case(False)), 1)

    def test_qualified_public_only(self):
        frames = self.run_case(True)
        self.assertEqual(frames[0]['text'], 'public')
        self.assertEqual(frames[0]['kind'], 'public_preview')

    def test_cancel_seals_late_preview(self):
        frames = self.run_case(True, cancel=True)
        self.assertEqual(len(frames), 2)
        self.assertTrue(frames[-1]['cancelled'])

    def test_nonextension_freezes(self):
        frames = self.run_case(True, invalid=True)
        self.assertTrue(all(f.get('text') != 'replacement' for f in frames))


if __name__ == '__main__':
    unittest.main()
