"""One bounded pre-intent handshake; API-only key pipe. No persistence or services."""
import base64
import json
import os
import re
import select
import threading
import time


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate handshake field')
        result[key] = value
    return result


class HostLane:
    def __init__(self, frame, *, defer=False):
        self.read_fd, self.write_fd = os.pipe()
        self.lock = threading.Lock()
        os.set_inheritable(self.read_fd, False)
        os.set_inheritable(self.write_fd, False)
        self.pending = frame if defer else None
        self.media_workspace = None
        try:
            if not defer and os.write(self.write_fd, frame) != len(frame):
                raise ValueError('Incomplete native handshake')
        except Exception:
            self.close()
            raise

    @classmethod
    def from_controller(cls, incoming, *, defer=False):
        deadline = time.monotonic() + 5
        frame = bytearray()
        while len(frame) < 128:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([incoming.fileno()], [], [], remaining)[0]:
                raise ValueError('Native handshake unavailable')
            value = os.read(incoming.fileno(), 1)
            if not value:
                raise ValueError('Native handshake ended')
            frame.extend(value)
            if value == b'\n':
                break
        if not frame.endswith(b'\n'):
            raise ValueError('Native handshake too large')
        try:
            row = json.loads(frame.decode('ascii'), object_pairs_hook=unique_object)
            if type(row) is not dict or set(row) != {'v', 'key'} or type(row['v']) is not int or row['v'] != 1 or not isinstance(row['key'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', row['key']):
                raise ValueError('Invalid native handshake')
            key = base64.urlsafe_b64decode(row['key'] + '=')
            if len(key) != 32 or base64.urlsafe_b64encode(key).rstrip(b'=').decode() != row['key']:
                raise ValueError('Invalid native key')
            return cls((json.dumps(row, separators=(',', ':')) + '\n').encode('ascii'), defer=defer)
        except (ValueError, UnicodeError, KeyError, TypeError):
            raise ValueError('Invalid native handshake') from None
        finally:
            frame[:] = b'\0' * len(frame)

    def environment(self, environment):
        with self.lock:
            if self.pending is not None and self.write_fd is not None:
                frame = self.pending
                if self.media_workspace is not None:
                    row = {'v':2, 'key':json.loads(frame)['key'], 'mediaWorkspace':self.media_workspace}
                    frame = (json.dumps(row, separators=(',', ':')) + '\n').encode('ascii')
                if os.write(self.write_fd, frame) != len(frame):
                    raise ValueError('Incomplete native handshake')
                self.pending = None
        return dict(environment, ZEROOS_HOST_LANE_FD=str(self.read_fd))

    def release_reader(self):
        with self.lock:
            if self.read_fd is not None:
                os.close(self.read_fd)
                self.read_fd = None

    def close_writer(self):
        with self.lock:
            if self.write_fd is not None:
                os.close(self.write_fd)
                self.write_fd = None

    def close(self):
        self.close_writer()
        self.release_reader()
