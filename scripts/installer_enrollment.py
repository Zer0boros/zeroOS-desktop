"""Prospectively enroll a verified system Data volume using the existing signed installer.

The signed plan binds the present installation. Legacy bytes stay immutable.
No historical volume-continuity claim or new credential is created here.
"""
from dataclasses import dataclass
import hashlib
import hmac
import json
import os
import uuid

from installer_legacy_inventory import (
    ENROLLMENT_TX, archive_hashes, observe_terminal_history, read_legacy_hashes,
)
from installer_maintenance_engine import (
    CutoverRefusal, canonical, checked_sha, digest, place_record, private_directory, read_object,
)

SEAL_DOMAIN = b'zeroos/installed-enrollment/v2\0'


class ExternalSelection(CutoverRefusal):
    """The installed workspace selection is on a different mounted volume."""


def system_selection(driver, volume):
    volume.identity_at(driver.root)
    device = driver.root.lstat().st_dev
    for path in (driver.data,driver.config):
        if path.lstat().st_dev != device:
            raise ExternalSelection('This update supports a workspace and settings on the startup disk of this computer.')
        if volume.identity_at(path) is None:
            raise CutoverRefusal('The selected installation folder is unavailable.')


@dataclass(frozen=True)
class EnrollmentApproval:
    update: dict
    enrollment: str


FRESH_REPLACED_FOLDER = ('Installation could not finish because one of its folders was replaced. '
                         'Nothing further was changed.')


def seal_path(root):
    return root / 'maintenance-history' / (ENROLLMENT_TX + '.json')


def _tag(key, body):
    if not isinstance(key, bytes) or len(key) != 32:
        raise CutoverRefusal('The existing installer credential is unavailable.')
    return hmac.digest(key, SEAL_DOMAIN + canonical(body), 'sha256').hex()


def _archive_digest(maintenance, artifacts):
    return digest(canonical({'maintenance': maintenance, 'artifacts': artifacts}))


def observe_enrollment(engine, volume):
    """Select and hash every present old record before acquiring the normal update consent."""
    from installer_legacy_evidence import observe_legacy_artifacts
    driver = engine.driver
    with engine._custody():
        if os.path.lexists(engine.root / 'v2') or os.path.lexists(seal_path(engine.root)):
            raise CutoverRefusal('An installer enrollment already exists.')
        driver._assert_pair(driver.prior)
        driver.stop()
        observation = observe_terminal_history(engine, driver.old_hash)
        artifacts = observe_legacy_artifacts(driver, observation.records)
        roots = {'maintenance': engine.root, 'data': driver.data, 'config': driver.config,
                 'releases': driver.old_slots['runtime'].parent, 'applications': driver.applications}
        identities = {role: volume.identity_at(path) for role, path in roots.items()}
        if any(pair is None for pair in identities.values()):
            raise CutoverRefusal('A selected installation folder is unavailable.')
        return {'format': 2, 'installed': driver.old_hash, 'folders': identities,
                'archive': _archive_digest(archive_hashes(observation), artifacts)}


def publish_enrollment(engine, volume, body, plan, confirmation):
    """Recheck the complete observation under the same lock and consume the existing approval."""
    with engine._custody():
        reference = digest(canonical(body))
        authorization = EnrollmentApproval(plan.__dict__, reference)
        if (plan.previous != engine.driver.old_hash or plan.target != engine.driver.new_hash
                or checked_sha(confirmation) != digest(canonical(authorization.__dict__))
                or observe_enrollment(engine, volume) != body):
            raise CutoverRefusal('The approved update or its earlier records changed.')
        signed = {'enrollment': body, 'approval': confirmation}
        envelope = {'body': signed, 'mac': _tag(engine.receipt_key, signed)}
        place_record(seal_path(engine.root), envelope)
        return reference


def read_enrollment(root, key, volume):
    """Authenticate the existing seal before using any of its comparisons."""
    private_directory(root)
    private_directory(root / 'maintenance-history')
    envelope = read_object(seal_path(root))
    if set(envelope) != {'body','mac'} or not isinstance(envelope['body'], dict):
        raise CutoverRefusal('The existing installation enrollment is invalid.')
    signed = envelope['body']
    if (set(signed) != {'enrollment','approval'} or not isinstance(signed['enrollment'], dict)
            or not hmac.compare_digest(checked_sha(envelope['mac']), _tag(key, signed))):
        raise CutoverRefusal('The installation enrollment could not be authenticated.')
    checked_sha(signed['approval'])
    body = signed['enrollment']
    roles = {'maintenance','releases','applications','data','config'}
    if (set(body) != {'format','installed','folders','archive'} or type(body['format']) is not int
            or body['format'] != 2 or not isinstance(body['folders'], dict)
            or set(body['folders']) != roles or body['folders']['maintenance'] != volume.identity_at(root)):
        raise CutoverRefusal('The enrollment belongs to a different installation folder.')
    checked_sha(body['archive'])
    checked_sha(body['installed'])
    return body, digest(canonical(envelope))


def _selection_state(package, pairs):
    return (package,tuple(pairs['data']),tuple(pairs['config']))


def verify_empty_start(engine, volume, body):
    selected = {role:volume.identity_at(path) for role,path in (
        ('data',engine.driver.data),('config',engine.driver.config))}
    if _selection_state(body['installed'],body['folders']) != _selection_state(engine.driver.old_hash,selected):
        raise CutoverRefusal('The current workspace folders do not match the verified update history.')


def _restored_selection(engine, key, volume, reference, row, plan):
    from installer_checkpoint_set import CheckpointSet, checkpoint_binding_digest
    from installer_transaction import EnrolledReceipts
    receipt = EnrolledReceipts(engine.root,plan.transaction,key,reference,volume)
    checkpoint = CheckpointSet.for_installed_selection(engine.root.parent,plan.transaction,
        data=engine.driver.data,configuration=engine.driver.config,records=receipt)
    # Authenticate small retained metadata, without opening any old snapshot or personal file.
    proof = checkpoint._load()
    if (checkpoint_binding_digest(proof) != row['checkpoint'] or
            any(slot['state'] != 'restored' or slot['originalID'] != row['scope'][role]
                for role,slot in proof['slots'].items())):
        raise CutoverRefusal('An earlier rollback cannot verify the selected workspace folders.')
    return {role:slot['snapshotID'] for role,slot in proof['slots'].items()}


def enrolled_history_tip(engine, key, volume, reference):
    """Follow authenticated outcomes and prove the current enrolled workspace folders."""
    from installer_maintenance_engine import TX
    with engine._custody():
        body, _ = read_enrollment(engine.root,key,volume)
        if reference != digest(canonical(body)):
            raise CutoverRefusal('The current update enrollment changed.')
        state = _selection_state(body['installed'],body['folders'])
        edges, admitted = {}, set()
        for path in engine.history.glob('*.json'):
            if not TX.fullmatch(path.stem):
                raise CutoverRefusal('Unrecognized maintenance history requires review.')
            row, plan, scope = engine.read_history_journal(path.stem)
            # D10 N1: an apps-only row is walked by identity token (below), not by its data path.
            if ([item[0] for item in scope['packages']] != [plan.target,plan.previous] or
                    plan.action != 'update-apps' and scope['selected']['data'] != str(engine.driver.data) or
                    scope['selected']['config'] != str(engine.driver.config)):
                raise CutoverRefusal('An earlier update selected different workspace folders.')
            if plan.action == 'update-apps' and 'adoptedFrom' in scope['selected']:
                # Lead decision on review R3: 205-A does not walk a 205-B adoption (D10 gate item 4) until
                # B5 implements the full walk, so such a row has a typed refusal, never partial acceptance.
                from installer_apps_update_admission import UNSUPPORTED, StartUnsupported
                raise StartUnsupported(UNSUPPORTED)
            start = _selection_state(plan.previous,row['scope'])
            outcome = row['events'][-1]
            if outcome == 'aborted' or (outcome == 'committed' and plan.action == 'place-apps'):
                admitted.add(start)
                continue
            if plan.action == 'update-apps' and outcome == 'rolled-back':
                # An apps-only rollback restores only the program pair; the folders never moved.
                admitted.add(start)
                continue
            if plan.action == 'update-apps' and outcome == 'committed' and not engine._has_stamp(row, plan):
                raise CutoverRefusal('An earlier update still requires recovery.')
            if outcome == 'committed':
                target = _selection_state(plan.target,row['scope'])
            elif outcome == 'rolled-back':
                restored = _restored_selection(engine,key,volume,reference,row,plan)
                target = _selection_state(plan.previous,restored)
            else:
                raise CutoverRefusal('An earlier update still requires recovery.')
            if start in edges:
                raise CutoverRefusal('Earlier updates have conflicting outcomes.')
            edges[start] = target
        seen = set()
        while state in edges:
            if state in seen:
                raise CutoverRefusal('Earlier updates have conflicting outcomes.')
            seen.add(state)
            state = edges[state]
        if (len(seen) != len(edges) or not admitted <= (seen | {state}) or
                state != _selection_state(state[0],engine._directory_scope())):
            raise CutoverRefusal('The current workspace folders do not match the verified update history.')
        return state[0]


def verify_starting_selection(engine, key, volume, reference):
    if enrolled_history_tip(engine, key, volume, reference) != engine.driver.old_hash:
        raise CutoverRefusal('The current workspace folders do not match the verified update history.')


def verified_enrollment(engine, volume):
    """Check the archive without traversing selected data or trusting a mutable live inode."""
    from installer_legacy_evidence import read_legacy_artifact_hashes
    with engine._custody():
        body, seal_digest = read_enrollment(engine.root, engine.receipt_key, volume)
        roots = {'releases':engine.driver.old_slots['runtime'].parent, 'applications':engine.driver.applications}
        if any(volume.identity_at(path) != body['folders'][role] for role,path in roots.items()):
            raise CutoverRefusal('The installed release or application folder changed.')
        files = read_legacy_hashes(engine, seal_digest)
        artifacts = read_legacy_artifact_hashes(engine.driver)
        if _archive_digest(files, artifacts) != body['archive']:
            raise CutoverRefusal('The earlier installer records differ from the approved enrollment.')
        if read_enrollment(engine.root, engine.receipt_key, volume) != (body, seal_digest):
            raise CutoverRefusal('The installation enrollment changed during verification.')
        return digest(canonical(body))


@dataclass(frozen=True)
class _FreshEnrollmentReader:
    driver: object
    receipt_key: bytes

    @property
    def root(self):
        return self.driver.root

    @property
    def history(self):
        return self.root/'maintenance-history'

    def _custody(self):
        return self.driver.require_custody()


def _fresh_volume_identity(volume, volume_uuid, path):
    observed = volume.identity_at(path)
    if observed is None or observed[0] != volume_uuid:
        raise CutoverRefusal('The Fresh installation is outside the verified Data volume.')
    return observed


def _fresh_publication_receipt(driver, volume, volume_uuid, path, slots):
    from installer_maintenance_engine import read_file
    import installer_transaction as publication

    history = driver.root.parent/'installer-history'
    if path.parent != history or publication.RECEIPT_NAME.fullmatch(path.name) is None:
        raise CutoverRefusal('The Fresh installation receipt is not the selected transaction.')
    private_directory(history)
    _fresh_volume_identity(volume, volume_uuid, history)
    with os.scandir(history) as entries:
        first, extra = next(entries, None), next(entries, None)
    if first is None or first.name != path.name or extra is not None:
        raise CutoverRefusal('The Fresh installation receipt is not the only publication.')
    raw = read_file(path, 8192)
    receipt = publication._record(path)
    if (json.loads(raw) != receipt or receipt['version'] != 2 or receipt['state'] != 'committed'
            or receipt['failure'] is not None or receipt['undone'] != 0
            or tuple(receipt['steps']) != publication.STEPS[2:]):
        raise CutoverRefusal('The Fresh installation has no committed publication.')
    for step, pair in zip(receipt['steps'], receipt['identities']):
        slot = slots[step.removeprefix('publish-')]
        if (_fresh_volume_identity(volume, volume_uuid, slot)[1] != pair[1]
                or slot.lstat().st_uid != os.getuid()):
            raise CutoverRefusal('The Fresh publication no longer identifies the installed pair.')
    if read_file(path, 8192) != raw:
        raise CutoverRefusal('The Fresh installation receipt changed during verification.')
    return {'apps': {uuid.UUID(path.stem).hex: hashlib.sha256(raw).hexdigest()}, 'checkpoints': {}}


def _fresh_archive_directories(root, volume, volume_uuid):
    """Admit only the empty directories owned by this fenced attempt, or its sole seal."""
    history, checkpoints = root/'maintenance-history', root/'checkpoints'
    existing = os.path.lexists(seal_path(root))
    allowed = {history.name, checkpoints.name}
    identities = {}
    if os.path.lexists(root):
        private_directory(root)
        identities[root] = _fresh_volume_identity(volume, volume_uuid, root)
        with os.scandir(root) as entries:
            if any(entry.name not in allowed for entry in entries):
                raise CutoverRefusal('An earlier maintenance operation is present.')
    for directory in (history, checkpoints):
        if not os.path.lexists(directory):
            if existing:
                raise CutoverRefusal('The Fresh enrollment archive is incomplete.')
            continue
        private_directory(directory)
        identities[directory] = _fresh_volume_identity(volume, volume_uuid, directory)
        allowed_names = {seal_path(root).name} if directory == history and existing else set()
        with os.scandir(directory) as entries:
            if any(entry.name not in allowed_names for entry in entries):
                raise CutoverRefusal('An earlier maintenance record is present.')
    return existing, (root, history, checkpoints), identities


def _require_fresh_selection(driver, runtime):
    import identity_selection
    from installer_production_issuer import _ordinary_selected

    previous = identity_selection._selected
    try:
        selected = _ordinary_selected(runtime)
        if (selected['mode'] != 'production-required' or selected['scope'] != 'production'
                or selected['uid'] != os.getuid()
                or (selected['root'], selected['configurationDirectory']) != (str(driver.data), str(driver.config))):
            raise CutoverRefusal('The Fresh installed runtime has a different workspace selection.')
    finally:
        identity_selection._selected = previous


def publish_fresh_enrollment(driver, volume, *, manifest, manifest_bytes, receipt, action, confirmation,
                             volume_uuid, check_attempt, authority, engine_floor=None, expected_signing=None,
                             mapped_snapshot=None, seal_check=None):
    """Seal the one committed Fresh publication under the verified issuer's held custody.

    A supplied engine floor writes its witness before the seal and settles after the seal verifies.
    A supplied seal check (X21 F2) verifies contents last before the seal is written, or before an
    existing seal is adopted, with or without an engine floor.
    """
    from installer_legacy_evidence import read_legacy_artifact_hashes
    from installer_maintenance_engine import _sync
    import native_installation as installer
    from release_preflight import installed_release

    if (type(action) is not str or action not in ('install', 'finish')
            or type(volume_uuid) is not int or not 0 < volume_uuid < 1 << 128):
        raise CutoverRefusal('A verified Fresh installation action is required.')
    approval = checked_sha(confirmation)
    if type(manifest_bytes) is not bytes or not 0 < len(manifest_bytes) <= 4*1024*1024:
        raise CutoverRefusal('The independently verified Fresh manifest is unavailable.')
    installed = hashlib.sha256(manifest_bytes).hexdigest()
    if installed != checked_sha(driver.old_hash) or canonical(json.loads(manifest_bytes)) != canonical(manifest):
        raise CutoverRefusal('The Fresh installation record has a different verified manifest.')

    def confirm_attempt():
        check_attempt(action, approval, manifestSHA256=installed, receipt=receipt, volume_uuid=volume_uuid)

    with driver.require_custody():
        confirm_attempt()
        root = driver.home/installer.SUPPORT/'installer-cutover'
        if root != driver.root:
            raise CutoverRefusal('The Fresh installation has a different maintenance destination.')
        slots = installer.targets(driver.applications, driver.home, manifest['releaseID'])
        if slots != driver.old_slots:
            raise CutoverRefusal('The Fresh installation has a different published selection.')
        _fresh_volume_identity(volume, volume_uuid, root.parent)
        prior, directories, observed_directories = _fresh_archive_directories(root, volume, volume_uuid)
        if prior and action != 'finish':
            raise CutoverRefusal('The Fresh installation already has a record.')
        def publication_artifacts(runtime=None, proof=None):
            if mapped_snapshot is None:
                return _fresh_publication_receipt(driver, volume, volume_uuid, receipt, slots)
            if runtime is not None and (runtime, proof) != (slots['runtime'], slots['inventory']):
                raise CutoverRefusal('The mapped Fresh installation has a different published selection.')
            verified = mapped_snapshot()
            if verified['receipt'] != receipt.name or verified['receiptIdentity'] != volume.identity_at(receipt):
                raise CutoverRefusal('The mapped Fresh installation receipt changed.')
            return {'apps': {uuid.UUID(receipt.stem).hex: checked_sha(verified['receiptSHA256'])}, 'checkpoints': {}}

        expected_artifacts = publication_artifacts()
        installed_options = {} if expected_signing is None else {'expected_signing': expected_signing}
        if mapped_snapshot is not None:
            installed_options['_mapped_verifier'] = publication_artifacts
        reported, _, runtime = installed_release(driver.home, driver.applications, trusted=manifest, **installed_options)
        if reported['status'] != 'PASS' or reported['releaseID'] != manifest['releaseID'] or runtime != slots['runtime']:
            raise CutoverRefusal('The Fresh installed package could not be verified.')
        if publication_artifacts() != expected_artifacts:
            raise CutoverRefusal('The Fresh installation publication changed during verification.')
        _require_fresh_selection(driver, runtime)

        selected = {'releases':slots['runtime'].parent, 'applications':driver.applications,
                    'data':driver.data, 'config':driver.config}
        folders = {role:_fresh_volume_identity(volume, volume_uuid, path) for role,path in selected.items()}
        confirm_attempt()
        if _fresh_archive_directories(root, volume, volume_uuid) != (prior, directories, observed_directories):
            raise CutoverRefusal('The Fresh enrollment archive changed during verification.')
        for directory in directories:
            if not os.path.lexists(directory):
                directory.mkdir(mode=0o700)
                _sync(directory.parent)
            private_directory(directory)
            _fresh_volume_identity(volume, volume_uuid, directory)
        archive_state = _fresh_archive_directories(root, volume, volume_uuid)
        if archive_state[0] != prior or any(archive_state[2].get(path) != identity
                                         for path, identity in observed_directories.items()):
            raise CutoverRefusal('The Fresh enrollment archive changed during verification.')
        folders['maintenance'] = archive_state[2][root]
        artifacts = read_legacy_artifact_hashes(driver)
        if artifacts != expected_artifacts:
            raise CutoverRefusal('The earlier records differ from the committed Fresh publication.')
        body = {'format': 2, 'installed': installed, 'folders': folders, 'archive': _archive_digest({}, artifacts)}

        # The verified issuer owns the native key callback. Finish never generates a key for an existing seal.
        confirm_attempt()
        if _fresh_archive_directories(root, volume, volume_uuid) != archive_state:
            raise CutoverRefusal('The Fresh enrollment archive changed during verification.')
        engine = _FreshEnrollmentReader(driver, authority.receipt_key(create=not prior))
        if not prior:
            confirm_attempt()
            _require_fresh_selection(driver, runtime)
            if (_fresh_archive_directories(root, volume, volume_uuid) != archive_state
                    or read_legacy_artifact_hashes(driver) != artifacts
                    or any(volume.identity_at(path) != folders[role] for role,path in selected.items())
                    or publication_artifacts() != expected_artifacts):
                raise CutoverRefusal('The Fresh installation changed before the record could be written.')
            confirm_attempt()
            if engine_floor is not None:
                engine_floor.prepare(engine.receipt_key, body)
                confirm_attempt()
            if seal_check is not None:
                seal_check()
            signed = {'enrollment': body, 'approval': approval}
            place_record(seal_path(root), {'body': signed, 'mac': _tag(engine.receipt_key, signed)})
        reference = digest(canonical(body))
        verified = verified_enrollment(engine, volume)
        if verified != reference:
            if prior:
                original, _ = read_enrollment(root, engine.receipt_key, volume)
                original_folders = original['folders']
                allowed = dict(folders, data=original_folders['data'], config=original_folders['config'])
                if (digest(canonical(original)) == verified and folders != allowed
                        and original == dict(body, folders=allowed)):
                    raise CutoverRefusal(FRESH_REPLACED_FOLDER)
            raise CutoverRefusal('The apps were installed, but their installation record could not be verified. Keep zeroOS closed.')
        verify_empty_start(engine, volume, body)
        if prior and seal_check is not None:
            seal_check()
        if engine_floor is not None:
            engine_floor.settle(engine.receipt_key, body)
        return reference
