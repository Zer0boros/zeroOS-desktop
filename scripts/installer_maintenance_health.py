"""Bounded loopback reads for the installer's future private maintenance child.

This verifier checks the named endpoints and bytes. Only the launcher/installer
can prove process ownership, blocked clients, and a disabled phone link.
"""
from dataclasses import dataclass
import hashlib
import http.client
import json
import re
import socket
from threading import Event, Timer
import time

from installer_startup import StartupFailure


_DIGEST = re.compile('[0-9a-f]{64}')
_ROUTE_LIMIT = 4 * 1024 * 1024


def _digest(value):
    return isinstance(value, str) and _DIGEST.fullmatch(value) is not None


def _count(value, least, most):
    return type(value) is int and least <= value <= most


@dataclass(frozen=True)
class ExpectedHealth:
    identity: str
    pairings: int
    identity_schema: int
    data_schema: int
    zeroos_html: str
    zer0_html: str

    def __post_init__(self):
        if (not all(_digest(value) for value in (self.identity, self.zeroos_html, self.zer0_html))
                or not _count(self.pairings, 0, 1_000_000)
                or not _count(self.identity_schema, 1, 65535)
                or not _count(self.data_schema, 1, 65535)):
            raise ValueError('Incomplete stopped-reader health expectations.')

    def facts(self):
        return dict(schema=1, identity=self.identity, pairings=self.pairings,
                    identitySchema=self.identity_schema, dataSchema=self.data_schema)


def _remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise StartupFailure('startup-timeout')
    return seconds


def _read(port, path, challenge, limit, deadline):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=_remaining(deadline))
    expired = Event()
    timer = None
    try:
        connection.connect()
        sock = connection.sock

        def close_at_deadline():
            expired.set()
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        # The socket's timeout alone is per read. A drip-fed header or body
        # must not delay rollback beyond the shared absolute deadline.
        timer = Timer(_remaining(deadline), close_at_deadline)
        timer.daemon = True
        timer.start()
        connection.request('GET', path, headers={'X-zeroOS-maintenance': challenge, 'Connection': 'close'})
        with connection.getresponse() as response:
            _remaining(deadline)
            returned = [value for name, value in response.getheaders() if name.lower() == 'x-zeroos-maintenance']
            if response.status != 200 or returned != [challenge]:
                raise StartupFailure('startup-unhealthy')
            length = response.getheader('Content-Length')
            if not isinstance(length, str) or not re.fullmatch('[0-9]{1,8}', length) or int(length) > limit:
                raise StartupFailure('startup-unhealthy')
            if response.getheader('Transfer-Encoding') is not None:
                raise StartupFailure('startup-unhealthy')
            result = response.read(limit + 1)
            _remaining(deadline)
            if len(result) != int(length):
                raise StartupFailure('startup-unhealthy')
            return result
    except TimeoutError:
        raise StartupFailure('startup-timeout') from None
    except (OSError, http.client.HTTPException):
        reason = 'startup-timeout' if expired.is_set() or time.monotonic() >= deadline else 'startup-failed'
        raise StartupFailure(reason) from None
    finally:
        if timer is not None:
            timer.cancel()
        connection.close()


def _load_health(raw):
    def unique(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate observation field.')
            result[key] = value
        return result

    try:
        return json.loads(raw, object_pairs_hook=unique)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise StartupFailure('startup-unhealthy') from None


def verify_maintenance_health(ports, challenge, expected, *, timeout=2):
    """Verify three endpoints reached only through numeric loopback addresses.

    Expected values are derived independently by the stopped reader and prepared
    package. The private process gets a fresh challenge from its installer owner.
    """
    if (not isinstance(ports, tuple) or len(ports) != 3
            or not all(_count(port, 1024, 65535) for port in ports)
            or len(set(ports)) != 3 or not _digest(challenge) or not isinstance(expected, ExpectedHealth)
            or isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0 < timeout <= 30):
        raise ValueError('A bound maintenance health check is required.')
    deadline = time.monotonic() + timeout
    raw = _read(ports[0], '/__zeroos_installer/health', challenge, 4096, deadline)
    observed = _load_health(raw)
    facts = expected.facts()
    if (not isinstance(observed, dict) or observed.keys() != facts.keys()
            or any(type(observed[k]) is not type(value) or observed[k] != value for k, value in facts.items())):
        raise StartupFailure('startup-unhealthy')
    for port, digest in zip(ports[1:], (expected.zeroos_html, expected.zer0_html)):
        data = _read(port, '/', challenge, _ROUTE_LIMIT, deadline)
        if hashlib.sha256(data).hexdigest() != digest:
            raise StartupFailure('startup-unhealthy')
