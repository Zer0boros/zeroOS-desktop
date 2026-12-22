"""The public apps-only Update route (205 gate 2026-12-06, S3 B4a).

The verified official issuer reaches this only through ``--finder-update`` under the Finder writer
mutex. The route repeats the read-only admission under the exclusive installation, identity and
launcher locks (never the lock-free Check read), binds the native approval (kind 3) to the exact
apps-only plan and enrollment, stages the target apps and AI runtime only after that approval and
then runs the enrolled apps-only engine, which ends at clean OFF in every outcome.
"""
import os
from pathlib import Path
import re
import time
import uuid

import native_installation as installer
from installer_apps_update_admission import installation_in_use
from installer_maintenance_engine import TERMINAL, TX, CutoverRefusal, canonical, digest

# Exit status of the issuer for --finder-update. Only 0 means the new version is selected.
DONE = 0
RESTORED = 3          # aborted or rolled back: the previous version is selected, clean OFF
RECOVERY_REQUIRED = 4  # a journal exists and its outcome could not be read as a settled row
NOT_CHANGED = 76      # refused, declined or cancelled before any app or runtime move (no journal)

FOREIGN_RECOVERY = 5   # another installer's interrupted attempt: only the installer it names may finish it

REFUSAL = 'The update could not be verified. Nothing was changed.'
IN_USE = 'zeroOS is in use. Quit zeroOS, then click Update again. Nothing was changed.'

# B4c part (a), gate 2026-12-07 §5 steps 4-6: the standard macOS quit request and its capped wait.
ZEROOS_APP, ZER0_APP = 1, 2   # compiled roles of the native exports (InstallerEntry.m), never a target
QUIT_CAP = 180
STILL_CLOSING = ('zeroOS is still closing or did not close. When it has closed, click Update again. '
                 'Nothing was changed.')
NOT_CLEAN = ('zeroOS did not shut down cleanly. Open zeroOS to finish its recovery, then click Update again. '
             'Nothing was changed.')
QUIT_ZEROOS = 'Quit zeroOS, then click Update again. Nothing was changed.'
QUIT_ZER0 = 'Quit ZER0, then click Update again. Nothing was changed.'
# Orphaned launcher (a5 RED: the browser Shutdown needs the native session): the lead's fallback text.
RESTART = ('Restart this computer. Then open zeroOS, click Start, wait until it is ready, quit it, and click Update '
           'again. Nothing was changed.')
# The closed outcome states of --finder-update that carry a text (the native view owns the same strings).
TEXTS = {'in-use': IN_USE, 'still-closing': STILL_CLOSING, 'not-clean': NOT_CLEAN, 'quit-zeroos': QUIT_ZEROOS,
         'quit-zer0': QUIT_ZER0, 'restart': RESTART}
STATES = {text: state for state, text in TEXTS.items()}
_clock = time.monotonic
_sleep = time.sleep


def foreign_recovery_message(name):
    """The refusal of any installer other than the interrupted attempt's own (gate 2026-12-07 §5, (iii), F10).

    ``name`` is ``attempt_installer_name``: display only; it never decides anything (the pins do).
    """
    return ('Open the zeroOS {0} installer to finish the interrupted update. If you no longer have it, '
            'download zeroOS {0} again from the place you got it.').format(name)


def attempt_installer_name(home, scope):
    """``<version> (build <N>)`` of the installer that owns an interrupted attempt (lead decision, B4c-2).

    The version is the signed scope's display-only ``targetVersion``; the build number is read from the
    attempt's own kept target manifest, named by the digest the signed scope pins (``packages[0][0]``). No
    other display field exists. Without a verifiable kept manifest the version stands alone.
    """
    import json
    from installer_starting_release import _read_kept

    version = scope['targetVersion']
    try:
        raw = _read_kept(home, scope['packages'][0][0])
        build = json.loads(raw)['releaseProfile']['buildVersion'] if raw is not None else None
    except (ValueError, TypeError, KeyError, IndexError):
        build = None
    if type(build) is str and re.fullmatch(r'[1-9][0-9]{0,11}', build):
        return '{} (build {})'.format(version, build)
    return version


def supervisor_owned(home):
    """Our Supervisor owns the session: the API port's listener is this login's process running the owned Node
    of a zeroOS release in this home (observe_listener: passive metadata, no connection, no signal)."""
    from doctor_ready import ObservationError, observe_listener
    from installer_production_issuer import PORTS
    try:
        listener = observe_listener(PORTS[2])
    except ObservationError:
        return False
    try:
        executable = Path(os.path.realpath(listener['executable']))
        releases = Path(os.path.realpath(home/installer.SUPPORT/'releases'))
    except (OSError, ValueError, TypeError, KeyError):
        return False
    return (listener.get('uid') == os.getuid() and executable.parts[-4:] == ('runtime', 'node', 'bin', 'node')
            and len(executable.parts) == len(releases.parts) + 5 and executable.parents[4] == releases)


def services_quiet():
    """The Supervisor ports are closed (the issuer's existing quiet check)."""
    from installer_launcher_handoff import listener_absent
    from installer_production_issuer import PORTS
    return all(listener_absent(port) for port in PORTS)


def marker_clean(home):
    """The existing clean-OFF check (driver.stop's): last-session.json schema 1, state clean."""
    import restore_promotion
    try:
        restore_promotion.require_clean_off(home)
    except Exception:
        return False
    return True


def _app_running(authority, role):
    check = getattr(authority, 'app_running', None)
    return check is not None and check(role) is True


def _request_quit(authority, role):
    authority.request_quit(role)


def close_zeroos(home, authority, *, asked=None):
    """Steps 4-5 (after the Update click, before the locks): ask a running zeroOS to quit, wait for clean OFF.

    Only when our Supervisor owns the session (the installation lock is held and the API listener is ours)
    does the zeroOS app get the standard macOS quit request, once; the app runs its own quit path and its
    own alerts. Setup, Recovery or an export (lock held, no Supervisor) or a foreign listener get no request.
    The wait observes only (no lock is taken): lock free, ports closed and the clean marker. Returns None
    when zeroOS is OFF, else the text that ends this Update with nothing changed. Never a forced quit.
    ``asked`` (a list) records the role asked, so step 6 waits for it instead of asking again (review R3).
    """
    if not installation_in_use(home):
        return None
    if not supervisor_owned(home):
        return IN_USE
    if not _app_running(authority, ZEROOS_APP):
        return RESTART  # An orphaned launcher: no quit, no wait (§5).
    _request_quit(authority, ZEROOS_APP)
    if asked is not None:
        asked.append(ZEROOS_APP)
    deadline = _clock() + QUIT_CAP
    while True:
        if not installation_in_use(home):
            if services_quiet():
                return None if marker_clean(home) else NOT_CLEAN
        elif not _app_running(authority, ZEROOS_APP) and installation_in_use(home):
            return RESTART  # The app left without its launcher's clean stop.
        if _clock() >= deadline:
            return STILL_CLOSING
        _sleep(1)


def close_other_apps(home, authority, *, quit_sent=False):
    """Step 6, under the held locks before Touch ID: ask an idle zeroOS app and ZER0 to quit, one request
    each, capped wait each. An app still open is named. After any quit request the marker must be clean.
    ``quit_sent``: the zeroOS app was already asked in this click (close_zeroos); it is waited for (capped),
    never asked again (one quit request per app per click, review R3)."""
    asked = quit_sent
    for role, text in ((ZEROOS_APP, QUIT_ZEROOS), (ZER0_APP, QUIT_ZER0)):
        if not _app_running(authority, role):
            continue
        if not (quit_sent and role == ZEROOS_APP):
            _request_quit(authority, role)
        asked = True
        deadline = _clock() + QUIT_CAP
        while _app_running(authority, role):
            if _clock() >= deadline:
                return text
            _sleep(1)
    if asked and not marker_clean(home):
        return NOT_CLEAN
    return None


def _driver_type():
    from installer_production_issuer import InstalledDriver

    class AppsUpdateDriver(InstalledDriver):
        """The production InstalledDriver bound to the verified delivery (as the missing-apps driver)."""

        def __init__(self, delivery, *args, **kwargs):
            self.delivery = delivery
            super().__init__(*args, **kwargs)

        def verify_offer(self, target):
            if target != self.new_hash or self.delivery.checked_manifest(self.request.incoming) != self.incoming:
                raise CutoverRefusal(REFUSAL)

    return AppsUpdateDriver


def retire_settled_partials(engine, support, volume, *, keep=()):
    """Remove ``runtimes/mlx/.partial-<tx>`` left by a settled (terminal, authenticated) apps-only attempt.

    A partial is retired only when its transaction has an authenticated terminal journal and is not
    pending, and the folder is the very one its v4 scope recorded (file IDs), so a later rename or a
    substituted folder is kept. B4a-1(b): a partial of a transaction with no journal (no scope, or a scope
    that passes ``assert_abandoned_preparation``) is retired too; the caller holds the exclusive
    installation lock and the Finder writer mutex. Anything unsettled or unverifiable stays. Returns the
    names removed.
    """
    from installer_apps_runtime import _digest_parent, _member, partial_name
    from installer_production_issuer import _verified_scope
    from installer_retention import _remove
    from installer_maintenance_engine import assert_no_cutover_marker, read_object

    removed = []
    pending = None
    try:
        pending = read_object(engine.pending)['transaction']
    except (FileNotFoundError, KeyError, TypeError, ValueError):
        pass
    with _digest_parent(support, volume) as (parent, device, parent_id):
        for name in sorted(os.listdir(parent)):
            if not name.startswith('.partial-'):
                continue
            tx = name[len('.partial-'):]
            if not TX.fullmatch(tx) or name != partial_name(tx) or tx in keep or tx == pending:
                continue
            scope_path, journal = engine.history/(tx+'.scope'), engine._path(tx)
            if not os.path.lexists(journal):
                # B4a-1(b): no journal means no effect started. Under the exclusive installation lock and the
                # Finder writer mutex no writer is active, so a copy with no scope, or with an abandoned
                # preparation scope, is residue of an interrupted or refused attempt.
                try:
                    # Never while any attempt is pending: its own residue is its recovery's.
                    assert_no_cutover_marker(engine.root, engine.data)
                    if os.path.lexists(scope_path):
                        engine.assert_abandoned_preparation(tx)
                    if _member(parent, name, volume) is None:
                        continue
                except (OSError, ValueError, TypeError, KeyError, CutoverRefusal):
                    continue
                _remove(parent, name, device)
                os.fsync(parent)
                removed.append(name)
                continue
            try:
                row, plan, _ = engine.read_history_journal(tx)
                scope = _verified_scope(read_object(scope_path), tx, engine.scope_key, allow_apps_only=True)
            except (OSError, ValueError, TypeError, KeyError, CutoverRefusal):
                continue
            target = scope['runtime']['target'] if scope.get('schema') == 4 else None
            if (plan.action != 'update-apps' or row['events'][-1] not in TERMINAL or target is None
                    or [target['volumeUUID'], target['parentFileID']] != parent_id
                    or _member(parent, name, volume) != [target['volumeUUID'], target['digestFileID']]):
                continue
            _remove(parent, name, device)
            os.fsync(parent)
            removed.append(name)
    return removed


def _outcome(row):
    state = row.get('state') if isinstance(row, dict) else None
    # A recovered commit reports committed-offline: committed, nothing started (the gate's "new pair OFF").
    if state in ('committed', 'committed-offline'):
        return DONE
    if state in ('aborted', 'rolled-back'):
        return RESTORED
    return RECOVERY_REQUIRED


def _unjournaled(engine, driver, support, volume, stages):
    """B4a-1(a): settle a failure after the approval. Called under the held exclusive locks.

    Without a journal and without a pending record naming this attempt, no app or runtime moved: the
    attempt's own stage folders and private runtime copy are removed and the result is NOT_CHANGED.
    With a journal, its own outcome decides. RECOVERY_REQUIRED only when that cannot be read.
    """
    from installer_apps_runtime import discard_partial, discard_stage
    from installer_maintenance_engine import read_object

    tx = driver.tx
    try:
        if os.path.lexists(engine._path(tx)):
            return _outcome(engine.report(tx))
        if os.path.lexists(engine.pending) and read_object(engine.pending).get('transaction') == tx:
            return RECOVERY_REQUIRED
    except Exception:
        return RECOVERY_REQUIRED
    # Anything that cannot be removed stays unselected; a later Update retires a partial with no journal.
    for path, identity in reversed(tuple(stages)):
        try:
            discard_stage(path, identity, volume)
        except Exception:
            pass
    try:
        discard_partial(support, tx, volume)
    except Exception:
        pass
    return NOT_CHANGED


def interrupted_update(home):
    """Lock-free trigger of recovery on entry (gate 2026-12-07 §5 step 1, F1). Reads no key; decides nothing.

    Returns 'pending' when ``pending.json`` exists (lexists only, as the launcher), 'journal' when the
    history holds an apps-only journal whose last event is not terminal, else None. The recovery itself
    re-reads everything under the locks and the journal and scope MACs.
    """
    from installer_enrolled_cutover import complete_layout, layout
    from installer_maintenance_engine import read_object

    root = home/installer.SUPPORT/'installer-cutover'
    if os.path.lexists(root/'pending.json'):
        return 'pending'
    if not complete_layout(root):
        return None
    history = layout(root)/'maintenance-history'
    try:
        names = os.listdir(history)
    except FileNotFoundError:
        return None
    for name in names:
        stem, dot, suffix = name.partition('.')
        if suffix != 'json' or not TX.fullmatch(stem):
            continue
        try:
            row = read_object(history/name)
            if row['plan']['action'] == 'update-apps' and row['events'][-1] not in TERMINAL:
                return 'journal'
        except (OSError, ValueError, TypeError, KeyError, IndexError):
            return 'journal'  # Unreadable: the locked recovery decides (and refuses unless authenticated).
    return None


def _attempt_scope(delivery, volume, authority, trigger):
    """The interrupted attempt's MAC-verified scope, read with the receipt key. Returns ``(found, refusal)``:
    ``found`` is ``(key, reference, tx, scope)`` when this installer's pins are the attempt's target pins, else
    ``refusal`` is ``(status, detail)``: RECOVERY_REQUIRED for anything that is not one verifiable apps-only
    attempt, FOREIGN_RECOVERY (with the attempt installer's name) for other pins. Reads only; writes nothing."""
    from installer_enrolled_cutover import derived_key, layout
    from installer_enrollment import read_enrollment
    from installer_maintenance_engine import read_object
    from installer_update_scope import _verified_scope, read_enrolled_scope

    root = delivery.home/installer.SUPPORT/'installer-cutover'
    key = authority.receipt_key(create=False)
    body, _ = read_enrollment(root, key, volume)
    reference = digest(canonical(body))
    history = layout(root)/'maintenance-history'
    if trigger == 'pending':
        tx = read_object(root/'pending.json')['transaction']
    else:
        open_ids = [name[:-5] for name in os.listdir(history)
                    if name.endswith('.json') and TX.fullmatch(name[:-5])
                    and read_object(history/name)['events'][-1] not in TERMINAL]
        if len(open_ids) != 1:
            return None, (RECOVERY_REQUIRED, trigger)
        tx = open_ids[0]
    scope_key = derived_key(key, volume, root, reference, 'scope')
    scope = read_enrolled_scope(history, TX.fullmatch(tx).group(0), scope_key,
                                allow_missing_apps=True, allow_apps_only=True)
    if scope.action != 'update-apps':
        return None, (RECOVERY_REQUIRED, trigger)  # A legacy record keeps its own recovery owner.
    row = _verified_scope(read_object(history/(tx+'.scope')), tx, scope_key, allow_apps_only=True)
    if tuple(scope.incoming_pins) != tuple(delivery.package[1:]):
        # Newer, older or same build with other pins: refuse before any effect (gate (iii)).
        return None, (FOREIGN_RECOVERY, attempt_installer_name(delivery.home, row))
    return (key, reference, tx, scope), None


def refused_attempt(delivery, volume, authority):
    """B4c review R1 (gate 2026-12-07 §5 (iii)): with zeroOS running over an open journal the recovery is
    deferred until after the quit; this lock-free, read-only check runs BEFORE the quit request, so any other
    installer (or an attempt the recovery cannot use) refuses before any effect. None when this installer owns
    the attempt (or nothing is interrupted); else ``(status, detail)`` as ``recover_interrupted_update``."""
    trigger = interrupted_update(delivery.home)
    if trigger is None:
        return None
    try:
        return _attempt_scope(delivery, volume, authority, trigger)[1]
    except Exception:
        return RECOVERY_REQUIRED, trigger


def recover_interrupted_update(delivery, volume, authority, *, held=None):
    """Recovery on entry of the incoming installer's Finder Update route (gate 2026-12-07 (b)).

    Under the Finder writer mutex (the caller's) and the full installation lock set, before any
    Check, approval or Touch ID. Returns None when nothing is interrupted, else ``(status, trigger)``:
    the engine's own outcome (DONE, RESTORED) at clean OFF, NOT_CHANGED when the locks are in use
    (zeroOS or Setup, Recovery or an export holds them), FOREIGN_RECOVERY (with its message) when
    this installer's pins are not the attempt's target pins, RECOVERY_REQUIRED for anything that is
    not a verifiable apps-only attempt (a legacy record keeps --installed-cutover). Nothing starts.
    """
    from contextlib import ExitStack
    from installer_cutover import SignedUpdateRequest
    from installer_enrolled_cutover import EnrolledAppsOnlyCutover
    from installer_enrollment import verified_enrollment
    from installer_production_issuer import (InstalledCutover, _kept_start, installation_lock_paths,
                                             lock_descriptions)

    trigger = interrupted_update(delivery.home)
    if trigger is None:
        return None
    support = delivery.home/installer.SUPPORT
    try:
        with ExitStack() as stack:
            primary = held if held is not None else stack.enter_context(
                lock_descriptions((support/'installation.lock',), create_missing=False))
            found, refusal = _attempt_scope(delivery, volume, authority, trigger)
            if refusal is not None:
                return refusal
            key, reference, tx, scope = found
            incoming = delivery.checked_manifest(delivery.package)
            prior = _kept_start(delivery.home, scope.prior_pins[0])
            request = SignedUpdateRequest('update', str(uuid.UUID(hex=tx))+'.json', delivery.package,
                                          (None, *scope.prior_pins), schema=3)
            selection = {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}
            paths = installation_lock_paths(support, Path(scope.config), Path(scope.data))
            locks = held if held is not None else stack.enter_context(lock_descriptions(
                paths, retained=primary, legacy_launchers=set(paths[3:]), create_missing=False))
            driver = _driver_type()(delivery, request, delivery.home, delivery.applications, incoming, prior,
                                    selection, authority, key, expected_signing=delivery.signing)
            driver.held = locks
            try:
                if verified_enrollment(InstalledCutover(driver, key), volume) != reference:
                    return RECOVERY_REQUIRED, trigger
                driver.use_enrolled_records(key, volume, reference)
                engine = EnrolledAppsOnlyCutover(driver, key, volume, reference)
                return _outcome(engine.recover(tx)), trigger
            finally:
                driver.held = None
    except BlockingIOError:
        return NOT_CHANGED, IN_USE
    except Exception:
        return RECOVERY_REQUIRED, trigger


def run_apps_update(delivery, volume, authority, running_issuer, *, progress=None, report=None, quit_sent=False):
    """Admit again under the exclusive locks, approve, stage and run. Returns an exit status above."""
    from installer_apps_update_admission import ELIGIBLE, _admit

    def under_locks(observed, probe, key, reference, held):
        if observed.kind != ELIGIBLE:
            return NOT_CHANGED
        # Step 6: the held locks keep Setup, Recovery and an export from starting while the apps close.
        text = close_other_apps(delivery.home, authority, quit_sent=quit_sent)
        if text is not None:
            if report is not None:
                report(STATES[text], None)
            return NOT_CHANGED
        return _approved_run(delivery, volume, authority, observed, probe, key, reference, held, progress)

    try:
        result = _admit(delivery, volume, authority, running_issuer, then=under_locks)
    except BlockingIOError:
        # zeroOS or another installer holds the locks (a6). The Update never uses the lock-free read.
        if report is not None:
            report('in-use', None)
        return NOT_CHANGED
    # Up to date or newer: an observation, never an action.
    return result if type(result) is int else NOT_CHANGED


def _approved_run(delivery, volume, authority, observed, probe, key, reference, held, progress):
    from installer_cutover import SignedUpdateRequest
    from installer_enrolled_cutover import EnrolledAppsOnlyCutover, layout
    from installer_enrollment import EnrollmentApproval
    from installer_maintenance_engine import Plan
    from installer_production_issuer import _stage_approved_update, lock_descriptions

    request = SignedUpdateRequest('update', str(uuid.uuid4())+'.json', delivery.package,
                                  (None, *observed.previous), schema=3)
    selection = {'data': observed.data, 'config': observed.config, 'zvid': [False, None]}
    driver = _driver_type()(delivery, request, delivery.home, delivery.applications, probe.incoming, probe.prior,
                            selection, authority, key, expected_signing=delivery.signing)
    driver.held = held
    plan = Plan(driver.tx, driver.old_hash, driver.new_hash, **driver.facts(previous=True), migration_bytes=0,
                action='update-apps')
    plan.validate_update_apps()
    approved_plan = EnrollmentApproval(plan.__dict__, reference)
    pin = digest(canonical(approved_plan.__dict__))
    # Native approval kind 3. A decline leaves apps, runtime, control storage, data and config unchanged.
    if not authority.approve_update(pin):
        return NOT_CHANGED
    if progress is not None and progress.poll():
        return NOT_CHANGED
    # Control storage is created only after the approval (as the legacy enrolled update does).
    layout(driver.root, create=True)
    driver.use_enrolled_records(key, volume, reference)
    engine = EnrolledAppsOnlyCutover(driver, key, volume, reference)
    support = delivery.home/installer.SUPPORT
    stages = ()
    try:
        engine.assert_normal_start_allowed()
        try:
            retire_settled_partials(engine, support, volume)
        except Exception:
            pass  # Housekeeping never decides the update.
        stages = _stage_approved_update(driver, plan, reference, pin, action='update-apps') or ()
        # The AI runtime copy is the engine's own step after its approval check (review F1).
        driver.retained.mkdir(mode=0o700)
        staged_runtime = driver.staged['runtime']/'.zeroos-runtime'
        staged_runtime.mkdir(mode=0o700, exist_ok=True)
        stage_lock = staged_runtime/'launcher.lock'
    except Exception:
        return _unjournaled(engine, driver, support, volume, stages)
    legacy = {path for path in held if Path(path).name == 'launcher.lock'}

    class Approved:
        def confirm(self, candidate):
            if candidate != plan or pin != digest(canonical(approved_plan.__dict__)):
                raise CutoverRefusal(REFUSAL)
            return pin

    with lock_descriptions((*held, stage_lock), retained=held, legacy_launchers=legacy) as all_locks:
        driver.held = all_locks
        try:
            engine.update_progress = progress
            try:
                row = engine.run(plan, None, Approved())
            except Exception:
                return _unjournaled(engine, driver, support, volume, stages)
            try:
                from installer_release_payloads import post_success
                post_success(engine, key, volume, reference, delivery.applications, delivery.home, row)
            except Exception:
                pass
            try:
                retire_settled_partials(engine, support, volume)
            except Exception:
                pass
            return _outcome(row)
        finally:
            if driver.api is not None or driver.controller is not None:
                driver.retire()
