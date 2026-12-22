"""Explicit macOS loopback qualification; never bind the real zeroOS ports.

Run with python3 -B scripts/qualification-port-restart.test.py. All real sockets
use freshly allocated ephemeral endpoints. No processes, data or services start.
"""
import errno
import socket
import sys
import types
import unittest
from unittest.mock import patch

import qualification


@unittest.skipUnless(sys.platform == 'darwin', 'macOS socket-ownership qualification')
class PortRestartTests(unittest.TestCase):
    endpoints = tuple((family, host, port)
                      for port in (8080, 8090, 8787)
                      for family, host in ((socket.AF_INET, '127.0.0.1'),
                                           (socket.AF_INET6, '::1')))

    def mapping(self):
        held = []
        addresses = {}
        try:
            for port in (8080, 8090, 8787):
                numeric = 0
                for family, host, wildcard in ((socket.AF_INET, '127.0.0.1', '0.0.0.0'),
                                               (socket.AF_INET6, '::1', '::')):
                    current = socket.socket(family, socket.SOCK_STREAM)
                    held.append(current)
                    if family == socket.AF_INET6:
                        current.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
                    current.bind((host, numeric))
                    numeric = current.getsockname()[1]
                    addresses[(family, host, port)] = (host, numeric)
                    addresses[(family, wildcard, port)] = (wildcard, numeric)
            return addresses
        finally:
            for current in held:
                current.close()

    def run_guard(self, addresses):
        """Keep the actual production function; remap only its bind addresses."""
        held = []
        owner = self

        class MappedSocket:
            def __init__(self, family, kind):
                self.family = family
                self.real = socket.socket(family, kind)
                held.append(self.real)

            def setsockopt(self, *args):
                self.real.setsockopt(*args)

            def bind(self, address):
                key = (self.family, *address)
                owner.assertIn(key, addresses)
                self.real.bind(addresses[key])

            def close(self):
                self.real.close()

        proxy = types.SimpleNamespace(**{name: getattr(socket, name) for name in (
            'AF_INET', 'AF_INET6', 'SOCK_STREAM', 'IPPROTO_IPV6', 'IPV6_V6ONLY',
            'SOL_SOCKET', 'SO_REUSEADDR')})
        proxy.socket = MappedSocket
        try:
            with patch.object(qualification, 'socket', proxy):
                qualification.require_free_ports()
        finally:
            self.assertTrue(held)
            self.assertTrue(all(current.fileno() == -1 for current in held))

    def server(self, family, address, *, listening=True, v6only=1, reuseport=False):
        current = socket.socket(family, socket.SOCK_STREAM)
        self.addCleanup(current.close)
        current.settimeout(2)
        current.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if reuseport:
            current.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        if family == socket.AF_INET6:
            current.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, v6only)
        current.bind(address)
        if listening:
            current.listen(1)
        return current

    def leave_closed_connection(self, family, address):
        server = self.server(family, address)
        with socket.create_connection(address, timeout=2) as client:
            connection, _ = server.accept()
            with connection:
                connection.settimeout(2)
                server.close()
                connection.sendall(b'x')
                connection.shutdown(socket.SHUT_WR)
            self.assertEqual(client.recv(1), b'x')
            self.assertEqual(client.recv(1), b'')
        with self.assertRaises(ConnectionRefusedError):
            connection = socket.create_connection(address, timeout=2)
            connection.close()

    def test_fresh_free_ports_pass_and_every_probe_closes(self):
        self.run_guard(self.mapping())

    def test_immediate_restart_after_closed_connection_passes(self):
        for key in self.endpoints:
            with self.subTest(endpoint=key):
                addresses = self.mapping()
                self.leave_closed_connection(key[0], addresses[key])
                self.run_guard(addresses)

    def test_live_listener_still_refuses_and_every_probe_closes(self):
        for key in self.endpoints:
            with self.subTest(endpoint=key):
                addresses = self.mapping()
                with self.server(key[0], addresses[key]):
                    with self.assertRaisesRegex(ValueError, 'port unavailable') as refused:
                        self.run_guard(addresses)
                    self.assertEqual(refused.exception.__cause__.errno, errno.EADDRINUSE)

    def test_bound_not_listening_owner_still_refuses(self):
        for key in self.endpoints:
            with self.subTest(endpoint=key):
                addresses = self.mapping()
                with self.server(key[0], addresses[key], listening=False):
                    with self.assertRaisesRegex(ValueError, 'port unavailable') as refused:
                        self.run_guard(addresses)
                    self.assertEqual(refused.exception.__cause__.errno, errno.EADDRINUSE)

    def test_wildcard_bound_owner_still_refuses_including_dual_stack_and_port_reuse(self):
        for port in (8080, 8090, 8787):
            for family, host, v6only in ((socket.AF_INET, '0.0.0.0', 1),
                                        (socket.AF_INET6, '::', 1),
                                        (socket.AF_INET6, '::', 0)):
                for reuseport in (False, True):
                    with self.subTest(port=port, host=host, v6only=v6only, reuseport=reuseport):
                        addresses = self.mapping()
                        with self.server(family, addresses[(family, host, port)], listening=False,
                                         v6only=v6only, reuseport=reuseport) as owner:
                            bound = owner.getsockname()
                            with self.assertRaisesRegex(ValueError, 'port unavailable') as refused:
                                self.run_guard(addresses)
                            self.assertEqual(refused.exception.__cause__.errno, errno.EADDRINUSE)
                            self.assertEqual(owner.getsockname(), bound)


if __name__ == '__main__':
    unittest.main(verbosity=2)
