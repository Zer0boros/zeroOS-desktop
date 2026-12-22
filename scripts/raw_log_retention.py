#!/usr/bin/env python3
"""Private, bounded raw child-output retention for launcher attempts."""
from __future__ import annotations

from dataclasses import dataclass
import io
import json
from launch_profiles import launch_profile
import queue
import os
from pathlib import Path
import secrets
import re
import stat
import threading
import time

RAW_LOG_ROLE_LIMIT = 16 * 1024 * 1024
RAW_LOG_AGGREGATE_LIMIT = 256 * 1024 * 1024
RAW_LOG_MAX_SETTLED = 8
RAW_LOG_PREFIX_BYTES = 4 * 1024 * 1024
RAW_LOG_OVERHEAD_RESERVE = 128 * 1024
RAW_LOG_OMITTED_MARKER = b"\n--- zeroOS omitted middle raw output ---\n"
_ROLES = ("api", "ui")
_OUTCOMES = frozenset(("success", "failed", "aborted", "spawn_failed"))
_METADATA_NAME = "attempt.json"
_POINTER_NAME = "latest.json"
_MAX_METADATA_BYTES = 4096


class RawLogRetentionError(RuntimeError):
    pass


@dataclass(frozen=True)
class AttemptSettlement:
    settled: bool
    capture_complete: bool


@dataclass(frozen=True)
class _AttemptRecord:
    directory: Path
    created_ns: int
    outcome: str
    usage: int


def _mode(path: Path) -> int:
    return stat.S_IMODE(os.lstat(path).st_mode)


def _owned_directory(path: Path, *, create: bool, private: bool) -> None:
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        if not create:
            raise
    except OSError as exc:
        raise RawLogRetentionError("Raw log directory unavailable") from exc
    try:
        details = os.lstat(path)
    except OSError as exc:
        raise RawLogRetentionError("Raw log directory unavailable") from exc
    if not stat.S_ISDIR(details.st_mode) or stat.S_ISLNK(details.st_mode) or details.st_uid != os.getuid():
        raise RawLogRetentionError("Raw log directory is unsafe")
    if private:
        try:
            os.chmod(path, 0o700, follow_symlinks=False)
        except (NotImplementedError, OSError) as exc:
            raise RawLogRetentionError("Raw log directory permissions unavailable") from exc
        if _mode(path) != 0o700:
            raise RawLogRetentionError("Raw log directory is not private")


def ensure_runtime_directory(runtime: Path) -> None:
    _owned_directory(runtime, create=True, private=False)


def _write_all(fd: int, data: bytes) -> None:
    offset = 0
    while offset < len(data):
        written = os.write(fd, data[offset:])
        if written <= 0:
            raise OSError("short write")
        offset += written


def _atomic_json(parent: Path, target: Path, value: dict, token: str) -> None:
    data = (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")
    if len(data) > _MAX_METADATA_BYTES:
        raise RawLogRetentionError("Raw log metadata exceeds its bound")
    if target.parent != parent:
        raise RawLogRetentionError("Raw log metadata destination is invalid")
    temporary = f".{target.name}.{token}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    directory_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    directory_fd = -1
    fd = -1
    try:
        directory_fd = os.open(parent, directory_flags)
        _private_directory(os.fstat(directory_fd))
        fd = os.open(temporary, flags, 0o600, dir_fd=directory_fd)
        os.fchmod(fd, 0o600)
        _private_stat(os.fstat(fd), _MAX_METADATA_BYTES)
        _private_directory(os.fstat(directory_fd))
        _write_all(fd, data)
        os.fsync(fd)
        os.close(fd)
        fd = -1
        os.replace(temporary, target.name, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        os.fsync(directory_fd)
    except (OSError, RawLogRetentionError) as exc:
        if fd >= 0:
            os.close(fd)
        try:
            if directory_fd >= 0:
                os.unlink(temporary, dir_fd=directory_fd)
        except OSError:
            pass
        raise RawLogRetentionError("Raw log metadata unavailable") from exc
    finally:
        if directory_fd >= 0:
            os.close(directory_fd)


# Admission reserves 128 KiB beyond raw bytes. Enforced logical-size bounds:
# root + attempt + two tail directories <= 64 KiB; final+temporary attempt
# metadata and pointer <= 16 KiB. The remaining 48 KiB is slack. This is a
# retained-byte policy, not a promise about filesystem allocation/compression.
_DIRECTORY_BOUND = 16 * 1024
_LAYOUT = "prefix-segments-v1"
_DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def _identity(details):
    return details.st_dev, details.st_ino


def _fingerprint(details):
    return (_identity(details), details.st_mode, details.st_uid, details.st_nlink,
            details.st_size, details.st_mtime_ns, details.st_ctime_ns)


def _private_directory(details):
    if (not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid()
            or stat.S_IMODE(details.st_mode) != 0o700
            or details.st_size > _DIRECTORY_BOUND):
        raise RawLogRetentionError("Raw log directory is unsafe or exceeds reserved overhead")
    return details


def _private_stat(details, maximum):
    if (not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid()
            or details.st_nlink != 1 or stat.S_IMODE(details.st_mode) != 0o600
            or not 0 <= details.st_size <= maximum):
        raise RawLogRetentionError("Raw log retention entry is unsafe")
    return details


def _private_entry(fd, name, maximum):
    return _private_stat(os.stat(name, dir_fd=fd, follow_symlinks=False), maximum)


def _json_at(fd, name):
    handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd)
    try:
        details = _private_stat(os.fstat(handle), _MAX_METADATA_BYTES)
        data = os.read(handle, _MAX_METADATA_BYTES + 1)
        if len(data) != details.st_size:
            raise RawLogRetentionError("Raw metadata changed during read")
        return json.loads(data), details
    except (UnicodeError, ValueError) as exc:
        raise RawLogRetentionError("Raw metadata is invalid") from exc
    finally:
        os.close(handle)


def _pointer(attempt, segmented):
    if not segmented:
        return {"attempt": attempt, "api": f"{attempt}/api.log", "ui": f"{attempt}/ui.log"}
    return {"schema": 2, "layout": _LAYOUT, "attempt": attempt,
            "apiPrefix": f"{attempt}/api.log", "apiTail": f"{attempt}/api-tail",
            "uiPrefix": f"{attempt}/ui.log", "uiTail": f"{attempt}/ui-tail"}


def _validate_pointer(value):
    if not isinstance(value, dict) or not isinstance(value.get("attempt"), str):
        raise RawLogRetentionError("Raw pointer is invalid")
    if re.fullmatch(r"attempt-(-?(?:0|[1-9][0-9]*))-([A-Za-z0-9_-]{1,64})", value["attempt"]) is None:
        raise RawLogRetentionError("Raw pointer identity is invalid")
    if value != _pointer(value["attempt"], "schema" in value):
        raise RawLogRetentionError("Raw pointer layout is invalid")


def _validate_attempt_metadata(metadata, directory_name: str) -> None:
    """Accept only snapshots reachable through the existing writer/launcher paths."""
    required = {"schema", "attempt", "createdWallNs", "state", "outcome",
                "captureComplete", "collectorFinalized", "rolesStarted"}
    identity = re.fullmatch(r"attempt-(-?(?:0|[1-9][0-9]*))-([A-Za-z0-9_-]{1,64})", directory_name)
    if (
        not isinstance(metadata, dict)
        or set(metadata) != (required | {"layout", "profile"} if metadata.get("schema") == 3 else required | {"layout"} if metadata.get("schema") == 2 else required)
        or type(metadata["schema"]) is not int or metadata["schema"] not in (1, 2, 3)
        or (metadata["schema"] in (2, 3) and metadata.get("layout") != _LAYOUT)
        or identity is None
        or type(metadata["createdWallNs"]) is not int
        or str(metadata["createdWallNs"]) != identity.group(1)
        or metadata["attempt"] != directory_name
        or type(metadata["captureComplete"]) is not bool
        or type(metadata["collectorFinalized"]) is not bool
        or metadata["rolesStarted"] not in ([], ["api"], ["api", "ui"])
    ):
        raise RawLogRetentionError("Raw log attempt metadata is invalid")
    try:
        expected_roles = list(launch_profile(metadata["profile"]).roles) if metadata["schema"] == 3 else list(_ROLES)
    except ValueError as exc:
        raise RawLogRetentionError("Raw log profile is invalid") from exc
    roles = metadata["rolesStarted"]
    if roles not in [expected_roles[:n] for n in range(len(expected_roles) + 1)]:
        raise RawLogRetentionError("Raw log roles disagree with profile")
    complete = metadata["captureComplete"]
    finalized = metadata["collectorFinalized"]
    state, outcome = metadata["state"], metadata["outcome"]
    # Completion describes both collectors; a failed recording may remain incomplete.
    if complete and roles != expected_roles:
        raise RawLogRetentionError("Raw log attempt metadata is invalid")
    if state == "active":
        # The initial snapshot is written once, before any collector starts.
        valid = outcome is None and not finalized and not complete and roles == []
    else:
        valid = (
            state in ("settled", "unsettled")
            and isinstance(outcome, str) and outcome in _OUTCOMES
            and finalized == (state == "settled")
            and (outcome != "success" or roles == expected_roles)
            and (outcome != "spawn_failed" or roles != expected_roles)
        )
    if not valid:
        raise RawLogRetentionError("Raw log settlement is invalid")


def _validate_segmented_ranges(metadata, role, prefix_size, ranges, prefix_bytes, segment_bytes):
    """Validate retained ranges against _persist/_new_segment, not just file shape."""
    if metadata["state"] != "active" and role not in metadata["rolesStarted"]:
        if prefix_size or ranges:
            raise RawLogRetentionError("Unstarted raw role contains evidence")
    if not ranges:
        return  # Short or empty output need not fill the prefix.
    # The first accepted item starts at zero; a failed initial prefix write
    # ends the writer before it can create even an empty tail segment.
    if prefix_size == 0:
        raise RawLogRetentionError("Raw tail requires persisted prefix evidence")

    # A short range is abandoned only after a dropped-input discontinuity.
    # Full ranges may be followed contiguously, or by a genuine input gap.
    end, previous_size, capacity = prefix_size, prefix_size, prefix_bytes
    for index, (offset, size) in enumerate(ranges):
        if offset < end or (previous_size < capacity and offset == end):
            raise RawLogRetentionError("Raw range transition is unreachable")
        if size == 0 and index != len(ranges) - 1:
            raise RawLogRetentionError("Invalid empty raw segment")
        end, previous_size, capacity = offset + size, size, segment_bytes

    if metadata["captureComplete"]:
        # Only whole full segments rotate. Once rotation has occurred, clean
        # settlement still has three retained segments; an interrupted rotation
        # belongs to incomplete/protected capture instead.
        first = ranges[0][0]
        if (prefix_size != prefix_bytes
                or (len(ranges) < 3 and first != prefix_bytes)
                or (first - prefix_bytes) % segment_bytes != 0
                or ranges[-1][1] == 0):
            raise RawLogRetentionError("Complete raw rotation state is unreachable")
        for (offset, size), (next_offset, _next_size) in zip(ranges, ranges[1:]):
            if size != segment_bytes or next_offset != offset + size:
                raise RawLogRetentionError("Complete raw ranges must be contiguous and full")


class _BoundedCollector:
    """A nonblocking pipe reader and a separate, process-exit-safe disk writer."""
    BLOCK = 64 * 1024
    QUEUE_BLOCKS = 16

    def __init__(self, output, limit: int, prefix_bytes: int, tail_fd: int):
        self.output = output
        self.limit = limit
        self.prefix_bytes = prefix_bytes
        self.segment_bytes = (limit - prefix_bytes) // 3
        self.tail_fd = tail_fd
        self.thread = self.writer = None
        self.started = self.reached_eof = False
        self.write_failed = self.read_failed = self.dropped = False
        self.total_bytes = 0
        self.fail_writes_for_test = False
        self._stream = None
        self._queue = queue.Queue(self.QUEUE_BLOCKS)
        self._reader_done = threading.Event()
        self._stop = threading.Event()
        self._segment_fd = -1
        self._segment_start = self._segment_size = 0
        self._next_offset = 0
        self._prefix_open = True
        self._segments = []
        self._last_sync = time.monotonic()

    def start(self, stream) -> None:
        if self.started:
            raise RawLogRetentionError("Raw log collector already started")
        self.started = True
        self._stream = stream
        self.writer = threading.Thread(target=self._write_loop, name="zeroos-raw-writer", daemon=True)
        self.thread = threading.Thread(target=self._read_loop, name="zeroos-raw-reader", daemon=True)
        self.writer.start()
        self.thread.start()

    def _read_loop(self):
        try:
            while True:
                read = self._stream.read1 if isinstance(self._stream, io.BufferedReader) else self._stream.read
                data = read(self.BLOCK)
                if not data:
                    self.reached_eof = True
                    break
                if not isinstance(data, bytes) or len(data) > self.BLOCK:
                    raise ValueError("invalid binary pipe read")
                offset = self.total_bytes
                self.total_bytes += len(data)
                if self.write_failed or self._stop.is_set():
                    self.dropped = True
                    continue
                try:
                    self._queue.put_nowait((offset, data))
                except queue.Full:
                    self.dropped = True
        except (OSError, TypeError, ValueError):
            self.read_failed = True
        finally:
            self._reader_done.set()
            try:
                self._stream.close()
            except OSError:
                self.read_failed = True

    def _sync(self):
        os.fsync(self.output.fileno())
        if self._segment_fd >= 0:
            os.fsync(self._segment_fd)
        self._last_sync = time.monotonic()

    def _close_segment(self):
        if self._segment_fd >= 0:
            try:
                os.fsync(self._segment_fd)
            finally:
                os.close(self._segment_fd)
                self._segment_fd = -1

    def _new_segment(self, offset):
        self._close_segment()
        if not 0 <= offset <= (1 << 64) - 1:
            raise RawLogRetentionError("Raw stream offset exceeds its bound")
        if len(self._segments) == 3:
            name, identity = self._segments[0]
            details = _private_entry(self.tail_fd, name, self.segment_bytes)
            if _identity(details) != identity:
                raise RawLogRetentionError("Owned raw segment changed")
            os.unlink(name, dir_fd=self.tail_fd)
            self._segments.pop(0)
            os.fsync(self.tail_fd)
        name = f"{offset:020d}.raw"
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                     0o600, dir_fd=self.tail_fd)
        try:
            os.fchmod(fd, 0o600)
            details = _private_stat(os.fstat(fd), self.segment_bytes)
            _private_directory(os.fstat(self.tail_fd))
            os.fsync(self.tail_fd)
        except BaseException:
            os.close(fd)
            raise
        self._segment_fd = fd
        self._segment_start, self._segment_size = offset, 0
        self._segments.append((name, _identity(details)))

    def _persist(self, offset, data):
        if offset + len(data) > (1 << 64):
            raise RawLogRetentionError("Raw stream range exceeds its bound")
        if self.fail_writes_for_test:
            raise OSError("synthetic raw log failure")
        if offset != self._next_offset:
            self.dropped = True
            self._prefix_open = False
            self._close_segment()
        while data:
            if self._prefix_open and offset < self.prefix_bytes:
                count = min(len(data), self.prefix_bytes - offset)
                _write_all(self.output.fileno(), data[:count])
            else:
                self._prefix_open = False
                if self._segment_fd < 0 or self._segment_size == self.segment_bytes:
                    self._new_segment(offset)
                count = min(len(data), self.segment_bytes - self._segment_size)
                _write_all(self._segment_fd, data[:count])
                self._segment_size += count
            offset += count
            data = data[count:]
        self._next_offset = offset
        if time.monotonic() - self._last_sync >= 0.25:
            self._sync()

    def _write_loop(self):
        try:
            while not self._stop.is_set():
                try:
                    offset, data = self._queue.get(timeout=0.05)
                except queue.Empty:
                    if self._reader_done.is_set():
                        break
                    if time.monotonic() - self._last_sync >= 0.25:
                        self._sync()
                    continue
                try:
                    self._persist(offset, data)
                finally:
                    self._queue.task_done()
            self._sync()
        except (OSError, ValueError, RawLogRetentionError):
            self.write_failed = True
        finally:
            # Only this writer closes descriptors after start, even on join expiry.
            for fd in (self._segment_fd, self.tail_fd):
                if fd >= 0:
                    try:
                        os.close(fd)
                    except OSError:
                        self.write_failed = True
            self._segment_fd = self.tail_fd = -1
            try:
                self.output.close()
            except OSError:
                self.write_failed = True

    def finalize(self, timeout: float = 5.0) -> bool:
        if not self.started:
            self.output.close()
            if self.tail_fd >= 0:
                os.close(self.tail_fd)
                self.tail_fd = -1
            return True
        deadline = time.monotonic() + timeout
        self.thread.join(max(0, deadline - time.monotonic()))
        self.writer.join(max(0, deadline - time.monotonic()))
        if self.thread.is_alive() or self.writer.is_alive():
            self._stop.set()
            self.dropped = True
            return False
        return True

    @property
    def complete(self):
        return (self.started and self.reached_eof and not self.read_failed
                and not self.write_failed and not self.dropped)


class RawLogAttempt:
    def __init__(self, retention, directory: Path, created_ns: int, handles: dict, tail_fds: dict, profile="development"):
        self.retention = retention
        self.profile = launch_profile(profile)
        self.directory = directory
        self.created_ns = created_ns
        self.role_paths = {role: directory / f"{role}.log" for role in _ROLES}
        self.tail_paths = {role: directory / f"{role}-tail" for role in _ROLES}
        self.metadata_path = directory / _METADATA_NAME
        self.collectors = {
            role: _BoundedCollector(handles[role], retention.role_limit, retention.prefix_bytes, tail_fds[role])
            for role in self.profile.roles
        }
        for role in set(_ROLES) - set(self.profile.roles):
            handles.pop(role).close()
            os.close(tail_fds.pop(role))
        self._metadata_token = retention.token_factory()

    def _metadata(self, state: str, outcome, capture_complete: bool, collector_finalized: bool) -> dict:
        return {
            "schema": 3,
            "profile": self.profile.name,
            "layout": _LAYOUT,
            "attempt": self.directory.name,
            "createdWallNs": self.created_ns,
            "state": state,
            "outcome": outcome,
            "captureComplete": capture_complete,
            "collectorFinalized": collector_finalized,
            "rolesStarted": sorted(role for role, collector in self.collectors.items() if collector.started),
        }

    def write_active(self) -> None:
        _atomic_json(self.directory, self.metadata_path, self._metadata("active", None, False, False), self._metadata_token)

    def start_collector(self, role: str, stream) -> None:
        if role not in self.collectors:
            raise RawLogRetentionError("Unknown raw log role")
        self.collectors[role].start(stream)

    def diagnostic_hint(self) -> str:
        roles = self.profile.roles
        return ("Private raw prefix evidence: " + " and ".join(str(self.role_paths[r]) for r in roles) +
                ". Offset-named recent tails: " + " and ".join(str(self.tail_paths[r]) for r in roles) +
                ". Capture may be incomplete; offsets identify gaps. Prefix files alone are not complete logs.")

    def settle(self, outcome: str) -> AttemptSettlement:
        if outcome not in _OUTCOMES:
            raise ValueError("invalid raw log attempt outcome")
        deadline = time.monotonic() + 5.0
        collector_finalized = all([collector.finalize(max(0, deadline - time.monotonic()))
                                   for collector in self.collectors.values()])
        if not collector_finalized:
            # Preserve the initial active snapshot; no later launcher may settle it.
            return AttemptSettlement(False, False)
        capture_complete = all(collector.complete for collector in self.collectors.values())
        written = []
        def publish():
            try:
                _atomic_json(self.directory, self.metadata_path,
                             self._metadata("settled", outcome, capture_complete, True),
                             self.retention.token_factory())
                written.append(True)
            except (OSError, RawLogRetentionError):
                pass
        publisher = threading.Thread(target=publish, name="zeroos-raw-settlement", daemon=True)
        publisher.start()
        publisher.join(max(0, deadline - time.monotonic()))
        return AttemptSettlement(bool(written), capture_complete if written else False)


class RawLogRetention:
    def __init__(
        self,
        runtime: Path,
        *,
        role_limit: int = RAW_LOG_ROLE_LIMIT,
        aggregate_limit: int = RAW_LOG_AGGREGATE_LIMIT,
        max_settled: int = RAW_LOG_MAX_SETTLED,
        prefix_bytes: int = RAW_LOG_PREFIX_BYTES,
        overhead_reserve: int = RAW_LOG_OVERHEAD_RESERVE,
        now_ns=time.time_ns,
        token_factory=lambda: secrets.token_urlsafe(12),
    ):
        self.runtime = Path(runtime)
        self.root = self.runtime / "raw-launch-attempts"
        self.pointer_path = self.root / _POINTER_NAME
        self.role_limit = role_limit
        self.aggregate_limit = aggregate_limit
        self.max_settled = max_settled
        self.prefix_bytes = prefix_bytes
        self.overhead_reserve = overhead_reserve
        self.segment_bytes = (role_limit - prefix_bytes) // 3
        self.active_reservation = 2 * role_limit + overhead_reserve
        self.now_ns = now_ns
        self.token_factory = token_factory
        if (max_settled < 1 or self.active_reservation > aggregate_limit
                or prefix_bytes <= 0 or self.segment_bytes <= 0
                or overhead_reserve < 80 * 1024):
            raise RawLogRetentionError("Raw log retention limits are invalid")

    def _ensure_root(self) -> None:
        ensure_runtime_directory(self.runtime)
        _owned_directory(self.root, create=True, private=True)

    def _inspect_fd(self, fd, name):
        details = _private_directory(os.fstat(fd))
        metadata, md_details = _json_at(fd, _METADATA_NAME)
        _validate_attempt_metadata(metadata, name)
        segmented = metadata["schema"] in (2, 3)
        expected = {"api.log", "ui.log", _METADATA_NAME}
        if segmented:
            expected |= {"api-tail", "ui-tail"}
        if set(os.listdir(fd)) != expected:
            raise RawLogRetentionError("Raw log attempt contents are ambiguous")
        usage = details.st_size + md_details.st_size
        # A snapshot of every entry allows prune to detect identity/size changes.
        snapshot = {_METADATA_NAME: md_details, "": details}
        for role in _ROLES:
            prefix = _private_entry(fd, f"{role}.log", self.prefix_bytes if segmented else self.role_limit)
            snapshot[f"{role}.log"] = prefix
            usage += prefix.st_size
            if not segmented:
                continue
            tailname = f"{role}-tail"
            tail = os.open(tailname, _DIRECTORY_FLAGS, dir_fd=fd)
            try:
                td = _private_directory(os.fstat(tail))
                snapshot[tailname] = td
                usage += td.st_size
                names = sorted(os.listdir(tail))
                if len(names) > 3:
                    raise RawLogRetentionError("Too many raw tail segments")
                total = prefix.st_size
                ranges = []
                for filename in names:
                    if re.fullmatch(r"[0-9]{20}\.raw", filename) is None:
                        raise RawLogRetentionError("Invalid raw segment name")
                    offset = int(filename[:-4])
                    sd = _private_entry(tail, filename, self.segment_bytes)
                    if offset > (1 << 64) - 1 or offset + sd.st_size > (1 << 64):
                        raise RawLogRetentionError("Raw segment offset exceeds its bound")
                    ranges.append((offset, sd.st_size))
                    total += sd.st_size
                    usage += sd.st_size
                    snapshot[f"{tailname}/{filename}"] = sd
                _validate_segmented_ranges(metadata, role, prefix.st_size, ranges,
                                           self.prefix_bytes, self.segment_bytes)
                if total > self.role_limit:
                    raise RawLogRetentionError("Raw role exceeds its bound")
            finally:
                os.close(tail)
        return metadata, usage, snapshot

    def _inspect_attempt(self, directory: Path) -> tuple[_AttemptRecord | None, int]:
        root = os.open(self.root, _DIRECTORY_FLAGS)
        fd = -1
        try:
            _private_directory(os.fstat(root))
            fd = os.open(directory.name, _DIRECTORY_FLAGS, dir_fd=root)
            metadata, usage, _snapshot = self._inspect_fd(fd, directory.name)
            record = None
            if metadata["state"] == "settled":
                record = _AttemptRecord(directory, metadata["createdWallNs"], metadata["outcome"], usage)
            return record, usage
        except OSError as exc:
            raise RawLogRetentionError("Raw attempt inspection failed") from exc
        finally:
            if fd >= 0:
                os.close(fd)
            os.close(root)

    def _scan(self) -> tuple[list[_AttemptRecord], int, bool]:
        self._ensure_root()
        root = os.open(self.root, _DIRECTORY_FLAGS)
        try:
            usage = _private_directory(os.fstat(root)).st_size
            settled, unsettled = [], False
            for name in os.listdir(root):
                if name == _POINTER_NAME:
                    pointer, details = _json_at(root, name)
                    _validate_pointer(pointer)
                    usage += details.st_size
                    continue
                if not name.startswith("attempt-"):
                    raise RawLogRetentionError("Unknown raw log retention entry")
                record, attempt_usage = self._inspect_attempt(self.root / name)
                usage += attempt_usage
                if record is None:
                    unsettled = True
                else:
                    settled.append(record)
            return settled, usage, unsettled
        except OSError as exc:
            raise RawLogRetentionError("Raw scan failed") from exc
        finally:
            os.close(root)

    def current_usage(self) -> int:
        return self._scan()[1]

    def settled_attempts(self):
        return tuple(sorted(self._scan()[0], key=lambda record: record.created_ns))

    def _remove_attempt(self, record: _AttemptRecord) -> None:
        root = os.open(self.root, _DIRECTORY_FLAGS)
        fd = -1
        tails = {}
        try:
            _private_directory(os.fstat(root))
            pointer_identity = None
            try:
                pointer, pd = _json_at(root, _POINTER_NAME)
                _validate_pointer(pointer)
                if pointer["attempt"] == record.directory.name:
                    pointer_identity = _identity(pd)
            except FileNotFoundError:
                pass
            fd = os.open(record.directory.name, _DIRECTORY_FLAGS, dir_fd=root)
            metadata, usage, snapshot = self._inspect_fd(fd, record.directory.name)
            if (metadata["state"] != "settled" or metadata["createdWallNs"] != record.created_ns
                    or metadata["outcome"] != record.outcome or usage != record.usage):
                raise RawLogRetentionError("Raw prune authority changed")
            for role in _ROLES:
                name = f"{role}-tail"
                if name in snapshot:
                    tails[name] = os.open(name, _DIRECTORY_FLAGS, dir_fd=fd)
            # All nested entries are checked before the first deletion.
            for name, old in snapshot.items():
                parent, leaf = (tails[name.split('/')[0]], name.split('/')[1]) if '/' in name else (fd, name)
                current = os.fstat(fd) if not name else os.stat(leaf, dir_fd=parent, follow_symlinks=False)
                if _fingerprint(current) != _fingerprint(old):
                    raise RawLogRetentionError("Raw prune target changed")
            for name in sorted(snapshot):
                if not name or name in tails:
                    continue
                parent, leaf = (tails[name.split('/')[0]], name.split('/')[1]) if '/' in name else (fd, name)
                current = _private_entry(parent, leaf, self.role_limit if name.endswith('.log') else max(self.segment_bytes, _MAX_METADATA_BYTES))
                if _fingerprint(current) != _fingerprint(snapshot[name]):
                    raise RawLogRetentionError("Raw prune file changed")
                os.unlink(leaf, dir_fd=parent)
            for name, tail in tails.items():
                current = _private_directory(os.stat(name, dir_fd=fd, follow_symlinks=False))
                if _identity(current) != _identity(snapshot[name]) or os.listdir(tail):
                    raise RawLogRetentionError("Raw prune directory changed")
                os.rmdir(name, dir_fd=fd)
            current = _private_directory(os.stat(record.directory.name, dir_fd=root, follow_symlinks=False))
            if _identity(current) != _identity(snapshot[""]) or os.listdir(fd):
                raise RawLogRetentionError("Raw prune attempt changed")
            os.rmdir(record.directory.name, dir_fd=root)
            if pointer_identity is not None:
                if _identity(_private_entry(root, _POINTER_NAME, _MAX_METADATA_BYTES)) != pointer_identity:
                    raise RawLogRetentionError("Raw pointer changed")
                os.unlink(_POINTER_NAME, dir_fd=root)
            os.fsync(root)
        except OSError as exc:
            raise RawLogRetentionError("Raw pruning failed") from exc
        finally:
            for tail in tails.values():
                os.close(tail)
            if fd >= 0:
                os.close(fd)
            os.close(root)

    def _reserve(self) -> None:
        # Valid crash-left evidence is already byte-accounted and never prunable.
        # The launcher flock, not historical metadata, excludes a live launcher.
        settled, usage, _unsettled = self._scan()
        successes = sorted((record for record in settled if record.outcome == "success"), key=lambda record: record.created_ns)
        failures = sorted((record for record in settled if record.outcome != "success"), key=lambda record: record.created_ns)
        candidates = successes + failures
        while len(settled) >= self.max_settled or usage + self.active_reservation > self.aggregate_limit:
            if not candidates:
                raise RawLogRetentionError("Raw log capacity unavailable")
            candidate = candidates.pop(0)
            self._remove_attempt(candidate)
            settled = [record for record in settled if record.directory != candidate.directory]
            settled, usage, _unsettled = self._scan()
        if usage + self.active_reservation > self.aggregate_limit:
            raise RawLogRetentionError("Raw log capacity unavailable")

    def begin(self, profile="development") -> RawLogAttempt:
        launch_profile(profile)
        self._reserve()
        root = os.open(self.root, _DIRECTORY_FLAGS)
        fd = -1
        handles, tails = {}, {}
        created = []
        directory = None
        try:
            _private_directory(os.fstat(root))
            created_ns = self.now_ns()
            for _ in range(16):
                token = self.token_factory()
                if not isinstance(token, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,64}", token) is None:
                    raise RawLogRetentionError("Raw log identity is invalid")
                name = f"attempt-{created_ns}-{token}"
                try:
                    os.mkdir(name, 0o700, dir_fd=root)
                    directory = self.root / name
                    break
                except FileExistsError:
                    continue
            if directory is None:
                raise RawLogRetentionError("Raw log identity collision")
            fd = os.open(directory.name, _DIRECTORY_FLAGS, dir_fd=root)
            os.fchmod(fd, 0o700)
            for role in _ROLES:
                filename = f"{role}.log"
                raw = os.open(filename, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
                created.append(filename)
                try:
                    os.fchmod(raw, 0o600)
                    _private_stat(os.fstat(raw), self.prefix_bytes)
                    handles[role] = os.fdopen(raw, "w+b", buffering=0)
                except BaseException:
                    os.close(raw)
                    raise
                tailname = f"{role}-tail"
                os.mkdir(tailname, 0o700, dir_fd=fd)
                created.append(tailname)
                tails[role] = os.open(tailname, _DIRECTORY_FLAGS, dir_fd=fd)
                os.fchmod(tails[role], 0o700)
                _private_directory(os.fstat(tails[role]))
            _private_directory(os.fstat(fd))
            _private_directory(os.fstat(root))
            os.fsync(fd)
            os.fsync(root)
            attempt = RawLogAttempt(self, directory, created_ns, handles, tails, profile)
            attempt.write_active()
            created.append(_METADATA_NAME)
            _atomic_json(self.root, self.pointer_path, _pointer(directory.name, True), self.token_factory())
            return attempt
        except (OSError, RawLogRetentionError) as exc:
            for handle in handles.values():
                handle.close()
            for tail in tails.values():
                os.close(tail)
            # Only pre-spawn entries created by this call; unexpected remnants stay protected.
            if fd >= 0:
                try:
                    if set(os.listdir(fd)) == set(created):
                        for entry in reversed(created):
                            if entry in ("api-tail", "ui-tail"):
                                _private_directory(os.stat(entry, dir_fd=fd, follow_symlinks=False))
                                os.rmdir(entry, dir_fd=fd)
                            else:
                                _private_entry(fd, entry, _MAX_METADATA_BYTES)
                                os.unlink(entry, dir_fd=fd)
                        os.rmdir(directory.name, dir_fd=root)
                except (OSError, RawLogRetentionError):
                    pass
            raise RawLogRetentionError("Raw log destination unavailable before spawn") from exc
        finally:
            if fd >= 0:
                os.close(fd)
            os.close(root)
