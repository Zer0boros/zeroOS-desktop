"""Apply an independently pinned zeroOS/ZER0 pair on the local Mac.

Fresh setup checks the incoming executables before starting the lifecycle.
The maintenance issuer owns signed update publication, startup and recovery.
"""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid

import installer_transaction as transaction
from installer_startup import StartupFailure, check_release as check_startup
from installer_rollback_backup import ROLLBACK_BACKUP_69194, RollbackBackupRefusal, require_69194_backup
from installer_update_policy import LIVE_UPDATES_ENABLED, allows_scoped_update, grant_path
from installer_zvid import ZVID_APP, ZVidError, ZVidInstallRefusal, parse_zvid_release, supports_zvid, verify_installed_zvid_bundle
import native_installation as installer
from restore_promotion import PromotionError


# 206 (Owner L310): the FAQ on the zeroOS GitHub page; add its address here once it is public.
SEE_FAQ = ' See the zeroOS FAQ on GitHub.'
ORDER = ('inventory', 'runtime', 'viewer', 'controller')
APPS_TO_RETAIN = ('controller', 'viewer')


class RecordedFailure(ValueError):
    """The receipt is a fixed UUID basename, never a raw exception or path."""
    def __init__(self, path, report=None, *, explanation=None):
        super().__init__(path.name)
        self.path = path
        self.report = report
        self.explanation = explanation


class SignedUpdateFailure(RecordedFailure):
    """Describe the observed attempt without guessing which version is safe to launch now."""
    def __init__(self, path, report, *, explanation=None):
        messages = {
            'outcome-unverified': 'The installer could not confirm how this update ended. Keep zeroOS closed. If the installer is still running, let it finish.',
            'committed-offline': 'The installer recorded the update, but zeroOS was offline at the final check.',
            'committed-recovery-required': 'The installer recorded the update but could not verify the final installation. Keep zeroOS closed.',
            'rolled-back': 'The installer recorded that this update was rolled back.',
            'rolled-back-offline': 'The installer recorded that this update was rolled back and zeroOS was offline.',
            'recovery-required': 'This update needs recovery. Keep zeroOS closed.',
        }
        if explanation is None:
            if report.get('state') == 'not-started':
                explanation = report['message']
            else:
                reason = messages.get(report.get('state'), 'The installer could not confirm a successful update.')
                explanation = reason + ' Before trying another update, keep this receipt number.' + SEE_FAQ
        super().__init__(path, report, explanation=explanation)


class LiveUpdateDisabled(ValueError):
    pass


def _history(home):
    return Path(home)/installer.SUPPORT/'installer-history'


def _receipt(history, name):
    if not transaction.RECEIPT_NAME.fullmatch(name):
        raise ValueError('Choose an installer receipt by its displayed name.')
    return history/name


def _private_history(home):
    history = _history(home)
    history.mkdir(mode=0o700, exist_ok=True)
    info = installer.directory(history).lstat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError('Installer history must be private to this computer account.')
    return history


def _build(manifest):
    version = manifest['releaseProfile']['buildVersion']
    if not re.fullmatch(r'[1-9][0-9]{0,11}', version):
        raise ValueError('The release has an unsupported build number.')
    return int(version)


def _open_package(package, *, sealed_members=None):
    path, digest, helper = package
    options = {} if sealed_members is None else {'sealed_members': sealed_members}
    value = installer.verify_package(path, digest, helper, **options)
    profile = value['releaseProfile']
    if (profile.get('schema') != 3 or not installer.installable_profile(profile)
            or not value.get('localSigning')):
        raise ValueError('Use a signed production pair made for this computer account.')
    return value


def require_unmapped_fresh_package(package, manifest):
    """Refuse mapped input before any owner that can only record an older Fresh receipt."""
    from installer_runtime_package import require_legacy_fresh_receipt

    require_legacy_fresh_receipt(package[0], manifest['releaseID'], manifest['runtimeInventorySha256'])


def _selection_anchor(runtime, *, update, lock_stack=None, fresh_volume=None):
    """Bind the owner selection. Unified Fresh uses durable Data volume identities."""
    if update and fresh_volume is not None:
        raise ValueError('A Fresh selection anchor cannot authorize Update.')
    import identity_selection
    from restore_promotion import require_clean_off
    before = identity_selection._selected
    try:
        selected = identity_selection.select(runtime)
        if selected.get('mode') != 'production-required' or selected.get('scope') != 'production':
            raise ValueError('The release lacks a production data binding.')
        from qualification import real
        config = real(selected['configurationDirectory'], selected['uid'], 'directory')
        root = Path(selected['root'])
        if lock_stack is not None:
            from private_connection_offline import take
            real(root.parent, selected['uid'], 'directory')
            held = []
            try:
                take(config/'identity-maintenance.lock', selected['uid'], True, held)
                take(root.parent/'.zeroos-promotion.lock', selected['uid'], True, held)
            finally:
                for fd in held:
                    lock_stack.callback(os.close, fd)
            if identity_selection.select(runtime) != selected:
                raise ValueError('The selected data changed while locking the installation.')
        store = real(root/'identity/store.json', selected['uid'], 'file')
        if store.stat().st_size > 64 * 1024 * 1024:
            raise ValueError('The selected Identity store exceeds the observation limit.')
        selected_identity = installer.sha(store)
        if update:
            marker = require_clean_off(selected['home'])['sha256']
        else:
            # Fresh setup owns creation of the virgin selected root. A previously run
            # root must go through the existing adoption and restore owners instead.
            from portable_restore import stopped_environment
            environment = stopped_environment(config, Path(selected['workspaceParent']), root, Path(runtime))
            if environment['kind'] != 'virgin':
                raise ValueError('Fresh installation requires an unused setup on this computer.')
            marker = None
        config_id, root_id = selected['configIdentity'], selected['rootIdentity']
        if fresh_volume is not None:
            config_file = real(config/'config.json', selected['uid'], 'file')
            config_on_volume, root_on_volume = fresh_volume.identity_at(config_file), fresh_volume.identity_at(root)
            if (not config_on_volume or not root_on_volume or not root_id
                    or config_on_volume[1] != config_id[1] or root_on_volume[1] != root_id[1]
                    or installer.sha(config_file) != selected['configSha256']):
                raise ValueError('The selected Fresh configuration or workspace changed.')
            config_id, root_id = config_on_volume, root_on_volume
        return [selected['configSha256'], config_id, root_id, selected_identity, marker]
    finally:
        identity_selection._selected = before


def _moves(slots, staged, previous, *, publish_zvid, retain_zvid):
    retained = staged['controller'].parent/'previous'
    moves = [transaction.Move('retain-'+role, previous[role], retained/app)
             for role, app in zip(APPS_TO_RETAIN, installer.APPS)] if previous else []
    if retain_zvid:
        moves.append(transaction.Move('retain-zvid', slots['zvid'], retained/ZVID_APP))
    order = (*ORDER[:-1], 'zvid', ORDER[-1]) if publish_zvid else ORDER
    moves.extend(transaction.Move('publish-'+name, staged[name], slots[name]) for name in order)
    return moves


def _verify_retained(path, moves, prior, prior_zvid, anchors):
    originals = transaction.owned_originals(path, moves, anchors=anchors)
    _verify_retained_originals(originals, prior, prior_zvid)


def _verify_retained_originals(original, prior, prior_zvid):
    from local_signing import verify_signed
    from rollback_kit import inventory
    if prior:
        for role, name in zip(APPS_TO_RETAIN, installer.APPS):
            app = original['retain-'+role]
            if inventory(app) != prior['apps'][name]:
                raise ValueError('The retained app differs from the verified previous package.')
            verify_signed(app, name, prior['localSigning'])
    if prior_zvid and verify_installed_zvid_bundle(original['retain-zvid']) != prior_zvid:
        raise ValueError('The retained zVid differs from its original inventory.')


def _zvid_plan(incoming, live, retained, receipt):
    offered = incoming.get('zVid')
    if not offered:
        return False, None
    if receipt:
        steps = transaction.recovery_steps(receipt)
        if 'retain-zvid' in steps:
            move = transaction.Move('retain-zvid', live, retained)
            original = transaction.recovery_original(receipt, move)
            return True, verify_installed_zvid_bundle(original)
        return 'publish-zvid' in steps, None
    if not os.path.lexists(live):
        return True, None
    try:
        existing = verify_installed_zvid_bundle(live)
        current_version, current_build = parse_zvid_release(existing['version'], existing['build'])
    except ZVidError:
        raise ZVidInstallRefusal('The installed zVid app could not be verified. Keep a backup of that copy, '
                                 'then put the verified zVid app in Applications and open the installer again.') from None
    offered_version, offered_build = parse_zvid_release(offered['version'], offered['build'])
    if current_build == offered_build and existing != offered:
        raise ZVidInstallRefusal('The installed zVid app has the same build number as the installer copy, but its files differ. '
                                 'Keep a backup, then put the verified zVid app in Applications and open the installer again.')
    if current_version > offered_version or current_build >= offered_build:
        return False, None
    return True, existing


def _verified_apply_inputs(home, applications, package, previous, receipt, confirm_off):
    if not confirm_off:
        raise ValueError('Confirm that zeroOS has been shut down before installing.')
    from installer_release_description import DESCRIPTION_RESOURCE
    if previous is not None and (previous[0] is None or os.path.lexists(Path(package[0])/DESCRIPTION_RESOURCE)):
        raise LiveUpdateDisabled('This update requires a verified starting installation and its signed installer.')
    needs_grant = previous is not None and receipt is None and not LIVE_UPDATES_ENABLED
    if needs_grant and not os.path.lexists(grant_path(package[0])):
        raise LiveUpdateDisabled('This package has no update authorization.' + SEE_FAQ)
    home, applications = installer.directory(home), installer.directory(applications)
    incoming = _open_package(package)
    if previous is None:
        require_unmapped_fresh_package(package, incoming)
    prior = _open_package(previous) if previous else None
    if prior and (_build(prior) >= _build(incoming) or prior['releaseID'] == incoming['releaseID']):
        raise ValueError('An update requires a newer build number.')
    if prior and (prior['releaseProfile']['identity'] != incoming['releaseProfile']['identity']
                  or prior['localSigning'] != incoming['localSigning'] or prior.get('keyHelper') != incoming.get('keyHelper')):
        raise ValueError('This update does not match the existing account and signing bindings.')
    if needs_grant and not allows_scoped_update(package[0],previous,incoming,prior):
        raise LiveUpdateDisabled('This package could not be authorized for this computer and installed build.' + SEE_FAQ)

    if prior and receipt and 'cutover' in incoming:
        # The signed recovery owner must be able to attribute and retire the
        # interrupted stage. Free ports are a fresh-admission check only.
        _verify_recovery_destination(incoming, home, applications)
        _verify_recovery_destination(prior, home, applications)
    else:
        installer.qualification_destination(incoming, package[0], applications, home, os.getuid())
    return home, applications, incoming, prior


def apply(home, applications, package, *, previous=None, receipt=None, confirm_off=False):
    """Publish or recover a verified pair under the independent update policy."""
    path, _ = _apply_with_outcome(home, applications, package, previous, receipt, confirm_off)
    return path


def _apply_with_outcome(home, applications, package, previous, receipt, confirm_off):
    home, applications, incoming, prior = _verified_apply_inputs(
        home, applications, package, previous, receipt, confirm_off)
    if prior and (not receipt or 'cutover' in incoming):
        return _apply_signed(home, applications, package, previous, receipt, incoming, prior)
    return _apply_legacy(home, applications, package, previous, receipt, incoming, prior), None


def _read_signed_outcome(request, home, applications, incoming, prior):
    from installer_production_issuer import read_outcome
    return read_outcome(request, home, applications, incoming, prior)


def _require_legacy_report(home, name):
    if not transaction.RECEIPT_NAME.fullmatch(name):
        raise ValueError('Choose an installer receipt by its displayed name.')
    root = Path(home)/installer.SUPPORT/'installer-cutover'
    scope = Path('maintenance-history')/(uuid.UUID(name[:-5]).hex+'.scope')
    if os.path.lexists(root/scope) or os.path.lexists(root/'v2'/scope):
        raise ValueError('Use the verified signed issuer to read this maintenance receipt.')


def _apply_signed(home, applications, package, previous, receipt, incoming, prior, *, finder_receipt=None, finder_guard=None,
                  cancel_fd=None, progress_frame=None):
    from installer_cutover import CutoverRefusal, DispatchStatus, SignedUpdateRequest, dispatch_signed_update
    from release_preflight import installed_release

    if finder_receipt is not None and (receipt is not None or finder_guard is None):
        raise ValueError('A new Finder update requires its own attempt.')
    name = receipt if receipt is not None else finder_receipt
    path = _receipt(_history(home), name if name is not None else str(uuid.uuid4())+'.json')
    action = 'recover' if receipt is not None else 'update'
    if action=='update':
        observed, _, runtime = installed_release(home, applications, trusted=prior)
        if observed['releaseID'] != prior['releaseID']:
            raise ValueError('The installed pair differs from the previous package.')
        if prior['releaseProfile']['buildVersion']=='69194':
            from identity_selection import select
            try:
                selection = select(runtime)
            except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
                raise RollbackBackupRefusal(ROLLBACK_BACKUP_69194) from None
            require_69194_backup(selection)
    package = (installer.directory(package[0]), *package[1:])
    previous = (installer.directory(previous[0]), *previous[1:])
    request = SignedUpdateRequest(action, path.name, package, previous)
    refusal = None
    issuer_status = DispatchStatus.UNKNOWN
    try:
        dispatch_options = {} if finder_guard is None else {'finder_guard': finder_guard}
        if cancel_fd is not None:
            dispatch_options.update(cancel_fd=cancel_fd, progress_frame=progress_frame)
        issuer_status = dispatch_signed_update(package, incoming, previous, action=action, receipt=request.receipt,
                                              **dispatch_options)
    except CutoverRefusal as error:
        refusal = error
    except KeyboardInterrupt:
        # The issuer is in its own session and may still be recording an
        # outcome. The same receipt allows the owner to recover later.
        pass

    # The child response merely indicates that we can stop waiting. A closed
    # pipe, nonzero exit or valid ACK all use the same durable authority.
    try:
        outcome = _read_signed_outcome(request, home, applications, incoming, prior)
    except (OSError, ValueError, KeyError, TypeError, PromotionError, subprocess.SubprocessError):
        raise SignedUpdateFailure(path, {'state':'outcome-unverified'}) from None
    if outcome is None and refusal is not None:
        raise refusal
    if outcome is None:
        raise SignedUpdateFailure(path, {'state':'outcome-unverified'})
    if outcome['state']=='not-started':
        # A detached issuer may still be waiting for local approval. Absence
        # is stable for this dispatch only if it did not spawn or has exited.
        if outcome.get('reason')=='preparation':
            raise SignedUpdateFailure(path,{**outcome,'message':'The update stopped while preparing its files. You can start the update again.'})
        if refusal is None and issuer_status is not DispatchStatus.EXITED:
            raise SignedUpdateFailure(path, {'state':'outcome-unverified'})
        raise SignedUpdateFailure(path, {**outcome, 'message':'This update did not start. It changed no apps or data. Run a fresh update check before trying again.'})
    if (action == 'update' and outcome['state'] == 'aborted' and outcome.get('reason') == 'checkpoint'
            and outcome.get('warnings') == ['vpn-changed'] and outcome.get('stamped') is False):
        from installer_maintenance_engine import FORWARD
        if outcome.get('events') == [*FORWARD[:FORWARD.index('checkpointed')], 'aborted']:
            # Both VPN checks during checkpoint preparation precede app publication.
            raise SignedUpdateFailure(path, outcome, explanation=(
                'The update stopped because zeroOS couldn’t confirm the private connection stayed the same. '
                'This attempt left the previous apps in place. Run the update check again.'))
    if (refusal is not None or outcome['state']!='committed-stage-retired' or outcome.get('reason')!='handoff'
            or outcome.get('stamped') is not True):
        raise SignedUpdateFailure(path, outcome)
    if issuer_status not in (DispatchStatus.ACKNOWLEDGED, DispatchStatus.EXITED):
        raise SignedUpdateFailure(path, {'state':'outcome-unverified'})
    try:
        observed, _, _ = installed_release(home, applications, trusted=incoming)
        if observed['releaseID']!=incoming['releaseID']:
            raise ValueError('The selected app pair changed after commit.')
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        raise SignedUpdateFailure(path, {**outcome,'state':'committed-recovery-required','reason':'selection-changed'}) from None
    return path, outcome


def report_signed(home, applications, package, previous, receipt):
    """Verify and read an exact signed receipt without acquiring update custody."""
    from installer_cutover import SignedUpdateRequest
    home, applications, incoming, prior = _verified_apply_inputs(
        home, applications, package, previous, receipt, True)
    if prior is None or 'cutover' not in incoming:
        raise ValueError('Both verified maintenance packages are required.')
    name = _receipt(_history(home),receipt).name
    candidate = (installer.directory(package[0]), *package[1:])
    original = (installer.directory(previous[0]), *previous[1:])
    outcome = _read_signed_outcome(SignedUpdateRequest('recover', name, candidate, original),
                                   home, applications, incoming, prior)
    return {'receipt':name,**(outcome if outcome is not None else {'state':'outcome-unverified'})}


def _apply_legacy(home, applications, package, previous, receipt, incoming, prior):
    """Fresh publication and recovery of receipts created before signed handoff."""
    uid = os.getuid()
    slots = installer.targets(applications, home, incoming['releaseID'])
    prior_slots = installer.targets(applications, home, prior['releaseID']) if prior else None
    with installer.installation_lock(home, uid) as support, ExitStack() as selection_locks:
        # The installed launcher holds this same lock throughout its lifetime.
        installer.qualification_destination(incoming, package[0], applications, home, uid)
        history = _private_history(home)
        path = _receipt(history, receipt or str(uuid.uuid4())+'.json')
        if not receipt:
            transaction.assert_no_pending(history)
        staged = installer.staging_slots(support, applications, incoming['releaseID'], path.stem)
        retained = staged['controller'].parent/'previous'
        slots['zvid'] = applications/ZVID_APP
        staged['zvid'] = staged['controller'].parent/ZVID_APP
        publish_zvid, prior_zvid = _zvid_plan(incoming, slots['zvid'], retained/ZVID_APP, path if receipt else None)
        if publish_zvid and not receipt and not supports_zvid():
            raise ValueError('This zVid build requires Apple silicon and macOS 27.2 or later.')
        prior_ids = None
        if prior:
            from desktop_release import verify_release
            proof = installer.regular(prior_slots['inventory'])
            if installer.sha(proof) != prior['runtimeInventorySha256']:
                raise ValueError('The previous release inventory changed.')
            verify_release(prior_slots['runtime'], proof, profile=prior['releaseProfile'], context='post-use')
            if not receipt:
                from release_preflight import installed_release
                prior_ids = {role:installer.identity(prior_slots[role]) for role in APPS_TO_RETAIN}
                installed, _, _ = installed_release(home, applications, trusted=prior)
                if installed['releaseID'] != prior['releaseID']:
                    raise ValueError('The installed pair differs from the previous package.')
        selected_runtime = prior_slots['runtime'] if prior else Path(package[0])/'releases'/incoming['releaseID']
        state = _selection_anchor(selected_runtime, update=bool(prior), lock_stack=selection_locks)
        anchors = [package[1:], previous[1:] if previous else None, uid, state]
        if prior_zvid:
            anchors.append(prior_zvid)
        moves = _moves(slots, staged, prior_slots, publish_zvid=publish_zvid, retain_zvid=prior_zvid is not None)

        def before_reverse():
            if _selection_anchor(selected_runtime, update=bool(prior)) != state:
                raise ValueError('The selected data or configuration changed before recovery.')
            if prior or prior_zvid:
                _verify_retained(path, moves, prior, prior_zvid, anchors)

        if receipt:
            try:
                transaction.recover(path, moves, anchors=anchors, verify_originals=before_reverse)
            except Exception:
                if transaction.report(path)['state'] == 'rollback-incomplete':
                    raise RecordedFailure(path) from None
                raise
            return path

        reserved = ORDER[:2] if prior else ORDER
        if any(os.path.lexists(slots[name]) for name in reserved):
            raise ValueError('An unexpected installation already occupies a destination.')
        if not prior and slots['runtime'].parent.exists() and any(slots['runtime'].parent.iterdir()):
            raise ValueError('An earlier runtime is present. Verify it before replacing the apps.')
        try:
            installer.stage_installation(Path(package[0]), incoming, uid, support, applications, path.stem, package[2],
                                         include_zvid=publish_zvid)
            if prior or prior_zvid:
                retained.mkdir(mode=0o700)
            if prior:
                installed, _, _ = installed_release(home, applications, trusted=prior)
                if installed['releaseID'] != prior['releaseID'] or any(
                        installer.identity(prior_slots[role]) != prior_ids[role] for role in APPS_TO_RETAIN):
                    raise ValueError('A previous app changed during preparation.')
            if _zvid_plan(incoming, slots['zvid'], retained/ZVID_APP, None) != (publish_zvid, prior_zvid):
                raise ValueError('The zVid update decision changed during preparation.')
            if _selection_anchor(selected_runtime, update=bool(prior)) != state:
                raise ValueError('The selected data or configuration changed before publication.')
            transaction.begin(path, moves, anchors=anchors)
        except Exception:
            if not os.path.lexists(path):
                transaction.record_preparation_failure(path)
            raise RecordedFailure(path) from None

        def check_published_release():
            check_startup(slots['runtime'], slots['inventory'], incoming)
            try:
                same_selection = _selection_anchor(selected_runtime, update=bool(prior)) == state
            except (OSError, ValueError, KeyError, TypeError, PromotionError):
                same_selection = False
            if not same_selection:
                raise StartupFailure('selection-changed')

        try:
            transaction.publish(path, moves, anchors=anchors, verify_originals=before_reverse,
                                check_startup=check_published_release)
        except Exception:
            raise RecordedFailure(path) from None
        return path


def _fresh_apply_parents(home, applications, volume, volume_uuid):
    support = home/installer.SUPPORT
    paths = {'applications': applications, 'support': support,
             'releases': support/'releases', 'history': _history(home)}
    observed = {}
    for role, path in paths.items():
        identity = volume.identity_at(path)
        if identity is not None:
            installer.directory(path)
            if identity[0] != volume_uuid or volume.identity_at(path) != identity:
                raise ValueError('A parent changed in the verified Fresh Data volume.')
        elif role in ('applications', 'support'):
            raise ValueError('A required Fresh publication parent is missing.')
        observed[role] = identity
    return observed


def _fresh_apply_selection(runtime, volume, *, lock_stack=None):
    config, config_id, workspace_id, identity, _ = _selection_anchor(
        runtime, update=False, lock_stack=lock_stack, fresh_volume=volume)
    return {'configSHA256': config, 'configIdentity': config_id, 'workspaceIdentity': workspace_id,
            'identitySHA256': identity}


def observe_fresh_apply_anchor(home, applications, package, incoming, volume, volume_uuid, new_receipt_name, *,
                              lock_stack=None):
    """Observe the original selection and parents before any Fresh Apply mutation."""
    path = _receipt(_history(home), new_receipt_name)
    release_id = incoming['releaseID']
    runtime = Path(package[0])/'releases'/release_id
    staged = installer.staging_slots(home/installer.SUPPORT, applications, release_id, path.stem)
    slots = installer.targets(applications, home, release_id)
    selection = _fresh_apply_selection(runtime, volume, lock_stack=lock_stack)
    parents = _fresh_apply_parents(home, applications, volume, volume_uuid)
    releases = slots['runtime'].parent
    if (parents['history'] is not None
            or parents['releases'] is not None and any(releases.iterdir())
            or any(os.path.lexists(name) for name in (*slots.values(), staged['controller'].parent,
                                                     staged['runtime'].parent, path))):
        raise ValueError('The original Fresh Apply destinations are no longer empty.')
    return {'version': 1, 'receipt': path.name, 'selection': selection, 'parents': parents}


def _require_fresh_apply_anchor(support, package, receipt_name, attempt, volume):
    from installer_fresh import require_unified_attempt

    row = require_unified_attempt(support, attempt)
    anchor = row['applyAnchor']
    if (row['setupState'] != 'inventory-recorded' or anchor is None
            or (row['manifestSHA256'], row['helperIdentity']) != tuple(package[1:])
            or anchor['receipt'] != receipt_name or row['dataVolumeUUID'] != volume.mount_identity()[0]):
        raise ValueError('The original Fresh Apply scope could not be verified.')
    return anchor, row['dataVolumeUUID']


def apply_fresh_anchored(home, applications, package, *, new_receipt_name, attempt, volume, reverify_payload,
                         capture_receipt=None, sealed_members=None):
    """Publish a new, verified Fresh attempt while the issuer retains the Finder mutex."""
    home, applications = installer.directory(home), installer.directory(applications)
    options = {} if sealed_members is None else {'sealed_members': sealed_members}
    incoming = _open_package(package, **options)
    if 'zVid' in incoming:
        raise ValueError('A Fresh attempt cannot publish an optional app.')
    require_unmapped_fresh_package(package, incoming)
    uid = os.getuid()
    with installer.installation_lock(home, uid) as support, ExitStack() as selection_locks:
        path = _receipt(_history(home), new_receipt_name)
        anchor, volume_uuid = _require_fresh_apply_anchor(support, package, path.name, attempt, volume)
        if reverify_payload() is not True:
            raise ValueError('The approved Fresh package changed.')
        installer.qualification_destination(incoming, package[0], applications, home, uid)
        observed = observe_fresh_apply_anchor(
            home, applications, package, incoming, volume, volume_uuid, path.name, lock_stack=selection_locks)
        if observed != anchor:
            raise ValueError('The original Fresh Apply scope changed before staging.')
        _require_fresh_apply_anchor(support, package, path.name, attempt, volume)

        staged = installer.staging_slots(support, applications, incoming['releaseID'], path.stem)
        slots = installer.targets(applications, home, incoming['releaseID'])
        moves = _moves(slots, staged, None, publish_zvid=False, retain_zvid=False)
        runtime = Path(package[0])/'releases'/incoming['releaseID']
        path.parent.mkdir(mode=0o700)
        if anchor['parents']['releases'] is None:
            slots['runtime'].parent.mkdir(mode=0o700)
        publication_parents = _fresh_apply_parents(home, applications, volume, volume_uuid)
        if any(identity is not None and publication_parents[role] != identity
               for role, identity in anchor['parents'].items()):
            raise ValueError('An original Fresh publication parent changed before staging.')

        def verify_starting_selection():
            _require_fresh_apply_anchor(support, package, path.name, attempt, volume)
            if (_fresh_apply_parents(home, applications, volume, volume_uuid) != publication_parents
                    or _fresh_apply_selection(runtime, volume) != anchor['selection']):
                raise ValueError('The original Fresh Apply scope changed before publication or recovery.')

        binding_scope = [package[1:], None, uid, anchor]
        try:
            installer.stage_installation(Path(package[0]), incoming, uid, support, applications, path.stem, package[2])
            verify_starting_selection()
            anchors, parents = transaction._fresh_prepared_scope(path, moves, binding_scope, volume, volume_uuid)
            verify_starting_selection()
            records = selection_locks.enter_context(transaction._fresh_pending_publication(
                path, moves, volume, parents, create_anchors=anchors))
        except Exception:
            if (not os.path.lexists(path)
                    and _fresh_apply_parents(home, applications, volume, volume_uuid) == publication_parents):
                transaction.record_preparation_failure(path)
            raise RecordedFailure(path) from None

        def check_published_release():
            check_startup(slots['runtime'], slots['inventory'], incoming)
            try:
                verify_starting_selection()
            except (OSError, ValueError, KeyError, TypeError, PromotionError):
                raise StartupFailure('selection-changed') from None

        try:
            if transaction._fresh_publication_scope(path, moves, volume, volume_uuid) != parents:
                raise ValueError('The verified Fresh publication parents changed after preparation.')
            transaction.publish(path, moves, anchors=anchors, records=records,
                                verify_originals=verify_starting_selection, check_startup=check_published_release)
            if capture_receipt is not None:
                capture_receipt(records.receipt_identity())
        except Exception:
            raise RecordedFailure(path) from None
        return path


def recover_fresh_anchored(home, applications, package, *, receipt, attempt, volume, verify_approval, app_only=False):
    """Resume the original Fresh attempt using the verified issuer's recovery approval."""
    from installer_fresh import single_finder_writer
    from local_signing import verify_signed
    from restore_promotion import launcher_locks, require_services_absent
    from rollback_kit import inventory

    if type(app_only) is not bool:
        raise ValueError('Choose a verified Fresh recovery action.')
    home, applications = installer.directory(home), installer.directory(applications)
    path = _receipt(_history(home), receipt)
    incoming = _open_package(package)
    if 'zVid' in incoming:
        raise ValueError('A Fresh attempt cannot recover an optional app.')
    _verify_recovery_destination(incoming, home, applications)
    uid = os.getuid()
    with (single_finder_writer(home/installer.SUPPORT), installer.installation_lock(home, uid) as support,
          launcher_locks(home), ExitStack() as selection_locks):
        require_services_absent((8080, 8090, 8787))
        anchor, volume_uuid = _require_fresh_apply_anchor(support, package, path.name, attempt, volume)
        action = 'fresh-app-only-recovery' if app_only else 'fresh-pending-recovery'
        if verify_approval(action, attempt, path.name, volume_uuid) is not True:
            raise ValueError('The original Fresh recovery action was not approved.')
        _require_fresh_apply_anchor(support, package, path.name, attempt, volume)
        if _open_package(package) != incoming:
            raise ValueError('The original Fresh recovery package changed.')
        parents = _fresh_apply_parents(home, applications, volume, volume_uuid)
        if (any(identity is not None and parents[role] != identity for role, identity in anchor['parents'].items())
                or parents['releases'] is None or parents['history'] is None):
            raise ValueError('An original Fresh publication parent changed.')
        staged = installer.staging_slots(support, applications, incoming['releaseID'], path.stem)
        slots = installer.targets(applications, home, incoming['releaseID'])
        moves = _moves(slots, staged, None, publish_zvid=False, retain_zvid=False)
        anchors = [package[1:], None, uid, anchor]

        if app_only:
            def verify_app(step, app):
                name = installer.APPS[0] if step.endswith('controller') else installer.APPS[1]
                if inventory(installer.directory(app)) != incoming['apps'][name]:
                    raise ValueError('An app does not match the reviewed Fresh recovery package.')
                verify_signed(app, name, incoming['localSigning'])

            def verify_restored():
                if any(os.path.lexists(slots[role]) for role in APPS_TO_RETAIN):
                    raise ValueError('An unexpected app appeared during Fresh recovery.')

            return transaction.restore_fresh_app_pair(
                path, moves, anchors=anchors, volume=volume, volume_uuid=volume_uuid,
                verify_app=verify_app, verify_restored_pair=verify_restored)

        runtime = Path(package[0])/'releases'/incoming['releaseID']
        if _fresh_apply_selection(runtime, volume, lock_stack=selection_locks) != anchor['selection']:
            raise ValueError('The original Fresh selection changed before recovery.')

        def verify_selection():
            _require_fresh_apply_anchor(support, package, path.name, attempt, volume)
            if _fresh_apply_selection(runtime, volume) != anchor['selection']:
                raise ValueError('The original Fresh selection changed before recovery.')

        return transaction.recover_fresh_publication(
            path, moves, anchors=anchors, volume=volume, volume_uuid=volume_uuid,
            verify_selection=verify_selection)


def _require_recovery_owner():
    """Interactive confirmation in the active Mac login only. No reusable password or HTTP grant."""
    uid = os.getuid()
    message = 'Installer recovery requires the active computer account session.'
    if (sys.platform != 'darwin' or os.stat('/dev/console').st_uid != uid or not uid
            or not (sys.stdin.isatty() and sys.stdout.isatty())
            or os.tcgetpgrp(sys.stdin.fileno()) != os.getpgrp()
            or any(os.environ.get(name) for name in ('SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY'))):
        raise ValueError(message)
    context = subprocess.run(['/bin/launchctl', 'managername'], capture_output=True, check=True, timeout=3,
                             stdin=subprocess.DEVNULL, env={'PATH':'/usr/bin:/bin'})
    if context.stdout.strip() != b'Aqua':
        raise ValueError(message)


def _confirm_local_recovery(quarantine):
    _require_recovery_owner()
    words = 'Keep receipt' if quarantine else 'Restore apps'
    scope = ('Keep this unreadable receipt in installer quarantine. App folders and data stay in place.' if quarantine else
             'Recover only the zeroOS and ZER0 app folders. Your data and settings stay in place.')
    print(scope)
    try:
        approved = input(f'Type {words} to confirm: ') == words
    except EOFError:
        approved = False
    if not approved:
        raise ValueError('The recovery was not approved.')
    _require_recovery_owner()


def _verify_recovery_destination(value, home, applications):
    from identity_selection import bound_account

    policy = value['releaseProfile']['identity']
    login = bound_account(policy)
    declared = installer.deployment_destination(value['installationProfile'], value['releaseProfile'], value['localSigning'])
    if declared != Path('/Applications') or home != Path(login['home']) or applications != declared:
        raise ValueError('Use a recovery package verified for this computer account and its Applications folder.')


def recover_local(home, applications, package, receipt, *, previous=None, quarantine=False):
    """Verify exact app slots, or preserve one unreadable receipt against a verified installed pair."""
    from desktop_release import verify_release
    from local_signing import verify_signed
    from release_preflight import installed_release
    from restore_promotion import launcher_locks, require_services_absent
    from rollback_kit import inventory

    if previous is not None and previous[0] is None:
        raise ValueError('This receipt requires recovery by its signed installer.')
    if quarantine and previous is not None:
        raise ValueError('Supply only the verified installed package to quarantine a receipt.')
    _confirm_local_recovery(quarantine)
    home, applications = installer.directory(home), installer.directory(applications)
    _require_legacy_report(home,receipt)
    incoming = _open_package(package)
    prior = _open_package(previous) if previous else None
    if prior and 'cutover' in incoming:
        raise ValueError('A signed maintenance receipt requires its verified recovery owner.')
    _verify_recovery_destination(incoming, home, applications)
    if prior:
        _verify_recovery_destination(prior, home, applications)
        if (prior['releaseID'] == incoming['releaseID'] or _build(prior) >= _build(incoming)
                or prior['releaseProfile']['identity'] != incoming['releaseProfile']['identity']
                or prior['localSigning'] != incoming['localSigning'] or prior.get('keyHelper') != incoming.get('keyHelper')):
            raise ValueError('The recovery packages do not match the original app pair and its update.')

    with installer.installation_lock(home, os.getuid()) as support, launcher_locks(home):
        require_services_absent((8080, 8090, 8787))
        history = _private_history(home)
        path = _receipt(history, receipt)
        staged = installer.staging_slots(support, applications, incoming['releaseID'], path.stem)
        slots = installer.targets(applications, home, incoming['releaseID'])

        def verify_installed(expected):
            installed, _, _ = installed_release(home, applications, trusted=expected)
            if installed['status'] != 'PASS' or installed['releaseID'] != expected['releaseID']:
                raise ValueError('The active app pair and its release could not be verified.')

        if quarantine:
            if any(os.path.lexists(staged[role].parent) for role in ('controller', 'runtime')):
                raise ValueError('The unreadable receipt has a staging folder. Keep it for manual recovery.')
            verify_installed(incoming)
            _require_recovery_owner()
            transaction.quarantine_bad_receipt(path)
            return {'state':'receipt-quarantined', 'message':'The unreadable receipt was kept in quarantine. Your apps and data were left in place.'}

        prior_slots = None
        if prior:
            prior_slots = installer.targets(applications, home, prior['releaseID'])
            proof = installer.regular(prior_slots['inventory'])
            if installer.sha(proof) != prior['runtimeInventorySha256']:
                raise ValueError('The previous release inventory could not be verified.')
            verify_release(prior_slots['runtime'], proof, profile=prior['releaseProfile'], context='post-use')
        pair = [move for move in _moves(slots, staged, prior_slots, publish_zvid=False, retain_zvid=False)
                if move.step in transaction.PAIR_STEPS]

        def verify_app(step, app):
            expected = prior if step.startswith('retain-') else incoming
            name = installer.APPS[0] if step.endswith('controller') else installer.APPS[1]
            if inventory(installer.directory(app)) != expected['apps'][name]:
                raise ValueError('An app does not match the reviewed recovery package.')
            verify_signed(app, name, expected['localSigning'])

        def verify_restored():
            if prior:
                verify_installed(prior)
            elif any(os.path.lexists(slots[role]) for role in APPS_TO_RETAIN):
                raise ValueError('An unexpected app appeared during recovery.')

        _require_recovery_owner()
        transaction.restore_app_pair(path, pair, verify_app=verify_app, verify_restored_pair=verify_restored)
        return transaction.report(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package', type=Path)
    parser.add_argument('--package-sha')
    parser.add_argument('--key-helper-identity')
    parser.add_argument('--previous-package', type=Path)
    parser.add_argument('--previous-package-sha')
    parser.add_argument('--previous-key-helper-identity')
    parser.add_argument('--recover')
    parser.add_argument('--recover-apps', metavar='RECEIPT')
    parser.add_argument('--quarantine-receipt', metavar='RECEIPT')
    parser.add_argument('--report')
    parser.add_argument('--report-html', action='store_true')
    parser.add_argument('--confirm-off', action='store_true')
    args = parser.parse_args()
    from qualification import actual_account
    try:
        home = Path(actual_account()['home'])
        incoming = (args.package, args.package_sha, args.key_helper_identity)
        previous = (args.previous_package, args.previous_package_sha, args.previous_key_helper_identity)
        if sum(item is not None for item in (args.recover, args.recover_apps, args.quarantine_receipt, args.report)) > 1:
            raise ValueError('Choose one installation or recovery action.')
        if args.report_html and not args.report:
            raise ValueError('Choose a receipt to display.')
        if args.report:
            if any((*incoming, *previous)):
                if not all((*incoming,*previous)) or args.confirm_off or args.report_html:
                    raise ValueError('Supply both exact packages for the read-only maintenance report.')
                value = _open_package(incoming)
                declared = installer.deployment_destination(value['installationProfile'], value['releaseProfile'],
                                                              value['localSigning'])
                print(json.dumps(report_signed(home, declared or home/'Applications', incoming, previous, args.report)))
                return
            if args.confirm_off:
                raise ValueError('Choose either a read-only report or an installation action.')
            _require_legacy_report(home,args.report)
            report = transaction.report(_receipt(_history(home), args.report))
            if args.report_html:
                from installer_receipt import render_html
                print(render_html(report))
            else:
                print(json.dumps(report))
            return
        if not all(incoming) or any(previous) and not all(previous):
            raise ValueError('Supply the reviewed package and its independent verification pins.')
        if args.recover_apps or args.quarantine_receipt:
            if not args.confirm_off:
                raise ValueError('Shut down zeroOS and confirm it is off before recovery.')
            result = recover_local(home, Path('/Applications'), incoming, args.recover_apps or args.quarantine_receipt,
                                   previous=previous if all(previous) else None, quarantine=bool(args.quarantine_receipt))
            print(json.dumps(result))
            return
        if not sys.stdin.isatty():
            raise ValueError('This installer command requires an interactive session on this computer.')
        result, outcome = _apply_with_outcome(home, Path('/Applications'), incoming,
            previous if all(previous) else None, args.recover, args.confirm_off)
        if outcome is None:
            outcome = transaction.report(result)
        report = {**outcome, 'receipt': result.name}
        if all(previous) and not args.recover:
            report['message'] = 'Update installed. Launch the zeroOS app, then choose Start.'
        print(json.dumps(report))
    except RecordedFailure as failure:
        report = failure.report if failure.report is not None else transaction.report(failure.path)
        if failure.explanation:
            if sys.stderr.isatty():
                print(failure.explanation, file=sys.stderr)
                print(f'Update receipt {failure.path.name}', file=sys.stderr)
                raise SystemExit(1)
            report = {**report, 'message': failure.explanation}
        print(json.dumps({**report, 'receipt': failure.path.name, 'operationConfirmed': False}), file=sys.stderr)
        raise SystemExit(1)
    except (LiveUpdateDisabled, RollbackBackupRefusal, ZVidInstallRefusal) as refusal:
        parser.exit(1, str(refusal)+'\n')
    except (OSError, ValueError, KeyError, TypeError, PromotionError, subprocess.SubprocessError):
        # Raw verifier paths, credentials and subprocess arguments belong neither in
        # persistent receipts nor in the user-facing failure summary.
        parser.exit(1, 'Installation could not be completed. Check preflight and installer history.\n')


if __name__ == '__main__':
    main()
