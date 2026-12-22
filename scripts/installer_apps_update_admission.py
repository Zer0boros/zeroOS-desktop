"""Read-only admission of an apps-only Update for the public Check (205 gate, L2/X1/L7).

The starting release is the installed release's own issuer-signed manifest, kept
in installer-starting under the digest that the authenticated enrollment history
names as its tip. The v1 description starts list is not read or extended (L2).

Check only. This joins the authenticated delivery, the enrollment and history, the
kept manifest, the live app/runtime slots and the settled engine floor. It never
writes, offers, approves, stops or places anything, and its result grants no
permission. The Update route must repeat its own admission under its own locks.
"""

from contextlib import nullcontext
from dataclasses import astuple, dataclass
import fcntl
import os
from pathlib import Path
import pwd
import re
import struct

import native_installation as installer
from installer_maintenance_engine import CutoverRefusal, assert_no_cutover_marker, canonical, digest


ELIGIBLE = 'eligible'
UP_TO_DATE = 'up-to-date'
INSTALLED_NEWER = 'installed-newer'

UNSUPPORTED = 'This zeroOS installation cannot be updated by this installer. Nothing was changed.'
UNVERIFIED = 'The installer could not verify the installed zeroOS version. Nothing was changed.'
CHANGED = 'The zeroOS data folder or drive has changed. Nothing was changed.'
RECOVERY = 'An earlier installation needs recovery. Nothing was changed.'
CHANGED_APPS = 'The installed zeroOS apps have been changed and cannot be trusted.'
DAMAGED = 'This zeroOS installation record is damaged. Nothing was changed.'


class AppsUpdateRefusal(CutoverRefusal):
    pass


class StartUnsupported(AppsUpdateRefusal):
    """Not enrolled, no kept 205 start, or another signing line, edition, layout or key helper."""


class StartUnverified(AppsUpdateRefusal):
    """Enrollment, history, kept bytes, live slots or floor could not be verified."""


class SelectionChanged(AppsUpdateRefusal):
    """The selected data or configuration folder is not the enrolled one, or is not on the startup disk."""


class RecoveryRequired(AppsUpdateRefusal):
    pass


class InstallationChanged(AppsUpdateRefusal):
    """S5-C F2: the installed apps or runtime no longer match the installed release. ``app`` names what changed."""
    app = None


class ZeroOSChanged(InstallationChanged):
    app = 'zeroOS'  # zeroOS.app, or the runtime it starts


class Zer0Changed(InstallationChanged):
    app = 'ZER0'


class PairChanged(InstallationChanged):
    app = 'both'


class RecordDamaged(AppsUpdateRefusal):
    """S5-C F4: this login's record, which the installed zeroOS needs to start, is damaged or not where it belongs."""


@dataclass(frozen=True)
class AppsUpdateAdmission:
    """Observations only. Holding this value grants no offer, approval or write."""
    kind: str
    tip: str
    incoming: tuple
    previous: tuple
    installed_build: str
    target_build: str
    enrollment: str
    floor: 'str | None'
    data: str
    config: str


def _build(manifest):
    value = manifest['releaseProfile']['buildVersion']
    if type(value) is not str or not re.fullmatch(r'[1-9][0-9]{0,11}', value):
        raise StartUnsupported(UNSUPPORTED)
    return value


def _kept_prior(home, tip, line):
    """The exact kept bytes named by the authenticated tip, validated as a 205 manifest on this line."""
    from installer_signing_trust import read_manifest_signing, same_line
    from installer_starting_release import StartRefusal, VerifiedStart, _read_kept, _validate_manifest

    raw = _read_kept(home, tip)
    if raw is None:
        if os.path.lexists(home/installer.SUPPORT/'installer-starting'/(tip+'.json')):
            raise StartUnverified(UNVERIFIED)
        raise StartUnsupported(UNSUPPORTED)
    prior = VerifiedStart(home, (None, tip, ''), 'kept', raw, line).manifest
    try:
        if not same_line(line, read_manifest_signing(prior)):
            raise StartUnsupported(UNSUPPORTED)
        helper = _validate_manifest(prior, line)
    except (StartRefusal, ValueError, TypeError, KeyError):
        raise StartUnsupported(UNSUPPORTED) from None
    return raw, prior, helper


def _compare(prior, incoming, helper, package):
    """Same build: up to date. Higher installed build: refused (X1). Lower: same edition and helper only."""
    installed, target = int(_build(prior)), int(_build(incoming))
    if installed == target:
        return UP_TO_DATE
    if installed > target:
        return INSTALLED_NEWER
    old, new = prior['installationProfile'], incoming['installationProfile']
    if (prior['releaseProfile']['identity'] != incoming['releaseProfile']['identity']
            or prior['layout'] != incoming['layout']
            or (old['schema'], old['layout'], old['deployment']) != (new['schema'], new['layout'], new['deployment'])
            or prior['keyHelper'] != incoming['keyHelper'] or helper != package[2]):
        raise StartUnsupported(UNSUPPORTED)
    return ELIGIBLE


def _login_account(home):
    """This login from the system account database; the issuer's environment carries no HOME."""
    uid = os.getuid()
    return {'uid': uid, 'username': pwd.getpwuid(uid).pw_name, 'home': str(home)}


def _login_record(home, prior, volume):
    """S5-C F4: read this login's record strictly, on the verified volume, without creating or repairing it."""
    import identity_selection
    import login_binding

    policy = identity_selection.validate_policy(prior['releaseProfile']['identity'])
    account = _login_account(home)
    if account['uid'] != os.getuid() or account['home'] != str(home):
        raise StartUnverified(UNVERIFIED)
    expected = login_binding.expected_record(account, policy['workspace'])
    record = Path(expected['home'])/installer.SUPPORT/login_binding.RECORD
    try:
        placed = volume.identity_at(record)
        login_binding.read(expected)
        if placed is None or volume.identity_at(record) != placed:
            raise RecordDamaged(DAMAGED)
    except login_binding.NewerLoginBinding:
        raise StartUnsupported(UNSUPPORTED) from None
    except (login_binding.LoginBindingError, OSError, ValueError):
        raise RecordDamaged(DAMAGED) from None


def _changed_app(applications, prior, line):
    """S5-C F2: after a failed live verify, name the app that differs (read-only). The runtime is zeroOS's."""
    from xml.parsers.expat import ExpatError
    from installer_signing_trust import read_manifest_signing, verify_official_artifact
    from installer_starting_release import _verify_official_helper
    from rollback_kit import inventory

    def differs(name):
        app = applications/name
        try:
            if inventory(app) != prior['apps'][name]:
                return True
            verify_official_artifact(line, read_manifest_signing(prior), name, app)
            if name == 'ZER0.app':
                _verify_official_helper(app, prior['keyHelper'], line)
        except (OSError, ValueError, TypeError, KeyError, RuntimeError, ExpatError):
            return True
        return False

    zeroos, zer0 = differs('zeroOS.app'), differs('ZER0.app')
    return PairChanged if zeroos and zer0 else Zer0Changed if zer0 else ZeroOSChanged


def _verified_installation(home, applications, start, prior, line, volume):
    """S5-C F2: the live apps and runtime against the kept start, before any Check result."""
    from installer_starting_release import StartRefusal, verify_installed
    try:
        return verify_installed(home, applications, start, expected_signing=line, volume=volume)
    except StartRefusal:
        raise _changed_app(applications, prior, line)(CHANGED_APPS) from None


def _selected(home, applications, prior):
    from installer_production_issuer import _ordinary_selected
    selected = _ordinary_selected(installer.targets(applications, home, prior['releaseID'])['runtime'])
    return Path(selected['root']), Path(selected['configurationDirectory'])


def _moved(volume, body, data, config):
    return any(tuple(volume.identity_at(path) or ()) != tuple(body['folders'][role])
               for role, path in (('data', data), ('config', config)))


def _earliest_selection(root, key, volume, reference):
    from installer_enrolled_cutover import derived_key, layout
    from installer_update_scope import earliest_selection

    scope = earliest_selection(layout(root)/'maintenance-history', derived_key(key, volume, root, reference, 'scope'),
                               volume)
    if scope is None:
        raise StartUnverified(UNVERIFIED)
    return Path(scope.data), Path(scope.config)


def _driver(delivery, incoming, prior, previous, data, config, authority, key, held):
    from installer_cutover import SignedUpdateRequest
    from installer_finder import receipt_for
    from installer_production_issuer import InstalledDriver

    # A request value only names the read-only observation. Nothing is staged or recorded under it.
    request = SignedUpdateRequest('update', receipt_for(delivery.package, previous, 0), delivery.package,
                                  previous, schema=3)
    selection = {'data': str(data), 'config': str(config), 'zvid': [False, None]}
    driver = InstalledDriver(request, delivery.home, delivery.applications, incoming, prior, selection,
                             authority, key, expected_signing=delivery.signing)
    driver.held = held
    return driver


def _enrolled_tip(driver, key, volume, reference, body):
    """Follow the authenticated v2 history through this driver's selection."""
    from installer_enrolled_cutover import EnrolledCutover
    from installer_enrollment import enrolled_history_tip, verified_enrollment
    from installer_production_issuer import InstalledCutover, _assert_history_artifacts_linked, _pending_enrolled_attempt

    driver.use_enrolled_records(key, volume, reference)
    if verified_enrollment(InstalledCutover(driver, key), volume) != reference:
        raise StartUnverified(UNVERIFIED)
    engine = EnrolledCutover(driver, key, volume, reference)
    if _pending_enrolled_attempt(engine, key, volume, reference) is not None:
        raise RecoveryRequired(RECOVERY)
    engine.assert_normal_start_allowed()
    _assert_history_artifacts_linked(engine)
    try:
        return enrolled_history_tip(engine, key, volume, reference)
    except AppsUpdateRefusal:
        raise
    except CutoverRefusal:
        if _moved(volume, body, driver.data, driver.config):
            raise SelectionChanged(CHANGED) from None
        raise StartUnverified(UNVERIFIED) from None


class _LockFreeObservation:
    """S3 review C2: stands in for held lock descriptions in a read-only Check while zeroOS runs.

    Only the read-only admission below uses it. Every record it reads is written by the installer
    under installation.lock; the result is used only when two complete reads agree, and it is never
    an offer, approval or write permission (the Update route keeps its exclusive locks).
    """
    def __bool__(self):
        return True


def _locks(locked, paths, **options):
    return lock_descriptions(paths, **options) if locked else nullcontext(_LockFreeObservation())


def lock_descriptions(*args, **kwargs):
    from installer_production_issuer import lock_descriptions as describe
    return describe(*args, **kwargs)


def _admit(delivery, volume, authority, running_issuer, *, locked=True, then=None):
    """The read-only admission. ``then`` (the Update route only, never with ``locked=False``) runs on an
    eligible observation while every lock is still held, with the checked driver, key and enrollment."""
    if then is not None and not locked:
        raise StartUnverified(UNVERIFIED)
    from installer_enrolled_cutover import complete_layout
    from installer_enrollment import (
        ExternalSelection, read_enrollment, seal_path, system_selection, verified_enrollment, verify_empty_start,
    )
    from installer_floor_admission import selected_floor
    from installer_fresh import FRESH_ATTEMPT
    from installer_production_issuer import InstalledCutover, _AuthenticatedEnrolledDelivery, installation_lock_paths
    from installer_starting_release import VerifiedStart, _read_kept
    import installer_transaction as publication

    if type(delivery) is not _AuthenticatedEnrolledDelivery:
        raise StartUnverified(UNVERIFIED)
    home, applications, line = delivery.home, delivery.applications, delivery.signing
    incoming = delivery.checked_manifest(delivery.package)
    support = home/installer.SUPPORT
    root = support/'installer-cutover'

    # The same read-only custody as the Install-over-missing-apps Check: existing lock files are
    # opened read-only and never created. A running zeroOS holds them (BlockingIOError).
    with _locks(locked, (support/'installation.lock',), create_missing=False) as primary:
        if os.path.lexists(support/FRESH_ATTEMPT):
            raise RecoveryRequired(RECOVERY)
        try:
            assert_no_cutover_marker(root)
            publication.assert_no_pending(support/'installer-history')
        except ValueError:
            raise RecoveryRequired(RECOVERY) from None
        if not os.path.lexists(seal_path(root)):
            raise StartUnsupported(UNSUPPORTED)
        key = authority.receipt_key(create=False)
        body, _ = read_enrollment(root, key, volume)
        reference = digest(canonical(body))
        complete = complete_layout(root)
        if complete:
            data, config = _earliest_selection(root, key, volume, reference)
        else:
            tip = body['installed']
            raw, prior, helper = _kept_prior(home, tip, line)
            _login_record(home, prior, volume)  # S5-C F4: before the selection reads the same record
            data, config = _selected(home, applications, prior)

        paths = installation_lock_paths(support, config, data)
        with _locks(locked, paths, retained=primary, legacy_launchers=set(paths[3:]),
                    create_missing=False) as held:
            try:
                assert_no_cutover_marker(root, data)
            except CutoverRefusal:
                raise RecoveryRequired(RECOVERY) from None
            if complete:
                # Discover the tip with the delivered package as a placeholder start, as Check does for L100.
                same = (None, delivery.package[1], delivery.package[2])
                probe = _driver(delivery, incoming, incoming, same, data, config, authority, key, held)
                try:
                    tip = _enrolled_tip(probe, key, volume, reference, body)
                finally:
                    probe.held = None
                raw, prior, helper = _kept_prior(home, tip, line)
                _login_record(home, prior, volume)  # S5-C F4: before the selection reads the same record
                if _selected(home, applications, prior) != (data, config):
                    raise SelectionChanged(CHANGED)

            previous = (None, tip, helper)
            # S5-C F2 (S3 review C3): every result, "up to date" and "newer" included, only after the live apps
            # and runtime verify; a changed installation names the changed app.
            start = VerifiedStart(home, previous, 'kept', raw, line)
            installed_runtime = _verified_installation(home, applications, start, prior, line, volume)
            kind = _compare(prior, incoming, helper, delivery.package)

            def observation(kind, floor):
                return AppsUpdateAdmission(kind, tip, tuple(delivery.package[1:]), tuple(previous[1:]),
                                           _build(prior), _build(incoming), reference, floor, str(data), str(config))

            if kind != ELIGIBLE:
                if (read_enrollment(root, key, volume)[0] != body or _read_kept(home, tip) != raw):
                    raise StartUnverified(UNVERIFIED)
                return observation(kind, None)

            driver = _driver(delivery, incoming, prior, previous, data, config, authority, key, held)
            try:
                try:
                    system_selection(driver, volume)
                except ExternalSelection:
                    raise SelectionChanged(CHANGED) from None
                if verified_enrollment(InstalledCutover(driver, key), volume) != reference:
                    raise StartUnverified(UNVERIFIED)
                if complete:
                    if _enrolled_tip(driver, key, volume, reference, body) != tip:
                        raise StartUnverified(UNVERIFIED)
                else:
                    if _moved(volume, body, data, config):
                        raise SelectionChanged(CHANGED)
                    verify_empty_start(InstalledCutover(driver, key), volume, body)
                if installed_runtime != driver.old_slots['runtime']:
                    raise StartUnverified(UNVERIFIED)
                floor = selected_floor(driver, volume, key, reference, running_issuer)
                # The same records at the end of the observation.
                if (read_enrollment(root, key, volume)[0] != body or _read_kept(home, tip) != raw
                        or (complete and _enrolled_tip(driver, key, volume, reference, body) != tip)):
                    raise StartUnverified(UNVERIFIED)
                observed = observation(ELIGIBLE, floor)
                if then is not None:
                    return then(observed, driver, key, reference, held)
            finally:
                driver.held = None
            return observed


def apps_update_admission(delivery, volume, authority, running_issuer):
    """Return AppsUpdateAdmission or raise an AppsUpdateRefusal. BlockingIOError means the locks are in use."""
    try:
        return _admit(delivery, volume, authority, running_issuer)
    except (AppsUpdateRefusal, BlockingIOError):
        raise
    except (CutoverRefusal, OSError, ValueError, TypeError, KeyError, RuntimeError,
            installer.InstallationError) as error:
        raise StartUnverified(UNVERIFIED) from error


def _records_digest(delivery):
    """The bytes of the mutable records an admission rests on: the enrollment seal and the history."""
    from installer_enrolled_cutover import complete_layout, layout
    from installer_enrollment import seal_path

    root = delivery.home/installer.SUPPORT/'installer-cutover'
    history = layout(root)/'maintenance-history' if complete_layout(root) else None
    names = sorted(os.listdir(history)) if history is not None and os.path.lexists(history) else []
    seal = seal_path(root)
    # B4a-3: Check reads lock-free with zeroOS OFF too. A missing seal is an observation (the admission
    # refuses it as unsupported), not an unreadable record.
    absent = [] if os.path.lexists(seal) else [canonical([str(seal), None])]
    return digest(b''.join([*absent, *(canonical([str(path), digest(installer.regular(path).read_bytes())])
                                       for path in ((seal,) if not absent else ()) + tuple(history/name for name in names))]))


def _observation_digest(delivery, observed, before):
    """The observation, the record bytes from before its read and after it, and its kept start.

    B4a-4: ``before`` is taken before the read, so a record that changed while the first read ran is a
    difference even when it is stable by the second read. The kept start is named by its own digest.
    """
    kept = delivery.home/installer.SUPPORT/'installer-starting'/(observed.tip+'.json')
    return digest(b''.join((canonical(list(astuple(observed))), canonical([before, _records_digest(delivery)]),
                            canonical([str(kept), digest(installer.regular(kept).read_bytes())]))))


def installation_in_use(home):
    """B4a-3: observe whether a process holds ``installation.lock``, never acquiring it (no effect).

    F_GETLK reports a held flock() lock on macOS (observed first-hand, Darwin 27.2, across processes) without
    taking one, so a zeroOS launch racing this observation is never refused (launcher.py _hold_lock). A
    missing lock file is free; anything unreadable counts as in use. An observation only: never a permission.
    """
    try:
        fd = os.open(home/installer.SUPPORT/'installation.lock', os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
                     | os.O_NONBLOCK)
    except FileNotFoundError:
        return False
    except OSError:
        return True
    try:
        probe = struct.pack('qqihh', 0, 0, 0, fcntl.F_WRLCK, 0)
        return struct.unpack('qqihh', fcntl.fcntl(fd, fcntl.F_GETLK, probe))[3] != fcntl.F_UNLCK
    except OSError:
        return True
    finally:
        os.close(fd)


def _lock_free_result(delivery, volume, authority, running_issuer, in_use=True):
    """Read twice without locks; any difference is "check again". B4a-3: the only Check read.

    ``in_use`` (the installation lock is held, observed without taking it): zeroOS or an installer may be
    changing the records, so a changed selection or a pending record says "check again" and an eligible
    update says that zeroOS will close. With the lock free those agreeing reads keep their own results.
    """
    from installer_public_chooser import CheckResult

    reads = []
    for _ in range(2):
        try:
            before = _records_digest(delivery)
            observed = _admit(delivery, volume, authority, running_issuer, locked=False)
            if type(observed) is not AppsUpdateAdmission:
                raise StartUnverified(UNVERIFIED)
            reads.append((observed, _observation_digest(delivery, observed, before)))
        except (StartUnsupported, StartUnverified, SelectionChanged, RecoveryRequired, InstallationChanged,
                RecordDamaged) as refusal:
            reads.append(type(refusal))
        except (CutoverRefusal, OSError, ValueError, TypeError, KeyError, RuntimeError, AttributeError,
                installer.InstallationError):
            reads.append(StartUnverified)
    if reads[0] != reads[1]:
        return CheckResult.CHECK_AGAIN
    if reads[0] is StartUnsupported:
        return CheckResult.START_UNSUPPORTED
    if reads[0] is StartUnverified:
        return CheckResult.START_UNVERIFIED
    # S5-C: zeroOS never changes its own apps or this login's record, so these hold with zeroOS running too.
    if reads[0] is RecordDamaged:
        return CheckResult.RECORD_DAMAGED
    if isinstance(reads[0], type) and issubclass(reads[0], InstallationChanged) and reads[0].app is not None:
        return CheckResult.INSTALLATION_CHANGED, reads[0].app
    if not isinstance(reads[0], tuple):
        if not in_use and reads[0] is SelectionChanged:
            return CheckResult.SELECTION_CHANGED
        if not in_use and reads[0] is RecoveryRequired:
            return CheckResult.RECOVERY_REQUIRED
        # A changed selection, a pending record or another installer operation may be in progress.
        return CheckResult.CHECK_AGAIN
    eligible = CheckResult.CHECK_APPS_UPDATE_RUNNING if in_use else CheckResult.CHECK_APPS_UPDATE
    return {ELIGIBLE: eligible, UP_TO_DATE: CheckResult.UP_TO_DATE,
            INSTALLED_NEWER: CheckResult.INSTALLED_NEWER}.get(reads[0][0].kind, CheckResult.START_UNVERIFIED)


def check_result(delivery, volume, authority, running_issuer):
    """The Check result for an installed pair of this login. A result is never a permission.

    S5-C: a changed installation is ``(CheckResult.INSTALLATION_CHANGED, app)``, app one of zeroOS, ZER0, both.

    B4a-3 (lead, B4a review finding 3; amends C2): Check uses only the lock-free double read, so it never
    holds a lock a zeroOS launch needs. The Update route re-admits under its exclusive locks.
    """
    return _lock_free_result(delivery, volume, authority, running_issuer,
                             in_use=installation_in_use(delivery.home))
