"""Fixed loopback gate for disposable Stage 1 native qualification."""
import socket
import threading
from time import monotonic


class ClosedClientGate:
    _CLOSED = (b'HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\n'
               b'Retry-After: 10\r\nConnection: close\r\nContent-Length: 23\r\n\r\n'
               b'{"state":"maintenance"}')
    _OPEN = (b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n'
             b'Connection: close\r\nContent-Length: 24\r\n\r\n'
             b'{"state":"fixture-open"}')

    def __init__(self):
        self._opened = threading.Event()
        self._cancelled = threading.Event()
        self._socket = None
        self._thread = None

    @property
    def port(self):
        return self._socket.getsockname()[1]

    @property
    def closed(self):
        return not self._opened.is_set()

    def activate(self):
        if self._cancelled.is_set():
            raise ValueError('The maintenance gate has already retired.')
        self._opened.set()

    def _serve(self):
        while not self._cancelled.is_set():
            try:
                peer, _ = self._socket.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with peer:
                try:
                    deadline = monotonic() + .2
                    header = bytearray()
                    while b'\r\n\r\n' not in header and len(header) < 8192:
                        remaining = deadline - monotonic()
                        if remaining <= 0:
                            break
                        peer.settimeout(remaining)
                        block = peer.recv(8192 - len(header))
                        if not block:
                            break
                        header.extend(block)
                    peer.settimeout(.2)
                    peer.sendall(self._CLOSED if self.closed else self._OPEN)
                except OSError:
                    pass

    def __enter__(self):
        self._socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            self._socket.bind(('127.0.0.1', 0))
            self._socket.listen(4)
            self._socket.settimeout(.05)
            self._thread = threading.Thread(target=self._serve, daemon=True)
            self._thread.start()
            return self
        except BaseException:
            self._socket.close()
            raise

    def __exit__(self, *_):
        self._cancelled.set()
        self._socket.close()
        if self._thread is not None:
            self._thread.join(1)
