"""Fixed controller-owned offline operation. No HTTP, credential issuer or shell bridge.

Custody is the existing native private-pipe boundary. This is not independent
executable authentication and does not defend against malicious same-user code.
Only main() chooses production home/reader/ports; synthetic tests call run() with
explicit disposable fixtures. No environment-controlled production bypass.
"""
import hashlib
import json
import os
from pathlib import Path
import secrets
import select
import stat
import sys
import time
import restore_promotion as rp

PORTS = (8080, 8787, 8090)
LIMIT = 65536


def encoded(row):
    return json.dumps(row, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate frame field')
        result[key] = value
    return result


class Channel:
    def __init__(self, incoming, outgoing):
        self.incoming, self.outgoing = incoming, outgoing
        if os.getuid() != os.geteuid() or os.getuid() == 0:
            rp.refuse('Owner account required')
        for fd in [incoming, outgoing]:
            info = os.fstat(fd)
            if not stat.S_ISFIFO(info.st_mode) or info.st_uid != os.getuid():
                rp.refuse('Owned private pipes required')

    def send(self, row):
        data = encoded(row) + b'\n'
        if len(data) > LIMIT:
            rp.refuse('Recovery disclosure exceeds bounded native frame')
        while data:
            count = os.write(self.outgoing, data)
            if count <= 0:
                rp.refuse('Controller reply pipe ended')
            data = data[count:]

    def receive(self, deadline):
        data = bytearray()
        while len(data) < LIMIT:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([self.incoming], [], [], remaining)[0]:
                rp.refuse('Native request expired')
            byte = os.read(self.incoming, 1)
            if not byte:
                rp.refuse('Controller pipe ended; no pending approval')
            data.extend(byte)
            if byte == b'\n':
                row = json.loads(data, object_pairs_hook=unique)
                if not isinstance(row, dict):
                    rp.refuse('Object frame required')
                return row
        rp.refuse('Native request too large')

    def live(self, deadline=None):
        # Any pending byte is cancellation/re-entry, never a second approval.
        if (deadline is not None and time.monotonic() >= deadline) or select.select([self.incoming], [], [], 0)[0]:
            rp.refuse('Approval expired, cancelled, replayed or controller lost')


def owned_root(home, record=None):
    config = rp.read_config(home)
    live = Path(config['path'])
    parent = rp.real_directory(live.parent, 'Configured parent')
    if parent != live.parent or os.lstat(parent).st_uid != os.getuid():
        rp.refuse('Configured parent ownership differs')
    if rp.exists(live) and os.lstat(rp.real_directory(live, 'Configured root')).st_uid != os.getuid():
        rp.refuse('Configured root ownership differs')
    if record:rp.assert_layout_config(home,record)
    return live


def require_preview_paths(namespace, paths, expected_identity=None):
    """Confine preview effects; never choose a namespace from request/environment."""
    namespace = rp.real_directory(namespace, 'Preview namespace')
    if os.lstat(namespace).st_uid != os.getuid() or os.lstat(namespace).st_mode & 0o022 or (expected_identity is not None and rp.identity(namespace) != expected_identity):
        rp.refuse('Preview namespace ownership, permissions or identity changed')
    for value in paths:
        path = Path(value)
        if not path.is_absolute() or namespace not in path.parents or os.path.realpath(path) != str(path):
            rp.refuse('Preview recovery target escapes its namespace or is non-canonical')
        # Missing retained/staging leaves are allowed, but every existing ancestor
        # remains a real owned directory. No symlink-following or implicit mkdir.
        current = path
        while current != namespace:
            if rp.exists(current):
                item = os.lstat(current)
                if not stat.S_ISDIR(item.st_mode) or stat.S_ISLNK(item.st_mode) or item.st_uid != os.getuid() or item.st_mode & 0o022:
                    rp.refuse('Preview recovery target is not an owned directory')
            current = current.parent


def read_preview_journal(namespace, path, expected_identity=None):
    """Preview-only journal custody (PR-F1) before any byte is read.

    The operation directory is held by an O_NOFOLLOW descriptor and confirmed to be
    the canonical owned directory inside the namespace; the journal itself must be a
    non-link, single-link, owned, not group/world-writable regular file, opened
    O_NOFOLLOW|O_NONBLOCK relative to that descriptor and re-checked by fstat."""
    path = Path(path)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0))
    try:
        require_preview_paths(namespace, [path.parent], expected_identity=expected_identity)
        held = os.fstat(directory)
        if [held.st_dev, held.st_ino] != rp.identity(path.parent):
            rp.refuse('Preview promotion journal custody: operation directory changed')

        def single(item):
            return stat.S_ISREG(item.st_mode) and item.st_nlink == 1 and item.st_uid == os.getuid() and not item.st_mode & 0o022

        item = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
        if not single(item):
            rp.refuse('Preview promotion journal custody: not a single-link owned regular file')
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_CLOEXEC', 0), dir_fd=directory)
        try:
            opened = os.fstat(fd)
            if not single(opened) or (opened.st_dev, opened.st_ino) != (item.st_dev, item.st_ino):
                rp.refuse('Preview promotion journal custody: journal changed while opening')
            data = bytearray()
            while True:
                chunk = os.read(fd, 1024 * 1024)
                if not chunk:
                    return bytes(data)
                data.extend(chunk)
        finally:
            os.close(fd)
    finally:
        os.close(directory)


def run(channel, *, home, reader, ports=PORTS, verify_reader=None, preview_namespace=None):
    request = channel.receive(time.monotonic() + 10)
    action = request.get('action')
    fields = {'version', 'action', 'readerInventorySha256', 'backup' if action == 'promote' else 'operationId'}
    if set(request) != fields or type(request.get('version')) is not int or request['version'] != 1 or action not in ('promote', 'recover'):
        rp.refuse('Only fixed promote/recover requests are supported')
    digest = request['readerInventorySha256']
    if not isinstance(digest, str) or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
        rp.refuse('Exact reader inventory digest required')
    verify = verify_reader or rp.verify_reader_release
    reader_info = verify(reader, digest)
    live = owned_root(home)
    namespace_identity = None
    if preview_namespace is not None:
        require_preview_paths(preview_namespace, [live])
        namespace_identity = rp.identity(preview_namespace)
    rp.environment_guard(home, ports)
    custody = {} if preview_namespace is None else {
        'read_journal': lambda path: read_preview_journal(preview_namespace, path, namespace_identity)}

    def confined(record=None):
        if preview_namespace is None:
            return
        paths = [live]
        if record:
            paths.extend(row['path'] for row in [record.get('retained'), record.get('staging'), record.get('backup')] if row)
        require_preview_paths(preview_namespace, paths, expected_identity=namespace_identity)

    def authorize(record):
        owned_root(home, record)
        confined(record)
        # A terminal old journal never grants a reusable recovery approval.
        if record['state'] in rp.TERMINAL:
            rp.refuse('Operation already terminal; inspect its existing receipt')
        for row in [record['live'], record.get('retained'), record.get('staging')]:
            if row and rp.exists(row['path']) and os.lstat(rp.real_directory(row['path'], 'Journal root')).st_uid != os.getuid():
                rp.refuse('Journal root ownership differs')
        bound_config = rp.read_config(home)
        parent_identity = rp.identity(live.parent)
        roots = {row['path']: rp.identity(row['path']) if rp.exists(row['path']) else None
                 for row in [record['live'], record['retained'], record.get('staging')] if row}
        plan = rp.recovery_plan(record) if action == 'recover' else None
        consequences = {
            'abandon': 'Abandon the operation: verified roots show no live-root effect; leave the current root intact.',
            'rollback': 'Roll back the interrupted prior-root rename: return the retained previous root to the configured live path.',
            'complete': 'Complete the already-published checkpoint only after full byte and compatibility verification; keep the previous root retained.',
        }
        consequence = consequences.get(plan, 'Promote the whole checkpoint; retain the previous root.')
        consequence += ' No merge or deletion; forget all remembered Admin/content keys; preserve permissions and account restrictions in the resulting root; restart remains held or refused.'
        deadline = time.monotonic() + 120
        binding = {'version': 1, 'action': action, 'operation': record,
                   'request': request, 'reader': reader_info, 'ownerUID': os.getuid(), 'parentIdentity': parent_identity,
                   'nonce': secrets.token_urlsafe(32), 'expiresAt': int(time.time() * 1000) + 120000,
                   'recoveryPlan': plan, 'consequence': consequence}
        bound = hashlib.sha256(encoded(binding)).hexdigest()
        channel.send({'kind': 'approval', 'digest': bound, 'binding': binding})
        reply = channel.receive(deadline)
        if reply.get('trustCleared') is not True or reply != {'action': 'apply', 'digest': bound, 'nonce': binding['nonce'], 'trustCleared': True}:
            rp.refuse('Native approval cancelled, unbound or trust cleanup unconfirmed')
        # Consume this exact Apply before the monotonic decision deadline. All
        # subsequent checks are execution, not an extension of Owner choice.
        if time.monotonic() >= deadline:
            rp.refuse('Native approval expired before consumption')
        # Only private native custody makes this frame authoritative. No browser
        # origin, arbitrary PID/name or self-declared HTTP flag is accepted.
        def final_check():
            owned_root(home, record)
            confined(record)
            if rp.read_config(home)!=bound_config:rp.refuse('Configuration changed after exact approval')
            if rp.identity(live.parent) != parent_identity:
                rp.refuse('Bound parent identity changed')
            for path, original in roots.items():
                if (rp.identity(path) if rp.exists(path) else None) != original:
                    rp.refuse('Bound root identity changed')
            if verify(reader, digest) != reader_info:
                rp.refuse('Bound reader changed')
            if action == 'promote' and rp.sha(Path(record['backup']['path']) / 'MANIFEST.sha256') != record['backup']['manifestSha256']:
                rp.refuse('Bound backup manifest changed')
            rp.environment_guard(home, ports)
            channel.live()  # Execution retains channel custody, never the decision timer.
        final_check()
        return final_check

    if action == 'promote':
        backup = rp.real_directory(request['backup'], 'Selected checkpoint')
        if preview_namespace is not None:
            require_preview_paths(preview_namespace, [backup], expected_identity=namespace_identity)
        result = rp.promote(backup=backup, manifest_sha=rp.sha(backup / 'MANIFEST.sha256'),
                            live=live, reader=reader, reader_inventory_sha=digest, home=home,
                            ports=ports, verify_reader=verify, authorize=authorize, **custody)
    else:
        result = rp.recover(live=live, operation_id=request['operationId'], home=home,
                            ports=ports, authorize=authorize,
                            **({'validate_record': confined, **custody} if preview_namespace is not None else {}))
    channel.send({'kind': 'result', 'operationId': result['operationId'], 'state': result['state'],
                  'live': result['live'], 'retained': result['retained']})
    return result


def refusal(error):
    row = {'kind': 'refused', 'message': str(error)}
    operation_id = getattr(error, 'recovery_operation_id', None)
    if operation_id:
        row.update(operationId=operation_id, journalState=getattr(error, 'recovery_journal_state', None),
                   journalObservation='Last readable journal under locks; durability and final outcome unconfirmed. Inspect before retrying; explicit Recover is for non-terminal journals. No automatic rollback is claimed.')
    return row


def main():
    channel = None
    try:
        if len(sys.argv) != 1:
            rp.refuse('No command-line operation or environment override supported')
        # Validate custody before reporting a qualification refusal. No request or
        # recovery owner is accessed until account/root selection succeeds.
        channel = Channel(sys.stdin.fileno(), sys.stdout.fileno())
        from identity_selection import select_stopped_recovery
        selected = select_stopped_recovery(Path(__file__).resolve().parents[1])
        preview_namespace = None
        if selected.get('scope') == 'preview':
            from preview_identity import NAMESPACE
            if selected['namespace'] != NAMESPACE:
                rp.refuse('Offline recovery requires the fixed preview namespace')
            preview_namespace = Path(selected['workspaceParent'])
        run(channel, home=rp.owner_home(), reader=Path(__file__).resolve().parents[1], preview_namespace=preview_namespace)
        return 0
    except (rp.PromotionError, ValueError, OSError, KeyError, TypeError) as error:
        print('Recovery refused: '+str(error),file=sys.stderr)
        if channel:
            try:
                channel.send(refusal(error))
            except (rp.PromotionError, ValueError, OSError):
                pass
        return 1


if __name__ == '__main__':
    sys.exit(main())
