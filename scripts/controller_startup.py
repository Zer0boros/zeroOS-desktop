"""Bounded read-only startup projection on an independent inherited output pipe.

No HTTP, credential, intent lock, storage or lifecycle commands. Existing launcher
reads supply the snapshots. A stalled native reader never holds up cleanup.
"""
import json
import os

STAGES = ('Supervisor', 'System', 'Critical storage', 'State integrity', 'Security',
          'Core services', 'AI runtime', 'Main Assistant', 'Reasoning')
STATES = frozenset(('pending', 'running', 'ready', 'optional', 'waiting', 'failed'))
LIFECYCLES = frozenset(('off', 'starting', 'ready', 'active', 'stopping', 'startup_failed', 'recovery'))
MAX_FRAME = 8192


def text(value):
    if not isinstance(value, str):
        raise ValueError('Invalid status text')
    # Bound UTF-8, not characters, retaining an explicit indication of clipping.
    data = value.encode('utf-8')
    if len(data) > 512:
        return data[:480].decode('utf-8', errors='ignore') + '… [detail truncated]'
    return value


def project(state, sequence):
    unavailable = dict(schema=1, sequence=sequence, lifecycle=None,
                       message='Startup stage status unavailable', stages=None)
    try:
        if not isinstance(state, dict) or state.get('lifecycle') not in LIFECYCLES:
            return unavailable
        rows = state.get('bootStages')
        if not isinstance(rows, list) or len(rows) > 16:
            return unavailable
        names = {}
        for row in rows:
            if not isinstance(row, dict) or set(row) != {'name', 'state', 'message'}:
                return unavailable
            name = row['name']
            if not isinstance(name, str) or name in names:
                return unavailable
            names[name] = row
        selected = []
        for name in STAGES:
            row = names[name]
            if row['state'] not in STATES:
                return unavailable
            selected.append(dict(name=name, state=row['state'], message=text(row['message'])))
        return dict(schema=1, sequence=sequence, lifecycle=state['lifecycle'],
                    message=text(state.get('message')), stages=selected)
    except (KeyError, TypeError, ValueError, UnicodeError):
        return unavailable


class ControllerStartupPublisher:
    def __init__(self, descriptor):
        self.descriptor = descriptor
        if descriptor is not None:
            os.set_blocking(descriptor, False)
        self.sequence = 0
        self.active = True
        self.pending = b''
        self.latest = b''

    @classmethod
    def from_stderr(cls):
        """Reserve stderr solely for projection; old native stderr was /dev/null.

        Private duplicate is not inherited by children (existing close_fds=True).
        Ordinary Python/C diagnostics retain their prior discarded destination.
        """
        descriptor = None
        try:
            descriptor = os.dup(2)
            null = os.open(os.devnull, os.O_WRONLY)
            try:
                os.dup2(null, 2)
            finally:
                os.close(null)
            return cls(descriptor)
        except OSError:
            if descriptor is not None:
                os.close(descriptor)
            return cls(None)  # Status setup cannot fail or disable Shutdown.

    def publish(self, state):
        if self.descriptor is None:
            return
        if self.active:
            self.sequence += 1
            value = project(state, self.sequence)
            frame = (json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n').encode()
            if len(frame) <= MAX_FRAME:
                self.latest = frame  # Coalesce, never grow an output queue.
            if value['lifecycle'] in LIFECYCLES - {'starting'}:
                self.active = False
        if not self.pending:
            self.pending, self.latest = self.latest, b''
        if not self.pending:
            return
        try:
            count = os.write(self.descriptor, self.pending)  # Nonblocking single write.
            self.pending = self.pending[count:]
        except BlockingIOError:
            pass
        except OSError:
            self.close()

    def close(self):
        if self.descriptor is not None:
            try:
                os.close(self.descriptor)
            except OSError:
                pass
            self.descriptor = None
        self.pending = self.latest = b''
