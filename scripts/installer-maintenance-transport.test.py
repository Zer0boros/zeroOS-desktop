"""Focused installer maintenance transport tests confined to disposable roots."""
import hashlib
import os
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
from threading import Event, Thread
from time import monotonic
import unittest
from unittest.mock import patch

import installer_maintenance_transport as transport
from installer_maintenance_gate import ClosedClientGate
from installer_maintenance_peer import peer_cdhash


_TX, _TICKET, _TARGET = '1' * 32, '2' * 32, '3' * 64
_STAMP = b'{"fixture":"installer-bound exact bytes"}\n'
_FACTS = {'identity': 'f' * 64, 'pairs': 'a' * 64, 'schema': 7, 'jobs': False, 'phone': False}


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _cdhash(executable):
    raw = subprocess.run(['/usr/bin/codesign', '--display', '--verbose=4', '--arch', 'arm64', executable],
                         check=True, capture_output=True, timeout=10)
    value = (raw.stdout + raw.stderr).decode()
    [match] = [line[7:] for line in value.splitlines() if line.startswith('CDHash=')]
    return match


def _response(port, method):
    with socket.create_connection(('127.0.0.1', port), timeout=1) as client:
        client.sendall(method + b' / HTTP/1.1\r\nHost: local\r\nUpgrade: websocket\r\n\r\n')
        result = bytearray()
        while True:
            block = client.recv(4096)
            if not block:
                return bytes(result)
            result.extend(block)


@unittest.skipUnless(sys.platform == 'darwin', 'Mac kernel peer attribution is required')
class TransportTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-transport-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        (self.root/'data').mkdir(mode=0o700)
        self.stamp = self.root/'data'/('.zeroos-maintenance-door-'+_TX)
        self.engine = transport.inspect_process(os.getpid())

    def _run_thread(self, listener, activate=None, *, facts=None, timeout=2, prepare=None):
        failures, opened = [], []

        def stage():
            try:
                transport.serve_maintenance(listener.path, _TX, _TICKET, _TARGET, self.engine,
                                            lambda *_: True, lambda: facts if facts is not None else _FACTS,
                                            lambda data: transport.persist_door_stamp(self.root, _TX, data),
                                            activate or (lambda: opened.append(self.stamp.read_bytes())),
                                            door_sha256=_sha(_STAMP), timeout=timeout,prepare=prepare)
            except Exception as error:
                failures.append(error)

        thread = Thread(target=stage)
        thread.start()
        self.addCleanup(thread.join, 3)
        return thread, failures, opened

    def test_closed_gate_answers_every_request_until_exact_bound_stamp(self):
        with ClosedClientGate() as gate, transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=2) as listener:
            def activate():
                self.assertEqual(self.stamp.read_bytes(), _STAMP)
                gate.activate()
            thread, errors, _ = self._run_thread(listener, activate)
            session = listener.accept(self.engine, lambda *_: True)
            for verb in (b'GET', b'POST', b'OPTIONS', b'CONNECT'):
                self.assertEqual(_response(gate.port, verb), gate._CLOSED)
            self.assertFalse(self.stamp.exists())
            digest = session.challenge(_FACTS)
            session.heartbeat()
            self.assertEqual(session.open(digest, _STAMP), _sha(_STAMP))
            self.assertEqual(_response(gate.port, b'GET'), gate._OPEN)
            session.close()
            thread.join(1)
            self.assertEqual(errors, [])

    def test_wrong_committed_door_bytes_refused(self):
        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=2) as listener:
            thread, errors, opened = self._run_thread(listener)
            session = listener.accept(self.engine, lambda *_: True)
            digest = session.challenge(_FACTS)
            with self.assertRaises(transport.ProofError):
                session.open(digest, b'wrong bytes')
            thread.join(1)
            self.assertEqual(len(errors), 1)
            self.assertFalse(opened)
            self.assertFalse(self.stamp.exists())

    def test_authentication_precedes_bounded_stage_preparation(self):
        started, allowed, returned = Event(), Event(), Event()

        def prepare():
            started.set()
            if not allowed.wait(2):
                raise RuntimeError('Synthetic stage preparation was not released.')

        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=.3) as listener:
            stage, failures, _ = self._run_thread(listener, timeout=.3,prepare=prepare)
            session = listener.accept(self.engine, lambda *_: True)
            self.assertFalse(started.is_set())

            def wait_for_preparation():
                if started.wait(1) and not returned.wait(.4):
                    allowed.set()

            worker = Thread(target=wait_for_preparation)
            worker.start()
            try:
                session.prepare(2)
                self.assertTrue(allowed.is_set())
                self.assertEqual(session.challenge(_FACTS), _sha(transport._canonical(_FACTS)))
                session.close()
            finally:
                returned.set()
                allowed.set()
                worker.join(2)
            stage.join(2)
            self.assertEqual(failures, [])
            self.assertFalse(self.stamp.exists())

    def test_required_preparation_cannot_be_skipped_by_challenge(self):
        attempted = Event()
        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=2) as listener:
            stage, failures, opened = self._run_thread(listener,prepare=attempted.set)
            session = listener.accept(self.engine, lambda *_: True)
            with self.assertRaises(transport.ProofError):
                session.challenge(_FACTS)
            stage.join(2)
            self.assertEqual(len(failures), 1)
            self.assertFalse(attempted.is_set())
            self.assertFalse(opened)
            self.assertFalse(self.stamp.exists())

    def test_health_mismatch_aborts_and_stage_never_opens(self):
        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=2) as listener:
            thread, errors, opened = self._run_thread(listener)
            session = listener.accept(self.engine, lambda *_: True)
            with self.assertRaises(transport.ProofError):
                session.challenge({**_FACTS, 'schema': 6})
            thread.join(1)
            self.assertEqual(len(errors), 1)
            self.assertFalse(opened)
            self.assertFalse(self.stamp.exists())

    def test_refused_native_signer_ends_ticket_before_secret(self):
        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=2) as listener:
            thread, errors, opened = self._run_thread(listener)
            with self.assertRaises(transport.ProofError):
                listener.accept(self.engine, lambda *_: False)
            with self.assertRaises(transport.ProofError):
                listener.accept(self.engine, lambda *_: True)
            thread.join(1)
            self.assertEqual(len(errors), 1)
            self.assertFalse(opened)

    def test_heartbeat_timeout_never_stamps_or_activates(self):
        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=2) as listener:
            thread, errors, opened = self._run_thread(listener, timeout=.18)
            session = listener.accept(self.engine, lambda *_: True)
            session.challenge(_FACTS)
            thread.join(2)
            self.assertFalse(thread.is_alive())
            self.assertEqual(len(errors), 1)
            self.assertFalse(opened)
            self.assertFalse(self.stamp.exists())

    def test_preexisting_door_stamp_is_not_overwritten(self):
        self.stamp.write_bytes(b'unknown')
        with self.assertRaises(OSError):
            transport.persist_door_stamp(self.root, _TX, _STAMP)
        self.assertEqual(self.stamp.read_bytes(), b'unknown')
        self.assertEqual(list(self.stamp.parent.glob('.zeroos-maintenance-door-write-*')), [])

    def test_failed_stamp_fsync_cleans_only_unpublished_file(self):
        with patch.object(transport.os,'fsync',side_effect=OSError('fixture flush failure')), \
                self.assertRaisesRegex(OSError,'fixture flush failure'):
            transport.persist_door_stamp(self.root, _TX, _STAMP)
        self.assertFalse(self.stamp.exists())
        self.assertEqual(list(self.stamp.parent.glob('.zeroos-maintenance-door-write-*')), [])

    def test_a_substituted_temporary_stamp_is_not_removed(self):
        def replace_temp(source_fd,staged,target_fd,name):
            os.rename(staged,'owned-stamp',src_dir_fd=source_fd,dst_dir_fd=source_fd)
            fd=os.open(staged,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600,dir_fd=source_fd)
            with os.fdopen(fd,'wb') as handle:
                handle.write(b'unknown object')
            raise OSError('fixture path substitution')

        with patch.object(transport,'_rename_restore_exclusive',side_effect=replace_temp), \
                self.assertRaisesRegex(OSError,'fixture path substitution'):
            transport.persist_door_stamp(self.root, _TX, _STAMP)
        self.assertFalse(self.stamp.exists())
        [unknown]=self.stamp.parent.glob('.zeroos-maintenance-door-write-*')
        self.assertEqual(unknown.read_bytes(),b'unknown object')
        self.assertEqual((self.stamp.parent/'owned-stamp').read_bytes(),_STAMP)

    def test_real_kernel_attributed_dynamic_signature_of_separate_process(self):
        executable = self.engine.executable
        pinned = _cdhash(executable)
        verify = peer_cdhash(pinned)
        with transport.MaintenanceTransport(self.root, _TX, _TICKET, _TARGET, timeout=4) as listener:
            child = subprocess.Popen(
                [sys.executable, '-B', str(Path(__file__).resolve()), 'stage-child', str(listener.path),
                 str(self.engine.pid), pinned],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
            pid = child.pid
            flags = []
            try:
                self.assertTrue(select.select([child.stdout], [], [], 3)[0])
                self.assertEqual(child.stdout.readline(), b'ready\n')
                identity = transport.inspect_process(pid)
                self.assertEqual(identity.group, pid)
                def checked(connection, peer):
                    flags.append(peer.process.pid)
                    self.assertNotEqual(peer.process.pid, self.engine.pid)
                    self.assertFalse(peer_cdhash('0' * 40)(connection, peer))
                    return verify(connection, peer)
                session = listener.accept(identity, checked)
                session.close()
            finally:
                _, stderr = child.communicate(timeout=6)
                if child.returncode:
                    sys.stderr.write(stderr.decode())
            self.assertEqual((child.returncode, flags), (0, [pid]), stderr.decode())


class FrameTests(unittest.TestCase):
    class Frames:
        def __init__(self):
            self.values = []

        def write(self, value, _deadline):
            self.values.append(value)

        def read(self, _deadline):
            return dict(self.values[0])

    def test_host_cannot_echo_authenticated_request_into_its_reply(self):
        frames = self.Frames()
        engine = transport._Channel(frames, (_TX, _TICKET, _TARGET), b'k'*32, '9'*64, owner=True)
        request = engine.send('challenge', {}, None, 0)
        with self.assertRaises(transport.ProofError):
            engine.receive(request, 0)

    def test_replayed_and_wrong_request_bound_replies_refuse(self):
        frames = self.Frames()
        keys = ((_TX, _TICKET, _TARGET), b'k'*32, '9'*64)
        child = transport._Channel(frames, *keys, owner=False)
        engine = transport._Channel(frames, *keys, owner=True)
        child.send('heartbeat', {'alive': True}, 'a'*64, 0)
        with self.assertRaises(transport.ProofError):
            engine.receive('b'*64, 0)
        self.assertEqual(engine.receive('a'*64, 0)[:2], ('heartbeat', {'alive': True}))
        with self.assertRaises(transport.ProofError):
            engine.receive('a'*64, 0)

    def test_ticket_and_target_and_nonce_bind_into_the_channel_key(self):
        for context, nonce in (((_TX, _TICKET, 'a'*64),'9'*64),
                               ((_TX, 'a'*32, _TARGET),'9'*64), ((_TX, _TICKET, _TARGET),'a'*64)):
            frames = self.Frames()
            child = transport._Channel(frames, context, b'k'*32, nonce, owner=False)
            engine = transport._Channel(frames, (_TX, _TICKET, _TARGET), b'k'*32, '9'*64, owner=True)
            child.send('heartbeat', {'alive': True}, 'b'*64, 0)
            with self.assertRaises(transport.ProofError):
                engine.receive('b'*64, 0)


class TetherTests(unittest.TestCase):
    def _watch(self, data, retired=True):
        side = []
        read, write = os.pipe()
        disarm = b'x'*32
        try:
            os.write(write, data)
            os.close(write)
            result = transport.watch_tether(read, disarm, lambda: side.append('retire') or retired,
                                            lambda: side.append('recover'), deadline=monotonic()+1)
        finally:
            os.close(read)
        return result, side

    def test_lost_engine_retires_before_recovery(self):
        self.assertEqual(self._watch(b''), ('retired', ['retire', 'recover']))

    def test_disarm_is_exact_and_eof_bound(self):
        self.assertEqual(self._watch(b'x'*32), ('disarmed', []))
        self.assertEqual(self._watch(b'x'*33), ('retired', ['retire', 'recover']))

    def test_disarm_without_writer_close_retires_on_deadline(self):
        read,write=os.pipe()
        callbacks=[]
        try:
            os.write(write,b'x'*32)
            result=transport.watch_tether(read,b'x'*32,lambda:callbacks.append('retire') or True,
                                         lambda:callbacks.append('recover'),deadline=monotonic()+0.08)
        finally:
            os.close(read)
            os.close(write)
        self.assertEqual((result,callbacks),('retired',['retire','recover']))

    def test_unproved_retirement_refuses_instead_of_recovering(self):
        with self.assertRaises(transport.ProofError):
            self._watch(b'bad', retired=False)


if __name__ == '__main__':
    if len(sys.argv) == 5 and sys.argv[1] == 'stage-child':
        address, parent, pinned = sys.argv[2:]
        signer = peer_cdhash(pinned)
        engine = transport.inspect_process(int(parent))
        print('ready', flush=True)
        transport.serve_maintenance(address, _TX, _TICKET, _TARGET, engine,
                                    signer, lambda: _FACTS,
                                    lambda data: transport.persist_door_stamp(Path(address).parent, _TX, data),
                                    lambda: None, door_sha256=_sha(_STAMP), timeout=4)
    else:
        unittest.main()
