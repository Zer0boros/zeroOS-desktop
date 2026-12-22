"""206 route 2 (S8-d, D5 option a): zeroOS's own name service for zeroos.home.arpa.

Gate: docs/architecture-gates/2026-12-08-206-route2-name-service.md (parent §9.2a). Synthetic sockets only, except one
loopback probe on an ephemeral port of 127.0.0.1 that proves the kernel reports destination and interface. Port 53 is
never bound here.
"""
import errno
import json
import os
import signal
import socket
import stat
import struct
import tempfile
import unittest
from pathlib import Path

import zeroos_dns

IPV4 = '100.70.20.2'
PEER = ('100.101.102.103', 53000)
UTUN = (9, 'utun4')


def question(name, qtype=1, qclass=1):
    return b''.join(bytes([len(label)]) + label.encode() for label in name.split('.')) + b'\0' + struct.pack('!HH', qtype, qclass)


def query(name='zeroos.home.arpa', qtype=1, qclass=1, ident=0x1234, flags=0x0100, counts=(1, 0, 0, 0), extra=b''):
    return struct.pack('!HHHHHH', ident, flags, *counts) + question(name, qtype, qclass) + extra


def link(index, name):
    raw = name.encode()
    body = struct.pack('=BBHBBBB', 8 + len(raw), 18, index, 0, len(raw), 0, 0) + raw
    return body + b'\0' * max(0, 20 - len(body))


def ancillary(dst=IPV4, interface=UTUN):
    rows = []
    if dst is not None:
        rows.append((socket.IPPROTO_IP, zeroos_dns.IP_RECVDSTADDR, socket.inet_aton(dst)))
    if interface is not None:
        rows.append((socket.IPPROTO_IP, zeroos_dns.IP_RECVIF, link(*interface)))
    return rows


def header(reply):
    ident, flags, qd, an, ns, ar = struct.unpack('!HHHHHH', reply[:12])
    return {'id': ident, 'qr': flags >> 15, 'opcode': (flags >> 11) & 15, 'aa': (flags >> 10) & 1, 'tc': (flags >> 9) & 1,
            'rd': (flags >> 8) & 1, 'ra': (flags >> 7) & 1, 'rcode': flags & 15, 'counts': (qd, an, ns, ar)}


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Sent(list):
    def sendto(self, data, address):
        self.append((data, address))


def responder(status=None, clock=None, interfaces=lambda ipv4: UTUN):
    return zeroos_dns.Responder(IPV4, Sent(), status, interfaces=interfaces, clock=clock or Clock(), wall=lambda: 1765200000.0)


class NameRules(unittest.TestCase):
    def test_answers_only_zeroos_home_arpa(self):
        for name in ('zeroos.home.arpa', 'ZeroOS.Home.ARPA'):
            reply = zeroos_dns.answer(query(name), IPV4)
            h = header(reply)
            self.assertEqual((h['id'], h['qr'], h['aa'], h['ra'], h['rcode'], h['rd']), (0x1234, 1, 1, 0, 0, 1))
            self.assertEqual(h['counts'], (1, 1, 0, 0))
            q = question(name)
            self.assertEqual(reply[12:12 + len(q)], q, 'question echoed exactly')
            rr = reply[12 + len(q):]
            self.assertEqual(rr, struct.pack('!HHHIH', 0xC00C, 1, 1, 60, 4) + socket.inet_aton(IPV4))

    def test_refuses_other_names(self):
        for name in ('example.com', 'home.arpa', 'www.zeroos.home.arpa', 'zeroos.home.arpa.evil', 'zeroos.home'):
            h = header(zeroos_dns.answer(query(name), IPV4))
            self.assertEqual((h['qr'], h['aa'], h['ra'], h['rcode'], h['counts']), (1, 0, 0, 5, (1, 0, 0, 0)), name)
        h = header(zeroos_dns.answer(query(qclass=3), IPV4))
        self.assertEqual(h['rcode'], 5, 'class other than IN is refused')

    def test_other_types_of_the_name_get_an_empty_answer(self):
        for qtype in (28, 65, 15, 16, 255):
            h = header(zeroos_dns.answer(query(qtype=qtype), IPV4))
            self.assertEqual((h['qr'], h['aa'], h['rcode'], h['counts']), (1, 1, 0, (1, 0, 0, 0)), qtype)

    def test_never_recurses_or_forwards(self):
        r = responder()
        for name in ('zeroos.home.arpa', 'example.com'):
            reply = r.handle(query(name, flags=0x0100), ancillary(), PEER)
            self.assertEqual(header(reply)['ra'], 0)
        source = Path(zeroos_dns.__file__).read_text()
        self.assertEqual(source.count('sendto('), 1, 'the only send is the reply to the asking address')
        self.assertNotIn('getaddrinfo', source)
        self.assertNotIn('gethostbyname', source)
        self.assertNotIn('connect(', source)

    def test_drops_malformed_queries_and_responses(self):
        good = query()
        bad = [b'', good[:11], good[:-1], query(flags=0x8100), query(flags=0x0900), query(flags=0x0300),
               query(counts=(2, 0, 0, 0)), query(counts=(0, 0, 0, 0)), query(counts=(1, 1, 0, 0)), query(counts=(1, 0, 1, 0)),
               query(counts=(1, 0, 0, 2)),
               struct.pack('!HHHHHH', 1, 0x0100, 1, 0, 0, 0) + b'\xc0\x0c' + struct.pack('!HH', 1, 1),
               struct.pack('!HHHHHH', 1, 0x0100, 1, 0, 0, 0) + b'\x40' + b'a' * 64 + b'\0' + struct.pack('!HH', 1, 1),
               good + b'\0' * 600]
        for packet in bad:
            self.assertIsNone(zeroos_dns.answer(packet, IPV4), packet[:20])
        edns = query(counts=(1, 0, 0, 1), extra=b'\0' + struct.pack('!HHIH', 41, 1232, 0, 0))
        self.assertEqual(header(zeroos_dns.answer(edns, IPV4))['counts'], (1, 1, 0, 0), 'an EDNS query gets a plain answer')

    def test_drops_a_query_longer_than_512_bytes_even_with_an_extra_record(self):
        def padded(total):
            base = len(query(counts=(1, 0, 0, 1))) + 11
            return query(counts=(1, 0, 0, 1), extra=b'\0' + struct.pack('!HHIH', 41, 1232, 0, total - base) + b'\0' * (total - base))
        self.assertEqual(len(padded(512)), 512)
        self.assertIsNotNone(zeroos_dns.answer(padded(512), IPV4), 'exactly 512 bytes is answered')
        self.assertEqual(len(padded(513)), 513)
        self.assertIsNone(zeroos_dns.answer(padded(513), IPV4), 'one byte more is dropped')


class Admission(unittest.TestCase):
    def test_drops_packets_not_addressed_to_route_ipv4(self):
        r = responder()
        for dst in ('100.70.20.3', '127.0.0.1', '192.168.1.20', None):
            self.assertIsNone(r.handle(query(), ancillary(dst=dst), PEER), dst)
        self.assertIsNotNone(r.handle(query(), ancillary(), PEER))

    def test_drops_non_tailnet_sources(self):
        r = responder()
        for source in ('192.168.1.50', '100.63.255.255', '100.128.0.1', '10.0.0.2', '127.0.0.1'):
            self.assertIsNone(r.handle(query(), ancillary(), (source, 5353)), source)
        for source in ('100.64.0.1', '100.127.255.254'):
            self.assertIsNotNone(r.handle(query(), ancillary(), (source, 5353)), source)

    def test_drops_packets_not_from_tailscale_interface(self):
        r = responder()
        for interface in ((4, 'en0'), (1, 'lo0'), (9, 'en0'), (10, 'utun4'), (12, 'utun7'), None):
            self.assertIsNone(r.handle(query(), ancillary(interface=interface), PEER), interface)
        lost = responder(interfaces=lambda ipv4: None)
        self.assertIsNone(lost.handle(query(), ancillary(), PEER), 'no utun holds the address: drop')
        notutun = responder(interfaces=lambda ipv4: (4, 'en0'))
        self.assertIsNone(notutun.handle(query(), ancillary(interface=(4, 'en0')), PEER), 'only a utun interface qualifies')

    def test_interface_is_looked_up_again_after_tailscale_restarts(self):
        seen = [UTUN]
        r = responder(interfaces=lambda ipv4: seen[-1])
        self.assertIsNotNone(r.handle(query(), ancillary(), PEER))
        seen.append((14, 'utun6'))
        r.clock.now += 6
        self.assertIsNotNone(r.handle(query(), ancillary(interface=(14, 'utun6')), PEER))

    def test_rate_limits_per_source_and_global(self):
        clock = Clock()
        r = responder(clock=clock)
        answered = sum(r.handle(query(), ancillary(), PEER) is not None for _ in range(30))
        self.assertEqual(answered, zeroos_dns.SOURCE_BURST)
        clock.now += 1
        self.assertEqual(sum(r.handle(query(), ancillary(), PEER) is not None for _ in range(30)), zeroos_dns.SOURCE_RATE)
        clock.now += 100
        r = responder(clock=clock)
        sources = [('100.64.%d.%d' % (i // 250, 1 + i % 250), 5000) for i in range(zeroos_dns.GLOBAL_BURST + 20)]
        self.assertEqual(sum(r.handle(query(), ancillary(), s) is not None for s in sources), zeroos_dns.GLOBAL_BURST)
        self.assertLessEqual(len(r.limits.sources), zeroos_dns.SOURCE_TABLE)


class Socket(unittest.TestCase):
    class FakeSocketModule:
        AF_INET, SOCK_DGRAM, SOCK_STREAM, IPPROTO_IP, SOL_SOCKET = socket.AF_INET, socket.SOCK_DGRAM, socket.SOCK_STREAM, socket.IPPROTO_IP, socket.SOL_SOCKET

        def __init__(self, error=None):
            self.calls, self.error = [], error

        def socket(self, family, kind):
            self.calls.append(('socket', family, kind))
            module = self

            class S:
                def setsockopt(self, *a):
                    module.calls.append(('setsockopt',) + a)

                def bind(self, address):
                    module.calls.append(('bind', address))
                    if module.error:
                        raise OSError(module.error, os.strerror(module.error))

                def close(self):
                    module.calls.append(('close',))

                def listen(self, *a):
                    raise AssertionError('no TCP listener')
            return S()

    def test_binds_wildcard_udp_53_with_destination_and_interface_options(self):
        fake = self.FakeSocketModule()
        zeroos_dns.open_socket(fake)
        self.assertEqual(fake.calls, [('socket', socket.AF_INET, socket.SOCK_DGRAM),
                                      ('setsockopt', socket.IPPROTO_IP, 7, 1), ('setsockopt', socket.IPPROTO_IP, 20, 1),
                                      ('bind', ('0.0.0.0', 53))])

    def test_no_tcp_listener(self):
        source = Path(zeroos_dns.__file__).read_text()
        self.assertNotIn('SOCK_STREAM', source)
        self.assertNotIn('.listen(', source)
        self.assertNotIn('SO_REUSE', source, 'never shares the port with another program')
        fake = self.FakeSocketModule()
        zeroos_dns.open_socket(fake)
        self.assertEqual([c for c in fake.calls if c[0] == 'socket'], [('socket', socket.AF_INET, socket.SOCK_DGRAM)])

    def test_port_conflict_writes_port_busy_and_exits(self):
        for code in (errno.EADDRINUSE, errno.EACCES):
            with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
                status, out = Path(folder) / 'private-dns.json', []
                result = zeroos_dns.main(['--ipv4', IPV4, '--status', str(status), '--parent', '41'], socket_module=self.FakeSocketModule(code),
                                         say=out.append, wall=lambda: 1765200000.0, parent=lambda: 41)
                self.assertEqual(result, 3)
                self.assertEqual(out, ['port-busy'])
                self.assertEqual(json.loads(status.read_text()), {'version': 1, 'state': 'port-busy', 'ipv4': IPV4,
                                                                   'updatedAt': 1765200000000, 'lastAnsweredAt': None,
                                                                   'answeredBefore': False})

    def test_refuses_an_address_outside_the_tailnet(self):
        for bad in ('192.168.1.2', '100.128.0.1', 'zeroos', '100.64.1'):
            fake = self.FakeSocketModule()
            self.assertEqual(zeroos_dns.main(['--ipv4', bad, '--status', '/private/tmp/never-written.json', '--parent', '41'],
                                             socket_module=fake, say=lambda line: None, parent=lambda: 41), 2)
            self.assertEqual(fake.calls, [], bad)

    def test_kernel_reports_destination_and_interface_on_loopback(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        c = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.setsockopt(socket.IPPROTO_IP, zeroos_dns.IP_RECVDSTADDR, 1)
            s.setsockopt(socket.IPPROTO_IP, zeroos_dns.IP_RECVIF, 1)
            s.bind(('127.0.0.1', 0))
            s.settimeout(5)
            c.sendto(query(), s.getsockname())
            data, anc, _, source = s.recvmsg(zeroos_dns.MAX_QUERY, zeroos_dns.ANCILLARY)
        finally:
            s.close()
            c.close()
        dst, index, name = zeroos_dns.parse_ancillary(anc)
        self.assertEqual((dst, name), ('127.0.0.1', 'lo0'))
        self.assertEqual(index, socket.if_nametoindex('lo0'))
        self.assertEqual(zeroos_dns.interface_for('127.0.0.1', prefix='lo'), (index, 'lo0'), 'address-to-interface lookup works')
        # The Mac's own lookups arrive on lo0: dropped even if every other value were right.
        r = zeroos_dns.Responder('127.0.0.1', Sent(), None, interfaces=lambda ipv4: (index, 'lo0'), clock=Clock(), wall=lambda: 0.0)
        self.assertIsNone(r.handle(data, anc, ('100.64.0.9', source[1])))


class Lifecycle(unittest.TestCase):
    def test_status_file_is_closed_private_and_records_the_last_answer(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            status = Path(folder) / 'private-dns.json'
            r = responder(status=status)
            r.write_status()
            self.assertEqual(json.loads(status.read_text()), {'version': 1, 'state': 'answering', 'ipv4': IPV4,
                                                              'updatedAt': 1765200000000, 'lastAnsweredAt': None,
                                                              'answeredBefore': False})
            self.assertEqual(stat.S_IMODE(status.stat().st_mode), 0o600)
            r.handle(query(), ancillary(), PEER)
            self.assertEqual(json.loads(status.read_text())['lastAnsweredAt'], 1765200000000, 'the first answer is recorded at once')
            r.handle(query('example.com'), ancillary(), PEER)
            self.assertEqual(sorted(os.listdir(folder)), ['private-dns-seen.json', 'private-dns.json'], 'atomic replace leaves no temporary file')
            r.stop()
            self.assertFalse(status.exists(), 'a clean stop removes its own status')

    def test_exits_when_the_launcher_goes_away(self):
        class Quiet(Sent):
            def recvmsg(self, *a):
                raise socket.timeout()
        parents = [41, 41, 1]
        r = zeroos_dns.Responder(IPV4, Quiet(), None, interfaces=lambda ipv4: UTUN, clock=Clock(), wall=lambda: 0.0,
                                 parent=lambda: parents.pop(0) if len(parents) > 1 else parents[0])
        self.assertEqual(r.run(), 0)

    def test_never_runs_without_the_launcher_that_started_it(self):
        fake, out = Socket.FakeSocketModule(), []
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            status = Path(folder) / 'private-dns.json'
            argv = ['--ipv4', IPV4, '--status', str(status), '--parent', '41']
            self.assertEqual(zeroos_dns.main(argv, socket_module=fake, say=out.append, parent=lambda: 1), 2,
                             'the launcher died before the name service started: it never binds')
            self.assertEqual(zeroos_dns.main(argv[:4], socket_module=fake, say=out.append, parent=lambda: 41), 2, '--parent is required')
            self.assertEqual((fake.calls, out, os.listdir(folder)), ([], [], []))

        class Never(Sent):
            def recvmsg(self, *a):
                raise AssertionError('an orphan must not listen')
        r = zeroos_dns.Responder(IPV4, Never(), None, interfaces=lambda ipv4: UTUN, clock=Clock(), wall=lambda: 0.0,
                                 parent=lambda: 1, owner=41)
        self.assertEqual(r.run(), 0, 'already re-parented when the loop starts: it stops at once')

    def test_a_status_write_error_never_stops_the_name_service(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            status, clock = Path(folder) / 'gone' / 'private-dns.json', Clock()
            r = responder(status=status, clock=clock)
            r.tick()
            self.assertIsNotNone(r.handle(query(), ancillary(), PEER), 'still answers after a failed status write')
            clock.now += zeroos_dns.HEARTBEAT + 1
            r.tick()
            status = Path(folder) / 'private-dns.json'
            leftover = status.with_name('.private-dns.json.%d.tmp' % os.getpid())
            leftover.write_bytes(b'old')
            responder(status=status).write_status()
            self.assertEqual(json.loads(status.read_text())['state'], 'answering', 'a leftover temporary from an old process is replaced')
            self.assertFalse(leftover.exists())

    def test_stopping_zeroos_removes_the_status(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            status, out, seen = Path(folder) / 'private-dns.json', [], []

            class Module(Socket.FakeSocketModule):
                def socket(self, family, kind):
                    s = super().socket(family, kind)
                    s.settimeout = lambda value: None

                    def recvmsg(*a):
                        seen.append(status.exists())
                        os.kill(os.getpid(), signal.SIGTERM)
                        raise AssertionError('SIGTERM did not stop the name service')
                    s.recvmsg = recvmsg
                    return s
            previous = signal.getsignal(signal.SIGTERM)
            try:
                result = zeroos_dns.main(['--ipv4', IPV4, '--status', str(status), '--parent', '41'], socket_module=Module(),
                                         say=out.append, wall=lambda: 1765200000.0, parent=lambda: 41)
            finally:
                signal.signal(signal.SIGTERM, previous)
            self.assertEqual((result, out, seen), (0, ['ready'], [True]))
            self.assertFalse(status.exists(), 'Shut down (SIGTERM) removes the status so Network never shows a stale "ready"')

    def test_remembers_across_restarts_that_another_computer_found_zeroos(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            status = Path(folder) / 'private-dns.json'
            marker = status.with_name('private-dns-seen.json')
            first = responder(status=status)
            first.write_status()
            self.assertFalse(json.loads(status.read_text())['answeredBefore'])
            first.handle(query('example.com'), ancillary(), PEER)
            self.assertFalse(marker.exists(), 'a refused name is not a successful lookup')
            first.handle(query(), ancillary(), PEER)
            self.assertEqual(json.loads(marker.read_text()), {'version': 1, 'ipv4': IPV4})
            self.assertEqual(stat.S_IMODE(marker.stat().st_mode), 0o600)
            self.assertTrue(json.loads(status.read_text())['answeredBefore'])
            first.stop()
            self.assertTrue(marker.exists(), 'Shut down keeps the memory')
            again = responder(status=status)
            again.write_status()
            body = json.loads(status.read_text())
            self.assertEqual((body['answeredBefore'], body['lastAnsweredAt']), (True, None), 'after a restart: worked before, not yet this time')
            for bad in ({'version': 1, 'ipv4': '100.70.20.9'}, {'version': 2, 'ipv4': IPV4}, {'version': 1, 'ipv4': IPV4, 'x': 1}):
                marker.write_text(json.dumps(bad))
                responder(status=status).write_status()
                self.assertFalse(json.loads(status.read_text())['answeredBefore'], bad)
            marker.unlink()
            other = Path(folder) / 'other.json'
            other.write_text(json.dumps({'version': 1, 'ipv4': IPV4}))
            os.symlink(str(other), str(marker))
            responder(status=status).write_status()
            self.assertFalse(json.loads(status.read_text())['answeredBefore'], 'a link is never followed')

    def test_heartbeat_keeps_the_status_fresh(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            status, now = Path(folder) / 'private-dns.json', [1765200000.0]
            clock = Clock()
            r = zeroos_dns.Responder(IPV4, Sent(), status, interfaces=lambda ipv4: UTUN, clock=clock, wall=lambda: now[0])
            r.write_status()
            now[0] += zeroos_dns.HEARTBEAT + 1
            clock.now += zeroos_dns.HEARTBEAT + 1
            r.tick()
            self.assertEqual(json.loads(status.read_text())['updatedAt'], int(now[0] * 1000))

    def test_release_checks_know_the_status_file_and_nothing_more(self):
        import phone_link
        import zeroos_doctor
        self.assertEqual((phone_link.STATUS_NAME, phone_link.RUNTIME.name), ('private-dns.json', '.zeroos-runtime'))
        for name in ('.zeroos-runtime/private-dns.json', '.zeroos-runtime/.private-dns.json.4242.tmp',
                     '.zeroos-runtime/private-dns-seen.json', '.zeroos-runtime/.private-dns-seen.json.4242.tmp'):
            self.assertEqual(zeroos_doctor.operational_spec(name, set()), ('.zeroos-runtime', False, False), name)
        for name in ('.zeroos-runtime/private-dns.json.bak', '.zeroos-runtime/.private-dns.json.x.tmp', 'private-dns.json',
                     '.zeroos-runtime/private-dns-seen.json.bak', 'private-dns-seen.json',
                     '.zeroos-runtime/private-dns.json/inner'):
            self.assertIsNone(zeroos_doctor.operational_spec(name, set()), name)


if __name__ == '__main__':
    unittest.main()
