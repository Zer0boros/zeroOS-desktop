"""Read-only local layout and port observations for the public Check dispatcher."""

from contextlib import ExitStack
from dataclasses import replace
import os
from pathlib import Path
import stat

import installer_plan
import login_binding
import native_installation as installer
import qualification
from installer_enrollment import seal_path
from installer_floor_paths import floor_evidence_present, require_no_floor_evidence
from installer_public_chooser import AppPair, AppsOwner, CheckResult, application_candidate


_FENCE = 'finder-fresh-attempt.json'
_FENCE_PARTIAL = '.finder-fresh-attempt.inventory.partial'
_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def _entry(parent, name):
    """Only ENOENT on a named slot denotes absence."""
    try:
        return os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return None


def _confirm_directory(parent, name, child):
    entry = _entry(parent, name)
    if entry is None or not os.path.samestat(entry, os.fstat(child)):
        raise ValueError('The destination directory changed during Check.')


def _confirm_absent(parent, name):
    if _entry(parent, name) is not None:
        raise ValueError('A previously absent destination appeared during Check.')


def _directories(stack, parent, names):
    """Pin each existing directory, and check its name before releasing it."""
    for name in names:
        try:
            child = os.open(name, _DIRECTORY, dir_fd=parent)
        except FileNotFoundError:
            stack.callback(_confirm_absent, parent, name)
            return None
        stack.callback(os.close, child)
        stack.callback(_confirm_directory, parent, name, child)
        parent = child
    return parent


def _seal_present(stack, support, uid):
    if support is None:
        return False
    seal = seal_path(Path('installer-cutover'))
    history = _directories(stack, support, seal.parent.parts)
    if history is None:
        return False
    info = _entry(history, seal.name)
    if info is None:
        return False
    if not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
        return None
    # The signed history reader authenticates the record before an Update offer.
    return True


def _reusable_starting_directory(fd, uid):
    info = os.fstat(fd)
    if info.st_uid != uid or stat.S_IMODE(info.st_mode) != 0o700:
        return False
    with os.scandir(fd) as entries:
        return next(entries, None) is None


def _confirm_empty_starting(fd, uid):
    if not _reusable_starting_directory(fd, uid):
        raise ValueError('The retained installer directory changed during Check.')


def _has_runtime_or_history(stack, support, uid):
    if support is None:
        return False
    if floor_evidence_present(support):
        return True
    stack.callback(require_no_floor_evidence, support)
    if any(_entry(support, name) is not None for name in (
            'installer-cutover', 'installer-history',
            login_binding.RECORD, login_binding.PARTIAL)):
        return True
    entry = _entry(support, 'installer-starting')
    if entry is not None and not stat.S_ISDIR(entry.st_mode):
        return True
    kept = _directories(stack, support, ('installer-starting',))
    if kept is not None:
        if not _reusable_starting_directory(kept, uid):
            return True
        stack.callback(_confirm_empty_starting, kept, uid)
    releases = _directories(stack, support, ('releases',))
    if releases is None:
        return False
    with os.scandir(releases) as entries:
        return next(entries, None) is not None


def _missing_apps_result(support, uid, missing_apps, *, workspace):
    """Ask the injected read-only L100 join. Absence of a join keeps the interim stop."""
    # 206 integration: the stop names the ZeroOS folder only when an entry with that name is in the home folder.
    earlier = CheckResult.EARLIER_INSTALLATION if workspace else CheckResult.EARLIER_FILES
    from installer_maintenance_engine import CutoverRefusal
    from installer_missing_apps_admission import MissingAppsAdmission, UnlistedStart, UnverifiedStart

    if missing_apps is None:
        return earlier
    with ExitStack() as sealed:
        if _seal_present(sealed, support, uid) is not True:
            return earlier
    try:
        admitted = missing_apps()
    except UnlistedStart:
        return CheckResult.INSTALLER_DOES_NOT_MATCH
    except UnverifiedStart:
        return CheckResult.START_UNVERIFIED
    except CutoverRefusal:
        return earlier
    if type(admitted) is not MissingAppsAdmission:
        return earlier
    return CheckResult.CHECK_INSTALL_KEEP_DATA


def observed_application_candidate(observed, *, missing_apps=None, account=None):
    if observed.app_pair is not AppPair.ABSENT and (
            observed.app_pair is not AppPair.PRESENT or observed.apps_owner is not AppsOwner.THIS_LOGIN):
        return application_candidate(observed)

    if account is None:
        account = qualification.actual_account()
    home = qualification.real(Path(account['home']), account['uid'], 'directory')
    with ExitStack() as held:
        home_fd = os.open(home, _DIRECTORY)
        held.callback(os.close, home_fd)
        held.callback(_confirm_directory, None, home, home_fd)
        support = _directories(held, home_fd, Path(installer.SUPPORT).parts)
        if support is not None and any(_entry(support, name) is not None for name in (_FENCE, _FENCE_PARTIAL)):
            # Earlier signed recovery observations must be refreshed at their owner.
            return CheckResult.FENCED
        if observed.app_pair is AppPair.PRESENT:
            return application_candidate(replace(observed, has_installation_record=_seal_present(held, support, account['uid'])))

        workspace = qualification.zeroos_workspace_present(home_fd)
        if workspace or _has_runtime_or_history(held, support, account['uid']):
            return _missing_apps_result(support, account['uid'], missing_apps, workspace=workspace)
        # The absence of installer-cutover above also proves absence of its seal.
        blocked = installer_plan._port_blocker()
        return application_candidate(replace(
            observed, has_local_workspace=False, has_runtime_or_history=False, has_installation_record=False,
            ports_free={None: True, 'PORTS_BUSY': False}.get(blocked),
        ))
