"""Shared installed app journal and signed cutover dispatch."""
from dataclasses import dataclass
from enum import Enum
import io
import json
import os
from pathlib import Path
import re
import subprocess
from typing import Optional

import installer_transaction as transaction
from installer_update_progress import CANCEL_FD_ENV, cancel_pipe


@dataclass(frozen=True)
class InstalledPublication:
    """Coordinate verified application renames independently of service ownership."""
    receipt: Path
    moves: tuple
    anchors: list
    verify_candidate: object
    verify_previous: object

    records: object = transaction.LEGACY_PUBLICATION

    def begin(self):
        transaction.begin(self.receipt, self.moves, anchors=self.anchors, records=self.records)

    def report(self):
        return transaction.report(self.receipt, records=self.records)

    def verified_record(self):
        return transaction._verify_binding(self.receipt, self.moves, self.anchors, records=self.records)

    def owned_originals(self):
        return transaction.owned_originals(self.receipt, self.moves, anchors=self.anchors, records=self.records)

    def publish_closed(self):
        transaction.publish_closed(self.receipt, self.moves, anchors=self.anchors, records=self.records)
        self.verify_placement()

    def verify_placement(self):
        self.verify_candidate()
        self.verify_previous()

    def commit_checked(self):
        self.verify_placement()
        transaction.commit_checked(self.receipt, self.moves, anchors=self.anchors, records=self.records)

    def reverse(self):
        transaction.recover(self.receipt, self.moves, anchors=self.anchors,
                            verify_originals=self.verify_previous, records=self.records)


class MissingAppsPublication(InstalledPublication):
    def verify_placement(self):
        self.verify_candidate()
        transaction.verify_published_slots(self.receipt, self.moves, anchors=self.anchors, records=self.records)

    def reverse(self):
        raise ValueError('This placement has no previous app pair to restore.')


class CutoverRefusal(ValueError):
    pass


class DispatchStatus(Enum):
    ACKNOWLEDGED = 'acknowledged'
    EXITED = 'exited'
    UNKNOWN = 'unknown'


@dataclass(frozen=True)
class SignedUpdateRequest:
    action: str
    receipt: str
    incoming: tuple[Path, str, str]
    previous: tuple[Optional[Path], str, str]
    schema: int = 2


def _unique_object(pairs):
    value = dict(pairs)
    if len(value)!=len(pairs):
        raise ValueError('A signed installer frame has duplicate fields.')
    return value


def signed_update_request_bytes(request):
    """Encode a signed-entry request; enrolled updates identify the start by pins only."""
    previous_path = request.previous[0]
    if (type(request.schema) is not int or request.schema not in (2, 3)
            or (request.schema == 3) != (previous_path is None)
            or request.action == 'update' and request.incoming[1] == request.previous[1]):
        raise CutoverRefusal('The signed installer request is invalid.')
    return _request_bytes(request)


def missing_apps_request_bytes(request):
    """Encode only the separately versioned enrolled Install-over-missing-apps frame."""
    raw = _request_bytes(request)
    read_missing_apps_entry_request(io.BytesIO(raw))
    return raw


def _request_bytes(request):
    previous_path = request.previous[0]
    return json.dumps({
        'schema': request.schema,
        'action': request.action,
        'receipt': request.receipt,
        'incoming': [str(request.incoming[0]), *request.incoming[1:]],
        'previous': [None if previous_path is None else str(previous_path), *request.previous[1:]],
    }, separators=(',', ':')).encode()+b'\n'


def dispatch_signed_update(package, manifest, previous, *, action, receipt, finder_guard=None,
                           cancel_fd=None, progress_frame=None):
    """Invoke only the exact separately signed issuer bound by both package pins.

    The issuer owns selection, checkpoint, custody and journal execution. No caller
    process claims the install lock or sends earlier descriptors to this entry. An
    acknowledgement only ends the dispatcher wait. The disk journal owns success.
    """
    from installed_controller_handoff import verified_issuer
    from installer_issuer_runtime import issuer_entry

    cutover = manifest.get('cutover')
    if not isinstance(cutover, dict) or set(cutover) != {'issuerSHA256', 'issuerCDHash', 'issuerProfileSHA256'}:
        raise CutoverRefusal('This package does not provide a verified installer entry.')
    entry = issuer_entry(package[0])
    try:
        if verified_issuer(entry, cutover['issuerCDHash']) != cutover['issuerSHA256']:
            raise CutoverRefusal('The package installer entry has changed.')
        request = signed_update_request_bytes(SignedUpdateRequest(action, receipt, package, previous))
        read_signed_update_request(io.BytesIO(request))
        entry_identity = entry.stat()
        # Check again at dispatch, before the independently sealed program
        # consumes its context, and hold the original named identity.
        if (verified_issuer(entry, cutover['issuerCDHash']) != cutover['issuerSHA256']
                or not os.path.samestat(entry_identity, entry.lstat())):
            raise CutoverRefusal('The package installer entry has changed.')
        env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}
        inherited = () if finder_guard is None else (finder_guard,)
        if cancel_fd is not None:
            if action != 'update' or finder_guard is None or not cancel_pipe(cancel_fd):
                raise CutoverRefusal('Invalid Finder cancellation channel.')
            inherited += (cancel_fd,)
            env[CANCEL_FD_ENV] = str(cancel_fd)
        issuer = subprocess.Popen(
            [str(entry), '--installed-cutover'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, env=env,
            start_new_session=True, pass_fds=inherited,
        )
    except (OSError, ValueError, subprocess.SubprocessError):
        raise CutoverRefusal('The signed installer could not verify and complete the maintenance handoff.') from None

    # Never let a timer or the dispatcher's Ctrl-C kill the journal owner. The
    # issuer acknowledges once its operation ends and it releases lock custody.
    line = None
    try:
        with issuer.stdin as input_pipe:
            input_pipe.write(request)
        with issuer.stdout as output_pipe:
            line = output_pipe.readline(513)
            # Issuer stdout carries bounded NUL-prefixed progress lines and
            # then the existing JSON completion acknowledgement.
            if cancel_fd is not None and progress_frame is not None:
                while line.startswith(b"\0") and 0 < len(line) <= 128 and line.endswith(b"\n"):
                    progress_frame(line)
                    line = output_pipe.readline(513)
        if 0 < len(line)<=512 and line.endswith(b'\n'):
            if json.loads(line,object_pairs_hook=_unique_object)=={'receipt': receipt}:
                return DispatchStatus.ACKNOWLEDGED
    except (OSError, ValueError, RecursionError):
        pass
    finally:
        issuer.stdin.close()
        issuer.stdout.close()
        exited = issuer.poll()
    if line == b'' and exited is None:
        # EOF can precede the status becoming observable. This waits briefly
        # for a status and never signals a still-running journal owner.
        try:
            exited = issuer.wait(timeout=.1)
        except subprocess.TimeoutExpired:
            pass
    return DispatchStatus.EXITED if exited is not None else DispatchStatus.UNKNOWN


def read_signed_update_request(stream, *, history_review=False):
    """Decode a legacy request requiring the path of the carried starting package."""
    actions = ('update','recover','review-history') if history_review else ('update','recover')
    return _read_signed_request(stream, legacy_actions=actions)


def read_enrolled_update_request(stream, *, read_only=False):
    """Decode a request that identifies the starting installation without a path."""
    actions = ('recover', 'review-enrolled-history') if read_only else ('update', 'recover')
    return _read_signed_request(stream, enrolled_actions=actions)


def read_signed_entry_request(stream, *, read_only=False):
    """Decode the signed native entry's request using its version-specific action set."""
    legacy_actions = ('update', 'recover', 'review-history') if read_only else ('update', 'recover')
    enrolled_actions = ('recover', 'review-enrolled-history') if read_only else ('update', 'recover')
    return _read_signed_request(stream, legacy_actions=legacy_actions, enrolled_actions=enrolled_actions)


def read_missing_apps_entry_request(stream):
    """Read variant pins and action only; the verified issuer must authenticate both."""
    return _read_signed_request(stream, missing_apps=True)


def _read_signed_request(stream, *, legacy_actions=(), enrolled_actions=(), missing_apps=False):
    raw = stream.read(8193)
    if len(raw) > 8192 or not raw.endswith(b'\n') or raw.count(b'\n') != 1:
        raise CutoverRefusal('The signed installer request has invalid framing.')
    try:
        row = json.loads(raw,object_pairs_hook=_unique_object)
        schemas = (4,) if missing_apps else (2, 3)
        if (not isinstance(row, dict) or set(row) != {'schema', 'action', 'receipt', 'incoming', 'previous'}
                or type(row['schema']) is not int or row['schema'] not in schemas
                or not isinstance(row['receipt'],str)
                or not transaction.RECEIPT_NAME.fullmatch(row['receipt'])):
            raise ValueError()
        enrolled = row['schema'] != 2
        actions = ('place-apps', 'update-apps-absent') if missing_apps else (
            enrolled_actions if enrolled else legacy_actions)
        action = row['action']
        if action not in actions:
            raise ValueError()
        incoming = _read_package_pins(row['incoming'], enrolled=enrolled)
        previous = _read_package_pins(row['previous'], enrolled=enrolled, no_path=enrolled)
        if incoming[0] == previous[0]:
            raise ValueError()
        if action == 'place-apps' and incoming[1:] != previous[1:]:
            raise ValueError()
        if action in ('update', 'update-apps-absent') and incoming[1] == previous[1]:
            raise ValueError()
        return SignedUpdateRequest(action, row['receipt'], incoming, previous, schema=row['schema'])
    except (UnicodeError, ValueError, TypeError, RecursionError):
        raise CutoverRefusal('The signed installer request is invalid.') from None


def _read_package_pins(item, *, enrolled, no_path=False):
    if not isinstance(item, list) or len(item) != 3:
        raise ValueError()
    path, digest, helper = item
    if (not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest)
            or not isinstance(helper, str) or not helper or '\0' in helper
            or enrolled and not re.fullmatch('[a-f0-9]{64}:[a-f0-9]{40}', helper)):
        raise ValueError()
    if no_path:
        if path is not None:
            raise ValueError()
        return None, digest, helper
    if not isinstance(path, str) or not path or '\0' in path:
        raise ValueError()
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        raise ValueError()
    return path, digest, helper
