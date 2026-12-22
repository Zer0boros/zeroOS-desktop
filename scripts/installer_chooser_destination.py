"""Read the public chooser's shared application slots after recovery is classified."""

from dataclasses import replace
import os
from pathlib import Path
import pwd
import stat

from installer_public_chooser import (
    AppPair, AppsOwner, CHECK_BRANCHES, CheckResult, before_applications, check_writability,
)
from installer_chooser_layout import observed_application_candidate
import native_installation as installer
import qualification


_APPLICATIONS = Path('/Applications')


def _slot_stats(directory):
    present = []
    for name in installer.APPS:
        try:
            details = os.stat(name, dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            continue
        present.append(details)
    return present


def _bundle_owner(present, account=None):
    if any(not stat.S_ISDIR(entry.st_mode) for entry in present):
        return None
    uid = (account if account is not None else qualification.actual_account())['uid']
    owners = {entry.st_uid for entry in present} - {uid}
    result = AppsOwner.THIS_LOGIN
    for owner in owners:
        if owner > 0:
            try:
                pwd.getpwuid(owner)
            except KeyError:
                pass
            else:
                return AppsOwner.OTHER_LOGIN
        result = AppsOwner.UNRECOGNISED
    return result


def _read_destination(directory, observed, missing_apps=None, account=None):
    # A search-only directory is not an observed inventory. Never promote that
    # state to ABSENT, even if a particular name lookup happens to return ENOENT.
    with os.scandir(directory) as entries:
        next(entries, None)
    present = _slot_stats(directory)
    pair = (AppPair.ABSENT, AppPair.PARTIAL, AppPair.PRESENT)[len(present)]
    owner = (_bundle_owner(present) if account is None else _bundle_owner(present, account)) if present else None
    # Without an injected L100 join the call is unchanged from the interim entry.
    options = {} if missing_apps is None else {'missing_apps': missing_apps}
    if account is not None:
        options['account'] = account
    branch = observed_application_candidate(replace(observed, app_pair=pair, apps_owner=owner), **options)
    if branch not in CHECK_BRANCHES:
        return branch
    # This is the /Applications-only half of native_installation.apply_probe.
    # A permission check on the login's support directory answers a different question.
    return check_writability(branch, os.access('.', os.W_OK | os.X_OK, dir_fd=directory))


def check_destination(observed, *, missing_apps=None):
    """Select a branch check using a fresh observation. Never issues an offer."""
    prior = before_applications(observed)
    if prior is not None:
        return prior
    try:
        path = installer.directory(_APPLICATIONS)
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            result = _read_destination(fd, observed, missing_apps)
            if not os.path.samestat(os.fstat(fd), path.lstat()):
                return CheckResult.INSPECTION_UNAVAILABLE
            return result
        finally:
            os.close(fd)
    except (OSError, KeyError, ValueError, installer.InstallationError):
        return CheckResult.INSPECTION_UNAVAILABLE
