"""Execute a checked action inside the compiled official issuer."""
from contextlib import ExitStack
import ctypes
import os
import platform
import re
import secrets
import sys
import time
from installer_public_chooser import CheckResult

# Equal to ZEROOS_MACOS_FLOOR_* in native/zeroos/InstallerEntryActions.h (205 X31, checked by a test).
MACOS_FLOOR = (26, 2)


def _presenter_authority(delivery, progress_enabled=False):
    from installer_finder import _progress
    from installer_production_issuer import MacAuthority
    from installer_public_delivery import require_presenter

    class PresenterAuthority(MacAuthority):
        def progress(self, stage):
            _progress(progress_enabled, stage)

        def approve_missing_apps(self, action, pin):
            require_presenter(delivery)
            self.progress(3)
            approved = super().approve_missing_apps(action, pin)
            if approved:
                self.progress(5)
            return approved

        def fresh_capability(self):
            # The compiled journal entitlement and active login; no key is opened or created.
            native = ctypes.CDLL(None).zeroos_installer_fresh_capability
            native.argtypes = []
            native.restype = ctypes.c_int
            return native() == 1

        # B4c part (a), gate 2026-12-07 §5 (F8): the standard macOS quit request to an app of the installed
        # pair and its observation. Roles are compiled (1 zeroOS, 2 ZER0); the native side names the apps.
        def request_quit(self, role):
            if type(role) is not int or role not in (1, 2):
                return False
            native = ctypes.CDLL(None).zeroos_installer_request_quit
            native.argtypes = [ctypes.c_int]
            native.restype = ctypes.c_int
            return native(role) == 1

        def app_running(self, role):
            if type(role) is not int or role not in (1, 2):
                return False
            native = ctypes.CDLL(None).zeroos_installer_app_running
            native.argtypes = [ctypes.c_int]
            native.restype = ctypes.c_int
            return native(role) == 1

        def approve_update(self, pin):
            # 205 S3 B4a: native approval kind 3 (InstallerFreshApproveUpdate), bound to the exact
            # apps-only plan and enrollment digest. Nothing is staged before it returns 1.
            if type(pin) is not str or not re.fullmatch('[0-9a-f]{64}', pin):
                return False
            require_presenter(delivery)
            native = ctypes.CDLL(None).zeroos_installer_approve_fresh
            native.argtypes = [ctypes.c_int, ctypes.c_char_p]
            native.restype = ctypes.c_int
            self.progress(3)
            return native(3, pin.encode('ascii')) == 1

        def approve_fresh(self, action, pin):
            # The native entry offers Install, Finish and Remove approvals (InstallerEntryActions.h; Remove is
            # code 4, gate 2026-12-07-205-installer-remove §4.5).
            code = {'install': 1, 'finish': 2, 'remove': 4}.get(action)
            if code is None or type(pin) is not str or not re.fullmatch('[0-9a-f]{64}', pin):
                return False
            require_presenter(delivery)
            native = ctypes.CDLL(None).zeroos_installer_approve_fresh
            native.argtypes = [ctypes.c_int, ctypes.c_char_p]
            native.restype = ctypes.c_int
            self.progress(3)
            approved = native(code, pin.encode('ascii')) == 1
            if approved:
                # F5: a run that was approved keeps its folders; only a Decline or a refusal removes them.
                self.granted = True
                if action != 'install' or delivery._admission_stamp is None:
                    self.progress(6 if action == 'finish' else 7)
            return approved

    require_presenter(delivery)
    return PresenterAuthority()


def _admitted_runtime_descriptor(delivery):
    """Classify a freshly inventoried read-only release within the same issuer action."""
    from installer_production_issuer import _AuthenticatedEnrolledDelivery
    from installer_public_delivery import _read_only
    from installer_release_description import _parse
    from installer_runtime_package import RUNTIME, _bound_runtime_inventory, _opened, _require

    _require(type(delivery) is _AuthenticatedEnrolledDelivery and delivery._admission_stamp is not None,
             'The read-only package admission is unavailable.')
    manifest = _parse(delivery.target_manifest_bytes())
    held = delivery._held
    _require(_read_only(held) and held.package == delivery.package[0],
             'The admitted package changed.')
    # The pristine inventory already checked all bytes, names, modes, sizes and alias targets.
    # Keep the descriptor and OS checks and the runtime reader's extra alias link-count check.
    with _bound_runtime_inventory(held.package, manifest['releaseID'], manifest['runtimeInventorySha256'],
                                  legacy=True) as mapped:
        descriptor = None
        if mapped is not None:
            release, device, _, rows, descriptor = mapped
            with _opened(release, RUNTIME, directory=True, device=device) as (tree, _):
                for row in rows:
                    if row['type'] == 'symlink':
                        # The descriptor permits interpreter aliases only under bin.
                        parent, leaf = row['path'].split('/')
                        with _opened(tree, parent, directory=True, device=device) as (folder, _):
                            info = os.stat(leaf, dir_fd=folder, follow_symlinks=False)
                            _require(info.st_dev == device and info.st_nlink == 1 and
                                     os.readlink(leaf, dir_fd=folder) == row['target'],
                                     'A runtime alias differs from the signed inventory.')
    # Keep this destination's full namespace stamp after the reads, before any use.
    _require(delivery.fresh_destination_manifest() == manifest, 'The admitted manifest changed.')
    return manifest, descriptor


def _destination_runtime(delivery, runtime_memo):
    """RM5: one packaged-runtime classification per official action.

    Reused only while the same read-only admission holds (fresh_destination_manifest re-proves it on every
    call) and only for the same declared runtime. The locked publication checks still walk the packaged tree."""
    from installer_runtime_package import fresh_runtime_descriptor

    if runtime_memo and runtime_memo.get('fresh_only') and delivery._admission_stamp is not None:
        manifest, descriptor = _admitted_runtime_descriptor(delivery)
    else:
        manifest = delivery.fresh_destination_manifest()
        key = (manifest['releaseID'], manifest['runtimeInventorySha256'])
        if runtime_memo is not None and delivery._admission_stamp is not None and runtime_memo.get('key') == key:
            return manifest, runtime_memo['descriptor']
        descriptor = fresh_runtime_descriptor(delivery.package, manifest)
    if runtime_memo is not None:
        runtime_memo.clear()
        runtime_memo.update(key=(manifest['releaseID'], manifest['runtimeInventorySha256']), descriptor=descriptor)
    return manifest, descriptor


def _checked_destination(delivery, volume, authority, *, finder_guard=None, runtime_memo=None):
    import native_installation as installation
    from installer_chooser_destination import _read_destination
    from installer_fresh import FRESH_ATTEMPT
    from installer_missing_apps_admission import checked_placement_offer
    from installer_public_chooser import InstallFence, InstallerObservations, before_applications

    support = delivery.home / installation.SUPPORT
    held = delivery._held
    held.check_current()
    authority.progress(2)
    version = re.fullmatch(r'([0-9]{1,3})\.([0-9]{1,3})(?:\.[0-9]{1,3})?', platform.mac_ver()[0])
    supported = (sys.platform == 'darwin' and platform.machine() == 'arm64' and version is not None
                 and (int(version[1]), int(version[2])) >= MACOS_FLOOR)
    def present(path):
        try:
            path.lstat()
        except FileNotFoundError:
            return False
        return True
    fenced = present(support/FRESH_ATTEMPT) or present(support/'.finder-fresh-attempt.inventory.partial')
    fence = InstallFence.ABSENT
    scope = None
    if fenced:
        # Only the existing Finish owner's own read-only precondition can match the fence to this delivery
        # (chooser gate item 4). Anything unproven stays fenced; nothing is removed or converted.
        fence = InstallFence.UNVERIFIED
        if supported and present(support/FRESH_ATTEMPT):
            coordinator = None
            try:
                coordinator = _fresh_coordinator(delivery, volume, authority)
                coordinator.inspect_finish(finder_guard=finder_guard)
            except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError,
                    installation.InstallationError):
                pass
            else:
                fence = InstallFence.COMMITTED_WITHOUT_RECORD
            if fence is InstallFence.UNVERIFIED and coordinator is not None:
                # X2 (gate 2026-12-07-205-installer-remove §4.3, §4.5): only a provably unpublished fence whose
                # every item is installer-made gets the read-only Remove scope. Anything else stays fenced.
                try:
                    scope = coordinator.inspect_remove(finder_guard=finder_guard)
                except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError,
                        installation.InstallationError):
                    pass
                else:
                    fence = InstallFence.NO_PUBLICATION
    # B4c (b), F1: the same lock-free trigger as the Update entry (pending.json or an open update-apps journal).
    from installer_apps_update import interrupted_update
    observed = InstallerObservations(delivery_verified=True, platform_supported=supported, finder_busy=False,
        install_fence=fence,
        pending_recovery=present(support/'installer-cutover'/'pending.json') or interrupted_update(delivery.home) is not None,
        applications_path=str(delivery.applications),
        destination_writable=None, app_pair=None, apps_owner=None, has_installation_record=None,
        has_local_workspace=None, has_runtime_or_history=None, ports_free=None)
    early = before_applications(observed)
    if early is CheckResult.RECOVERY_REQUIRED and observed.pending_recovery is True and fence is InstallFence.ABSENT:
        # B4c (b): an interrupted Update. Check stays lock-free and only reports; the Update entry recovers.
        early = CheckResult.UPDATE_INTERRUPTED
    if early is not None:
        return early, scope if early is CheckResult.SETUP_INTERRUPTED else None
    offer = None
    def admission():
        nonlocal offer
        checked, offer = checked_placement_offer(delivery, volume, authority, delivery.running_issuer)
        return checked
    account = {'uid':os.getuid(), 'home':str(delivery.home)}
    result = _read_destination(delivery.applications_fd, observed, admission, account)
    if result is CheckResult.PARTIAL_INSTALL:
        # S5-B F3: Check names the one missing app (read-only). Nothing offers to place it.
        held.check_current()
        return result, _missing_app(delivery.applications_fd)
    if result is CheckResult.CHECK_UPDATE:
        # 205 S3: an installed pair of this login is decided only by the read-only apps-only admission.
        from installer_apps_update_admission import check_result
        result = check_result(delivery, volume, authority, delivery.running_issuer)
        if type(result) is tuple:
            # S5-C F2: the changed app's name travels to the Check reply.
            held.check_current()
            return result
    if result is CheckResult.CHECK_INSTALL:
        from installer_leftover_runtime import QUARANTINE, inspect as leftover_inspect
        authority.progress(8)
        manifest, descriptor = _destination_runtime(delivery, runtime_memo)
        if descriptor is not None and (present(support/'runtimes') or present(support/QUARANTINE)):
            # X26 (gate 2026-12-07-205-installer-remove §4.2): Remove is offered only for this package's exact
            # signed runtime; unproven leftovers keep the existing hold. Check found no ZeroOS entry here (an
            # install offer), so the row is the installer's own files (206 integration).
            try:
                found, _ = leftover_inspect(delivery.home, delivery.applications, delivery.package, manifest,
                                            volume, _policy_workspace(manifest))
            except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError,
                    installation.InstallationError):
                return CheckResult.EARLIER_FILES, None
            held.check_current()
            return CheckResult.LEFTOVER_RUNTIME, found
    held.check_current()
    return result, offer if result is CheckResult.CHECK_INSTALL_KEEP_DATA else None


def _missing_app(applications_fd):
    """S5-B F3: the name of the one app of the pair absent from /Applications, or None (read-only)."""
    import native_installation as installation
    missing = []
    for name in installation.APPS:
        try:
            os.stat(name, dir_fd=applications_fd, follow_symlinks=False)
        except FileNotFoundError:
            missing.append(name[:-len('.app')])
        except OSError:
            return None
    return missing[0] if len(missing) == 1 else None


def _policy_workspace(manifest):
    import identity_selection
    return identity_selection.validate_policy(manifest['releaseProfile']['identity'])['workspace']


_REMOVABLE = (CheckResult.LEFTOVER_RUNTIME, CheckResult.SETUP_INTERRUPTED)
# The Check results whose reply carries one checked detail: a Remove scope, or the missing app's name (S5-B).
_DETAILED = _REMOVABLE + (CheckResult.PARTIAL_INSTALL, CheckResult.INSTALLATION_CHANGED)


def _confirmed_remove(delivery, volume, authority, scope):
    """The one Remove route (gate 2026-12-07-205-installer-remove §4.5): Check's D, approval code 4, D again."""
    import native_installation as installation
    from installer_finder import single_finder_writer
    from installer_finder_remove import checked_scope
    support = delivery.home/installation.SUPPORT
    scope = checked_scope(scope)
    if not os.path.lexists(support):
        return 76
    with single_finder_writer(support) as finder_guard:
        # Step 1: the same read-only Check under the Finder mutex; its D must equal the frame's D.
        kind, seen = _checked_destination(delivery, volume, authority, finder_guard=finder_guard)
        if kind not in _REMOVABLE or seen != scope:
            return 76
        # Step 2: native approval code 4 for D, before the installation lock (a Decline writes nothing).
        if authority.approve_fresh('remove', scope) is not True:
            return 76
        # Steps 3-4: under both locks, D is recomputed with full content checks before anything is deleted.
        with installation.installation_lock(delivery.home, os.getuid()):
            if kind is CheckResult.SETUP_INTERRUPTED:
                coordinator = _fresh_coordinator(delivery, volume, authority)
                coordinator._remove_locked(coordinator._login(), approved_scope=scope)
            else:
                from installer_leftover_runtime import remove
                manifest = delivery.fresh_destination_manifest()
                remove(delivery.home, delivery.applications, delivery.package, manifest, volume,
                       _policy_workspace(manifest), scope)
    return 0


def _confirmed_install(delivery, volume, authority, *, progress_enabled=False, cancel_fd=None, fresh_only=False):
    import installer_fresh as fresh
    import native_installation as installation
    from installer_finder import single_finder_writer
    from installer_missing_apps_writer import install_missing_apps
    support = delivery.home/installation.SUPPORT
    # F5 (gate 2026-12-07-205-installer-remove §4.1): the folders this process's own mkdir made, outermost first.
    created = []
    offer = None
    cancelled = False
    runtime_memo = {'fresh_only': fresh_only}  # RM5: one classification for this Install
    try:
        if not os.path.lexists(support):
            # A clean Mac has no installer folder yet. Create it only for a checked Fresh install.
            if _checked_destination(delivery, volume, authority,
                                    runtime_memo=runtime_memo)[0] is not CheckResult.CHECK_INSTALL:
                return 9 if fresh_only else 76
            # Library and Application Support may be created here too; they are never claimed or removed.
            installation.make_owned(support.parent, os.getuid())
            _created_folder(support, volume, created)
        with single_finder_writer(support) as finder_guard:
            branch, request = _checked_destination(delivery, volume, authority, finder_guard=finder_guard,
                                                   runtime_memo=runtime_memo)
            if branch is CheckResult.CHECK_INSTALL:
                offer = _fresh_offer(delivery, volume, created)
            elif fresh_only:
                return 9  # This action must never start a keep-data install or recovery.
            elif branch is not CheckResult.CHECK_INSTALL_KEEP_DATA or request is None:
                return 76
            else:
                row = install_missing_apps(request, delivery, volume, authority, delivery.running_issuer)
                return 0 if (row['state'], row['reason'], row['stamped']) == ('committed','handoff',True) else 76
        try:
            return _fresh_install(delivery, volume, authority, offer, progress_enabled=progress_enabled,
                                  cancel_fd=cancel_fd, runtime_memo=runtime_memo)
        except fresh.InstallCancelled:
            # F6 §4.4: Cancel at P0-P4 (reversed) or a Decline. Nothing was installed.
            cancelled = True
            return 3
        except fresh.InstallStopped:
            return 6  # F6 S1: stopped after the commit, before the seal; Check offers Finish.
    finally:
        _install_cleanup(support, offer, created, volume, authority, cancelled=cancelled)


_FOLDER = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def _created_folder(path, volume, created):
    """F5: make one private folder; record it only when this process's own mkdir made it."""
    import native_installation as installation
    parent = os.open(installation.directory(path.parent), _FOLDER)
    try:
        try:
            os.mkdir(path.name, 0o700, dir_fd=parent)
        except FileExistsError:
            return  # A lost race or an existing folder is never claimed.
        child = os.open(path.name, _FOLDER, dir_fd=parent)
        try:
            created.append((path, list(volume.identity(child))))
        finally:
            os.close(child)
    finally:
        os.close(parent)


def _remove_created_folder(path, identity, volume, support, guard):
    """Remove one recorded folder only while it is empty, the same folder, and still at its name."""
    import native_installation as installation
    parent = guard if path.parent == support else os.open(installation.directory(path.parent), _FOLDER)
    try:
        child = os.open(path.name, _FOLDER, dir_fd=parent)
        try:
            info = os.fstat(child)
            if (list(volume.identity(child)) != identity or os.listdir(child)
                    or not os.path.samestat(info, os.stat(path.name, dir_fd=parent, follow_symlinks=False))
                    or (path == support and not os.path.samestat(info, os.fstat(guard)))):
                return
            os.rmdir(path.name, dir_fd=parent)
            os.fsync(parent)
            if path.name in os.listdir(parent):
                raise ValueError('The installer folder was not removed.')
        finally:
            os.close(child)
    finally:
        if parent != guard:
            os.close(parent)


def _install_cleanup(support, offer, created, volume, authority, *, cancelled=False):
    """One Finder-mutex acquisition: this attempt's offer, then (no approval given) its own empty folders.

    The coordinator consumes the offer after approval. Any other outcome leaves none behind; a different
    offer is never removed here, and cleanup never changes the reported outcome. Under the Finder mutex no
    other Install can replace the offer between the compare and the unlink (R-CI note 3). If another Finder
    action holds it, the stale offer and the folders stay (fails closed). F6 (gate 2026-12-07-205-install-cancel
    §4.3): after a completed cancel-reverse (``cancelled``) the run's own folders go too, still only when empty.
    """
    import installer_fresh as fresh
    from installer_finder import single_finder_writer
    folders = [] if getattr(authority, 'granted', False) and not cancelled else list(reversed(created))
    if offer is None and not folders:
        return
    try:
        with single_finder_writer(support) as guard:
            if offer is not None:
                fresh.remove_if(*offer)
            for path, identity in folders:
                _remove_created_folder(path, identity, volume, support, guard)
    except (OSError, ValueError):
        pass


def _confirmed_update(delivery, volume, authority, *, progress_enabled=False, cancel_fd=None, report=None):
    """205 S3 B4a: the apps-only Update under the Finder writer mutex. Check results grant nothing.

    B4c (b), gate 2026-12-07 §5 step 1: before Check, this installer recovers an interrupted apps-only
    attempt it owns (its pins are the attempt's target), under the full lock set and before any
    approval. A ``pending.json`` outcome ends this entry (clean OFF, nothing starts); an attempt that
    left only an open journal and ends restored continues to the ordinary Check and Update. With zeroOS
    running over an open journal (no pending.json) the recovery runs after the quit and the wait (F1).

    B4c part (a): Update click -> quit request -> capped wait for clean OFF -> locks (and the other apps'
    quit) -> Touch ID. ``report(state, installer)`` receives the closed outcome state of a text (TEXTS, or
    ``foreign-recovery`` with the installer's name) for the presenter.
    """
    import native_installation as installation
    from installer_apps_update import (FOREIGN_RECOVERY, IN_USE, NOT_CHANGED, RESTORED, STATES, close_zeroos,
                                       interrupted_update, recover_interrupted_update, refused_attempt,
                                       run_apps_update)
    from installer_finder import single_finder_writer
    support = delivery.home/installation.SUPPORT
    if not os.path.lexists(support):
        return NOT_CHANGED

    def tell(state, installer=None):
        if report is not None:
            report(state, installer)

    def settled(recovered):
        status, detail = recovered
        if status == FOREIGN_RECOVERY:
            tell('foreign-recovery', detail)
        elif detail in STATES:
            tell(STATES[detail])
        return status

    with single_finder_writer(support) as finder_guard:
        deferred = False
        recovered = recover_interrupted_update(delivery, volume, authority)
        if recovered is not None:
            if recovered == (NOT_CHANGED, IN_USE) and interrupted_update(delivery.home) == 'journal':
                deferred = True  # F1: zeroOS runs over an open journal; recover after the quit and the wait.
            elif tuple(recovered) != (RESTORED, 'journal'):
                return settled(recovered)
        def offered():
            # Only the locked admission offers an Update; a Check result is never a permission.
            return _checked_destination(delivery, volume, authority, finder_guard=finder_guard)[0] in (
                CheckResult.CHECK_APPS_UPDATE, CheckResult.CHECK_APPS_UPDATE_RUNNING)
        if deferred:
            # Review R1: another installer's attempt (or one recovery cannot use) refuses before the quit.
            refused = refused_attempt(delivery, volume, authority)
            if refused is not None:
                return settled(refused)
        elif not offered():
            return NOT_CHANGED
        asked = []
        text = close_zeroos(delivery.home, authority, asked=asked)
        if text is not None:
            tell(STATES[text])
            return NOT_CHANGED
        if deferred:
            recovered = recover_interrupted_update(delivery, volume, authority)
            if recovered is not None and tuple(recovered) != (RESTORED, 'journal'):
                return settled(recovered)
            if not offered():  # Review R2: the deferred path never skips Check (floor, Fresh fence, held check).
                return NOT_CHANGED
        progress = _update_progress(cancel_fd, progress_enabled)
        # A session that was asked to quit already proved its clean marker in close_zeroos; the asked app is
        # waited for under the locks, never asked twice (review R3).
        return run_apps_update(delivery, volume, authority, delivery.running_issuer, progress=progress,
                               report=report, quit_sent=bool(asked))


def _outcome_reply(progress_enabled):
    """B4c: one final line after the progress bytes naming a closed outcome state (and, for another
    installer's attempt, that installer's displayable name). The native view owns the texts."""
    import json

    def reply(state, installer=None):
        if not progress_enabled:
            return
        row = {'protocol': 1, 'state': state}
        if installer is not None:
            row['installer'] = installer
        try:
            os.write(1, (json.dumps(row, separators=(',', ':'), sort_keys=True)+'\n').encode('ascii'))
        except (OSError, ValueError):
            pass  # A closed window never changes the issuer's decision.

    return reply


def _update_progress(cancel_fd, progress_enabled):
    """One byte per journal stage on stdout; the Cancel byte on the request's own stdin."""
    from installer_update_progress import OfficialUpdateProgress
    if cancel_fd is None:
        return None

    def send(data):
        if progress_enabled:
            try:
                os.write(1, data)
            except OSError:
                pass  # A closed window never changes the issuer's decision.

    return OfficialUpdateProgress(cancel_fd, send)


def _fresh_offer(delivery, volume, created):
    """Reconstruct the one-use Check offer from this checked admission, under the Finder mutex."""
    import installer_fresh as fresh
    import native_installation as installation
    folder = delivery.home/installation.SUPPORT/'finder-fresh-offers'
    if not os.path.lexists(folder):
        _created_folder(folder, volume, created)
    path = fresh.offer_path(delivery.home, delivery.package)
    offer = {'version':1, 'token':secrets.token_hex(32), 'created':int(time.time())}
    if os.path.lexists(path):
        fresh.read_object(path)
        fresh.replace_record(path, offer)
    else:
        fresh.place_record(path, offer)
    return path, offer


def _fresh_coordinator(delivery, volume, authority, *, fresh_install=False, runtime_memo=None):
    """The reviewed Fresh coordinator over this verified delivery's package, issuer and sealed members."""
    import installer_fresh_coordinator as coordinator

    reuse_admission = fresh_install and delivery._admission_stamp is not None

    def current_manifest():
        if reuse_admission:
            return delivery.fresh_destination_manifest()
        return delivery.checked_manifest(delivery.package)

    if not reuse_admission:
        authority.progress(1)
    manifest = current_manifest()

    def reverify_payload():
        return current_manifest() == manifest

    known = {}
    if (reuse_admission and runtime_memo
            and runtime_memo.get('key') == (manifest['releaseID'], manifest['runtimeInventorySha256'])):
        # RM5: the same read-only admission already classified this exact declared runtime.
        known['runtime_descriptor'] = runtime_memo['descriptor']
    return coordinator._FreshCoordinator(delivery.home, delivery.applications, delivery.package, manifest,
                                         delivery.target_manifest_bytes(), volume, authority, reverify_payload,
                                         running_issuer=delivery.running_issuer,
                                         sealed_members=dict(delivery.sealed_members), expected_signing=delivery.signing,
                                         **known)


def _confirmed_finish(delivery, volume, authority):
    """Finish an interrupted Fresh install through its existing owner; never remove, convert or retry."""
    import native_installation as installation
    from installer_finder import single_finder_writer
    support = delivery.home/installation.SUPPORT
    if not os.path.lexists(support):
        return 76
    with single_finder_writer(support) as finder_guard:
        if _checked_destination(delivery, volume, authority, finder_guard=finder_guard)[0] is not CheckResult.INSTALL_RECORD_MISSING:
            return 76
    # The owner re-takes the Finder mutex, repeats the same snapshot, re-verifies the package and asks
    # for the native Finish approval before it seals. Every refusal leaves the fence in place.
    _fresh_coordinator(delivery, volume, authority).finish()
    return 0


def _fresh_install(delivery, volume, authority, offer, *, progress_enabled=False, cancel_fd=None, runtime_memo=None):
    """Run the reviewed Fresh coordinator; it repeats admission under its locks and asks for approval.

    The caller's cleanup (_install_cleanup) removes the offer afterwards under one Finder-mutex acquisition.
    F6: ``cancel_fd`` is the Install request pipe's private duplicate (installer_unified_entry)."""
    _, record = offer
    options = {} if cancel_fd is None else {'cancel_fd': cancel_fd}
    _fresh_coordinator(delivery, volume, authority, fresh_install=True, runtime_memo=runtime_memo).install(
        record['token'], progress_enabled=progress_enabled, **options)
    return 0


def _official_action(action, members, signing, *, progress_enabled=False, cancel_fd=None, scope=None,
                     fresh_only=False):
    from installer_finder import _progress
    import native_installation as installation
    from installer_finder import single_finder_writer
    from installer_public_delivery import verified_enrolled_delivery
    from installer_volume_identity import system_data_volume
    delivery_verified = False
    try:
        _progress(progress_enabled, 1)
        with system_data_volume() as volume, verified_enrolled_delivery(
                signing, members, volume, fresh_only=fresh_only and action == '--finder-install') as delivery:
            authority = _presenter_authority(delivery, progress_enabled)
            delivery_verified = True
            if action == '--finder-install':
                return _confirmed_install(delivery, volume, authority, progress_enabled=progress_enabled,
                                          cancel_fd=cancel_fd, fresh_only=fresh_only)
            if action == '--finder-finish':
                return _confirmed_finish(delivery, volume, authority)
            if action == '--finder-remove':
                return _confirmed_remove(delivery, volume, authority, scope)
            if action == '--finder-update':
                return _confirmed_update(delivery, volume, authority, progress_enabled=progress_enabled,
                                         cancel_fd=cancel_fd, report=_outcome_reply(progress_enabled))
            with ExitStack() as guard:
                finder_guard = None
                support = delivery.home/installation.SUPPORT
                try:
                    # Check is read-only. Without an installer folder there is no writer to wait for.
                    if os.path.lexists(support):
                        try:
                            finder_guard = guard.enter_context(single_finder_writer(support))
                        except BlockingIOError:
                            return CheckResult.FINDER_BUSY
                    result, scope = _checked_destination(delivery, volume, authority, finder_guard=finder_guard)
                except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError,
                        installation.InstallationError):
                    # S5-B P7: the delivery was verified; a later read-only inspection failed. If the held
                    # delivery no longer verifies, this raises and Check stays a delivery failure.
                    delivery._held.check_current()
                    return CheckResult.INSPECTION_UNAVAILABLE
                # Only the two Remove states carry their read-only scope D to the Check reply (§4.5); a partial
                # installation carries the missing app's name (S5-B), a changed one the changed app's (S5-C).
                return (result, scope) if result in _DETAILED and scope is not None else result
    except BlockingIOError:
        return CheckResult.FINDER_BUSY if action == '--finder-check' else 76
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, AttributeError, installation.InstallationError):
        if fresh_only and not delivery_verified:
            return 10  # The Install window can report a failed verification without silently running Check.
        return CheckResult.DELIVERY_UNVERIFIED if action == '--finder-check' else 76
