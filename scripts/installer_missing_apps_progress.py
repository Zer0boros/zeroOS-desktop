"""Matched native presentation in the signed issuer, with no inherited command channel."""
import ctypes

from installer_maintenance_engine import checked_sha


class NativePlacementProgress:
    def __init__(self, action, approval, *, exchange=None):
        if action not in ('place-apps', 'update-apps-absent'):
            raise ValueError('Unknown placement action.')
        self.prefix = f'zeroos-placement/1 {action} {checked_sha(approval)} '.encode('ascii')
        if exchange is None:
            exchange = ctypes.CDLL(None).zeroos_installer_placement_progress
            exchange.argtypes = [ctypes.c_char_p]
            exchange.restype = ctypes.c_int
        self.exchange = exchange
        self.started = self.requested = self.closed = False

    def poll(self):
        if self.closed or self.requested:
            return False
        if not self.started:
            self.started = self.exchange(self.prefix + b'begin') == 1
            if not self.started:
                self.closed = True
                return False
        self.requested = self.exchange(self.prefix + b'poll') == 2
        return self.requested

    def accept(self):
        if self.closed or not self.requested:
            raise ValueError('No confirmed placement Cancel.')
        self.closed = True
        self.exchange(self.prefix + b'accept')

    def close(self):
        self.closed = True
        self.exchange(self.prefix + b'close')

    def outcome(self, row, transaction):
        if row.get('transaction') != transaction:
            return
        state, reason, stamped = row.get('state'), row.get('reason'), row.get('stamped')
        if state == 'committed' and reason == 'handoff' and stamped is True and self.closed:
            verb = b'installed'
        elif (state in ('not-started', 'aborted') and stamped is False and reason == 'space'):
            verb = b'space'
        elif state in ('not-started', 'aborted') and stamped is False and reason == 'interrupted' and self.requested and self.closed:
            verb = b'cancelled'
        elif state == 'aborted' and reason == 'stop' and stamped is False:
            verb = b'stopped'
        else:
            return
        self.exchange(self.prefix + verb)

    def finish(self):
        self.closed = True
        self.exchange(self.prefix + b'finish')
