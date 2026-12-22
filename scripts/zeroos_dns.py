"""zeroOS's own name service for zeroos.home.arpa (206 route 2, S8-d, D5 option a).

The launcher's phone_link starts this as its child with the release's own Python and stops it at Shut down.

- UDP 0.0.0.0:53 only. A user process may bind a port below 1024 only on the wildcard address on macOS.
- A packet is answered only if its destination is the route's Tailscale IPv4, it arrived on the utun interface that holds
  that address, and its source is in 100.64.0.0/10. Everything else is dropped without a reply.
- One name: A for zeroos.home.arpa -> the route's IPv4; other types of that name -> empty; other names -> REFUSED.
- No recursion, no forwarding, per-source and global rate limits.
- It stops when the launcher that started it (--parent) is gone, also if that happened during start-up.
Standard library only, Python 3.9.
"""
# Written from docs/architecture-gates/2026-12-08-206-route2-name-service.md only (clean-room; no other responder read).
import argparse
import errno
import fcntl
import json
import os
import signal
import socket
import struct
import sys
import time
from pathlib import Path

NAME = ('zeroos', 'home', 'arpa')
PORT = 53
# macOS netinet/in.h: IP_RECVDSTADDR 7, IP_RECVIF 20. sys/sockio.h: SIOCGIFADDR _IOWR('i', 33, struct ifreq).
IP_RECVDSTADDR = 7
IP_RECVIF = 20
SIOCGIFADDR = 0xC0206921
MAX_QUERY = 512
ANCILLARY = socket.CMSG_SPACE(4) + socket.CMSG_SPACE(64)
TTL = 60
SOURCE_BURST, SOURCE_RATE = 20, 10        # per asking address: 20 at once, then 10 per second
GLOBAL_BURST, GLOBAL_RATE = 200, 100      # all addresses together
SOURCE_TABLE = 4096
HEARTBEAT = 20                            # seconds between status refreshes
RELOOKUP = 5                              # seconds before the interface is looked up again
PORT_BUSY_EXIT = 3
SEEN_NAME = 'private-dns-seen.json'      # kept across restarts: another computer found zeroOS at this address before


def _ip(value):
    return struct.unpack('!I', socket.inet_aton(value))[0]


def in_tailnet(value):
    try:
        return socket.inet_ntoa(socket.inet_aton(value)) == value and _ip(value) & 0xFFC00000 == 0x64400000
    except (OSError, TypeError):
        return False


def parse_ancillary(rows):
    """Return (destination IPv4, interface index, interface name) from recvmsg ancillary data."""
    dst = index = name = None
    for level, kind, data in rows:
        if level != socket.IPPROTO_IP:
            continue
        if kind == IP_RECVDSTADDR and len(data) >= 4:
            dst = socket.inet_ntoa(data[:4])
        elif kind == IP_RECVIF and len(data) >= 8:
            _, family, index, _, nlen, _, _ = struct.unpack('=BBHBBBB', data[:8])
            name = data[8:8 + nlen].decode('ascii', 'replace') if family == 18 and len(data) >= 8 + nlen else None
    return dst, index, name


def interface_for(ipv4, prefix='utun'):
    """The (index, name) of the interface whose IPv4 address is ``ipv4``, or None."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        for index, name in socket.if_nameindex():
            if not name.startswith(prefix) or len(name) > 15:
                continue
            try:
                reply = fcntl.ioctl(probe.fileno(), SIOCGIFADDR, struct.pack('16s16x', name.encode()))
            except OSError:
                continue
            if socket.inet_ntoa(reply[20:24]) == ipv4:
                return index, name
    finally:
        probe.close()
    return None


def _question(packet):
    """Parse the single question; return (labels, qtype, qclass, end) or None. No compression in questions."""
    at, labels = 12, []
    while True:
        if at >= len(packet):
            return None
        size = packet[at]
        if size == 0:
            at += 1
            break
        if size > 63 or at + 1 + size > len(packet) or len(labels) >= 127:
            return None
        labels.append(packet[at + 1:at + 1 + size])
        at += 1 + size
    if at + 4 > len(packet):
        return None
    qtype, qclass = struct.unpack('!HH', packet[at:at + 4])
    return labels, qtype, qclass, at + 4


def answer(packet, ipv4):
    """The reply bytes for one query, or None to drop it."""
    if not 12 <= len(packet) <= MAX_QUERY:
        return None
    ident, flags, qd, an, ns, ar = struct.unpack('!HHHHHH', packet[:12])
    if flags & 0x8000 or (flags >> 11) & 15 or flags & 0x0200 or qd != 1 or an or ns or ar > 1:
        return None
    parsed = _question(packet)
    if parsed is None:
        return None
    labels, qtype, qclass, end = parsed
    if not ar and end != len(packet):
        return None
    try:
        ours = tuple(label.decode('ascii').lower() for label in labels) == NAME and qclass == 1
    except UnicodeDecodeError:
        ours = False
    rd = flags & 0x0100
    if not ours:
        return struct.pack('!HHHHHH', ident, 0x8000 | rd | 5, 1, 0, 0, 0) + packet[12:end]
    records = struct.pack('!HHHIH', 0xC00C, 1, 1, TTL, 4) + socket.inet_aton(ipv4) if qtype == 1 else b''
    return struct.pack('!HHHHHH', ident, 0x8000 | 0x0400 | rd, 1, 1 if records else 0, 0, 0) + packet[12:end] + records


class Limits:
    def __init__(self, clock):
        self.clock, self.sources = clock, {}
        self.all = [float(GLOBAL_BURST), clock()]

    @staticmethod
    def _take(bucket, now, burst, rate):
        bucket[0] = min(float(burst), bucket[0] + (now - bucket[1]) * rate)
        bucket[1] = now
        if bucket[0] < 1:
            return False
        bucket[0] -= 1
        return True

    def allow(self, source):
        now = self.clock()
        bucket = self.sources.get(source)
        if bucket is None:
            if len(self.sources) >= SOURCE_TABLE:
                self.sources.pop(next(iter(self.sources)))
            bucket = self.sources[source] = [float(SOURCE_BURST), now]
        if not self._take(bucket, now, SOURCE_BURST, SOURCE_RATE):
            return False
        return self._take(self.all, now, GLOBAL_BURST, GLOBAL_RATE)


class Responder:
    def __init__(self, ipv4, sock, status, *, interfaces=interface_for, clock=time.monotonic, wall=time.time, parent=os.getppid,
                 owner=None):
        self.ipv4, self.sock, self.status = ipv4, sock, Path(status) if status else None
        self.interfaces, self.clock, self.wall, self.parent, self.owner = interfaces, clock, wall, parent, owner
        self.limits = Limits(clock)
        self.interface, self.looked_up = None, None
        self.last_answered, self.written = None, None
        self.seen = self.status.with_name(SEEN_NAME) if self.status else None
        self.before = _read_seen(self.seen, ipv4) if self.seen else False

    def _interface(self, index):
        now = self.clock()
        if self.looked_up is None or (self.interface is None or self.interface[0] != index) and now - self.looked_up >= RELOOKUP:
            self.looked_up = now
            try:
                self.interface = self.interfaces(self.ipv4)
            except OSError:
                self.interface = None
        return self.interface

    def admit(self, source, dst, index, name):
        if dst != self.ipv4 or not in_tailnet(source) or index is None or not name or not name.startswith('utun'):
            return False
        interface = self._interface(index)
        return interface is not None and interface == (index, name) and interface[1].startswith('utun')

    def handle(self, data, ancillary, address):
        source = address[0] if isinstance(address, tuple) else None
        if not self.admit(source, *parse_ancillary(ancillary)) or not self.limits.allow(source):
            return None
        reply = answer(data, self.ipv4)
        if reply is None:
            return None
        self.sock.sendto(reply, address)
        if struct.unpack('!H', reply[6:8])[0]:
            first = self.last_answered is None
            self.last_answered = int(self.wall() * 1000)
            if first:
                self.remember()
                self.tick(now=True)
        return reply

    def remember(self):
        if self.before or not self.seen:
            return
        self.before = True
        try:
            _write_json(self.seen, {'version': 1, 'ipv4': self.ipv4})
        except OSError:
            pass

    def write_status(self, state='answering'):
        if not self.status:
            return
        _write_status(self.status, state, self.ipv4, self.last_answered, self.wall, self.before)
        self.written = self.clock()

    def tick(self, now=False):
        if now or self.written is None or self.clock() - self.written >= HEARTBEAT:
            try:
                self.write_status()
            except OSError:
                self.written = self.clock()  # a status problem never stops the service; tried again at the next heartbeat

    def stop(self):
        if self.status:
            try:
                self.status.unlink()
            except FileNotFoundError:
                pass

    def run(self):
        # The launcher's pid is passed in (--parent), never read here: a launcher that died during start-up has already
        # re-parented this process, and reading it now would keep an orphan answering for ever.
        owner = self.parent() if self.owner is None else self.owner
        while self.parent() == owner:
            self.tick()
            try:
                data, ancillary, _, address = self.sock.recvmsg(MAX_QUERY + 1, ANCILLARY)
            except socket.timeout:
                continue
            except InterruptedError:
                continue
            except OSError as error:
                if error.errno in (errno.EAGAIN, errno.EINTR, errno.ECONNREFUSED, errno.EHOSTUNREACH, errno.ENETUNREACH):
                    continue
                raise
            try:
                self.handle(data, ancillary, address)
            except OSError:
                continue
        return 0


def _write_status(path, state, ipv4, last, wall, before=False):
    _write_json(path, {'version': 1, 'state': state, 'ipv4': ipv4, 'updatedAt': int(wall() * 1000), 'lastAnsweredAt': last,
                       'answeredBefore': bool(before)})


def _read_seen(path, ipv4):
    """True only for this process's own small regular file naming this exact address; anything else is 'not before'."""
    try:
        descriptor = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        return False
    try:
        info = os.fstat(descriptor)
        if not (info.st_mode & 0o170000 == 0o100000 and info.st_nlink == 1 and info.st_uid == os.getuid() and 0 < info.st_size <= 256):
            return False
        value = json.loads(os.read(descriptor, 257).decode())
        return value == {'version': 1, 'ipv4': ipv4}
    except (OSError, ValueError):
        return False
    finally:
        os.close(descriptor)


def _write_json(path, value):
    body = json.dumps(value, sort_keys=True).encode()
    temporary = path.with_name('.' + path.name + '.' + str(os.getpid()) + '.tmp')
    try:
        os.unlink(str(temporary))  # a leftover from an earlier process with the same pid
    except FileNotFoundError:
        pass
    descriptor = os.open(str(temporary), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        os.write(descriptor, body)
    finally:
        os.close(descriptor)
    os.replace(str(temporary), str(path))


def open_socket(socket_module=socket):
    sock = socket_module.socket(socket_module.AF_INET, socket_module.SOCK_DGRAM)
    try:
        sock.setsockopt(socket_module.IPPROTO_IP, IP_RECVDSTADDR, 1)
        sock.setsockopt(socket_module.IPPROTO_IP, IP_RECVIF, 1)
        sock.bind(('0.0.0.0', PORT))
    except OSError:
        sock.close()
        raise
    return sock


def main(argv=None, *, socket_module=socket, say=None, wall=time.time, parent=os.getppid):
    say = say or (lambda line: (sys.stdout.write(line + '\n'), sys.stdout.flush()))
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('--ipv4', required=True)
    parser.add_argument('--status', required=True)
    parser.add_argument('--parent', required=True, type=int)
    try:
        args = parser.parse_args(argv)
    except SystemExit:
        return 2
    if not in_tailnet(args.ipv4) or parent() != args.parent:
        return 2
    status = Path(args.status)
    try:
        sock = open_socket(socket_module)
    except OSError as error:
        if error.errno in (errno.EADDRINUSE, errno.EACCES, errno.EPERM):
            _write_status(status, 'port-busy', args.ipv4, None, wall)
            say('port-busy')
            return PORT_BUSY_EXIT
        say('failed')
        return 1
    sock.settimeout(1.0)
    responder = Responder(args.ipv4, sock, status, wall=wall, parent=parent, owner=args.parent)
    stopping = []

    def stop(*_):
        stopping.append(True)
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop)
    try:
        responder.write_status()
        say('ready')
        return responder.run()
    except KeyboardInterrupt:
        return 0
    finally:
        responder.stop()
        sock.close()


if __name__ == '__main__':
    sys.exit(main())
