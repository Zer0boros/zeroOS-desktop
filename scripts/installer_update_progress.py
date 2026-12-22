"""Volatile, attempt-local Finder Update transport."""
import errno
import fcntl
import os
import re
import stat


VERSION = b'zeroos-update/1'
VERSION_PREFIX = b'zeroos-update/'
FRAME_PREFIX = b'\0' + VERSION + b' '
CANCEL_FD_ENV = 'ZEROOS_FINDER_UPDATE_CANCEL_FD'
CANCEL_BYTE = b'\x01'


class UpdateCancelled(Exception):
    """Return through the journal owner's existing recovery path."""


class UnsupportedUpdateProgress(ValueError):
    pass


def read_finder_request(stream, action):
    # FileIO.readline reads only through the newline. The queued cancel byte
    # stays in the kernel pipe when the worker hands its fd to the issuer.
    first = stream.readline(128)
    if first.startswith(VERSION_PREFIX):
        version, _, token = first.partition(b' ')
        if version != VERSION:
            raise UnsupportedUpdateProgress()
        if action != 'update' or not re.fullmatch(rb'[0-9a-f]{64}\n', token):
            raise ValueError('Invalid versioned update request.')
        return token[:-1].decode('ascii'), True, True
    raw = first + stream.read(128-len(first))
    progress = raw.startswith(b'progress\n')
    if progress:
        raw = raw[len(b'progress\n'):]
    token = raw.decode('ascii') if raw else None
    if token and not re.fullmatch(r'[0-9a-f]{64}|[0-9a-f-]{36}\.json', token):
        raise ValueError('Invalid Finder action.')
    return token, progress, False


def frame(kind, value):
    return FRAME_PREFIX + f'{kind} {value}\n'.encode('ascii')


def decode_progress(raw):
    if not raw.startswith(FRAME_PREFIX):
        return None
    match = re.fullmatch(rb'(stage|event) ([a-z-]{1,32})\n', raw[len(FRAME_PREFIX):])
    if match is None:
        return None
    kind, value = (part.decode('ascii') for part in match.groups())
    if kind == 'event' and value not in ('cancel-accepted', 'cancel-closed'):
        return None
    return kind, value


def writable_progress(data):
    try:
        os.write(1, data)
    except OSError:
        pass  # A closed window never changes the issuer's decision.


def cancel_pipe(fd):
    if type(fd) is not int or fd < 3:
        return False
    descriptor = os.fstat(fd)
    return (stat.S_ISFIFO(descriptor.st_mode) and descriptor.st_nlink == 0
            and (fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE) == os.O_RDONLY)


class UpdateProgress:
    def __init__(self, fd, send_frame):
        self.fd = fd
        self.send_frame = send_frame
        self.requested = False
        self.eof = False
        self.accepted = False
        os.set_blocking(fd, False)
        os.set_inheritable(fd, False)

    def poll(self):
        if self.requested or self.eof:
            return False
        try:
            data = os.read(self.fd, 128)
        except OSError as error:
            if error.errno not in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR):
                self.eof = True
            return False
        self.eof = not data
        self.requested = CANCEL_BYTE in data
        return self.requested

    def check(self, stage):
        if self.poll():
            raise UpdateCancelled()

    def recorded(self, stage):
        self.send_frame(frame('stage', stage))
        if self.requested and not self.accepted and stage in ('aborted', 'rollback-started'):
            self.accepted = True
            self.send_frame(frame('event', 'cancel-accepted'))
        if stage == 'doors-opening':
            self.send_frame(frame('event', 'cancel-closed'))


# The official 205 Update exchange (``zeroos-finder-update/1``): one byte per recorded journal stage on
# stdout, and the single CANCEL_BYTE on stdin after the frame. The values never overlap the Check
# stages 1-8, the cancel byte, a newline or ``{``. The tuple equals the engine's apps-only grammar
# (checked by a test; the engine imports this module, so it is not imported here).
APPS_UPDATE_STAGE_CODES = {stage: 16 + index for index, stage in enumerate((
    'approved', 'space-checked', 'stopping', 'old-stopped', 'quiet-verified', 'runtime-placing', 'runtime-placed',
    'apps-swapping', 'apps-swapped', 'maintenance-armed', 'maintenance-entered', 'checks-passed', 'doors-opening',
    'doors-open', 'committed', 'rollback-started', 'apps-restored', 'old-verified', 'rolled-back', 'aborted'))}
CANCEL_ACCEPTED_CODE = 40
# A Cancel that arrives after the first app move: the update is finishing safely and is not reversed.
FINISHING_SAFELY_CODE = 41


class OfficialUpdateProgress(UpdateProgress):
    """Byte progress for the official exchange. Cancel is honoured only before the first app move."""

    def __init__(self, fd, send_byte):
        super().__init__(fd, send_byte)
        self.closed = False
        self.finishing = False

    def recorded(self, stage):
        code = APPS_UPDATE_STAGE_CODES.get(stage)
        if code is not None:
            self.send_frame(bytes([code]))
        # After "finishing safely" the Cancel was not honoured, so a later rollback never reports it accepted.
        if self.requested and not self.accepted and not self.finishing and stage in ('aborted', 'rollback-started'):
            self.accepted = True
            self.send_frame(bytes([CANCEL_ACCEPTED_CODE]))
        if stage == 'apps-swapping':
            self.closed = True
        if self.closed and not self.accepted and not self.finishing and (self.requested or self.poll()):
            self.finishing = True
            self.send_frame(bytes([FINISHING_SAFELY_CODE]))


def inherited_progress(action, send_frame):
    raw = os.environ.pop(CANCEL_FD_ENV, '')
    if action != 'update' or not re.fullmatch(r'[0-9]{1,9}', raw):
        return None
    try:
        fd = int(raw)
        if cancel_pipe(fd):
            return UpdateProgress(fd, send_frame)
    except OSError:
        pass
    return None
