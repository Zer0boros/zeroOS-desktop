#!/usr/bin/env python3
"""Temporary-root S29 raw launch-log retention regressions."""
from __future__ import annotations

import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("zeroos_s29_launcher", ROOT / "scripts/launcher.py")
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("launcher import unavailable")
launcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(launcher)


class FakeChild:
    def __init__(self, pid: int, output: bytes = b""):
        self.pid = pid
        self.stdout = io.BytesIO(output)
        self.returncode = 0

    def poll(self):
        return None


class RawLogRetentionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="zeroos-s29-raw-")
        self.root = Path(self.temporary.name)
        self.runtime = self.root / ".zeroos-runtime"
        self.runtime.mkdir(mode=0o700)
        self.counter = 0

    def tearDown(self) -> None:
        launcher.requested_exit = False
        self.temporary.cleanup()

    def retention(self, **kwargs):
        if not hasattr(launcher, "RawLogRetention"):
            self.fail("RawLogRetention is not implemented")

        def token():
            self.counter += 1
            return f"token-{self.counter:04d}"

        defaults = dict(
            role_limit=128,
            aggregate_limit=2 * 1024 * 1024,
            max_settled=8,
            prefix_bytes=32,
            overhead_reserve=128 * 1024,
            now_ns=lambda: 1_800_000_000_000_000_000 + self.counter,
            token_factory=token,
        )
        defaults.update(kwargs)
        return launcher.RawLogRetention(self.runtime, **defaults)

    def test_impossible_segmented_ranges_refuse_before_any_pruning(self):
        cases = [
            ('zero_prefix_nonempty_tail', 0, [(32, 16)], False, ['api'], 'api'),
            ('zero_prefix_empty_tail', 0, [(32, 0)], False, ['api'], 'api'),
            ('complete_one_gap', 32, [(64, 16)], True, ['api', 'ui'], 'api'),
            ('complete_two_gap', 32, [(64, 32), (96, 16)], True, ['api', 'ui'], 'api'),
            ('complete_unaligned_rotation', 32, [(48, 32), (80, 32), (112, 16)], True, ['api', 'ui'], 'api'),
            ('partial_prefix_contiguous', 16, [(16, 16)], False, ['api', 'ui'], 'api'),
            ('unstarted_ui', 1, [], False, ['api'], 'ui'),
            ('partial_tail_contiguous', 32, [(32, 16), (48, 16)], False, ['api', 'ui'], 'api'),
            ('unstarted_api', 1, [], False, [], 'api'),
            ('unstarted_ui_tail', 0, [(32, 16)], False, ['api'], 'ui'),
        ]
        for label, prefix_size, ranges, complete, roles, role in cases:
            with self.subTest(case=label):
                runtime = self.root / label
                runtime.mkdir(mode=0o700)
                r = launcher.RawLogRetention(runtime, role_limit=128, prefix_bytes=32, max_settled=1)
                a = r.begin()
                a.settle('spawn_failed')  # close all precreated descriptors
                a.role_paths[role].write_bytes(b'P' * prefix_size)
                for offset, size in ranges:
                    path = a.tail_paths[role] / f'{offset:020d}.raw'
                    path.write_bytes(b'T' * size)
                    path.chmod(0o600)
                md = json.loads(a.metadata_path.read_text())
                md.update(state='settled', outcome='success' if complete else 'failed',
                          collectorFinalized=True, captureComplete=complete, rolesStarted=roles)
                a.metadata_path.write_text(json.dumps(md) + '\n')
                before = self.evidence_bytes(a)
                entries = sorted(str(p.relative_to(a.directory)) for p in a.directory.rglob('*'))
                with mock.patch.object(r, '_remove_attempt', wraps=r._remove_attempt) as prune:
                    refused = False
                    try:
                        replacement = r.begin()
                        replacement.settle('spawn_failed')
                    except launcher.RawLogRetentionError:
                        refused = True
                    self.assertEqual((refused, prune.call_count, a.directory.exists()), (True, 0, True))
                self.assertEqual(entries, sorted(str(p.relative_to(a.directory)) for p in a.directory.rglob('*')))
                self.assertEqual(self.evidence_bytes(a), before)

    def test_started_empty_role_without_tails_remains_valid(self):
        r = self.retention(max_settled=1)
        a = r.begin()
        a.start_collector('api', io.BytesIO())
        result = a.settle('failed')
        self.assertTrue(result.settled)
        self.assertFalse(result.capture_complete)
        self.assertEqual(a.role_paths['api'].read_bytes(), b'')
        self.assertEqual(list(a.tail_paths['api'].iterdir()), [])
        self.assertEqual(json.loads(a.metadata_path.read_text())['rolesStarted'], ['api'])
        self.assertEqual(len(r.settled_attempts()), 1)
        new = r.begin()
        self.assertFalse(a.directory.exists())
        new.settle('spawn_failed')

    def test_complete_collector_ranges_remain_prunable_at_all_boundaries(self):
        for size in (0, 16, 32, 33, 64, 65, 96, 97, 128, 129, 160, 513, 4097):
            with self.subTest(bytes=size):
                r = self.retention(max_settled=1)
                a = r.begin()
                payload = (bytes(range(256)) * 17)[:size]
                a.start_collector('api', self.paced(a, 'api', payload, chunk=19))
                a.start_collector('ui', io.BytesIO(b'\xff\x00'))
                self.assertTrue(a.settle('success').capture_complete)
                self.assert_ranges(a, 'api', payload)
                self.assertEqual(len(r.settled_attempts()), 1)
                new = r.begin()
                self.assertFalse(a.directory.exists())
                new.settle('spawn_failed')

    def test_real_queue_gap_can_close_a_partial_tail(self):
        import threading
        r = self.retention(prefix_bytes=8)
        a = r.begin()
        c = a.collectors['api']
        c.BLOCK = 4
        c._queue = launcher.raw_log_retention.queue.Queue(1)
        entered, release = threading.Event(), threading.Event()
        original = c._persist
        def blocked(offset, data):
            if offset == 8:
                entered.set()
                if not release.wait(2): raise OSError('fixture release timeout')
            original(offset, data)
        payload = bytes(range(48))
        class GapStream(io.BytesIO):
            def read(inner, size):
                offset = inner.tell()
                if offset <= 8 or offset > 28: c._queue.join()
                if offset == 12: self.assertTrue(entered.wait(2))
                if offset == 28:
                    release.set()
                    c._queue.join()
                return super().read(size)
        with mock.patch.object(c, '_persist', side_effect=blocked):
            a.start_collector('api', GapStream(payload))
            a.start_collector('ui', io.BytesIO())
            result = a.settle('success')
        self.assertTrue(result.settled)
        self.assertFalse(result.capture_complete)
        tails = self.assert_ranges(a, 'api', payload)
        self.assertEqual([(int(p.stem), p.stat().st_size) for p in tails], [(8, 8), (28, 20)])
        self.assertEqual(len(r.settled_attempts()), 1)

    def test_buffered_pipe_drains_short_output_before_eof(self):
        import time
        a = self.retention().begin()
        read_fd, write_fd = os.pipe()
        try:
            a.start_collector('api', os.fdopen(read_fd, 'rb'))
            a.start_collector('ui', io.BytesIO())
            os.write(write_fd, b'live\x00\xff')
            deadline = time.monotonic() + 2
            while a.role_paths['api'].stat().st_size != 6 and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertEqual(a.role_paths['api'].read_bytes(), b'live\x00\xff')
            self.assertFalse(a.collectors['api'].reached_eof)
        finally:
            os.close(write_fd)
        self.assertTrue(a.settle('success').capture_complete)

    def test_partial_tail_directory_creation_refuses_without_spawning(self):
        r = self.retention()
        original = os.mkdir
        def fail(name, *args, **kwargs):
            if name == 'ui-tail': raise OSError('synthetic tail-directory failure')
            return original(name, *args, **kwargs)
        with mock.patch.object(launcher.raw_log_retention.os, 'mkdir', side_effect=fail):
            with self.assertRaises(launcher.RawLogRetentionError): r.begin()
        self.assertEqual(list(r.root.iterdir()), [])

    def test_incomplete_range_cannot_claim_complete_capture(self):
        r = self.retention(max_settled=1)
        a, _ = self.settle_with_payload(r, 'success', bytes(range(96)))
        tail = sorted(a.tail_paths['api'].iterdir())[-1]
        tail.rename(tail.with_name('00000000000000000065.raw'))
        before = self.evidence_bytes(a)
        with self.assertRaises(launcher.RawLogRetentionError): r.begin()
        self.assertEqual(self.evidence_bytes(a), before)

    def test_unsafe_tail_directory_is_not_followed_or_pruned(self):
        r = self.retention(max_settled=1)
        a, _ = self.settle_with_payload(r, 'success')
        outside = self.root / 'private-outside'
        outside.mkdir(mode=0o700)
        payload = outside / 'must-stay'
        payload.write_bytes(b'synthetic evidence')
        a.tail_paths['api'].rmdir()
        a.tail_paths['api'].symlink_to(outside, target_is_directory=True)
        with mock.patch.object(launcher.raw_log_retention.os, 'unlink', wraps=os.unlink) as remove:
            with self.assertRaises(launcher.RawLogRetentionError): r.begin()
            self.assertEqual(remove.call_count, 0)
        self.assertEqual(payload.read_bytes(), b'synthetic evidence')

    def test_readiness_child_exit_reports_exact_prefix_and_tail_hint(self):
        a = self.retention().begin()
        hint = a.diagnostic_hint()
        with mock.patch.object(launcher, 'owned_child_exited', return_value=True):
            with self.assertRaisesRegex(RuntimeError, 'Prefix files alone are not complete logs') as error:
                launcher.wait_ready(lambda: False, [], 0, 'timeout', raw_log_hint=hint)
        self.assertIn(str(a.tail_paths['api']), str(error.exception))
        a.settle('spawn_failed')

    @staticmethod
    def paced(attempt, role, payload, chunk=64 * 1024):
        class Stream(io.BytesIO):
            def read(self, size=-1):
                attempt.collectors[role]._queue.join()
                return super().read(min(size, chunk))
        return Stream(payload)

    def assert_ranges(self, attempt, role, payload):
        prefix = attempt.role_paths[role].read_bytes()
        self.assertEqual(prefix, payload[:len(prefix)])
        end = len(prefix)
        total = end
        tails = sorted(attempt.tail_paths[role].iterdir())
        self.assertLessEqual(len(tails), 3)
        for path in tails:
            start = int(path.stem)
            data = path.read_bytes()
            self.assertGreaterEqual(start, end)
            self.assertLessEqual(len(data), attempt.retention.segment_bytes)
            self.assertEqual(data, payload[start:start + len(data)])
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            end = start + len(data)
            total += len(data)
        self.assertLessEqual(total, attempt.retention.role_limit)
        return tails

    def test_segment_boundaries_binary_offsets_and_mixed_roles(self):
        for size in (0, 15, 32, 33, 64, 127, 128, 129, 513):
            for noisy in ('api', 'ui'):
                with self.subTest(size=size, noisy=noisy):
                    a = self.retention().begin()
                    payload = bytes(range(256)) * 3
                    inputs = {noisy: payload[:size], ('ui' if noisy == 'api' else 'api'): b'\xff\x00short'}
                    for role, data in inputs.items():
                        a.start_collector(role, self.paced(a, role, data, chunk=19))
                    self.assertTrue(a.settle('success').capture_complete)
                    for role, data in inputs.items():
                        self.assert_ranges(a, role, data)
                    self.retention().current_usage()

    def test_short_writes_preserve_exact_ranges(self):
        a = self.retention().begin()
        original = os.write
        def short(fd, data):
            return original(fd, data[:3])
        with mock.patch.object(launcher.raw_log_retention.os, 'write', side_effect=short):
            a.start_collector('api', self.paced(a, 'api', bytes(range(200))))
            a.start_collector('ui', io.BytesIO())
            self.assertTrue(a.settle('success').capture_complete)
        self.assert_ranges(a, 'api', bytes(range(200)))

    def test_queue_gaps_before_and_after_prefix_keep_original_offsets(self):
        import threading
        for prefix in (32, 8):
            with self.subTest(prefix=prefix):
                a = self.retention(prefix_bytes=prefix).begin()
                c = a.collectors['api']
                c.BLOCK = 4
                c._queue = launcher.raw_log_retention.queue.Queue(1)
                entered, release = threading.Event(), threading.Event()
                original = c._persist
                def blocked(offset, data):
                    if offset == 0:
                        entered.set()
                        self.assertTrue(release.wait(2))
                    original(offset, data)
                payload = bytes(range(40))
                class GapStream(io.BytesIO):
                    def read(inner, size):
                        if inner.tell() == 4:
                            self.assertTrue(entered.wait(2))
                        if inner.tell() == 20:
                            release.set()
                            c._queue.join()
                        if inner.tell() > 20:
                            c._queue.join()
                        return super().read(size)
                with mock.patch.object(c, '_persist', side_effect=blocked):
                    a.start_collector('api', GapStream(payload))
                    a.start_collector('ui', io.BytesIO())
                    result = a.settle('success')
                self.assertTrue(result.settled)
                self.assertFalse(result.capture_complete)
                self.assertEqual(c.total_bytes, 40)
                self.assertTrue(c.dropped)
                tails = self.assert_ranges(a, 'api', payload)
                self.assertIn(20, [int(p.stem) for p in tails])
                self.retention().current_usage()

    def test_disk_faults_do_not_stop_reader_or_change_outcome(self):
        for operation in ('write', 'fsync', 'open', 'unlink'):
            with self.subTest(operation=operation):
                a = self.retention().begin()
                original = getattr(os, operation)
                def fault(*args, **kwargs):
                    # Fail only the raw writer, never metadata or fixture I/O.
                    import threading
                    if threading.current_thread().name == 'zeroos-raw-writer':
                        if operation not in ('open', 'unlink') or str(args[0]).endswith('.raw'):
                            raise OSError('synthetic persistence fault')
                    return original(*args, **kwargs)
                with mock.patch.object(launcher.raw_log_retention.os, operation, side_effect=fault):
                    a.start_collector('api', io.BytesIO(bytes(range(256)) * 3))
                    a.start_collector('ui', io.BytesIO())
                    result = a.settle('failed')
                self.assertTrue(result.settled)
                self.assertFalse(result.capture_complete)
                self.assertEqual(a.collectors['api'].total_bytes, 768)
                self.assertEqual(json.loads(a.metadata_path.read_text())['outcome'], 'failed')
                self.assertTrue(any(record.directory == a.directory
                                    for record in a.retention.settled_attempts()))

    def test_blocked_writer_does_not_keep_interpreter_alive(self):
        program = """
import io, sys, threading, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from raw_log_retention import RawLogRetention
r = RawLogRetention(Path(sys.argv[2]))
a = r.begin()
c = a.collectors['api']
block = threading.Event()
c._persist = lambda *args: block.wait()
a.start_collector('api', io.BytesIO(b'x' * (4 * 1024 * 1024)))
c.thread.join(1)
assert c.reached_eof
start = time.monotonic()
assert not c.finalize(.05)
assert time.monotonic() - start < .5
assert c.writer.daemon and c.thread.daemon
# Normal interpreter exit, deliberately no os._exit and no writer release.
"""
        result = subprocess.run([sys.executable, '-B', '-c', program, str(ROOT / 'scripts'), str(self.runtime)], timeout=3)
        self.assertEqual(result.returncode, 0)
        old = next((self.runtime / 'raw-launch-attempts').glob('attempt-*'))
        before = {str(p.relative_to(old)): p.read_bytes() for p in old.rglob('*') if p.is_file()}
        new = launcher.RawLogRetention(self.runtime).begin()
        new.settle('spawn_failed')
        self.assertEqual(before, {str(p.relative_to(old)): p.read_bytes() for p in old.rglob('*') if p.is_file()})

    def test_synthetic_kill_at_rotation_append_and_sync_boundaries(self):
        program = """
import io, os, signal, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import raw_log_retention as m
r = m.RawLogRetention(Path(sys.argv[2]), role_limit=128, prefix_bytes=32)
a = r.begin()
phase = sys.argv[3]
rawfds = set()
original_open, original_unlink, original_write, original_sync = os.open, os.unlink, os.write, os.fsync
def die():
    os.kill(os.getpid(), signal.SIGKILL)
    time.sleep(10)
    os._exit(99)
def opened(name, *args, **kwargs):
    fd = original_open(name, *args, **kwargs)
    if str(name).endswith('.raw'):
        rawfds.add(fd)
        if phase == 'empty-create' and str(name).startswith('00000000000000000128'): die()
    return fd
def unlinked(name, *args, **kwargs):
    result = original_unlink(name, *args, **kwargs)
    if phase == 'oldest-unlink' and str(name).endswith('.raw'): die()
    return result
def written(fd, data):
    if phase == 'append' and fd in rawfds:
        original_write(fd, data[:3]); die()
    return original_write(fd, data)
def synced(fd):
    if fd in rawfds and phase == 'before-sync': die()
    result = original_sync(fd)
    if fd in rawfds and phase == 'after-sync': die()
    return result
os.open, os.unlink, os.write, os.fsync = opened, unlinked, written, synced
a.start_collector('api', io.BytesIO(bytes(range(256)) * 3))
a.collectors['api'].thread.join(2)
a.collectors['api'].writer.join(2)
raise RuntimeError('fault was not reached')
"""
        for phase in ('oldest-unlink', 'empty-create', 'append', 'before-sync', 'after-sync'):
            with self.subTest(phase=phase):
                runtime = self.root / phase
                runtime.mkdir(mode=0o700)
                result = subprocess.run([sys.executable, '-B', '-c', program, str(ROOT / 'scripts'), str(runtime), phase], timeout=5)
                self.assertEqual(result.returncode, -9)
                r = launcher.RawLogRetention(runtime, role_limit=128, prefix_bytes=32)
                directory = next(r.root.glob('attempt-*'))
                tails = sorted((directory / 'api-tail').iterdir())
                if phase == 'oldest-unlink': self.assertEqual(len(tails), 2)
                if phase == 'empty-create': self.assertEqual([p.stat().st_size for p in tails], [32, 32, 0])
                before = {str(p.relative_to(directory)): p.read_bytes() for p in directory.rglob('*') if p.is_file()}
                payload = bytes(range(256)) * 3
                for path in tails:
                    self.assertEqual(path.read_bytes(), payload[int(path.stem):int(path.stem) + path.stat().st_size])
                new = r.begin()
                new.settle('spawn_failed')
                self.assertEqual(before, {str(p.relative_to(directory)): p.read_bytes() for p in directory.rglob('*') if p.is_file()})

    def test_exact_legacy_layout_coexists_without_migration(self):
        r = self.retention(max_settled=2)
        legacy, _ = self.settle_with_payload(r, 'failed', b'old')
        for path in legacy.tail_paths.values(): path.rmdir()
        md = json.loads(legacy.metadata_path.read_text())
        md['schema'] = 1
        del md['layout']
        del md['profile']
        legacy.metadata_path.write_text(json.dumps(md))
        before = self.evidence_bytes(legacy)
        current, _ = self.settle_with_payload(r, 'success', b'new')
        next_attempt = r.begin()
        self.assertFalse(current.directory.exists())
        self.assertEqual(self.evidence_bytes(legacy), before)
        next_attempt.settle('spawn_failed')
        # Explicit legacy pointer and legacy pruning remain supported.
        r.pointer_path.write_text(json.dumps(launcher.raw_log_retention._pointer(legacy.directory.name, False)))
        r._remove_attempt(next(v for v in r.settled_attempts() if v.directory == legacy.directory))
        self.assertFalse(legacy.directory.exists())

    def test_unknown_layout_unsafe_segments_and_nested_prune_fail_closed(self):
        for defect in ('layout', 'schema', 'symlink', 'hardlink', 'overlap', 'oversize', 'extra', 'changed'):
            with self.subTest(defect=defect):
                runtime = self.root / defect
                runtime.mkdir(mode=0o700)
                r = launcher.RawLogRetention(runtime, role_limit=128, prefix_bytes=32, max_settled=1)
                a, _ = self.settle_with_payload(r, 'failed', bytes(range(128)))
                record = r.settled_attempts()[0]
                segment = sorted(a.tail_paths['api'].iterdir())[0]
                if defect in ('layout', 'schema'):
                    md = json.loads(a.metadata_path.read_text())
                    md[defect] = 'unknown'
                    a.metadata_path.write_text(json.dumps(md))
                elif defect == 'symlink':
                    segment.unlink(); segment.symlink_to(a.role_paths['api'])
                elif defect == 'hardlink':
                    segment.unlink(); os.link(a.role_paths['api'], segment)
                elif defect == 'overlap': segment.rename(segment.with_name('00000000000000000001.raw'))
                elif defect == 'oversize': os.truncate(segment, 33)
                elif defect == 'extra': (a.tail_paths['api'] / 'unexpected').write_bytes(b'owner-like synthetic evidence')
                else:
                    md = json.loads(a.metadata_path.read_text())
                    md.update(state='active', outcome=None, collectorFinalized=False, captureComplete=False, rolesStarted=[])
                    a.metadata_path.write_text(json.dumps(md))
                before = self.evidence_bytes(a)
                with mock.patch.object(launcher.raw_log_retention.os, 'unlink', wraps=os.unlink) as remove:
                    with self.assertRaises(launcher.RawLogRetentionError):
                        r._remove_attempt(record)
                    self.assertEqual(remove.call_count, 0)
                self.assertEqual(self.evidence_bytes(a), before)

    def test_overhead_reservation_is_enforced_before_creation(self):
        with self.assertRaises(launcher.RawLogRetentionError):
            self.retention(overhead_reserve=79 * 1024)
        self.assertFalse((self.runtime / 'raw-launch-attempts').exists())
        a = self.retention().begin()
        overhead = self.retention().current_usage()
        self.assertLess(overhead + 4 * 4096, 128 * 1024)
        a.settle('spawn_failed')

    @staticmethod
    def settle_with_payload(retention, outcome: str, api: bytes = b"", ui: bytes = b""):
        attempt = retention.begin()
        attempt.start_collector("api", io.BytesIO(api))
        attempt.start_collector("ui", io.BytesIO(ui))
        result = attempt.settle(outcome)
        return attempt, result

    def test_abrupt_exit_preserves_recent_bytes_without_settlement(self):
        program = """
import io, os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from raw_log_retention import RawLogRetention
r = RawLogRetention(Path(sys.argv[2]))
a = r.begin()
payload = b'A' * (20 * 1024 * 1024) + b'RECENT-BINARY-TAIL\\x00\\xff'
class Paced(io.BytesIO):
    def read(self, size):
        q = getattr(a.collectors['api'], '_queue', None)
        if q is not None: q.join()
        return super().read(size)
a.start_collector('api', Paced(payload))
a.collectors['api'].thread.join(10)
# Wait for accepted blocks to persist, but never call settle/finalize.
writer = getattr(a.collectors['api'], 'writer', None)
if writer is not None: writer.join(10)
os._exit(0)
"""
        result = subprocess.run([sys.executable, '-B', '-c', program,
                                 str(ROOT / 'scripts'), str(self.runtime)], timeout=30)
        self.assertEqual(result.returncode, 0)
        attempt = next((self.runtime / 'raw-launch-attempts').glob('attempt-*'))
        raw_files = [attempt / 'api.log']
        if (attempt / 'api-tail').exists():
            raw_files += sorted((attempt / 'api-tail').iterdir())
        self.assertTrue(any(b'RECENT-BINARY-TAIL\x00\xff' in p.read_bytes() for p in raw_files))
        self.assertEqual(json.loads((attempt / 'attempt.json').read_text())['state'], 'active')

    def test_attempt_is_private_and_keeps_binary_prefix_and_offset_tails(self) -> None:
        retention = self.retention()
        payload = bytes(range(256)) * 3
        attempt = retention.begin()
        attempt.start_collector("api", io.BytesIO(payload))
        attempt.start_collector("ui", io.BytesIO(b"\xff\x00ui"))
        result = attempt.settle("failed")

        self.assertTrue(result.settled)
        self.assertTrue(result.capture_complete)
        self.assertEqual(stat.S_IMODE(attempt.directory.stat().st_mode), 0o700)
        for path in attempt.role_paths.values():
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertLessEqual(path.stat().st_size, 128)
        retained = attempt.role_paths["api"].read_bytes()
        self.assertTrue(retained.startswith(payload[:32]))
        tails = sorted(attempt.tail_paths["api"].iterdir())
        self.assertEqual(len(tails), 3)
        self.assertEqual(b"".join(p.read_bytes() for p in tails), payload[-96:])
        self.assertIn("offset", attempt.diagnostic_hint().lower())
        self.assertEqual(attempt.role_paths["ui"].read_bytes(), b"\xff\x00ui")

    def test_collector_continues_draining_after_limit(self) -> None:
        class CountingStream(io.BytesIO):
            reads = 0

            def read(self, size=-1):
                self.reads += 1
                return super().read(min(size, 64))

        stream = CountingStream(b"x" * 8192)
        attempt = self.retention().begin()
        attempt.start_collector("api", stream)
        attempt.start_collector("ui", io.BytesIO())
        result = attempt.settle("aborted")
        self.assertGreater(stream.reads, 2)
        self.assertEqual(attempt.collectors["api"].total_bytes, 8192)
        self.assertEqual(attempt.role_paths["api"].stat().st_size, 32)

    def test_success_is_pruned_before_older_failures(self) -> None:
        retention = self.retention(max_settled=3)
        failed_old, _ = self.settle_with_payload(retention, "failed")
        success, _ = self.settle_with_payload(retention, "success")
        failed_new, _ = self.settle_with_payload(retention, "aborted")
        active = retention.begin()
        self.assertTrue(failed_old.directory.exists())
        self.assertFalse(success.directory.exists())
        self.assertTrue(failed_new.directory.exists())
        active.settle("spawn_failed")

    def test_oldest_failure_is_pruned_after_successes_are_exhausted(self) -> None:
        retention = self.retention(max_settled=2)
        oldest, _ = self.settle_with_payload(retention, "failed")
        newest, _ = self.settle_with_payload(retention, "aborted")
        active = retention.begin()
        self.assertFalse(oldest.directory.exists())
        self.assertTrue(newest.directory.exists())
        active.settle("spawn_failed")

    def test_eight_settled_attempt_limit_reserves_the_active_slot(self) -> None:
        retention = self.retention(max_settled=8)
        attempts = [self.settle_with_payload(retention, "success")[0] for _ in range(8)]
        self.assertEqual(sum(path.exists() for path in (a.directory for a in attempts)), 8)
        active = retention.begin()
        self.assertEqual(sum(path.exists() for path in (a.directory for a in attempts)), 7)
        active.start_collector("api", io.BytesIO())
        active.start_collector("ui", io.BytesIO())
        active.settle("success")
        self.assertEqual(len(list(retention.settled_attempts())), 8)

    def test_aggregate_reservation_prunes_before_spawn_capacity_is_committed(self) -> None:
        retention = self.retention(role_limit=128, aggregate_limit=2 * 1024 * 1024, overhead_reserve=128 * 1024)
        first, _ = self.settle_with_payload(retention, "success", b"a" * 128, b"b" * 128)
        second, _ = self.settle_with_payload(retention, "failed", b"c" * 128, b"d" * 128)
        retention.aggregate_limit = retention.current_usage() + retention.active_reservation - 1
        active = retention.begin()
        self.assertFalse(first.directory.exists())
        self.assertTrue(second.directory.exists())
        self.assertLessEqual(retention.current_usage() + retention.active_reservation, retention.aggregate_limit)
        active.settle("spawn_failed")

    def test_full_default_role_capacity_includes_metadata_and_active_reservation(self) -> None:
        retention = launcher.RawLogRetention(self.runtime, token_factory=lambda: os.urandom(8).hex())
        settled = []
        for _ in range(7):
            attempt = retention.begin()
            for role in ("api", "ui"):
                attempt.start_collector(role, io.BytesIO())
            attempt.settle("failed")
            for path in attempt.role_paths.values():
                path.write_bytes(b"")
                os.truncate(path, launcher.raw_log_retention.RAW_LOG_PREFIX_BYTES)
                tail = attempt.tail_paths[path.stem]
                for index in range(3):
                    segment = tail / f"{(index + 1) * launcher.raw_log_retention.RAW_LOG_PREFIX_BYTES:020d}.raw"
                    segment.touch(mode=0o600)
                    os.truncate(segment, launcher.raw_log_retention.RAW_LOG_PREFIX_BYTES)
            settled.append(attempt)
        active = retention.begin()
        self.assertLess(len([a for a in settled if a.directory.exists()]), 7)
        self.assertLessEqual(retention.current_usage() + retention.active_reservation, launcher.RAW_LOG_AGGREGATE_LIMIT)
        active.settle("spawn_failed")

    @staticmethod
    def crash_left(retention, state="active"):
        attempt = retention.begin()
        for collector in attempt.collectors.values():
            collector.output.close()
        attempt.role_paths["api"].write_bytes(b"protected crash evidence\x00\xff")
        if state == "unsettled":
            metadata = json.loads(attempt.metadata_path.read_text())
            metadata.update(state="unsettled", outcome="aborted", collectorFinalized=False, rolesStarted=["api"])
            attempt.metadata_path.write_text(json.dumps(metadata) + "\n")
        return attempt

    @staticmethod
    def evidence_bytes(attempt):
        return {str(p.relative_to(attempt.directory)): p.read_bytes() for p in attempt.directory.rglob("*") if p.is_file()}

    def test_crash_left_active_allows_restart_with_production_capacity(self):
        self.check_protected_restart("active")

    def test_crash_left_unsettled_allows_restart_with_production_capacity(self):
        self.check_protected_restart("unsettled")

    def check_protected_restart(self, state):
        retention = launcher.RawLogRetention(self.runtime, max_settled=1)
        old = self.crash_left(retention, state)
        before = self.evidence_bytes(old)
        self.assertLess(retention.current_usage() + retention.active_reservation, retention.aggregate_limit)
        new = retention.begin()
        new.settle("spawn_failed")
        self.assertEqual(self.evidence_bytes(old), before)
        self.assertEqual(len(retention.settled_attempts()), 1)

    def test_protected_evidence_prunes_success_before_failure(self):
        self.check_protected_pressure(False)

    def test_protected_evidence_prunes_failure_after_success_exhausted(self):
        self.check_protected_pressure(True)

    def check_protected_pressure(self, exhaust_successes):
        retention = launcher.RawLogRetention(self.runtime)
        failure, _ = self.settle_with_payload(retention, "failed", b"failure")
        success, _ = self.settle_with_payload(retention, "success", b"success")
        old = self.crash_left(retention)
        before = self.evidence_bytes(old)
        records = retention.settled_attempts()
        success_usage = next(r.usage for r in records if r.directory == success.directory)
        retention.aggregate_limit = retention.current_usage() + retention.active_reservation - 1
        if exhaust_successes:
            retention.aggregate_limit -= success_usage + 4096
            # Keep enough capacity for protected bytes and the new reservation.
            retention.aggregate_limit = max(retention.aggregate_limit,
                retention.active_reservation + sum(p.stat().st_size for p in old.directory.iterdir()) + 8192)
            # Settled role bytes make pressure unambiguous on different filesystems.
            for path in failure.role_paths.values():
                with path.open("r+b") as handle: handle.truncate(1024 * 1024)
            retention.aggregate_limit = retention.current_usage() + retention.active_reservation - success_usage - 65536
        new = retention.begin()
        new.settle("spawn_failed")
        self.assertFalse(success.directory.exists())
        self.assertEqual(failure.directory.exists(), not exhaust_successes)
        self.assertEqual(self.evidence_bytes(old), before)

    def test_protected_capacity_refuses_launcher_before_spawn(self):
        retention = launcher.RawLogRetention(self.runtime)
        old = self.crash_left(retention)
        before = self.evidence_bytes(old)
        retention.aggregate_limit = retention.current_usage() + retention.active_reservation - 1
        (self.root / "node_modules/tsx/dist").mkdir(parents=True)
        (self.root / "node_modules/tsx/dist/loader.mjs").write_text("// inert")
        old_cwd = Path.cwd()
        try:
            with (mock.patch.object(launcher, "ROOT", self.root),
                  mock.patch.object(launcher, "mark"),
                  mock.patch.object(launcher, "port_busy", return_value=False),
                  mock.patch.object(launcher, "resolve_owned_node", return_value="/synthetic/node"),
                  mock.patch.object(launcher, "fixed_recovery_observer", return_value=("/synthetic/observer", "a" * 64)),
                  mock.patch.object(launcher, "RawLogRetention", return_value=retention),
                  mock.patch.object(launcher.subprocess, "Popen") as spawn,
                  mock.patch.object(launcher, "log")):
                self.assertEqual(launcher.main(), 1)
                self.assertEqual(spawn.call_count, 0)
        finally:
            os.chdir(old_cwd)
        self.assertEqual(self.evidence_bytes(old), before)
        self.assertEqual(len(list(retention.root.glob("attempt-*"))), 1)

    def test_live_launcher_lock_refuses_before_retention_creation(self):
        old_cwd = Path.cwd()
        try:
            with (mock.patch.object(launcher, "ROOT", self.root),
                  mock.patch.object(launcher, "mark"),
                  mock.patch.object(launcher, "log"),
                  mock.patch.object(launcher, "RawLogRetention") as retention,
                  mock.patch.object(launcher.subprocess, "Popen") as spawn):
                with (self.runtime / "launcher.lock").open("a") as lock:
                    launcher.fcntl.flock(lock, launcher.fcntl.LOCK_EX | launcher.fcntl.LOCK_NB)
                    self.assertEqual(launcher.main(), 1)
                self.assertEqual(retention.call_count, 0)
                self.assertEqual(spawn.call_count, 0)
        finally:
            os.chdir(old_cwd)

    def test_ambiguous_attempt_still_refuses(self):
        retention = self.retention()
        retention._ensure_root()
        (retention.root / "attempt-ambiguous").mkdir(mode=0o700)
        with self.assertRaises(launcher.RawLogRetentionError):
            retention.begin()

    def test_writer_impossible_metadata_matrix_preserves_all_evidence(self):
        cases = [
            ("success_missing_roles", {"outcome": "success", "rolesStarted": []}),
            ("ui_only", {"rolesStarted": ["ui"]}),
            ("complete_without_roles", {"captureComplete": True, "rolesStarted": []}),
            ("complete_api_only", {"captureComplete": True, "rolesStarted": ["api"]}),
            ("spawn_failed_both", {"outcome": "spawn_failed", "rolesStarted": ["api", "ui"]}),
            ("active_outcome", {"state": "active", "collectorFinalized": False}),
            ("active_complete", {"state": "active", "outcome": None,
                "collectorFinalized": False, "captureComplete": True, "rolesStarted": ["api", "ui"]}),
            ("active_roles", {"state": "active", "outcome": None,
                "collectorFinalized": False, "rolesStarted": ["api"]}),
            ("timestamp_mismatch", {"createdWallNs": -1}),
            ("identity_mismatch", {"attempt": "attempt-other"}),
            ("unsettled_finalized", {"state": "unsettled"}),
            ("settled_unfinalized", {"collectorFinalized": False}),
            ("unsettled_no_outcome", {"state": "unsettled", "outcome": None,
                "collectorFinalized": False}),
        ]
        for label, overrides in cases:
            with self.subTest(case=label):
                runtime = self.root / label
                runtime.mkdir(mode=0o700)
                retention = launcher.RawLogRetention(runtime, max_settled=1)
                old = self.crash_left(retention)
                metadata = json.loads(old.metadata_path.read_text())
                metadata.update(state="settled", outcome="failed", collectorFinalized=True,
                                captureComplete=False, rolesStarted=[])
                metadata.update(overrides)
                old.metadata_path.write_text(json.dumps(metadata) + "\n")
                before = self.evidence_bytes(old)
                self.assertTrue(old.role_paths["api"].read_bytes())
                with mock.patch.object(retention, "_remove_attempt", wraps=retention._remove_attempt) as prune:
                    refused = False
                    try:
                        new = retention.begin()
                        for collector in new.collectors.values(): collector.output.close()
                    except launcher.RawLogRetentionError:
                        refused = True
                    self.assertEqual((refused, prune.call_count, old.directory.exists()), (True, 0, True))
                    self.assertEqual(self.evidence_bytes(old), before)

    def test_writer_valid_metadata_matrix(self):
        cases = [("active", None, False, [])]
        for state in ("settled", "unsettled"):
            for outcome in ("success", "failed", "aborted", "spawn_failed"):
                for roles in ([], ["api"], ["api", "ui"]):
                    if outcome == "success" and len(roles) != 2: continue
                    if outcome == "spawn_failed" and len(roles) == 2: continue
                    for complete in (False, True):
                        if complete and len(roles) != 2: continue
                        cases.append((state, outcome, complete, roles))
        for index, (state, outcome, complete, roles) in enumerate(cases):
            with self.subTest(state=state, outcome=outcome, complete=complete, roles=roles):
                runtime = self.root / str(index)
                runtime.mkdir(mode=0o700)
                retention = launcher.RawLogRetention(runtime, max_settled=1)
                old = self.crash_left(retention)
                metadata = json.loads(old.metadata_path.read_text())
                metadata.update(state=state, outcome=outcome, collectorFinalized=state == "settled",
                                captureComplete=complete, rolesStarted=roles)
                # These are valid metadata controls: unstarted non-active roles
                # must also have their actual precreated empty range layout.
                if state != "active" and "api" not in roles:
                    old.role_paths["api"].write_bytes(b"")
                old.metadata_path.write_text(json.dumps(metadata) + "\n")
                before = self.evidence_bytes(old)
                new = retention.begin()
                new.settle("spawn_failed")
                self.assertEqual(old.directory.exists(), state != "settled")
                if state != "settled": self.assertEqual(self.evidence_bytes(old), before)

    def test_timestamp_tampering_cannot_reorder_two_successes(self):
        retention = launcher.RawLogRetention(self.runtime, max_settled=2)
        older, _ = self.settle_with_payload(retention, "success", b"older evidence")
        newer, _ = self.settle_with_payload(retention, "success", b"newer evidence")
        metadata = json.loads(newer.metadata_path.read_text())
        metadata["createdWallNs"] = -1
        newer.metadata_path.write_text(json.dumps(metadata) + "\n")
        before = [self.evidence_bytes(a) for a in (older, newer)]
        with mock.patch.object(retention, "_remove_attempt", wraps=retention._remove_attempt) as prune:
            refused = False
            try:
                new = retention.begin()
                for collector in new.collectors.values(): collector.output.close()
            except launcher.RawLogRetentionError:
                refused = True
            self.assertEqual((refused, prune.call_count, older.directory.exists(), newer.directory.exists()),
                             (True, 0, True, True))
            self.assertEqual([self.evidence_bytes(a) for a in (older, newer)], before)

    def test_malformed_settlement_metadata_never_becomes_a_pruning_candidate(self) -> None:
        retention = self.retention(max_settled=1)
        settled, _ = self.settle_with_payload(retention, "success")
        metadata = json.loads(settled.metadata_path.read_text())
        metadata["rolesStarted"] = ["admin"]
        settled.metadata_path.write_text(json.dumps(metadata, separators=(",", ":")) + "\n")
        os.chmod(settled.metadata_path, 0o600)
        with self.assertRaises(launcher.RawLogRetentionError):
            retention.begin()
        self.assertTrue(settled.directory.exists())

        metadata["rolesStarted"] = ["api", "ui"]
        settled.metadata_path.write_text(json.dumps(metadata, separators=(",", ":")) + "\n")
        retention.pointer_path.write_text("[]\n")
        os.chmod(retention.pointer_path, 0o600)
        with self.assertRaises(launcher.RawLogRetentionError):
            retention.begin()
        self.assertTrue(settled.directory.exists())

    def test_symlinks_hardlinks_and_partial_file_creation_are_refused(self) -> None:
        outside = self.root / "outside"
        outside.mkdir()
        unsafe_runtime = self.root / "unsafe-runtime"
        unsafe_runtime.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(launcher.RawLogRetentionError):
            launcher.RawLogRetention(unsafe_runtime).begin()

        retention = self.retention()
        original_open = launcher.raw_log_retention.os.open

        def fail_ui(path, flags, mode=0o777, *args, **kwargs):
            if str(path).endswith("ui.log"):
                raise OSError("synthetic create failure")
            return original_open(path, flags, mode, *args, **kwargs)

        with mock.patch.object(launcher.raw_log_retention.os, "open", side_effect=fail_ui):
            with self.assertRaises(launcher.RawLogRetentionError):
                retention.begin()
        self.assertEqual(list(retention.root.glob("attempt-*")), [])

        fresh = self.retention()
        settled, _ = self.settle_with_payload(fresh, "success", b"api", b"ui")
        hardlink = settled.directory / "extra"
        os.link(settled.role_paths["api"], hardlink)
        with self.assertRaises(launcher.RawLogRetentionError):
            fresh.begin()
        self.assertTrue(settled.directory.exists())

    def test_failed_creation_after_pruning_does_not_leave_a_stale_pointer(self) -> None:
        retention = self.retention(max_settled=1)
        previous, _ = self.settle_with_payload(retention, "success")
        self.assertTrue(retention.pointer_path.exists())
        retention.token_factory = lambda: "unsafe token"
        with self.assertRaises(launcher.RawLogRetentionError):
            retention.begin()
        self.assertFalse(previous.directory.exists())
        if retention.pointer_path.exists():
            pointer = json.loads(retention.pointer_path.read_text())
            self.assertTrue((retention.root / pointer["attempt"]).is_dir())

    def test_recording_failure_is_truthful_and_does_not_stop_drain(self) -> None:
        attempt = self.retention().begin()
        stream = io.BytesIO(b"z" * 1024)
        attempt.collectors["api"].fail_writes_for_test = True
        attempt.start_collector("api", stream)
        attempt.start_collector("ui", io.BytesIO())
        result = attempt.settle("failed")
        self.assertTrue(result.settled)
        self.assertFalse(result.capture_complete)
        metadata = json.loads(attempt.metadata_path.read_text())
        self.assertFalse(metadata["captureComplete"])
        self.assertEqual(metadata["outcome"], "failed")

    def test_launcher_records_success_failure_abort_and_spawn_failure(self) -> None:
        outcomes = []
        for mode in ("success", "failed", "aborted", "spawn_failed", "cleanup_failed"):
            case_root = self.root / mode
            (case_root / "node_modules/tsx/dist").mkdir(parents=True)
            (case_root / "node_modules/tsx/dist/loader.mjs").write_text("// inert\n")
            calls = []

            def spawn(args, **_kwargs):
                calls.append(args)
                if mode == "spawn_failed":
                    raise OSError("synthetic spawn failure")
                return FakeChild(65000 + len(calls), b"\xffchild-output")

            def handoff(*_args, **_kwargs):
                if mode == "failed":
                    raise RuntimeError("synthetic readiness failure")
                launcher.requested_exit = True
                return mode in ("success", "cleanup_failed")

            launcher.requested_exit = False
            old_cwd = Path.cwd()
            try:
                with (
                    mock.patch.object(launcher, "ROOT", case_root),
                    mock.patch.object(launcher, "mark"),
                    mock.patch.object(launcher.fcntl, "flock"),
                    mock.patch.object(launcher, "port_busy", return_value=False),
                    mock.patch.object(launcher, "resolve_owned_node", return_value="/synthetic/node"),
                  mock.patch.object(launcher, "fixed_recovery_observer", return_value=("/synthetic/observer", "a" * 64)),
                    mock.patch.object(launcher.subprocess, "Popen", side_effect=spawn),
                    mock.patch.object(launcher, "handoff_browser_when_ready", side_effect=handoff),
                    mock.patch.object(launcher, "cleanup_owned_processes", return_value=mode != "cleanup_failed"),
                    mock.patch.object(launcher, "log"),
                ):
                    launcher.main()
            finally:
                os.chdir(old_cwd)
                launcher.requested_exit = False
            metadata_paths = list((case_root / ".zeroos-runtime/raw-launch-attempts").glob("attempt-*/attempt.json"))
            self.assertEqual(len(metadata_paths), 1)
            outcomes.append(json.loads(metadata_paths[0].read_text())["outcome"])
        self.assertEqual(outcomes, ["success", "failed", "aborted", "spawn_failed", "failed"])

    def test_unsafe_retention_state_refuses_before_any_child_spawn(self) -> None:
        case_root = self.root / "refusal"
        (case_root / "node_modules/tsx/dist").mkdir(parents=True)
        (case_root / "node_modules/tsx/dist/loader.mjs").write_text("// inert\n")
        unsafe = case_root / ".zeroos-runtime/raw-launch-attempts/unknown"
        unsafe.mkdir(parents=True, mode=0o700)
        popen = mock.Mock(side_effect=AssertionError("child must not spawn"))
        old_cwd = Path.cwd()
        try:
            with (
                mock.patch.object(launcher, "ROOT", case_root),
                mock.patch.object(launcher, "mark"),
                mock.patch.object(launcher.fcntl, "flock"),
                mock.patch.object(launcher, "port_busy", return_value=False),
                mock.patch.object(launcher, "resolve_owned_node", return_value="/synthetic/node"),
                  mock.patch.object(launcher, "fixed_recovery_observer", return_value=("/synthetic/observer", "a" * 64)),
                mock.patch.object(launcher.subprocess, "Popen", popen),
                mock.patch.object(launcher, "log"),
            ):
                self.assertEqual(launcher.main(), 1)
        finally:
            os.chdir(old_cwd)
        popen.assert_not_called()

    def test_diagnostic_pointer_is_private_relative_and_s01_path_is_unchanged(self) -> None:
        retention = self.retention()
        attempt = retention.begin()
        pointer = json.loads(retention.pointer_path.read_text())
        self.assertEqual(set(pointer), {"schema", "layout", "attempt", "apiPrefix", "apiTail", "uiPrefix", "uiTail"})
        self.assertEqual(pointer["attempt"], attempt.directory.name)
        self.assertFalse(Path(pointer["apiPrefix"]).is_absolute())
        self.assertEqual(stat.S_IMODE(retention.pointer_path.stat().st_mode), 0o600)
        self.assertNotIn("startup-captures", str(attempt.directory))
        self.assertEqual(launcher.StartupCapture(self.runtime).directory.parent, self.runtime / "startup-captures")
        attempt.settle("spawn_failed")


if __name__ == "__main__":
    unittest.main(verbosity=2)
