"""Read-only projections of existing operational history, never current health."""
from contextlib import contextmanager
from datetime import datetime, timezone
import errno
import json
import math
import os
from pathlib import Path
import pwd
import re
import stat

import environment_contract
from launch_profiles import launch_profile
import native_installation
from raw_log_retention import _validate_attempt_metadata, RawLogRetentionError
from zeroos_doctor import ROOT, CONTRACT

LOG_LIMIT = 1024 * 1024
LINE_LIMIT = 8192
RECENT_EVENTS = 20
RECENT_ATTEMPTS = 8
DIRECTORY_LIMIT = 64
READY_MARKER = 'Supervisor startup completed · zeroOS READY'
OFF_MARKER = 'Supervisor shutdown completed · zeroOS OFF · clean shutdown recorded'
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


class HistoryError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def check(scope, status, code, **details):
    return dict(scope=scope, status=status, code=code, **details)


def iso_time(value, *, canonical=False):
    """Normalize only timestamps, never emit a producer's arbitrary string."""
    if not isinstance(value, str) or not re.fullmatch(
            r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', value):
        raise ValueError('Timestamp unavailable')
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    result = parsed.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    if canonical and result != value:
        raise ValueError('Timestamp is not canonical')
    return result


def owned(item, directory, uid):
    wanted = stat.S_ISDIR if directory else stat.S_ISREG
    if not wanted(item.st_mode) or item.st_uid != uid or (not directory and item.st_nlink != 1):
        raise HistoryError('HISTORY_PATH_UNSAFE')


@contextmanager
def directory(root, parts, uid):
    """Walk descriptor-relative directories without following any substituted links."""
    handle = os.dup(root)
    try:
        for part in parts:
            next_handle = os.open(part, DIRECTORY_FLAGS, dir_fd=handle)
            os.close(handle)
            handle = next_handle
            owned(os.fstat(handle), True, uid)
        yield handle
    finally:
        os.close(handle)


@contextmanager
def home_directory(home, uid):
    home = Path(home)
    if not home.is_absolute() or '..' in home.parts:
        raise HistoryError('HISTORY_PATH_UNSAFE')
    handle = os.open('/', DIRECTORY_FLAGS)
    try:
        for part in home.parts[1:]:
            next_handle = os.open(part, DIRECTORY_FLAGS, dir_fd=handle)
            os.close(handle)
            handle = next_handle
        owned(os.fstat(handle), True, uid)
        yield handle
    finally:
        os.close(handle)


def read_file(root, parts, uid, limit, *, tail=False):
    with directory(root, parts[:-1], uid) as parent:
        handle = os.open(parts[-1], FILE_FLAGS, dir_fd=parent)
        try:
            before = os.fstat(handle)
            owned(before, False, uid)
            if not tail and before.st_size > limit:
                raise HistoryError('HISTORY_FILE_OVERSIZED')
            start = max(0, before.st_size - limit) if tail else 0
            offset = max(0, start - 1)
            os.lseek(handle, offset, os.SEEK_SET)
            remaining = before.st_size - offset
            chunks = []
            while remaining:
                data = os.read(handle, min(65536, remaining))
                if not data:
                    break
                chunks.append(data)
                remaining -= len(data)
            data = b''.join(chunks)
            after = os.fstat(handle)
            current = os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)
            owned(current, False, uid)
            changed = any(getattr(before, k) != getattr(item, k) for item in (after, current)
                          for k in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns')) or remaining != 0
            details = dict(bytesRead=len(data), coverage='bounded-tail' if start else 'complete-file',
                           partialTail=False, changedDuringRead=changed)
            if start:
                # Read one preceding byte: retain a complete first line only at a newline boundary.
                data = data[1:] if data[:1] == b'\n' else data.partition(b'\n')[2]
            return data, details
        finally:
            os.close(handle)


def warning(details, invalid=0):
    if details['coverage'] == 'bounded-tail':
        return 'HISTORY_TRUNCATED_VIEW'
    if details.get('lineLimitReached'):
        return 'HISTORY_LINE_LIMIT'
    if details['partialTail']:
        return 'HISTORY_PARTIAL_TAIL'
    if details['changedDuringRead']:
        return 'HISTORY_CHANGED_DURING_READ'
    if invalid:
        return 'HISTORY_ROWS_UNCLASSIFIED'
    return None


def log_lines(data, details):
    if data and not data.endswith(b'\n'):
        details['partialTail'] = True
        data = data[:data.rfind(b'\n') + 1]
    lines = data.split(b'\n')[:-1] if data else []
    details['lineLimitReached'] = len(lines) > LINE_LIMIT
    return lines[-LINE_LIMIT:]


def audit_event(value):
    """Mirror source-owned closed event checks; project only explicitly safe fields."""
    if not isinstance(value, dict):
        raise ValueError('Event unavailable')
    kind = value.get('kind', 'model_control')
    duration = value.get('durationMs')
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration < 0:
        raise ValueError('Duration unavailable')
    at = iso_time(value.get('at'), canonical=kind != 'model_control')
    safe = dict(kind=kind, at=at, durationMs=duration)
    if kind == 'model_control':
        if (value.get('capability') not in ('reasoning', 'coding', 'vision', 'image')
                or value.get('action') not in ('load', 'unload') or value.get('outcome') not in ('completed', 'failed')
                or (value.get('resident') is not None and type(value.get('resident')) is not bool)
                or 'resident' not in value or not isinstance(value.get('message'), str) or len(value['message']) > 1000):
            raise ValueError('Model event unavailable')
        return dict(safe, capability=value['capability'], action=value['action'], outcome=value['outcome'], resident=value['resident'])
    common = {'kind', 'schemaVersion', 'eventId', 'correlationId', 'at', 'source', 'outcome', 'durationMs'}
    if (type(value.get('schemaVersion')) is not int or value['schemaVersion'] != 1 or duration > 86400000
            or any(not isinstance(value.get(k), str) or not re.fullmatch('[a-f0-9]{64}', value[k])
                   for k in ('eventId', 'correlationId'))):
        raise ValueError('Typed event unavailable')
    if kind == 'image_inference_failure':
        fields = {'capability', 'failureKind', 'termination'}
        failure, termination = value.get('failureKind'), value.get('termination')
        valid = (value.get('source') == 'LOCAL_IMAGE_RUNTIME' and value.get('capability') == 'image'
                 and value.get('outcome') == 'failed' and failure in ('runtime_error', 'timeout', 'worker_channel', 'worker_exit')
                 and termination in ('not_applicable', 'unconfirmed', 'confirmed')
                 and (failure == 'runtime_error') == (termination == 'not_applicable')
                 and (failure != 'worker_exit' or termination == 'confirmed'))
    elif kind == 'backup_operation':
        fields = {'operation', 'artifact', 'verification'}
        artifact, verification, outcome = value.get('artifact'), value.get('verification'), value.get('outcome')
        valid = (value.get('source') == 'LOCAL_BACKUP_SERVICE' and value.get('operation') == 'backup'
                 and outcome in ('succeeded', 'failed') and artifact in ('confirmed', 'unconfirmed')
                 and verification in ('passed', 'failed', 'stale', 'not_run')
                 and (artifact != 'unconfirmed' or verification == 'not_run')
                 and (outcome != 'succeeded' or (artifact == 'confirmed' and verification == 'passed')))
    elif kind == 'temporary_restore_operation':
        fields = {'operation', 'verification', 'restoreInvocation', 'qualification'}
        combination = tuple(value.get(k) for k in ('outcome', 'verification', 'restoreInvocation', 'qualification'))
        valid = (value.get('source') == 'LOCAL_BACKUP_SERVICE' and value.get('operation') == 'temporary_restore'
                 and combination in (('succeeded', 'passed', 'invoked', 'passed'),
                                     ('succeeded', 'passed', 'invoked', 'degraded'),
                                     ('failed', 'passed', 'invoked', 'unconfirmed'),
                                     ('failed', 'failed', 'not_invoked', 'unconfirmed'),
                                     ('failed', 'not_run', 'not_invoked', 'unconfirmed')))
    else:
        raise ValueError('Event kind unavailable')
    if not valid or set(value) != common | fields:
        raise ValueError('Event unavailable')
    return dict(safe, outcome=value['outcome'], **{k: value[k] for k in fields})


CANONICAL_CONFIGURATION = ('.zeroos',)


def configuration_parts(home, release):
    """RB3 phone Q6: the home-relative configuration directory whose history is projected.

    An ordinary install (no pinned Identity policy in its runtime) keeps the existing ~/.zeroos history. A schema-3 production
    install reads only its bound <home>/<identity.workspace>/.zeroos (PROFILE-SCHEMA3-FROZEN v2) through identity_selection on
    the installed runtime and the actual account; it never reads ~/.zeroos. Any selection failure is IDENTITY_BINDING_UNAVAILABLE.
    """
    import identity_selection
    runtime = Path(home) / native_installation.SUPPORT / 'releases' / release
    previous = identity_selection._selected
    identity_selection._selected = None
    try:
        try:
            policy = identity_selection.policy(runtime)
            if policy is None:
                return CANONICAL_CONFIGURATION
            selected = identity_selection.select(runtime)
            if (selected.get('mode') != 'production-required' or selected.get('scope') != 'production'
                    or selected.get('home') != str(home) or identity_selection.policy(runtime) != policy):
                raise ValueError('Identity binding unavailable')
            parts = Path(selected['configurationDirectory']).relative_to(Path(home)).parts
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise HistoryError('IDENTITY_BINDING_UNAVAILABLE') from error
        if not parts or parts == CANONICAL_CONFIGURATION or '..' in parts:
            raise HistoryError('IDENTITY_BINDING_UNAVAILABLE')
        return parts
    finally:
        identity_selection._selected = previous


def session(root, uid, configuration=CANONICAL_CONFIGURATION):
    data, details = read_file(root, (*configuration, 'last-session.json'), uid, 4096)
    value = json.loads(data)
    if (not isinstance(value, dict) or type(value.get('schemaVersion')) is not int or value['schemaVersion'] != 1
            or value.get('state') not in ('running', 'clean')):
        raise HistoryError('HISTORY_METADATA_INVALID')
    code = warning(details)
    return check('last-session-history', 'WARN' if code else 'PASS', code or 'HISTORY_OBSERVED',
                 marker={k: value[k] for k in ('schemaVersion', 'state')}, **details)


def logs(root, uid, kind, configuration=CANONICAL_CONFIGURATION):
    name = 'lifecycle-audit.log' if kind == 'audit' else 'recovery.log'
    data, details = read_file(root, (*configuration, name), uid, LOG_LIMIT, tail=True)
    events, invalid = [], 0
    counts = dict(readyCount=0, cleanOffCount=0, latestReadyAt=None, latestCleanOffAt=None)
    for line in log_lines(data, details):
        if not line:
            continue
        try:
            if len(line) > 8192:
                raise ValueError('Line exceeds bound')
            if kind == 'audit':
                events.append(audit_event(json.loads(line)))
                events = events[-RECENT_EVENTS:]
            else:
                at, _, message = line.decode('utf-8').partition(' ')
                at = iso_time(at, canonical=True)
                if message == READY_MARKER:
                    counts['readyCount'] += 1
                    counts['latestReadyAt'] = at
                elif message == OFF_MARKER:
                    counts['cleanOffCount'] += 1
                    counts['latestCleanOffAt'] = at
                else:
                    raise ValueError('Unclassified line')
        except (ValueError, TypeError, KeyError, UnicodeError, OverflowError, RecursionError):
            invalid += 1
    # Unrecognized recovery lines are normal opaque history, never printed or interpreted.
    code = warning(details, invalid if kind == 'audit' else 0)
    payload = dict(events=list(reversed(events))) if kind == 'audit' else counts
    return check('lifecycle-audit-history' if kind == 'audit' else 'recovery-marker-history',
                 'WARN' if code else 'PASS', code or 'HISTORY_OBSERVED',
                 unclassifiedLines=invalid, **payload, **details)


def attempts(root, uid, release):
    parts = (*Path(native_installation.SUPPORT).parts, 'releases', release, '.zeroos-runtime', 'raw-launch-attempts')
    with directory(root, parts, uid) as parent:
        names, unknown, total = [], 0, 0
        with os.scandir(parent) as entries:
            for entry in entries:
                total += 1
                if total > DIRECTORY_LIMIT:
                    return check('release-launch-history', 'WARN', 'HISTORY_DIRECTORY_LIMIT', attempts=[], scanComplete=False)
                match = re.fullmatch(r'attempt-(-?(?:0|[1-9][0-9]*))-([A-Za-z0-9_-]{1,64})', entry.name)
                if match:
                    names.append((int(match[1]), entry.name))
                elif entry.name != 'latest.json':
                    unknown += 1
        projected, incomplete, changed = [], 0, False
        for _, name in sorted(names, reverse=True)[:RECENT_ATTEMPTS]:
            try:
                data, details = read_file(parent, (name, 'attempt.json'), uid, 4096)
                value = json.loads(data)
                _validate_attempt_metadata(value, name)
                seconds, nanos = divmod(value['createdWallNs'], 1000000000)
                timestamp = datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%S') + '.%09dZ' % nanos
                profile = value.get('profile')
                projected.append(dict(schema=value['schema'], createdAt=timestamp, state=value['state'],
                    outcome=value['outcome'], profile=profile, rolesStartedCount=len(value['rolesStarted']),
                    expectedRolesCount=len(launch_profile(profile).roles) if profile is not None else None,
                    captureComplete=value['captureComplete'], collectorFinalized=value['collectorFinalized']))
                changed |= details['changedDuringRead']
            except FileNotFoundError:
                incomplete += 1
        code = ('ATTEMPT_METADATA_INCOMPLETE' if incomplete else 'HISTORY_CHANGED_DURING_READ' if changed
                else 'HISTORY_ROWS_UNCLASSIFIED' if unknown else None)
        return check('release-launch-history', 'WARN' if code else 'PASS', code or 'HISTORY_OBSERVED',
                     attempts=projected, availableAttempts=len(names), incompleteAttempts=incomplete,
                     unclassifiedEntries=unknown, scanComplete=True, recentLimit=RECENT_ATTEMPTS)


def observe(scope, reader):
    try:
        return reader()
    except FileNotFoundError:
        return check(scope, 'WARN', 'HISTORY_MISSING')
    except HistoryError as error:
        return check(scope, 'UNKNOWN', error.code)
    except OSError as error:
        code = 'HISTORY_PATH_UNSAFE' if error.errno in (errno.ELOOP, errno.ENOTDIR) else 'HISTORY_UNREADABLE'
        return check(scope, 'UNKNOWN', code)
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError, RawLogRetentionError):
        return check(scope, 'UNKNOWN', 'HISTORY_METADATA_INVALID')


def inspect_history(profile, *, home=None, uid=None, contract=None):
    """CLI reads the passwd HOME and exact contract release; overrides are synthetic-only."""
    result = dict(schema=1, mode='history-observation', scope='existing-operational-history-only',
                  assurance='HISTORICAL_METADATA_NOT_CURRENT_HEALTH')
    try:
        value = environment_contract.read_json(CONTRACT) if contract is None else contract
        expected = environment_contract.validate_contract(value, profile, ROOT)
        if profile != 'installed':
            raise ValueError('Installed profile required')
    except (OSError, ValueError, TypeError, RecursionError):
        return dict(result, status='UNKNOWN', code='CONTRACT_INVALID')
    result['releaseID'] = expected['releaseID']
    try:
        uid = os.getuid() if uid is None else uid
        if type(uid) is not int or uid <= 0:
            raise HistoryError('HOME_UNAVAILABLE')
        if home is None:
            home = pwd.getpwuid(uid).pw_dir
            if os.environ.get('HOME') != home:
                raise HistoryError('HOME_MISMATCH')
        configuration = configuration_parts(home, expected['releaseID'])
        with home_directory(home, uid) as root:
            result['checks'] = {
                'session': observe('last-session-history', lambda: session(root, uid, configuration)),
                'attempts': observe('release-launch-history', lambda: attempts(root, uid, expected['releaseID'])),
                'audit': observe('lifecycle-audit-history', lambda: logs(root, uid, 'audit', configuration)),
                'recovery': observe('recovery-marker-history', lambda: logs(root, uid, 'recovery', configuration)),
            }
    except (HistoryError, OSError, KeyError, TypeError, ValueError) as error:
        code = error.code if isinstance(error, HistoryError) else 'HISTORY_PATH_UNSAFE' if isinstance(error, OSError) and error.errno in (errno.ELOOP, errno.ENOTDIR) else 'HOME_UNAVAILABLE'
        return dict(result, status='UNKNOWN', code=code)
    statuses = {item['status'] for item in result['checks'].values()}
    status = 'UNKNOWN' if 'UNKNOWN' in statuses else 'WARN' if 'WARN' in statuses else 'PASS'
    return dict(result, status=status, code={'PASS': 'HISTORY_OBSERVED', 'WARN': 'HISTORY_WARNING', 'UNKNOWN': 'HISTORY_UNAVAILABLE'}[status])
