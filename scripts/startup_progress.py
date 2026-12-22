"""Private finite startup milestones; timing is unarmed unless a policy is injected."""
from dataclasses import dataclass
import json
import math
import os
import re
import secrets
import time
from launch_profiles import launch_profile

STAGES = {
    'api': ('js_preload', 'node_entry', 'tsx_loader_ready', 'application_import_begin',
            'application_module_body', 'server_composition_begin', 'server_composition_ready',
            'listen_begin', 'control_plane_listening'),
    'ui': ('js_preload', 'node_entry', 'vite_cli_import_begin', 'vite_config_resolved',
           'vite_configure_server', 'vite_dev_server_listening'),
}
FIELDS = frozenset(('v', 'attempt', 'binding', 'role', 'pid', 'parent_pid', 'sequence',
                    'event', 'clock_domain', 'monotonic_ns'))
PREFIX = 'ZEROOS_STARTUP_PROGRESS_'
MAX_FRAME = 512  # includes newline; checked against this pipe's atomic write bound
MAX_CHANNEL_BYTES = MAX_FRAME * 32


@dataclass(frozen=True)
class StartupPolicy:
    """Explicit qualification seam. No defaults, environment loader or CLI switch."""
    pre_entry_api: float
    pre_entry_ui: float
    no_progress_api: float
    no_progress_ui: float
    absolute: float

    def __post_init__(self):
        values = (self.pre_entry_api, self.pre_entry_ui, self.no_progress_api,
                  self.no_progress_ui, self.absolute)
        if any(type(v) not in (int, float) or not math.isfinite(v) or v <= 0 for v in values):
            raise ValueError('Startup policy requires finite positive durations')
        if any(v >= self.absolute for v in values[:-1]):
            raise ValueError('Local startup windows must be below the absolute ceiling')

    def pre(self, role):
        return self.pre_entry_api if role == 'api' else self.pre_entry_ui

    def gap(self, role):
        return self.no_progress_api if role == 'api' else self.no_progress_ui


class StartupFailure(RuntimeError):
    def __init__(self, reason, role=None):
        self.reason, self.role = reason, role
        super().__init__(f'Startup failed: {reason}' + (f' ({role})' if role else ''))


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate key')
        result[key] = value
    return result


class ProgressChannel:
    def __init__(self, owner, role, spawned):
        self.owner, self.role, self.spawned = owner, role, spawned
        self.binding = secrets.token_urlsafe(32)
        self.child = None
        self.phase, self.sequence, self.child_clock = 'PRE_ENTRY', -1, -1
        self.observed = spawned
        self.deadline = None if owner.policy is None else min(spawned + owner.policy.pre(role), owner.hard)
        self.read_fd = self.write_fd = None
        self.buffer = bytearray()
        self.bytes_seen = 0
        self.rejections = {}
        try:
            self.read_fd, self.write_fd = os.pipe()
            for fd in (self.read_fd, self.write_fd):
                os.set_blocking(fd, False)
                os.set_inheritable(fd, False)
            if os.fpathconf(self.write_fd, 'PC_PIPE_BUF') < MAX_FRAME:
                raise OSError('startup frame exceeds pipe atomic write bound')
        except Exception:
            self.close()
            raise

    def environment(self, source):
        env = {k: v for k, v in source.items() if not k.startswith(PREFIX)}
        env.update({PREFIX+'FD': str(self.write_fd), PREFIX+'ATTEMPT': self.owner.attempt,
                    PREFIX+'BINDING': self.binding, PREFIX+'ROLE': self.role})
        return env

    def reject(self, reason):
        self.rejections[reason] = min(255, self.rejections.get(reason, 0) + 1)
        return False

    def fault(self):
        self.reject('CHANNEL_FAULT')
        self.close()

    def eof(self):
        # Even clean EOF supplies no progress or child-exit authority.
        if self.buffer or self.sequence != len(self.owner.stages[self.role]) - 1:
            self.reject('CHANNEL_FAULT')
        self.close()

    def feed(self, data, observed):
        self.owner.guard()
        if self.read_fd is None:
            return
        self.bytes_seen += len(data)
        if self.bytes_seen > MAX_CHANNEL_BYTES:
            self.fault()
            return
        self.buffer.extend(data)
        while b'\n' in self.buffer:
            self.owner.guard()
            end = self.buffer.index(b'\n') + 1
            if end > MAX_FRAME:
                self.fault()
                return
            raw = bytes(self.buffer[:end])
            del self.buffer[:end]
            try:
                record = json.loads(raw.decode('ascii'), object_pairs_hook=unique_object)
            except (ValueError, UnicodeError, RecursionError):
                self.reject('MALFORMED')
                continue
            self.owner.receive(self.role, record, observed)
        if len(self.buffer) >= MAX_FRAME:
            self.fault()

    def drain(self):
        if self.read_fd is None:
            return
        # One bounded batch; all completed frames in it keep the same receipt stamp.
        try:
            data = os.read(self.read_fd, MAX_FRAME * 16)
        except BlockingIOError:
            return
        except OSError:
            self.fault()
            return
        observed = self.owner.clock()
        self.owner.guard()
        if not data:
            self.eof()
        else:
            self.feed(data, observed)

    def close_writer(self):
        fd, self.write_fd = self.write_fd, None
        if fd is not None:
            os.close(fd)

    def close(self):
        self.buffer.clear()
        for name in ('read_fd', 'write_fd'):
            fd = getattr(self, name)
            setattr(self, name, None)
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass


class StartupProgress:
    def __init__(self, attempt, session, policy=None, *, clock=None, profile="development"):
        if not re.fullmatch(r'attempt-[a-zA-Z0-9_-]{1,80}', attempt):
            raise ValueError('Invalid launcher attempt identity')
        if policy is not None and not isinstance(policy, StartupPolicy):
            raise ValueError('Explicit StartupPolicy required')
        self.profile = launch_profile(profile)
        self.stages = dict(STAGES)
        if self.profile.name == "packaged-desktop":
            self.stages["ui"] = ("native_entry", "resources_verified", "static_listening")
        self.attempt, self.session, self.policy = attempt, session, policy
        self.clock = clock or time.monotonic
        self.channels = {}
        self.t0 = self.hard = None
        self.state, self.reason, self.failed_role = 'WAITING', None, None
        self.cleanup_result = None

    def latch(self, reason, role=None):
        if self.state == 'WAITING':
            self.state, self.reason, self.failed_role = 'FAILED', reason, role
            self.close()

    def fail(self, reason, role=None):
        self.latch(reason, role)
        raise StartupFailure(self.reason or reason, self.failed_role)

    def guard(self):
        if self.state == 'FAILED':
            raise StartupFailure(self.reason, self.failed_role)
        if self.state != 'WAITING':
            return False
        for role, channel in self.channels.items():
            if channel.child is not None and channel.child.poll() is not None:
                self.fail('CHILD_EXIT', role)
        now = self.clock()
        if self.hard is not None and now >= self.hard:
            self.fail('ABSOLUTE_CEILING')
        for role, channel in self.channels.items():
            if channel.phase == 'ENDPOINT_READY' or channel.deadline is None:
                continue
            if now >= channel.deadline:
                reason = ('PRE_ENTRY_EXCEEDED' if channel.phase == 'PRE_ENTRY'
                          else 'ENDPOINT_NOT_READY_AFTER_LISTEN'
                          if channel.sequence == len(self.stages[role]) - 1 else 'NO_STAGE_ADVANCE')
                self.fail(reason, role)
        return True

    def start(self, role):
        if not self.guard() or role not in self.profile.roles or role in self.channels:
            raise ValueError('Invalid owned startup role')
        now = self.clock()
        if self.t0 is None:
            self.t0 = now
            self.hard = None if self.policy is None else now + self.policy.absolute
        channel = ProgressChannel(self, role, now)
        self.channels[role] = channel
        return channel

    def attach(self, role, child):
        channel = self.channels[role]
        if channel.child is not None:
            raise ValueError('Owned child cannot be replaced')
        channel.child = child
        channel.close_writer()

    def receive(self, role, record, observed=None):
        if not self.guard():
            return False
        c = self.channels[role]
        if c.phase == 'ENDPOINT_READY' or c.read_fd is None:
            return False
        if type(record) is not dict or record.keys() != FIELDS:
            return c.reject('MALFORMED')
        if (any(type(record[k]) is not int for k in ('v', 'pid', 'parent_pid', 'sequence'))
                or record['v'] != 1
                or any(type(record[k]) is not str for k in FIELDS - {'v', 'pid', 'parent_pid', 'sequence'})):
            return c.reject('MALFORMED')
        if (c.child is None or record['attempt'] != self.attempt or record['binding'] != c.binding
                or record['role'] != role or record['pid'] != c.child.pid
                or record['parent_pid'] != os.getpid()
                or record['clock_domain'] != f'{"swift.uptime" if role == "ui" and self.profile.name == "packaged-desktop" else "node.hrtime"}:{c.child.pid}'):
            return c.reject('WRONG_IDENTITY')
        mono = record['monotonic_ns']
        if not re.fullmatch(r'[0-9]{1,20}', mono) or int(mono) > 2**64-1:
            return c.reject('MALFORMED')
        stage, sequence = record['event'], record['sequence']
        if stage not in self.stages[role]:
            return c.reject('MALFORMED')
        if sequence <= c.sequence or self.stages[role].index(stage) <= c.sequence:
            return c.reject('DUPLICATE_OR_STALE')
        if sequence != c.sequence + 1 or sequence >= len(self.stages[role]) or stage != self.stages[role][sequence]:
            return c.reject('OUT_OF_ORDER')
        if int(mono) < c.child_clock:
            return c.reject('STALE_CLOCK')
        now = self.clock()
        observed = now if observed is None else observed
        if (not math.isfinite(observed) or observed < c.spawned or observed < c.observed
                or observed > now or (self.policy is not None and now >= observed + self.policy.gap(role))):
            return c.reject('STALE_OBSERVATION')
        c.phase, c.sequence, c.child_clock, c.observed = 'STRUCTURED', sequence, int(mono), observed
        if self.policy is not None:
            c.deadline = min(self.hard, observed + self.policy.gap(role))
        return True

    def drain(self):
        if self.guard():
            for c in self.channels.values():
                c.drain()
            self.guard()

    def remaining(self):
        self.guard()
        if self.hard is None:
            raise ValueError('Startup timing is unarmed')
        deadlines = [self.hard] + [c.deadline for c in self.channels.values() if c.phase != 'ENDPOINT_READY']
        return min(deadlines) - self.clock()

    def endpoint(self, role, owned):
        if self.guard() and owned is True:
            self.channels[role].phase = 'ENDPOINT_READY'

    def complete(self):
        if not self.guard() or not self.channels or any(c.phase != 'ENDPOINT_READY' for c in self.channels.values()):
            return False
        self.state = 'HANDOFF_COMPLETE'
        self.close()
        return True

    def close(self):
        for c in self.channels.values():
            c.close()

    def summary(self):
        # No channel capability, session credential or rejected payload is serialized.
        return dict(profile=self.profile.name, timing='UNARMED' if self.policy is None else 'EXPLICIT_POLICY', state=self.state,
                    reason=self.reason, role=self.failed_role, cleanup_confirmed=self.cleanup_result,
                    children={r:dict(phase=c.phase, last_stage=self.stages[r][c.sequence] if c.sequence >= 0 else None,
                                     rejections=dict(c.rejections)) for r,c in self.channels.items()})
