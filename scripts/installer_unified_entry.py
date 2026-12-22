"""Public actions served only by the embedded issuer in its verified official carrier."""
import json
import re
import sys

import installer_public_chooser as chooser
from installer_public_chooser import CheckResult


def _install_cancel_channel(source):
    """F6 (gate 2026-12-07-205-install-cancel §4.4): the Install request pipe moves to a non-inheritable duplicate
    >= 3 for the one Cancel byte; ``source`` (fd 0) becomes /dev/null, so no child of the issuer can read it. The
    coordinator's InstallCancellation (installer_update_progress.cancel_pipe) still refuses anything but that pipe."""
    import fcntl
    import os
    channel = fcntl.fcntl(source, fcntl.F_DUPFD_CLOEXEC, 3)
    null = os.open(os.devnull, os.O_RDONLY)
    try:
        os.dup2(null, source)
    finally:
        os.close(null)
    return channel


def main(argv, *, release_members=None, official_signing=None):
    if len(argv) != 1:
        return 2
    action = argv[0]
    if action == '--finder-update' and not chooser.APPS_UPDATE_ENABLED:
        return 76  # The 205 switch: refused before any read, check, quit request or recovery. Nothing changed.
    if action == '--verify-provisioning-profile':
        from installer_owner_profile_cms import serve_profile
        return serve_profile()
    if action in ('--finder-install', '--finder-finish', '--finder-update', '--finder-remove') and not release_members:
        if official_signing is not None:
            from installer_public_signing import require_running_issuer
            try:
                require_running_issuer(official_signing)
            except (ValueError, KeyError, TypeError, AttributeError, OSError):
                pass
        return 76
    if action == '--finder-check':
        frame = b'zeroos-finder/1\n'
    elif action in ('--finder-install', '--finder-finish', '--finder-update'):
        if not release_members or official_signing is None:
            return 76
        frame = {'--finder-install': b'zeroos-finder-install/1\n', '--finder-finish': b'zeroos-finder-finish/1\n',
                 '--finder-update': b'zeroos-finder-update/1\n'}[action]
    elif action == '--finder-remove':
        if not release_members or official_signing is None:
            return 76
        # Gate 2026-12-07-205-installer-remove §4.5: the exact line of Check's scope D, lowercase hex.
        frame = None
    else:
        return 2
    scope = None
    cancel_fd = None
    fresh_only = False
    if frame is None:
        prefix = b'zeroos-finder-remove/1\n'
        request = sys.stdin.buffer.read(len(b'progress\n') + len(prefix) + 65 + 1)
        progress_frame = request if request.startswith(b'progress\n') else None
        body = request[len(b'progress\n'):] if progress_frame else request
        if not body.startswith(prefix) or re.fullmatch(b'[0-9a-f]{64}\n', body[len(prefix):]) is None:
            return 2
        scope = body[len(prefix):len(prefix)+64].decode('ascii')
    else:
        progress_prefix = b'progress\n'
        progress_frame = progress_prefix + frame
        if action in ('--finder-update', '--finder-install'):
            # 205 S3 B4a: stdin stays open after the frame for the single Cancel byte. Read only through
            # each newline (FileIO.readline), so a queued Cancel byte stays in the pipe. F6 (gate
            # 2026-12-07-205-install-cancel §4.4): Install reads its frame the same way.
            raw = sys.stdin.buffer.raw
            fresh_frame = b'zeroos-finder-install-fresh/1\n'
            limit = max(len(frame), len(fresh_frame)) if action == '--finder-install' else len(frame)
            request = raw.readline(limit)
            if request == progress_prefix:
                request += raw.readline(limit)
            if action == '--finder-install' and request in (fresh_frame, progress_prefix + fresh_frame):
                frame = fresh_frame
                progress_frame = progress_prefix + frame
                fresh_only = True
            if action == '--finder-update':
                cancel_fd = sys.stdin.fileno()
        else:
            request = sys.stdin.buffer.read(len(progress_frame)+1)
        if request not in (frame, progress_frame):
            return 2
        if action == '--finder-install':
            cancel_fd = _install_cancel_channel(sys.stdin.fileno())
    result = CheckResult.DELIVERY_UNVERIFIED if action == '--finder-check' else (10 if fresh_only else 76)
    if release_members and official_signing is not None:
        from installer_public_signing import require_running_issuer
        try:
            require_running_issuer(official_signing)
        except (ValueError, KeyError, TypeError, AttributeError, OSError):
            pass
        else:
            from installer_official_actions import _official_action
            options = {} if cancel_fd is None else {'cancel_fd': cancel_fd}
            if scope is not None:
                options['scope'] = scope
            if fresh_only:
                options['fresh_only'] = True
            result = _official_action(action, release_members, official_signing,
                                      progress_enabled=request == progress_frame, **options)
    if action == '--finder-check':
        scope = None
        if type(result) is tuple:
            result, scope = result
        state = chooser.check_without_update(result).value
        reply = {'protocol':1, 'state':state}
        if (state in ('leftover-runtime', 'setup-interrupted') and type(scope) is str
                and re.fullmatch('[0-9a-f]{64}', scope)):
            reply['scope'] = scope  # Gate 2026-12-07-205-installer-remove §4.5: only the two Remove states.
        elif state == 'partial-install' and scope in ('zeroOS', 'ZER0'):
            reply['app'] = scope  # S5-B F3: the one missing app; the native row names it.
        elif state == 'installation-changed' and scope in ('zeroOS', 'ZER0', 'both'):
            reply['app'] = scope  # S5-C F2: the changed app (both: zeroOS and ZER0).
        print(json.dumps(reply, separators=(',', ':'), sort_keys=True))
        return 0
    return result
