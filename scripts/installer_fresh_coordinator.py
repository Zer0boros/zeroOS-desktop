"""Private Fresh Install/Finish composition for the independently verified issuer."""
from contextlib import nullcontext
import hashlib
import json
import os
import stat
import sys

import identity_selection
import installer_apply
import installer_enrollment as enrollment
import installer_fresh as fresh
from installer_engine_floor import FloorEvidenceError
from installer_fresh_engine_floor import FreshFloor, FreshProof
from installer_maintenance_engine import CutoverRefusal, canonical, checked_sha, digest, read_file
import login_binding
import native_installation as installer
from restore_promotion import launcher_locks, require_services_absent

# Gate 2026-12-07-205-installer-remove §2 step 6: publication's first writes, never in the Setup inventory.
PUBLICATION_LOCKS = ('.zeroos/identity-maintenance.lock', '.zeroos-promotion.lock')
STARTED_FOLDER_KEPT = ('A ZeroOS folder is in your home folder and this installer cannot prove it made it. '
                       'Move or rename it, then try again. Nothing was removed.')
# §4.3: the only support names an unfinished first Setup may leave (installation.lock is excluded from D).
REMOVABLE_SUPPORT = frozenset({fresh.FRESH_ATTEMPT, fresh.FRESH_INVENTORY_PARTIAL, login_binding.RECORD,
                               login_binding.PARTIAL, 'installer-starting', 'finder-fresh-offers'})


def _depth(path):
    return 0 if path == '.' else len(path.split('/'))


class _FreshEnrollmentDriver:
    """Supply the existing writer's Fresh scope while the coordinator holds its locks."""

    def __init__(self, home, applications, workspace, manifest, package_digest):
        self.home = home
        self.applications = applications
        self.root = home/installer.SUPPORT/'installer-cutover'
        workspace_root = home/workspace
        self.data = workspace_root/'data'
        self.config = workspace_root/'.zeroos'
        self.old_hash = package_digest
        self.old_slots = installer.targets(applications, home, manifest['releaseID'])
        self.held = False

    def require_custody(self):
        if not self.held:
            raise ValueError('Fresh enrollment requires the installation and launcher locks.')
        return nullcontext()


class _FreshEngineFloor:
    """Attach the existing S8 Fresh writer to one approved completion under the coordinator's held locks."""

    def __init__(self, coordinator, attempt, login, snapshot, finder_guard):
        self.coordinator = coordinator
        self.attempt, self.login, self.snapshot = attempt, login, snapshot
        self.finder_guard = finder_guard
        # The official issuer verifies its own signed team, identifier, executable and engine.
        self.issuer = coordinator.running_issuer()
        self.settled = None

    def _issuer(self):
        current = self.coordinator.running_issuer()
        if type(current) is not dict or current != self.issuer:
            raise ValueError('The running installer changed before its installation floor was recorded.')
        return dict(current)

    def _store(self, key, body):
        coordinator = self.coordinator
        if body['installed'] != coordinator.package[1] or type(self.issuer) is not dict:
            raise ValueError('The Fresh installation floor has a different verified scope.')
        proof = FreshProof(self.attempt['attemptNonce'], self.snapshot['receipt'], self.snapshot['receiptSHA256'],
                           body['installed'], digest(canonical(body)), tuple(body['folders']['maintenance']),
                           self.issuer.get('team'))

        def verify_attempt():
            if (not coordinator.driver.held
                    or coordinator._snapshot(self.attempt, self.login, self.finder_guard, content=False) != self.snapshot):
                raise ValueError('The approved Fresh completion changed before its installation floor was recorded.')
            return proof

        # Install witnesses its own issuer. A Finish adopts an existing witness without reopening that issuer.
        return FreshFloor(coordinator.driver.root, coordinator.volume, key, verify_attempt, self._issuer, self._issuer)

    def prepare(self, key, body):
        try:
            self._store(key, body).prepare()
        except FloorEvidenceError:
            # Still a permanent hold. Only the message changes, when this attempt's existing witness
            # names a different enrollment body: a folder was replaced before the seal (R-CH N1).
            if self._witness_names_other_enrollment(body):
                raise CutoverRefusal(enrollment.FRESH_REPLACED_FOLDER) from None
            raise

    def _witness_names_other_enrollment(self, body):
        from installer_floor_paths import WITNESSES
        from installer_fresh_engine_floor import _LIMIT
        try:
            value = json.loads(read_file(self.coordinator.support/WITNESSES/(self.attempt['attemptNonce']+'.json'), _LIMIT))
            named = value['body']
            return (type(named) is dict and named.get('kind') == 'fresh'
                    and named.get('transaction') == self.attempt['attemptNonce']
                    and type(named.get('enrollment')) is str and named['enrollment'] != digest(canonical(body)))
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            return False

    def settle(self, key, body):
        self.settled = (key, body, self._store(key, body).settle())

    def reread(self, reference):
        """Re-verify the published floor, witness and seal without writing before the fence clears."""
        if self.settled is None or digest(canonical(self.settled[1])) != reference:
            raise ValueError('The Fresh installation floor was not recorded.')
        key, body, engine = self.settled
        if self._store(key, body).settle() != engine:
            raise ValueError('The Fresh installation floor changed.')


_UNCLASSIFIED = object()


class _FreshCoordinator:
    """Takes one verified package and issuer context. No caller path or authority dispatch."""

    def __init__(self, home, applications, package, manifest, manifest_bytes, volume, authority, reverify_payload,
                 *, running_issuer, sealed_members=None, expected_signing=None, runtime_descriptor=_UNCLASSIFIED):
        policy = identity_selection.validate_policy(manifest['releaseProfile']['identity'])
        if (policy['schema'] != 2 or policy['mode'] != 'production-required' or policy['scope'] != 'production'
                or type(manifest_bytes) is not bytes or not 0 < len(manifest_bytes) <= fresh.MAX_KEPT_MANIFEST
                or hashlib.sha256(manifest_bytes).hexdigest() != checked_sha(package[1])
                or json.loads(manifest_bytes) != manifest or not callable(running_issuer)):
            raise ValueError('The verified Fresh installation is unavailable.')
        self.home = home
        self.applications = applications
        self.support = home/installer.SUPPORT
        self.package = package
        self.manifest = manifest
        self.manifest_bytes = manifest_bytes
        self.policy = policy
        self.volume = volume
        self.authority = authority
        self.reverify_payload = reverify_payload
        self.running_issuer = running_issuer
        self.expected_signing = expected_signing
        self.sealed_members = None if sealed_members is None else dict(sealed_members)
        self.driver = _FreshEnrollmentDriver(home, applications, policy['workspace'], manifest, package[1])
        # RM5: the official route's classification of this exact read-only admission, if it made one.
        self._runtime_descriptor = runtime_descriptor

    def _fresh_runtime(self):
        from installer_runtime_package import fresh_runtime_descriptor

        descriptor = getattr(self, '_runtime_descriptor', _UNCLASSIFIED)
        if descriptor is _UNCLASSIFIED:
            descriptor = fresh_runtime_descriptor(self.package, self.manifest)
        # A half-removed leftover runtime (gate 2026-12-07-205 §4.2) refuses Install like an intact one.
        if descriptor is not None and (os.path.lexists(self.support/'runtimes')
                                       or os.path.lexists(self.support/'.zeroos-removing-runtimes')):
            raise ValueError('An earlier AI runtime is present.')
        return descriptor

    def _login(self):
        login = fresh.qualification.actual_account()
        if (login['uid'] != os.getuid() or login['home'] != str(self.home)
                or self.authority.fresh_capability() is not True):
            raise ValueError('The current Fresh installer login could not be verified.')
        return login

    def _require_records(self, attempt, login):
        expected = login_binding.expected_record(login, self.policy['workspace'])
        kept = self.support/'installer-starting'
        final = kept/(self.package[1]+'.json')
        fresh.private_directory(kept)
        login_raw = canonical(login_binding.read(expected))
        manifest_raw = read_file(final, fresh.MAX_KEPT_MANIFEST)
        if (attempt['loginRecord'] != fresh._declared_file(
                self.support/login_binding.RECORD, self.support/login_binding.PARTIAL, login_raw)
                or attempt['keptManifest'] != fresh._declared_file(
                    final, kept/('.'+self.package[1]+'.json.partial'), manifest_raw)
                or manifest_raw != self.manifest_bytes
                or any(os.path.lexists(record['temporary'])
                       for record in (attempt['loginRecord'], attempt['keptManifest']))):
            raise ValueError('The Fresh attempt no longer matches the login or kept package.')

    def inspect_prepublication_cleanup(self):
        """Read the unfinished Setup layout under both locks before offering any cleanup."""
        login = self._login()
        with fresh.single_finder_writer(self.support), installer.installation_lock(self.home, login['uid']):
            return self._inspect_cleanup_locked(login)

    def _read_attempt(self):
        """The fence and its scratch. Only a not-started fence may carry its interrupted 'started' scratch (§4.3)."""
        with fresh._fresh_fence_directory(self.support) as directory:
            attempt, _ = fresh._read_fence(directory, self.support)
            try:
                raw, _ = login_binding._read_bytes(directory, fresh.FRESH_INVENTORY_PARTIAL, os.getuid(), fresh.MAX_RECORD)
            except FileNotFoundError:
                return attempt, None
            if (attempt['setupState'] != 'not-started'
                    or not fresh.canonical(dict(attempt, setupState='started')).startswith(raw)):
                raise ValueError('Earlier Fresh setup inventory publication is present.')
            return attempt, raw

    def _observe_workspace(self, workspace, uuid, message):
        if not os.path.lexists(workspace):
            return []  # An absent workspace counts as empty.
        try:
            return fresh.observe_unified_setup(workspace, self.volume, uuid)
        except (OSError, ValueError) as error:
            raise ValueError(message) from error

    def _inspect_cleanup_locked(self, login, *, remaining_inventory=None):
        if self._login() != login or self.reverify_payload() is not True:
            raise ValueError('The verified Fresh installation changed.')
        uuid = self.volume.mount_identity()[0]
        fence = self.support/fresh.FRESH_ATTEMPT
        fence_id = enrollment._fresh_volume_identity(self.volume, uuid, fence)
        attempt, scratch = self._read_attempt()
        workspace = self.home/self.policy['workspace']
        if (attempt['manifestSHA256'] != self.package[1] or attempt['helperIdentity'] != self.package[2]
                or attempt['dataVolumeUUID'] != uuid):
            raise ValueError('The unfinished installation belongs to a different attempt or volume.')

        # Enumerating also distinguishes a missing child from an unreadable directory.
        # This operation handles only the pre-publication branch. Receipt recovery
        # and terminal reversed receipts have their own rules.
        app_names = set(os.listdir(installer.directory(self.applications)))
        support_names = set(os.listdir(self.support))
        slots = installer.targets(self.applications, self.home, self.manifest['releaseID'])
        if (any(name.startswith('.zeroos-stage-') for name in app_names | support_names)
                or {'installer-history', 'installer-cutover', 'runtimes', '.zeroos-removing-runtimes'} & support_names
                or any(os.path.lexists(workspace/name) for name in PUBLICATION_LOCKS)
                or {slots['controller'].name, slots['viewer'].name} & app_names
                or ('releases' in support_names and os.listdir(installer.directory(slots['runtime'].parent)))):
            # A committed receipt, seal and this attempt's saved directory identities
            # distinguish N6 from other reasons to hold an occupied installation.
            if (attempt['setupState'] == 'inventory-recorded'
                    and os.path.lexists(enrollment.seal_path(self.driver.root))
                    and {'installer-history','installer-cutover'} <= support_names):
                receipt = self.support/'installer-history'/attempt['applyAnchor']['receipt']
                enrollment._fresh_publication_receipt(self.driver, self.volume, uuid, receipt, slots)
                workspace = self.home/self.policy['workspace']
                for entry in attempt['setupInventory']:
                    if entry['path'] in ('data', '.zeroos'):
                        current = self.volume.identity_at(workspace/entry['path'])
                        if current and current[0] == uuid and current != entry['identity']:
                            raise ValueError(enrollment.FRESH_REPLACED_FOLDER)
            raise ValueError('Installation publication has started. Leave the installation files in place.')

        state = attempt['setupState']
        message = 'The workspace no longer matches the saved list of files. The remaining files were kept.'
        if remaining_inventory is not None:
            # During removal: exactly the rows still to be removed (remove_item keeps their directory sizes).
            current = self._observe_workspace(workspace, uuid, message)
            if current != list(remaining_inventory.values()):
                raise ValueError('The workspace changed during removal. ' + message)
        elif state == 'not-started':
            # 206 fix 8 (gate 2026-12-08-206-data-folder-name): the Mac ignores case, so zeroos is the same folder as ZeroOS.
            if workspace.name.casefold() in {name.casefold() for name in os.listdir(self.home)}:
                raise ValueError('The workspace already contains an unfinished Setup.')
            current = []
        elif state == 'inventory-recorded':
            current = self._observe_workspace(workspace, uuid, message)
            self._require_inventory_remainder(attempt['setupInventory'], current, message)
        else:
            # §4.3 [rev 2]: a stop while Setup ran, or after it finished but before the inventory.
            # 206 fix 8, lead decision on review finding 1 (gate 2026-12-08-206-data-folder-name): this state records no
            # identity for the folder, so nothing proves this attempt made a ZeroOS that is there now. It is never removed,
            # even empty, under any spelling (the Mac ignores case); Remove refuses and leaves it.
            if workspace.name.casefold() in {name.casefold() for name in os.listdir(self.home)}:
                raise ValueError(STARTED_FOLDER_KEPT)
            current = []

        if (self._read_attempt() != (attempt, scratch) or self.volume.identity_at(fence) != fence_id
                or self._login() != login):
            raise ValueError('The unfinished installation changed during inspection.')
        # The S4 mutating operation must recheck custody under its own locks.
        return {'attempt': attempt, 'fenceIdentity': fence_id, 'workspace': current,
                'scratch': None if scratch is None else hashlib.sha256(scratch).hexdigest()}

    @staticmethod
    def _require_inventory_remainder(inventory, current, message):
        """Resume (§4.3): absence is the only relaxation, and only as an interrupted removal leaves it.

        Present rows equal their inventory rows (directory sizes ignored); the absent rows are exactly a
        first part of the deepest-first removal order (implementer decision: stricter than any subset).
        """
        by_path = {row['path']: row for row in inventory}
        order = sorted(by_path, key=_depth, reverse=True)
        present = {row['path'] for row in current}
        absent = [path for path in order if path not in present]
        if absent != order[:len(absent)]:
            raise ValueError(message)
        for row in current:
            expected = by_path.get(row['path'])
            if (expected is None or (row['type'], row['identity'], row['sha256']) != (
                    expected['type'], expected['identity'], expected['sha256'])
                    or (row['type'] == 'file' and row['size'] != expected['size'])):
                raise ValueError(message)

    def _pre_setup_files(self, login, snapshot, parent, kept):
        """Observe every declaration under the same pinned directories; never follow a name."""
        attempt = snapshot['attempt']
        if attempt['setupState'] not in ('not-started', 'started', 'inventory-recorded'):
            raise ValueError('This cleanup requires the verified Setup inventory.')
        if (fresh.private_directory(self.support) != [os.fstat(parent).st_dev, os.fstat(parent).st_ino]
                or (kept is None and 'installer-starting' in os.listdir(parent))):
            raise ValueError('The unfinished installation folder changed.')
        if kept is not None:
            fresh._check_child(parent, 'installer-starting', kept)
        pin = self.package[1]
        final, partial = pin+'.json', '.'+pin+'.json.partial'
        if kept is not None and set(os.listdir(kept)) - {final, partial}:
            raise ValueError('Earlier installer files are present. The unfinished installation was kept.')
        with fresh._private_child(parent, 'finder-fresh-offers') as offers:
            # The Check offer was consumed before the fence was made. Today's nonce-
            # based approval cannot identify a file later placed at the same name.
            if offers is not None and pin+'.json' in os.listdir(offers):
                raise ValueError('A later installer offer is present. The unfinished installation was kept.')
        expected = canonical(login_binding.expected_record(login, self.policy['workspace']))
        observations = {}
        for field, directory, full, temporary, content in (
                ('loginRecord', parent, login_binding.RECORD, login_binding.PARTIAL, expected),
                ('keptManifest', kept, final, partial, self.manifest_bytes)):
            declaration = attempt[field]
            if (declaration['size'] != len(content)
                    or declaration['sha256'] != hashlib.sha256(content).hexdigest()):
                raise ValueError('The unfinished installation declaration differs from the verified inputs.')
            if directory is None:
                continue
            for name in (temporary, full):
                try:
                    raw, seen = login_binding._read_bytes(directory, name, login['uid'], len(content))
                except FileNotFoundError:
                    continue
                if not (content.startswith(raw) if name == temporary else raw == content):
                    raise ValueError('The unfinished installation contains a changed file.')
                observations[name] = (seen.st_dev, seen.st_ino, len(raw), hashlib.sha256(raw).hexdigest())
        return observations

    def _unlink_pre_setup_file(self, parent, kept, directory, name, identity, login):
        # Re-read the selected file last. Keep the saved inode open through
        # the descriptor-relative lookup and immediately following unlink.
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != login['uid']
                    or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1
                    or (info.st_dev, info.st_ino, info.st_size) != identity[:3]):
                raise ValueError('The unfinished installation file changed before removal.')
            with os.fdopen(fd, 'rb', closefd=False) as handle:
                data = handle.read(identity[2]+1)
            if (len(data) != identity[2] or hashlib.sha256(data).hexdigest() != identity[3]
                    or fresh.private_directory(self.support) != [os.fstat(parent).st_dev, os.fstat(parent).st_ino]):
                raise ValueError('The unfinished installation file changed before removal.')
            if directory == kept:
                fresh._check_child(parent, 'installer-starting', kept)
            now = os.fstat(fd)
            if (now.st_uid != info.st_uid or now.st_mode != info.st_mode or now.st_nlink != 1
                    or now.st_size != info.st_size or now.st_mtime_ns != info.st_mtime_ns
                    or not login_binding._same_entry(directory, name, now)):
                raise ValueError('The unfinished installation file changed before removal.')
            os.unlink(name, dir_fd=directory)
            os.fsync(directory)
            if os.fstat(fd).st_nlink != 0:
                raise ValueError('An installation file changed during removal. Removal stopped.')
        finally:
            os.close(fd)

    def _require_declared_subset(self, snapshot, files):
        # After Setup started both records were complete; either may already be gone (resume, §4.3).
        if (snapshot['attempt']['setupState'] != 'not-started'
                and set(files) - {login_binding.RECORD, self.package[1]+'.json'}):
            raise ValueError('The saved Setup files changed before removal.')

    def _remove_scope(self, login, snapshot, files):
        """D for 'setup-interrupted' (gate §4.5), with the closed support list and the household blockers."""
        from installer_finder_remove import RemoveRefusal, household_blockers, scope_digest, support_scope
        uuid = self.volume.mount_identity()[0]
        identity, names = support_scope(self.support, self.volume, uuid)
        if set(names) - REMOVABLE_SUPPORT:
            raise RemoveRefusal('Earlier installer files are present. The unfinished installation was kept.')
        household_blockers(self.home, self.applications, self.policy['workspace'], exempt=self.policy['workspace'])
        attempt = snapshot['attempt']
        items = {
            'attempt': hashlib.sha256(canonical(attempt)).hexdigest(), 'fence': snapshot['fenceIdentity'],
            'setupState': attempt['setupState'], 'scratch': snapshot['scratch'],
            'workspace': [[row['path'], row['type'], row['identity'][1], row['sha256']] for row in snapshot['workspace']],
            'files': {name: [seen[1], seen[2], seen[3]] for name, seen in sorted(files.items())},
        }
        return scope_digest('setup-interrupted', login['uid'], uuid, self.package, identity, names, items)

    def inspect_remove(self, *, finder_guard=None):
        """Read-only, under the caller's Finder mutex: the X2 Remove scope D, or a refusal.

        No installation_lock, lock-stack selection, approval, key or record is touched (gate §4.3 Check).
        """
        login = self._login()
        snapshot = self._inspect_cleanup_locked(login)
        with fresh._fresh_fence_directory(self.support) as parent, fresh._private_child(parent, 'installer-starting') as kept:
            files = self._pre_setup_files(login, snapshot, parent, kept)
            self._require_declared_subset(snapshot, files)
            return self._remove_scope(login, snapshot, files)

    def remove(self, *, expected_scope=None):
        """The X2 Remove route (§4.5 steps 1-4): read-only D, approval code 4 for D, D again under both locks."""
        login = self._login()
        with fresh.single_finder_writer(self.support) as finder_guard:
            scope = self.inspect_remove(finder_guard=finder_guard)
            if expected_scope is not None and scope != expected_scope:
                raise ValueError('The unfinished installation changed after Check. Nothing was removed.')
            if self.authority.approve_fresh('remove', scope) is not True:
                raise ValueError('Removing the unfinished installation was not approved.')
            with installer.installation_lock(self.home, login['uid']):
                self._remove_locked(login, approved_scope=scope)

    def _remove_locked(self, login, *, continuing_install=None, approved_scope=None):
        snapshot = self._inspect_cleanup_locked(login)
        with fresh._fresh_fence_directory(self.support) as parent, fresh._private_child(parent, 'installer-starting') as kept:
            initial = self._pre_setup_files(login, snapshot, parent, kept)
            self._require_declared_subset(snapshot, initial)
            if continuing_install is not None:
                if snapshot['attempt'] != continuing_install:
                    raise ValueError('The installation selected for cancellation changed.')
            elif (type(approved_scope) is not str or len(approved_scope) != 64
                  or self._remove_scope(login, snapshot, initial) != approved_scope):
                raise ValueError('The unfinished installation changed after approval.')

            inventory = {row['path']: row for row in snapshot['workspace']}
            fixed = {key: snapshot[key] for key in ('attempt', 'fenceIdentity', 'scratch')}
            remaining = dict(initial)
            def recheck():
                current = self._inspect_cleanup_locked(login, remaining_inventory=inventory)
                if ({key: current[key] for key in fixed} != fixed
                        or self._pre_setup_files(login, snapshot, parent, kept) != remaining):
                    raise ValueError('The unfinished installation changed after approval.')

            if inventory:
                from installer_fresh_inventory_remove import remove_item
                for relative in sorted(inventory, key=_depth, reverse=True):
                    remove_item(self.home, self.policy['workspace'], inventory, relative, self.volume, recheck)
            for name, identity in initial.items():
                recheck()
                directory = parent if name in (login_binding.RECORD, login_binding.PARTIAL) else kept
                self._unlink_pre_setup_file(parent, kept, directory, name, identity, login)
                del remaining[name]

            # A previous invocation may have stopped after an unlink and before
            # syncing that directory. Sync both even when no file remains.
            if kept is not None:
                os.fsync(kept)
            os.fsync(parent)
            recheck()
            if snapshot['scratch'] is not None:
                self._unlink_fence_scratch(parent, snapshot['scratch'])
            current, observed = fresh._read_fence(parent, self.support)
            fresh._require_absent_fence_scratch(parent)
            if (current != snapshot['attempt'] or observed.st_ino != snapshot['fenceIdentity'][1]
                    or self.volume.identity_at(self.support/fresh.FRESH_ATTEMPT) != snapshot['fenceIdentity']
                    or not os.path.samestat(os.fstat(parent), self.support.lstat())
                    or not login_binding._same_entry(parent, fresh.FRESH_ATTEMPT, observed)):
                raise ValueError('The unfinished installation changed before removal.')
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            with os.fdopen(os.open(fresh.FRESH_ATTEMPT, flags, dir_fd=parent), 'rb') as fence:
                info = os.fstat(fence.fileno())
                if (not os.path.samestat(info, observed) or info.st_nlink != 1
                        or fence.read(fresh.MAX_RECORD + 1) != fresh.canonical(current)
                        or not login_binding._same_entry(parent, fresh.FRESH_ATTEMPT, info)):
                    raise ValueError('The unfinished installation changed before removal.')
                os.unlink(fresh.FRESH_ATTEMPT, dir_fd=parent)
                os.fsync(parent)
                if os.fstat(fence.fileno()).st_nlink != 0:
                    raise ValueError('The installation record changed during removal. Removal stopped.')


    def _unlink_fence_scratch(self, parent, digest_value):
        """The not-started fence's interrupted 'started' scratch goes just before the fence (§4.3)."""
        fd = os.open(fresh.FRESH_INVENTORY_PARTIAL, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        try:
            info = os.fstat(fd)
            raw = os.pread(fd, fresh.MAX_RECORD + 1, 0)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
                    or hashlib.sha256(raw).hexdigest() != digest_value
                    or not login_binding._same_entry(parent, fresh.FRESH_INVENTORY_PARTIAL, info)):
                raise ValueError('The unfinished installation changed before removal.')
            os.unlink(fresh.FRESH_INVENTORY_PARTIAL, dir_fd=parent)
            os.fsync(parent)
            if os.fstat(fd).st_nlink != 0:
                raise ValueError('The installation record changed during removal. Removal stopped.')
        finally:
            os.close(fd)

    def _snapshot(self, attempt, login, finder_guard=None, *, content=True):
        """Full by default. Light (content=False, X21) is opt-in at named sites and refused off the read-only committed path."""
        uuid = self.volume.mount_identity()[0]
        if (self._login() != login or attempt['setupState'] != 'inventory-recorded'
                or (attempt['manifestSHA256'], attempt['helperIdentity']) != tuple(self.package[1:])
                or attempt['dataVolumeUUID'] != uuid):
            raise ValueError('The approved Fresh completion scope changed.')
        fence = self.support/fresh.FRESH_ATTEMPT
        fence_id = enrollment._fresh_volume_identity(self.volume, uuid, fence)
        if attempt['schema'] == 3:
            from installer_mapped_fresh_publication import committed_snapshot, read_completion_attempt

            observed = committed_snapshot(self, finder_guard=finder_guard, read_only=True, content=content)
            if (read_completion_attempt(self.support) != attempt or self.volume.identity_at(fence) != fence_id
                    or observed['receipt'] != attempt['applyAnchor']['receipt']):
                raise ValueError('The verified Fresh fence or publication was replaced.')
            return {'fenceIdentity': fence_id, 'fenceSHA256': hashlib.sha256(canonical(attempt)).hexdigest(),
                    'receipt': observed['receipt'], 'receiptIdentity': observed['receiptIdentity'],
                    'receiptSHA256': observed['receiptSHA256']}
        fresh.require_unified_attempt(self.support, attempt)
        self._require_records(attempt, login)
        receipt = self.support/'installer-history'/attempt['applyAnchor']['receipt']
        receipt_id = enrollment._fresh_volume_identity(self.volume, uuid, receipt)
        proof = enrollment._fresh_publication_receipt(
            self.driver, self.volume, uuid, receipt, self.driver.old_slots)
        fresh.require_unified_attempt(self.support, attempt)
        if (self.volume.identity_at(fence) != fence_id or self.volume.identity_at(receipt) != receipt_id):
            raise ValueError('The verified Fresh fence or publication was replaced.')
        return {
            'fenceIdentity': fence_id,
            'fenceSHA256': hashlib.sha256(canonical(attempt)).hexdigest(),
            'receipt': receipt.name,
            'receiptIdentity': receipt_id,
            'receiptSHA256': next(iter(proof['apps'].values())),
        }

    def _seal(self, action, approval, attempt, login, snapshot, finder_guard):
        uuid = attempt['dataVolumeUUID']
        receipt = self.support/'installer-history'/snapshot['receipt']

        def check_attempt(requested, confirmation, *, manifestSHA256, receipt, volume_uuid, content=True):
            if ((requested, confirmation, manifestSHA256, receipt.name, volume_uuid)
                    != (action, approval, self.package[1], snapshot['receipt'], uuid)
                    or receipt != self.support/'installer-history'/snapshot['receipt']
                    or self._snapshot(attempt, login, finder_guard, content=content) != snapshot
                    or (action == 'install' and fresh.unified_install_approval(
                        self.package, login['uid'], self.volume.mount_identity(), attempt['attemptNonce']) != approval)):
                raise ValueError('The approved Fresh completion changed before enrollment.')

        with installer.installation_lock(self.home, login['uid']), launcher_locks(self.home):
            require_services_absent((8080, 8090, 8787))
            if self.reverify_payload() is not True:
                raise ValueError('The verified Fresh package changed after approval.')
            self.driver.held = True
            try:
                binding = dict(manifestSHA256=self.package[1], receipt=receipt, volume_uuid=uuid)
                check_attempt(action, approval, content=False, **binding)

                # X21: identities only between the custody points; contents at F2 (seal) and F3 (clear).
                def light_attempt(*args, **kwargs):
                    check_attempt(*args, content=False, **kwargs)

                floor = _FreshEngineFloor(self, attempt, login, snapshot, finder_guard)
                options = {} if self.expected_signing is None else {'expected_signing': self.expected_signing}
                full_check = None
                if attempt['schema'] == 3:
                    full_check = lambda: check_attempt(action, approval, content=True, **binding)
                    options['mapped_snapshot'] = lambda: self._snapshot(attempt, login, finder_guard, content=False)
                    options['seal_check'] = full_check
                reference = enrollment.publish_fresh_enrollment(
                    self.driver, self.volume, manifest=self.manifest, manifest_bytes=self.manifest_bytes,
                    receipt=receipt, action=action, confirmation=approval, volume_uuid=uuid,
                    check_attempt=light_attempt, authority=self.authority, engine_floor=floor, **options)
                check_attempt(action, approval, content=False, **binding)
                floor.reread(reference)
                if full_check is not None:
                    full_check()
            finally:
                self.driver.held = False
        if self.volume.identity_at(self.support/fresh.FRESH_ATTEMPT) != snapshot['fenceIdentity']:
            raise ValueError('The completed Fresh setup fence was replaced.')
        clear_options = {}
        if attempt['schema'] == 3:
            from installer_mapped_fresh_publication import _read_mapped_fence

            clear_options['_read_completed'] = _read_mapped_fence
        fresh.clear_unified_attempt(self.support, attempt, fence_file_id=snapshot['fenceIdentity'][1], **clear_options)
        # 206 item 16 (INST-206 point 3): the install is finished; still under the single Finder writer, remove
        # this attempt's two empty stage folders. A folder left in place never fails the finished install.
        if installer.remove_empty_stages(self.support, self.applications, receipt.stem):
            try:
                sys.stderr.write('zeroOS installer: an empty stage folder was left in place.\n')
                sys.stderr.flush()
            except (OSError, ValueError):
                pass
        return receipt

    def install(self, token, *, progress_enabled=False, cancel_fd=None):
        from installer_fresh_cancel import InstallCancellation

        mapped = self._fresh_runtime() is not None
        login = self._login()
        control = None if cancel_fd is None else InstallCancellation(cancel_fd)
        def cancellation(attempt=None, *, last=False):
            if control is not None and control.poll(last=last):
                fresh._progress(progress_enabled, 40)  # F6 §4.4: cancel accepted, before the reverse.
                if attempt is not None:
                    self._remove_locked(login, continuing_install=attempt)
                raise fresh.InstallCancelled('Installation cancelled. Nothing was installed.')
        with fresh._unified_prepared_attempt_with_guard(
                self.package, self.home, self.applications, self.manifest, self.manifest_bytes, token,
                self.volume, self.authority, reverify_payload=self.reverify_payload,
                progress_enabled=progress_enabled, cancellation=cancellation) as ((attempt, name, fence_id), finder_guard):
            def reverify_before_apply():
                return (self.reverify_payload() is True
                        and self.volume.identity_at(self.support/fresh.FRESH_ATTEMPT) == fence_id)

            written = []
            if mapped:
                from installer_mapped_fresh_publication import publish_install

                def report_copy(event):
                    fresh._progress(True, event)

                attempt, fence_id, receipt_identity = publish_install(
                    self, attempt, fence_id, finder_guard, emit=report_copy if progress_enabled else None)
                written.append(receipt_identity)
            else:
                installer_apply.apply_fresh_anchored(
                    self.home, self.applications, self.package, new_receipt_name=name, attempt=attempt,
                    volume=self.volume, reverify_payload=reverify_before_apply, capture_receipt=written.append,
                    sealed_members=self.sealed_members)
            snapshot = self._snapshot(attempt, login, finder_guard, content=False)
            if (snapshot['fenceIdentity'] != fence_id
                    or written != [(tuple(snapshot['receiptIdentity']), snapshot['receiptSHA256'])]):
                raise ValueError('The Fresh publication changed before enrollment.')
            # 206 amendment §10 (Owner: "the install always finishes"): from stage 5 no Cancel is read again; a byte
            # that raced the last poll stays unread and the install runs to its seal.
            fresh._progress(progress_enabled, 6)
            return self._seal('install', attempt['approval'], attempt, login, snapshot, finder_guard)

    def inspect_finish(self, *, finder_guard=None):
        """Read-only, under the caller's Finder mutex: the exact scope Finish would approve, or a refusal.

        No approval, key, lock file or record is touched; Finish repeats all of it under its own locks.
        """
        login = self._login()
        from installer_mapped_fresh_publication import read_completion_attempt

        return self._snapshot(read_completion_attempt(self.support), login, finder_guard)

    def finish(self):
        login = self._login()
        from installer_mapped_fresh_publication import read_completion_attempt

        with fresh.single_finder_writer(self.support) as finder_guard:
            attempt = read_completion_attempt(self.support)
            snapshot = self._snapshot(attempt, login, finder_guard, content=False)
            if self.reverify_payload() is not True:
                raise ValueError('The verified Fresh package changed before approval.')
            scope = {
                'domain': 'zeroos/finish-install-approval/v1', 'action': 'finish', 'uid': login['uid'],
                'volumeUUID': attempt['dataVolumeUUID'], 'manifest': self.package[1], 'helper': self.package[2],
                'nonce': attempt['attemptNonce'], 'snapshot': snapshot,
            }
            approval = hashlib.sha256(canonical(scope)).hexdigest()
            if self.authority.approve_fresh('finish', approval) is not True:
                raise ValueError('Finishing the installation was not approved on this computer.')
            return self._seal('finish', approval, attempt, login, snapshot, finder_guard)
