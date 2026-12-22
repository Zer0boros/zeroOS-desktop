"""One Install worker's bounded observation of its own anonymous control pipe."""
import array
import fcntl
import os
import termios

from installer_update_progress import CANCEL_BYTE, cancel_pipe


class InstallCancellation:
    def __init__(self, fd):
        if not cancel_pipe(fd):
            raise ValueError('The Install cancellation channel is unavailable.')
        self.fd = fd
        self.closed = False
        self.stop_read = False
        os.set_blocking(fd, False)
        os.set_inheritable(fd, False)

    def poll(self, *, last=False):
        if self.closed:
            return False
        # The queued-byte count is the cutoff. Later bytes cannot delay or
        # cancel Apply. No other reader is admitted for this Install attempt.
        available = array.array('i', [0])
        fcntl.ioctl(self.fd, termios.FIONREAD, available, True)
        remaining = available[0]
        self.closed = last
        while remaining:
            chunk = os.read(self.fd, min(remaining, 4096))
            if not chunk:
                break
            if CANCEL_BYTE in chunk:
                self.closed = True
                return True
            remaining -= len(chunk)
        return False

    def stop_requested(self):
        """F6 S1 (gate 2026-12-07-205-install-cancel §4.4): one bounded read of the bytes queued after the last
        reverse poll. Valid only after poll(last=True) and only once; nothing reads the pipe after it."""
        if not self.closed or self.stop_read:
            raise ValueError('The Install stop point is unavailable.')
        self.stop_read = True
        available = array.array('i', [0])
        fcntl.ioctl(self.fd, termios.FIONREAD, available, True)
        remaining = available[0]
        while remaining:
            chunk = os.read(self.fd, min(remaining, 4096))
            if not chunk:
                break
            if CANCEL_BYTE in chunk:
                return True
            remaining -= len(chunk)
        return False
