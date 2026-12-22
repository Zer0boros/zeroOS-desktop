"""Read-only admission for Install when both zeroOS apps are missing (L100, N120 Part A).

This joins the authenticated delivery, the finished enrolled history, the
settled floor and the detached runtime. It never writes, offers, approves,
checkpoints or places anything. It only answers whether the ordinary Install
may later be offered for keeping the existing data, and from which release.
"""

from contextlib import contextmanager
from dataclasses import dataclass
import os
import uuid
from pathlib import Path

import native_installation as installer
from installer_maintenance_engine import CutoverRefusal, assert_no_cutover_marker, canonical, digest


SAME_RELEASE = 'same-release'
FORWARD_EDGE = 'forward-edge'

MATCHING_DOWNLOAD = 'This installer does not match the zeroOS version on this computer. Nothing was changed.'
START_UNAVAILABLE = 'The installer could not verify the previous zeroOS version. Your files were kept.'
NOT_ADMITTED = 'Files from an earlier zeroOS installation are still here. Nothing was changed.'


class UnlistedStart(CutoverRefusal):
    pass


class UnverifiedStart(CutoverRefusal):
    pass


@dataclass(frozen=True)
class MissingAppsAdmission:
    """Observations only. Holding this value grants no offer, approval or write."""
    kind: str
    tip: str
    incoming: tuple
    previous: tuple
    enrollment: str
    floor: str
    data: str
    config: str


def _next_receipt(engine, package, previous, *, latest_abort=None):
    """Reuse the Finder receipt namespace and safely walk abandoned Update ordinals."""
    from installer_finder import MAX_ATTEMPTS, advances_update_ordinal, receipt_for
    from installer_production_issuer import _verify_enrolled_plan, read_enrolled_scope

    def present(path):
        try:
            path.lstat()
        except FileNotFoundError:
            return False
        return True

    first_unused = None
    for ordinal in range(MAX_ATTEMPTS):
        name = receipt_for(package, previous, ordinal)
        tx = uuid.UUID(name[:-5]).hex
        scoped = present(engine.history/(tx+'.scope'))
        journalled = present(engine._path(tx))
        if not scoped and not journalled:
            if first_unused is None:
                first_unused = name
            continue
        if first_unused is not None or not scoped:
            raise CutoverRefusal(NOT_ADMITTED)
        scope = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_missing_apps=True,
                                    allow_apps_only=True)
        if ((scope.incoming_pins, scope.prior_pins) != (package[1:], previous[1:])
                or (scope.data, scope.config) != (str(engine.data), str(engine.driver.config))):
            raise CutoverRefusal(NOT_ADMITTED)
        if scope.action in ('place-apps', 'update-apps-absent') and journalled:
            row, plan, _ = engine.read_history_journal(tx)
            if plan.action != scope.action:
                raise CutoverRefusal(NOT_ADMITTED)
            if row['events'] == ['approved', 'aborted']:
                if latest_abort is not None:
                    latest_abort[:] = [row['scope']]
            elif plan.action != 'place-apps' or row['events'][-1] != 'committed':
                raise CutoverRefusal(NOT_ADMITTED)
            elif latest_abort is not None:
                latest_abort.clear()
            continue
        if scope.action == 'update-apps':
            # Review F4: a failed (aborted or rolled-back) apps-only attempt, or its abandoned
            # preparation, advances the ordinal like an Update; anything else refuses.
            if journalled:
                row, plan, _ = engine.read_history_journal(tx)
                if plan.action != 'update-apps' or row['events'][-1] not in ('aborted', 'rolled-back'):
                    raise CutoverRefusal(NOT_ADMITTED)
            else:
                engine.assert_abandoned_preparation(tx)
            continue
        if scope.action != 'update':
            raise CutoverRefusal(NOT_ADMITTED)
        if journalled:
            _, plan = engine._read(tx)
            _verify_enrolled_plan(plan, previous[1], package[1])
            report = engine.report(tx)
        else:
            engine.assert_abandoned_preparation(tx)
            report = {'state': 'not-started', 'reason': 'preparation'}
        if not advances_update_ordinal(report):
            raise CutoverRefusal(NOT_ADMITTED)
    if first_unused is not None:
        return first_unused
    raise CutoverRefusal(NOT_ADMITTED)


def _classify(delivery, incoming_package, incoming, tip):
    """Join the authenticated tip to the signed delivery: same release, listed edge or refuse."""
    from installer_starting_release import StartRefusal, VerifiedStart

    if tip == incoming_package[1]:
        from installer_release_description import _parse
        raw = delivery.target_manifest_bytes()
        if digest(raw) != tip or _parse(raw) != incoming:
            raise CutoverRefusal(NOT_ADMITTED)
        previous = (None, tip, incoming_package[2])
        return SAME_RELEASE, VerifiedStart(delivery.home, previous, 'incoming', raw, delivery.signing)
    try:
        start = delivery.start(tip)
    except StartRefusal:
        raise UnverifiedStart(START_UNAVAILABLE) from None
    except CutoverRefusal:
        # A missing signed edge does not establish which release is newer.
        raise UnlistedStart(MATCHING_DOWNLOAD) from None
    if start.previous[0] is not None or start.previous[1] != tip:
        raise CutoverRefusal(NOT_ADMITTED)
    return FORWARD_EDGE, start


def missing_apps_admission(delivery, volume, authority, running_issuer):
    """Return MissingAppsAdmission or raise CutoverRefusal. Never writes."""
    with _held_admission(delivery, volume, authority, running_issuer) as (observation, _, _):
        return observation


def checked_placement_offer(delivery, volume, authority, running_issuer):
    """Issue a read-only observation and its exact next receipt under the original lock set."""
    from installer_cutover import SignedUpdateRequest
    with _held_admission(delivery, volume, authority, running_issuer) as (observation, driver, _):
        action = 'place-apps' if observation.kind == SAME_RELEASE else 'update-apps-absent'
        request = SignedUpdateRequest(action, driver.request.receipt, delivery.package,
                                      driver.request.previous, schema=4)
        return observation, request


@contextmanager
def admitted_missing_apps_writer(request, delivery, volume, authority, running_issuer):
    """Repeat Check under the original lock set and lend the writer those exact descriptions."""
    from installer_cutover import SignedUpdateRequest, missing_apps_request_bytes
    from installer_production_issuer import EnrolledMissingAppsDriver

    if type(request) is not SignedUpdateRequest:
        raise CutoverRefusal(NOT_ADMITTED)
    missing_apps_request_bytes(request)
    with _held_admission(delivery, volume, authority, running_issuer) as (observation, checked, key):
        action = 'place-apps' if observation.kind == SAME_RELEASE else 'update-apps-absent'
        if ((request.action, request.receipt, request.incoming, request.previous)
                != (action, checked.request.receipt, checked.request.incoming, checked.request.previous)):
            raise CutoverRefusal(NOT_ADMITTED)
        selection = {'data': observation.data, 'config': observation.config, 'zvid': [False, None]}
        writer = EnrolledMissingAppsDriver(request, delivery, selection, authority, key)
        writer.held = checked.held
        try:
            writer.use_enrolled_records(key, volume, observation.enrollment)
            yield writer, observation, key
        finally:
            writer.held = None


@contextmanager
def _held_admission(delivery, volume, authority, running_issuer):
    from installer_cutover import SignedUpdateRequest
    from installer_enrolled_cutover import EnrolledCutover, complete_layout, derived_key, layout
    from installer_enrollment import enrolled_history_tip, read_enrollment, verified_enrollment
    from installer_finder import receipt_for
    from installer_floor_admission import missing_apps_install_floor
    from installer_fresh import FRESH_ATTEMPT
    from installer_production_issuer import (
        InstalledCutover, InstalledDriver, _AuthenticatedEnrolledDelivery, _assert_history_artifacts_linked,
        _pending_enrolled_attempt, installation_lock_paths, lock_descriptions,
    )
    from installer_update_scope import earliest_selection
    import installer_transaction as publication
    from restore_promotion import require_clean_off

    if type(delivery) is not _AuthenticatedEnrolledDelivery:
        raise CutoverRefusal(NOT_ADMITTED)
    home, applications, line = delivery.home, delivery.applications, delivery.signing
    incoming = delivery.checked_manifest(delivery.package)
    support = home/installer.SUPPORT
    root = support/'installer-cutover'
    slots = installer.targets(applications, home, incoming['releaseID'])
    if any(os.path.lexists(slots[role]) for role in ('controller', 'viewer')):
        raise CutoverRefusal(NOT_ADMITTED)

    with lock_descriptions((support/'installation.lock',), create_missing=False) as primary:
        if os.path.lexists(support/FRESH_ATTEMPT):
            raise CutoverRefusal('The unfinished installation has first claim on recovery.')
        assert_no_cutover_marker(root)
        publication.assert_no_pending(support/'installer-history')
        # The 204 scope covers a finished Update. A Fresh-only line keeps the interim stop.
        if not complete_layout(root):
            raise CutoverRefusal(NOT_ADMITTED)
        key = authority.receipt_key(create=False)
        body, _ = read_enrollment(root, key, volume)
        reference = digest(canonical(body))
        history = layout(root)/'maintenance-history'
        scope_key = derived_key(key, volume, root, reference, 'scope')
        scope = earliest_selection(history, scope_key, volume)
        if scope is None:
            raise CutoverRefusal(NOT_ADMITTED)
        selection = {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}

        def driver_for(prior, previous, receipt):
            request = SignedUpdateRequest('install', receipt, delivery.package, previous, schema=3)
            driver = InstalledDriver(request, home, applications, incoming, prior, selection,
                                     authority, key, expected_signing=line)
            driver.held = held
            driver.use_enrolled_records(key, volume, reference)
            return driver

        data, config = Path(selection['data']), Path(selection['config'])
        paths = installation_lock_paths(support, config, data)
        with lock_descriptions(paths, retained=primary, legacy_launchers=set(paths[3:]),
                               create_missing=False) as held:
            assert_no_cutover_marker(root, data)
            # Discover the tip with a read-only driver; the final driver proves it again.
            same_release = (None, delivery.package[1], delivery.package[2])
            probe = driver_for(incoming, same_release, receipt_for(delivery.package, same_release, 0))
            engine = EnrolledCutover(probe, key, volume, reference)
            if verified_enrollment(InstalledCutover(probe, key), volume) != reference:
                raise CutoverRefusal(NOT_ADMITTED)
            if _pending_enrolled_attempt(engine, key, volume, reference) is not None:
                raise CutoverRefusal('An earlier update still requires recovery.')
            tip = enrolled_history_tip(engine, key, volume, reference)
            kind, start = _classify(delivery, delivery.package, incoming, tip)

            latest_abort = []
            receipt = _next_receipt(engine, delivery.package, start.previous, latest_abort=latest_abort)
            driver = driver_for(start.manifest, start.previous, receipt)
            engine = EnrolledCutover(driver, key, volume, reference)
            if any(os.path.lexists(path) for path in (driver.receipt,
                   driver.staged['runtime'].parent, driver.staged['controller'].parent)):
                raise CutoverRefusal(NOT_ADMITTED)
            engine.assert_normal_start_allowed()
            _assert_history_artifacts_linked(engine)
            require_clean_off(home)
            floor = missing_apps_install_floor(driver, volume, key, reference, running_issuer, start)
            if (enrolled_history_tip(engine, key, volume, reference) != tip
                    or _pending_enrolled_attempt(engine, key, volume, reference) is not None
                    or any(os.path.lexists(driver.slots[role]) or os.path.lexists(driver.old_slots[role])
                           for role in ('controller', 'viewer'))):
                raise CutoverRefusal(NOT_ADMITTED)
            observation = MissingAppsAdmission(kind, tip, tuple(delivery.package[1:]), tuple(start.previous[1:]),
                                               reference, floor, str(data), str(config))
            # The prior issuer authenticated its no-effects result. The next approval binds the
            # current contents of these same selected directories under the new attempt.
            if latest_abort and latest_abort[0] != engine._directory_scope():
                raise CutoverRefusal(NOT_ADMITTED)
            try:
                yield observation, driver, key
            finally:
                driver.held = None
