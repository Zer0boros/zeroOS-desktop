"""Choose what a verified public installer checks next, from observations only."""

from dataclasses import dataclass
from enum import Enum


class AppPair(Enum):
    ABSENT = 'absent'
    PARTIAL = 'partial'
    PRESENT = 'present'


class AppsOwner(Enum):
    THIS_LOGIN = 'this-login'
    OTHER_LOGIN = 'other-login'
    UNRECOGNISED = 'unrecognised'


class InstallFence(Enum):
    ABSENT = 'absent'
    UNVERIFIED = 'unverified'
    # These observations refer to this delivery's exact pins and its attempt.
    NO_PUBLICATION = 'no-publication'
    REVERSED = 'reversed'
    PENDING = 'pending'
    COMMITTED_WITHOUT_RECORD = 'committed-without-record'
    COMMITTED_WITH_RECORD = 'committed-with-record'


class CheckResult(Enum):
    CHECK_INSTALL = 'check-install'
    CHECK_UPDATE = 'check-update'
    # L100: both apps missing after a finished installation. The person sees the
    # ordinary Install; the branch keeps the data and never enters the Fresh check.
    CHECK_INSTALL_KEEP_DATA = 'check-install-keep-data'
    DELIVERY_UNVERIFIED = 'delivery-unverified'
    PLATFORM_UNSUPPORTED = 'platform-unsupported'
    FINDER_BUSY = 'finder-busy'
    INSPECTION_UNAVAILABLE = 'inspection-unavailable'
    FENCED = 'fenced'
    RECOVERY_REQUIRED = 'recovery-required'
    SETUP_INTERRUPTED = 'setup-interrupted'
    INSTALL_RECORD_MISSING = 'install-record-missing'
    INSTALL_FENCE_REMAINS = 'install-fence-remains'
    DESTINATION_UNSUPPORTED = 'destination-unsupported'
    DESTINATION_NOT_WRITABLE = 'destination-not-writable'
    PARTIAL_INSTALL = 'partial-install'
    ANOTHER_LOGIN = 'another-login'
    ENROLLMENT_MISSING = 'enrollment-missing'
    EARLIER_INSTALLATION = 'earlier-installation'
    # 206 integration (lead, L306 honesty): the same hold when no ZeroOS entry is in the home folder, only the
    # installer's own files. EARLIER_INSTALLATION now means a ZeroOS entry is there, so its screen may name it.
    EARLIER_FILES = 'earlier-files'
    # Gate 2026-12-07-205-installer-remove §4.2: a provable leftover AI runtime; Check offers Remove with its scope.
    LEFTOVER_RUNTIME = 'leftover-runtime'
    INSTALLER_DOES_NOT_MATCH = 'installer-does-not-match'
    START_UNVERIFIED = 'start-unverified'
    PORTS_IN_USE = 'ports-in-use'
    # 205 S3: only the read-only apps-only Update admission returns these, after CHECK_UPDATE.
    # None of them is a branch, an offer or a permission.
    CHECK_APPS_UPDATE = 'check-apps-update'
    UP_TO_DATE = 'up-to-date'
    INSTALLED_NEWER = 'installed-newer'
    START_UNSUPPORTED = 'start-unsupported'
    SELECTION_CHANGED = 'selection-changed'
    INSTALLATION_IN_USE = 'installation-in-use'
    # S3 review C2: zeroOS runs (its locks are held). Two identical lock-free reads found an update.
    CHECK_APPS_UPDATE_RUNNING = 'check-apps-update-running'
    # S3 review C2: the lock-free reads differed or saw a pending record. Nothing was changed.
    CHECK_AGAIN = 'check-again'
    # B4c (b), gate 2026-12-07 §5: Check saw the installer's pending.json (lexists only, lock-free). Only the
    # Update entry recovers it, under the Finder writer mutex and the locks. Not a permission.
    UPDATE_INTERRUPTED = 'update-interrupted'
    # S5-C (F2, F4): the read-only integrity checks before any admission result. An installed app or the runtime
    # no longer matches the installed release (the reply names the app), or this login's record is damaged.
    INSTALLATION_CHANGED = 'installation-changed'
    RECORD_DAMAGED = 'record-damaged'


# Build 208 ships as Fresh Install. The Finder Update engine remains available to isolated qualification.
# Keep the issuer, native presenter and the as-built switch test in agreement.
APPS_UPDATE_ENABLED = False


def check_without_update(result):
    """The Check result the person sees: with the switch off, never an Update offer or action.

    An Update offer reads as "this installer cannot update this zeroOS installation" (start-unsupported) and an
    interrupted update as the result Check gave before B4c (b) (recovery-required). Nothing else changes.
    """
    if APPS_UPDATE_ENABLED:
        return result
    return {CheckResult.CHECK_APPS_UPDATE: CheckResult.START_UNSUPPORTED,
            CheckResult.CHECK_APPS_UPDATE_RUNNING: CheckResult.START_UNSUPPORTED,
            CheckResult.UPDATE_INTERRUPTED: CheckResult.RECOVERY_REQUIRED}.get(result, result)


@dataclass(frozen=True)
class InstallerObservations:
    """A missing observation is None, distinct from a verified negative."""

    delivery_verified: 'bool | None'
    platform_supported: 'bool | None'
    finder_busy: 'bool | None'
    install_fence: 'InstallFence | None'
    pending_recovery: 'bool | None'
    applications_path: 'str | None'
    destination_writable: 'bool | None'
    app_pair: 'AppPair | None'
    apps_owner: 'AppsOwner | None'
    has_installation_record: 'bool | None'
    has_local_workspace: 'bool | None'
    has_runtime_or_history: 'bool | None'
    ports_free: 'bool | None'


def before_applications(observed: InstallerObservations):
    """The first refusal or recovery result, before observing the destination."""
    if observed.delivery_verified is not True:
        return CheckResult.DELIVERY_UNVERIFIED
    if observed.platform_supported is False:
        return CheckResult.PLATFORM_UNSUPPORTED
    if observed.platform_supported is not True:
        return CheckResult.INSPECTION_UNAVAILABLE
    if observed.finder_busy is True:
        return CheckResult.FINDER_BUSY
    if observed.finder_busy is not False:
        return CheckResult.INSPECTION_UNAVAILABLE

    fence = observed.install_fence
    if fence is InstallFence.UNVERIFIED:
        return CheckResult.FENCED
    if observed.pending_recovery is True or fence is InstallFence.PENDING:
        return CheckResult.RECOVERY_REQUIRED
    if observed.pending_recovery is not False:
        return CheckResult.INSPECTION_UNAVAILABLE
    if fence in (InstallFence.NO_PUBLICATION, InstallFence.REVERSED):
        return CheckResult.SETUP_INTERRUPTED
    if fence is InstallFence.COMMITTED_WITHOUT_RECORD:
        return CheckResult.INSTALL_RECORD_MISSING
    if fence is InstallFence.COMMITTED_WITH_RECORD:
        return CheckResult.INSTALL_FENCE_REMAINS
    if fence is not InstallFence.ABSENT:
        return CheckResult.INSPECTION_UNAVAILABLE

    if observed.applications_path is None:
        return CheckResult.INSPECTION_UNAVAILABLE
    if not (type(observed.applications_path) is str and observed.applications_path == '/Applications'):
        return CheckResult.DESTINATION_UNSUPPORTED
    return None


def application_candidate(observed: InstallerObservations) -> CheckResult:
    if observed.app_pair is AppPair.PARTIAL or observed.app_pair is AppPair.PRESENT:
        if observed.apps_owner is AppsOwner.OTHER_LOGIN:
            return CheckResult.ANOTHER_LOGIN
        if observed.apps_owner is AppsOwner.UNRECOGNISED:
            return CheckResult.ENROLLMENT_MISSING
        if observed.apps_owner is not AppsOwner.THIS_LOGIN:
            return CheckResult.INSPECTION_UNAVAILABLE
    if observed.app_pair is AppPair.PARTIAL:
        return CheckResult.PARTIAL_INSTALL

    if observed.app_pair is AppPair.PRESENT:
        if observed.has_installation_record is False:
            return CheckResult.ENROLLMENT_MISSING
        if observed.has_installation_record is not True:
            return CheckResult.INSPECTION_UNAVAILABLE
        return CheckResult.CHECK_UPDATE
    elif observed.app_pair is AppPair.ABSENT:
        earlier = (observed.has_installation_record, observed.has_local_workspace, observed.has_runtime_or_history)
        if any(item is True for item in earlier):
            return CheckResult.EARLIER_INSTALLATION if observed.has_local_workspace is True else CheckResult.EARLIER_FILES
        if not all(item is False for item in earlier):
            return CheckResult.INSPECTION_UNAVAILABLE
        if observed.ports_free is False:
            return CheckResult.PORTS_IN_USE
        if observed.ports_free is not True:
            return CheckResult.INSPECTION_UNAVAILABLE
        return CheckResult.CHECK_INSTALL
    else:
        return CheckResult.INSPECTION_UNAVAILABLE


CHECK_BRANCHES = (CheckResult.CHECK_INSTALL, CheckResult.CHECK_UPDATE, CheckResult.CHECK_INSTALL_KEEP_DATA)


def check_writability(branch, writable) -> CheckResult:
    if branch not in CHECK_BRANCHES:
        return branch
    if writable is False:
        return CheckResult.DESTINATION_NOT_WRITABLE
    if writable is not True:
        return CheckResult.INSPECTION_UNAVAILABLE
    return branch


def choose_check(observed: InstallerObservations) -> CheckResult:
    """Select a check or a hold. A result cannot authorize any operation."""
    prior = before_applications(observed)
    if prior is not None:
        return prior
    return check_writability(application_candidate(observed), observed.destination_writable)
