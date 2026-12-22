"""Installed cutover authority. Only the separately signed entry can run it."""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from hashlib import sha256
import ctypes
import hmac
import json
import os
from pathlib import Path
import shutil
import socket
import stat
import subprocess
import sys
import uuid

import installer_apply
import installer_transaction as publication
import native_installation as installer
from installed_controller_handoff import (InstalledControllerProcess, cutover_binding,
    installation_lock_paths, lock_descriptions, verified_issuer)
from installer_checkpoint_set import CheckpointSet, _identity
from installer_cutover import InstalledPublication, MissingAppsPublication, read_signed_entry_request, signed_update_request_bytes
from installer_update_scope import _scope_mac, _verified_scope, bind_enrolled_start, read_enrolled_scope
from installer_launcher_handoff import check_http, group_gone, immutable_input, listener_absent, listener_owned, retire_child, wait_for
from installer_maintenance_engine import (Cutover, CutoverRefusal, canonical,
    assert_no_cutover_marker, checked_sha, digest, place_record, private_directory, read_object)
from installer_maintenance_transport import inspect_process, persist_selected_door_stamp
from installer_rollback_backup import ROLLBACK_BACKUP_69194, RollbackBackupRefusal, require_69194_backup
from installer_update_policy import LIVE_UPDATES_ENABLED, allows_scoped_update
from installer_update_progress import inherited_progress, writable_progress
from launcher import spawn_owned_service


PORTS = (8080, 8090, 8787)
NATIVE_FLAGS = ('--installed-cutover', '--installed-cutover-outcome')
REFUSAL = 'The installed update or its recovery could not be verified.'
FOREIGN_RECOVERY_HOLD_MESSAGE = 'This installer cannot continue while another zeroOS update needs attention. Keep zeroOS closed. Your installation files were kept.'


class _ForeignAttemptHold(CutoverRefusal):
    pass


class MacAuthority:
    """Local Authentication and Keychain methods exported by the signed entry."""

    def __init__(self):
        process = ctypes.CDLL(None)
        self._approve = process.zeroos_installer_approve
        self._approve.argtypes = [ctypes.c_char_p]
        self._approve.restype = ctypes.c_int
        self._key = process.zeroos_installer_journal_key
        self._key.argtypes = [ctypes.c_int, ctypes.c_void_p]
        self._key.restype = ctypes.c_int
        self._trust = process.zeroos_installer_trust
        self._trust.argtypes = [ctypes.c_void_p]
        self._trust.restype = ctypes.c_int

    def receipt_key(self, *, create=False):
        result = ctypes.create_string_buffer(32)
        if self._key(int(create), result) != 1:
            raise CutoverRefusal('The installed journal key is unavailable.')
        return result.raw

    def confirm(self, plan):
        pin = digest(canonical(plan.__dict__))
        if self._approve(pin.encode('ascii')) != 1:
            raise CutoverRefusal('The update was not approved on this computer.')
        return pin

    def approve_missing_apps(self, action, pin):
        code = {'place-apps': 1, 'update-apps-absent': 2}.get(action)
        if code is None:
            raise CutoverRefusal(REFUSAL)
        approve = ctypes.CDLL(None).zeroos_installer_approve_missing_apps
        approve.argtypes = [ctypes.c_int, ctypes.c_char_p]
        approve.restype = ctypes.c_int
        if approve(code, checked_sha(pin).encode('ascii')) != 1:
            raise CutoverRefusal('The installation was not approved on this computer.')
        return pin

    def trust(self):
        result = ctypes.create_string_buffer(32)
        if self._trust(result) != 1:
            raise CutoverRefusal('The current trust settings could not be verified.')
        return result.raw.hex()


def _packages(request, *, incoming_verified=None):
    if request.schema != 2 or request.previous[0] is None:
        raise CutoverRefusal(REFUSAL)
    incoming = installer_apply._open_package(request.incoming)
    if incoming_verified is not None:
        incoming_verified()
    if 'releaseDescriptionSHA256' in incoming:
        raise CutoverRefusal(REFUSAL)
    prior = installer_apply._open_package(request.previous)
    policy = incoming['releaseProfile']['identity']
    from qualification import actual_account

    login = actual_account()
    home = installer.directory(login['home'])
    installed_path = installer.deployment_destination(incoming['installationProfile'],
        incoming['releaseProfile'], incoming['localSigning'])
    if installed_path is None:
        raise CutoverRefusal(REFUSAL)
    applications = installer.directory(installed_path)
    for manifest in (incoming, prior):
        installer_apply._verify_recovery_destination(manifest, home, applications)
    if (installer_apply._build(prior) >= installer_apply._build(incoming)
            or prior['releaseID'] == incoming['releaseID']
            or prior['releaseProfile']['identity'] != policy
            or prior['localSigning'] != incoming['localSigning']
            or prior.get('keyHelper') != incoming.get('keyHelper') or 'cutover' not in incoming):
        raise CutoverRefusal(REFUSAL)
    return home, applications, incoming, prior


def _expected_entry(request, incoming):
    from installer_issuer_runtime import issuer_entry
    entry = issuer_entry(request.incoming[0])
    pins = incoming['cutover']
    if verified_issuer(entry, pins['issuerCDHash']) != pins['issuerSHA256']:
        raise CutoverRefusal(REFUSAL)
    return entry


def _running_entry(request, incoming):
    entry = _expected_entry(request, incoming)
    if inspect_process(os.getpid()).executable != str(entry):
        raise CutoverRefusal(REFUSAL)


def _ordinary_selected(release):
    import identity_selection
    return identity_selection.select(release)


def _authenticated_context(root, request, key, value=None):
    tx = uuid.UUID(request.receipt[:-5]).hex
    path = root/'maintenance-history'/(tx+'.scope')
    pins = [list(request.incoming[1:]), list(request.previous[1:])]
    if value is not None:
        path.parent.mkdir(mode=0o700, exist_ok=True)
        private_directory(path.parent)
        row = {'schema':1, 'transaction':tx, 'packages':pins, 'selected':value}
        place_record(path, {'body':row, 'mac':_scope_mac(key, row)})
    private_directory(path.parent)
    row = _verified_scope(read_object(path), tx, key)
    if row['packages'] != pins:
        raise CutoverRefusal(REFUSAL)
    return row['selected']


class InstalledCutover(Cutover):
    marker_scope = 'installed-cutover-v1'

    def __init__(self, driver, key):
        self.scope = driver
        super().__init__(driver.root, driver, driver.checkpoint, receipt_key=key)
        self.data = driver.data

    def _custody(self):
        return self.driver.require_custody()

    def _directory_scope(self):
        return {'data':_identity(self.data), 'config':_identity(self.driver.config),
                'releases':self._release_scope()}

    def _release_scope(self):
        return _identity(self.driver.slots['runtime'].parent)

    def _verify_previous_pair(self, plan):
        if self.driver.old_hash != plan.previous:
            raise CutoverRefusal(REFUSAL)
        self.driver._assert_pair(self.driver.prior)

    def _active_release(self):
        return self.driver.selected_package()

    def _verify_target(self, target):
        self.driver.verify_offer(target)

    def _approve(self, plan, _grant, authority):
        return authority.confirm(plan)

    def _stamp_release(self, plan):
        return self.driver.incoming['releaseID']

    def _select(self, expected, target):
        if (expected,target)==(self.driver.old_hash,self.driver.new_hash):
            self.driver.require_readable_model_library(target)
            if getattr(self.driver, 'records', None) is None:
                publication.begin(self.driver.receipt,self.driver.moves,anchors=self.driver.anchors)
            else:
                self.driver.app_publication.begin()
            self.driver.app_publication.publish_closed()
        elif (expected,target)==(self.driver.new_hash,self.driver.old_hash):
            self.driver.app_publication.reverse()
        else:
            raise CutoverRefusal(REFUSAL)

    def _commit_publication(self):
        self.driver.app_publication.commit_checked()

    def _activate_committed(self, restricted):
        from restore_promotion import require_clean_off
        restricted.release()
        if self.driver.retire() is not True:
            raise CutoverRefusal('The committed maintenance services did not shut down cleanly.')
        require_clean_off(self.driver.home)
        return True

    def _recovered_commit(self, record):
        if self._pending_commit(record) and record['reason'] not in ('activation','handoff'):
            self._replace_journal(record,{**record,'reason':'activation'})

    def _rollback_custody(self, checkpoint, expected_binding):
        return self.driver.rollback_configuration_custody(checkpoint, expected_binding)

    def _check_previous_start(self):
        return self.driver.check_previous_start()


class InstalledApiProcess:
    """A direct child. Keep the authenticated stream open for its entire lifetime."""

    def __init__(self, runtime, release, inventory, tx, stamp, *, home, record_process):
        from owned_runtime import resolve_owned_node
        node = Path(resolve_owned_node(runtime))
        loader = runtime/'node_modules/tsx/dist/loader.mjs'
        entry = runtime/'scripts/maintenance-api-installed-entry.mjs'
        self.binding = {'release':release,'inventory':inventory,'transaction':tx,'stamp':stamp}
        self.port = PORTS[2]
        self.child = self.process = self.reader = None
        self.control, private = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        self.control.settimeout(90)
        try:
            with private:
                self.child = spawn_owned_service([str(node),'--import',str(loader),str(entry),
                    release,inventory,tx,stamp,str(private.fileno())],
                    {'PATH':'/usr/bin:/bin','HOME':str(home),'LC_ALL':'C'},
                    (private.fileno(),), stdout=subprocess.DEVNULL, cwd=runtime)
            self.process = inspect_process(self.child.pid)
            if self.process.executable != str(node) or self.process.group != self.child.pid:
                raise CutoverRefusal(REFUSAL)
            record_process('api',self.process)
            self.reader = self.control.makefile('rb')
            self._expect('closed')
        except BaseException:
            self.close()
            raise

    def _expect(self, kind):
        expected = {'kind':kind, 'pid':self.child.pid, 'address':'127.0.0.1', 'port':self.port}
        if json.loads(self.reader.readline(513)) != expected or not listener_owned(self.process,self.port):
            raise CutoverRefusal(REFUSAL)

    def prepare(self):
        self.control.sendall(canonical({'kind':'prepare',**self.binding}))
        self._expect('prepared')

    def open(self):
        self.control.sendall(canonical({'kind':'open',**self.binding}))
        self._expect('open')
        if not check_http(self.port,200):
            raise CutoverRefusal(REFUSAL)

    def closed(self):
        return listener_owned(self.process,self.port) and all(check_http(self.port,503,method=method)
            for method in ('GET','POST','OPTIONS','CONNECT'))

    def close(self):
        """Prove retirement and report whether the owned child closed cooperatively."""
        child = self.child
        cooperative = child is not None and child.poll() is None
        if self.reader is not None:
            self.reader.close()
            self.reader = None
        self.control.close()
        if child is None:
            return False
        try:
            child.wait(timeout=12)
        except subprocess.TimeoutExpired:
            cooperative = False
            if self.process is None:
                raise CutoverRefusal(REFUSAL) from None
            retire_child(child,self.process)
        if not group_gone(child.pid) or not listener_absent(self.port):
            raise CutoverRefusal(REFUSAL)
        self.child = None
        return cooperative and child.returncode==0


class ClosedStage:
    def __init__(self, owner, controller, api, plan, stamp, *, door=None):
        self.owner, self.controller, self.api = owner, controller, api
        self.plan, self.stamp, self.proof = plan, stamp, None
        # The apps-only Update keeps its stamp in installer-owned control storage.
        self.door = owner.data if door is None else door

    def challenge(self, facts):
        if (not self.api.closed() or not self.controller.check(503)
                or self.owner.facts() != facts):
            raise CutoverRefusal(REFUSAL)
        self.api.prepare()
        self.proof = digest(canonical([self.plan.transaction, facts, digest(self.stamp)]))
        return self.proof

    def open(self, proof):
        if (proof != self.proof or self.proof is None or not self.api.closed()
                or not self.controller.check(503) or self.owner.facts() != self.plan.facts):
            raise CutoverRefusal(REFUSAL)
        self.controller.verify_stamp_before_publication(self.stamp)
        persist_selected_door_stamp(self.door,self.plan.transaction,self.stamp)
        return digest(self.stamp)

    def release(self):
        self.api.open()
        self.controller.open()


class InstalledDriver:
    """Production publication, read-only health, and custody of the two children."""

    def __init__(self, request, home, applications, incoming, prior, selected, authority, key, *, expected_signing=None):
        self.home, self.incoming, self.prior, self.authority = home,incoming,prior,authority
        self.expected_signing = expected_signing
        self.applications, self.request, self.key = applications,request,key
        self.root = home/installer.SUPPORT/'installer-cutover'
        self.data, self.config = Path(selected['data']),Path(selected['config'])
        self.new_hash, self.old_hash = request.incoming[1],request.previous[1]
        self.tx = uuid.UUID(request.receipt[:-5]).hex
        self.slots = installer.targets(applications,home,incoming['releaseID'])
        self.records = None
        self.operation_history = self.root / 'maintenance-history'
        self.old_slots = installer.targets(applications,home,prior['releaseID'])
        self.staged = installer.staging_slots(self.root.parent,applications,incoming['releaseID'],request.receipt[:-5])
        self.retained = self.staged['controller'].parent/'previous'
        self.receipt = self.root.parent/'installer-history'/request.receipt
        self.slots['zvid'] = applications/installer.ZVID_APP
        self.staged['zvid'] = self.staged['controller'].parent/installer.ZVID_APP
        self.publish_zvid, self.prior_zvid = selected['zvid']
        self.moves = tuple(installer_apply._moves(self.slots,self.staged,self.old_slots,
            publish_zvid=self.publish_zvid,retain_zvid=self.prior_zvid is not None))
        self.anchors = [list(request.incoming[1:]),list(request.previous[1:]),os.getuid(),self.tx,selected]
        self.app_publication = InstalledPublication(self.receipt,self.moves,self.anchors,
            self.verify_candidate,self.verify_retained)
        self.controller = self.api = self.held = None

    def _bind_enrolled_records(self, key, volume, enrollment):
        from installer_enrolled_cutover import derived_key, layout
        self.operation_history = layout(self.root) / 'maintenance-history'
        self.key = derived_key(key, volume, self.root, enrollment, 'process')
        self.records = publication.EnrolledReceipts(self.root, self.tx, key, enrollment, volume)
        self.receipt = self.records.publication_path

    def use_enrolled_records(self, key, volume, enrollment):
        InstalledDriver._bind_enrolled_records(self, key, volume, enrollment)
        self.app_publication = InstalledPublication(self.receipt, self.moves, self.anchors, self.verify_candidate,
                                    self.verify_retained, records=self.records.publication(self.moves))

    def checkpoint(self, root, tx):
        if root != self.root or tx != self.tx:
            raise CutoverRefusal(REFUSAL)
        if self.records is None:
            return CheckpointSet.for_installed_selection(root.parent,tx,data=self.data,configuration=self.config)
        return CheckpointSet.for_installed_selection(root.parent,tx,data=self.data,configuration=self.config,records=self.records)

    @contextmanager
    def require_custody(self):
        if not self.held:
            raise CutoverRefusal(REFUSAL)
        yield

    @contextmanager
    def rollback_configuration_custody(self, checkpoint, expected_binding):
        """Lock the original and restored files before the restored directory can go live."""
        name = 'identity-maintenance.lock'
        canonical = self.config/name
        with self.require_custody(), checkpoint.configuration_restore_directories(expected_binding) as directories:
            original, restored = (path/name for path, _ in directories)
            prior = self.held
            inherited = prior.get(canonical, prior.get(original))
            if inherited is None:
                raise CutoverRefusal(REFUSAL)
            named = {path/name: os.stat(name, dir_fd=directory, follow_symlinks=False)
                     for path, directory in directories}
            matches = [path for path, info in named.items() if os.path.samestat(info, os.fstat(inherited))]
            if len(matches) != 1:
                raise CutoverRefusal(REFUSAL)
            with lock_descriptions((original, restored), retained={matches[0]: inherited}, create_missing=False) as held:
                for path, directory in directories:
                    if not os.path.samestat(os.fstat(held[path/name]), os.stat(name, dir_fd=directory, follow_symlinks=False)):
                        raise CutoverRefusal(REFUSAL)
                def select_restored_lock():
                    directory = directories[1][1]
                    if (not os.path.samestat(os.fstat(directory), self.config.lstat())
                            or not os.path.samestat(os.fstat(held[restored]), canonical.lstat())):
                        raise CutoverRefusal(REFUSAL)
                    self.held = {**prior, canonical: held[restored]}
                try:
                    yield select_restored_lock
                finally:
                    self.held = prior

    def require_readable_model_library(self, target):
        from installer_model_library_selection import require_readable_store, selected_reader_version
        if target not in (self.old_hash, self.new_hash):
            raise CutoverRefusal(REFUSAL)
        with self.require_custody():
            manifest = self.incoming if target == self.new_hash else self.prior
            require_readable_store(self.config, self.held, selected_reader_version(manifest))

    def verify_offer(self, target):
        if target != self.new_hash or installer_apply._open_package(self.request.incoming) != self.incoming:
            raise CutoverRefusal(REFUSAL)

    def selected_package(self):
        # The exact app journal disambiguates a process loss between individual
        # publication renames. Checks of signed files still precede commit/restore.
        if os.path.lexists(self.receipt):
            state = (self.app_publication.report() if getattr(self, 'records', None) is not None
                     else publication.report(self.receipt))['state']
            if state in ('publishing','checking-startup','committed','rolling-back','rollback-incomplete'):
                return self.new_hash
        return self.old_hash

    def verify_candidate(self):
        self._assert_pair(self.incoming)

    def verify_retained(self):
        if getattr(self, 'records', None) is None:
            installer_apply._verify_retained(self.receipt,self.moves,self.prior,self.prior_zvid,self.anchors)
        else:
            installer_apply._verify_retained_originals(self.app_publication.owned_originals(), self.prior, self.prior_zvid)

    def _assert_pair(self, manifest):
        from release_preflight import installed_release
        signing = {} if self.expected_signing is None else {'expected_signing': self.expected_signing}
        found, _, _ = installed_release(self.home,self.applications,trusted=manifest, **signing,
                                        **self._mapped_reader(manifest))
        if found['releaseID'] != manifest['releaseID']:
            raise CutoverRefusal(REFUSAL)

    def _pair_slots(self, manifest):
        """The installed slots and manifest pin of the candidate or the previous pair (B4c, gate 2026-12-07 (c))."""
        if manifest is self.incoming:
            return self.slots, self.new_hash
        if manifest is self.prior:
            return self.old_slots, self.old_hash
        raise CutoverRefusal(REFUSAL)

    def _mapped(self, manifest):
        """True only when the pair's own pinned inventory names an AI runtime descriptor (a mapped shell).

        The inventory is read from the pair's own slot and must equal the trusted manifest's pin, so only
        the trusted manifest can select the mapped reader. Anything else (no pin, no slot inventory, other
        bytes, another format) keeps the inline reader, which verifies the inventory itself and refuses a
        shell without its runtime: this choice can never accept what the inline reader refuses.
        """
        from installer_apps_runtime import mapped_inventory
        slots, _ = self._pair_slots(manifest)
        return mapped_inventory(slots['inventory'], manifest.get('runtimeInventorySha256'))

    def _mapped_reader(self, manifest):
        """installed_release options: a mapped shell is read with its content-addressed runtime placement.

        An inline-runtime release keeps today's reader. A mapped one needs the enrolled volume of this
        apps-only update and its own placement, checked byte for byte against the pinned inventory.
        """
        if not self._mapped(manifest):
            return {}
        from installer_apps_runtime import mapped_verifier
        slots, pin = self._pair_slots(manifest)
        volume = self._apps_runtime_volume()
        return {'_mapped_verifier': mapped_verifier(self.root.parent, slots, manifest, pin, volume, refusal=REFUSAL)}

    def recorded_service(self, name):
        path = self.operation_history/(self.tx+'.'+name)
        try:
            envelope = read_object(path)
        except FileNotFoundError:
            return None
        row = envelope['body']
        pin = hmac.new(self.key,b'installed-process\0'+canonical([self.tx,name,row]),'sha256').hexdigest()
        if not hmac.compare_digest(pin,envelope['mac']):
            raise CutoverRefusal(REFUSAL)
        return row

    def assert_quiet(self):
        if not all(listener_absent(port) for port in PORTS):
            raise CutoverRefusal(REFUSAL)
        for name in ('controller','api'):
            row = self.recorded_service(name)
            if row is not None and not group_gone(row['group']):
                raise CutoverRefusal(REFUSAL)
        return True

    def record_process(self, name, process):
        row = {'group':process.group,'uid':process.uid,'start':list(process.start),
               'executable':process.executable}
        pin = hmac.new(self.key,b'installed-process\0'+canonical([self.tx,name,row]),'sha256').hexdigest()
        place_record(self.operation_history/(self.tx+'.'+name),{'body':row,'mac':pin})

    def service_alive(self, name, ports):
        row = self.recorded_service(name)
        if row is None:
            return False
        try:
            running = inspect_process(row['group'])
            return (running.group==row['group'] and running.uid==row['uid'] and list(running.start)==row['start']
                and running.executable==row['executable'] and all(listener_owned(running,port) for port in ports))
        except (OSError,ValueError):
            return False

    def stop(self):
        # Apply requires clean OFF. Never signal an arbitrary pre-existing service.
        import restore_promotion
        _ordinary_selected(self.old_slots['runtime'])
        restore_promotion.require_clean_off(self.home)
        self.assert_quiet()

    def retire(self):
        cooperative = []
        for name in ('api','controller'):
            child = getattr(self,name)
            cooperative.append(child is not None and child.close() is True)
            setattr(self,name,None)
        wait_for(lambda: self._retirement(),seconds=16)
        return all(cooperative)

    def _retirement(self):
        try:
            return self.assert_quiet()
        except CutoverRefusal:
            return None

    def check_space(self, migration_bytes):
        # Check the byte budget again after OFF while the chosen roots are sealed.
        requirements = {}
        for target in (self.data,self.config,self.staged['runtime']):
            info = target.stat()
            requirements.setdefault(info.st_dev,[target,0])[1] += _allocated_bytes(target)
        requirements[self.data.stat().st_dev][1] += migration_bytes
        if any(shutil.disk_usage(path).free < size for path,size in requirements.values()):
            raise CutoverRefusal('There is not enough space to retain the previous installation.')

    def check_apps_space(self, plan):
        """Apps-only budget: previous, current and new app/runtime generations all stay.

        What the rule counts: the previous and current generations already occupy their space and
        are never copied, and publication only renames the staged generation into place. So the
        rule is headroom for the new generation: each volume that holds a staged part must have
        free space of at least the allocated size of the staged parts on that volume. Every
        required part (runtime, controller, viewer, inventory) must be staged; only ZVID is
        optional. A new AI runtime digest's private copy counts as a staged part. The oldest generation is retired only after a later successful update. No data
        budget applies.
        """
        if plan.action != 'update-apps' or plan.migration_bytes != 0:
            raise CutoverRefusal(REFUSAL)
        requirements = {}
        for role in ('runtime', 'controller', 'viewer', 'inventory'):
            if role not in self.staged or not os.path.lexists(self.staged[role]):
                raise CutoverRefusal(REFUSAL)
        # B4a: the private copy of a new AI runtime digest (runtimes/mlx/.partial-<tx>) is part of the
        # new generation too. A reused, already placed digest adds nothing.
        from installer_apps_runtime import partial_name
        partial = self.root.parent/'runtimes'/'mlx'/partial_name(self.tx)
        for path in (*self.staged.values(), partial):
            if not os.path.lexists(path):
                continue
            info = path.lstat()
            requirements.setdefault(info.st_dev,[path,0])[1] += _allocated_bytes(path)
        if not requirements or any(shutil.disk_usage(path).free < size for path,size in requirements.values()):
            raise CutoverRefusal('There is not enough space to keep the previous installation.')

    def _apps_runtime_volume(self):
        if self.records is None or self.request.schema != 3:
            raise CutoverRefusal(REFUSAL)
        return self.records.volume

    def stage_apps_runtime(self, volume, *, residue=False):
        """After the Owner's approval only: copy the target AI runtime beside the placed digests, unless reused.

        ``residue``: the engine has checked that no scope record spent this transaction name, so an
        own-transaction private copy is left from an interrupted attempt and is replaced (review F1).
        """
        import installer_apps_runtime as runtime
        with self.require_custody():
            if volume is not self._apps_runtime_volume():
                raise CutoverRefusal(REFUSAL)
            return runtime.stage_target(self.root.parent, Path(self.request.incoming[0]), self.incoming,
                                        self.tx, volume, residue=residue)

    def apps_runtime_preflight(self, plan):
        """Read-only, before approval: the prior placement byte-checked, the target's packaged runtime
        verified against its pin and, for a new digest, room for its private copy (review F1)."""
        import installer_apps_runtime as runtime
        volume = self._apps_runtime_volume()
        with self.require_custody():
            if (plan.action, plan.transaction, plan.previous, plan.target) != (
                    'update-apps', self.tx, self.old_hash, self.new_hash):
                raise CutoverRefusal(REFUSAL)
            support = self.root.parent
            try:
                prior_pin, package = self.prior['runtimeInventorySha256'], Path(self.request.incoming[0])
            except (KeyError, TypeError):
                raise CutoverRefusal(runtime.REFUSAL) from None
            runtime.installed_placement(support, self.old_slots['runtime'], self.old_slots['inventory'],
                                        prior_pin, self.old_hash, volume)
            runtime.target_preflight(support, package, self.incoming, volume)

    def apps_runtime_placements(self, plan):
        """Read-only, before the journal: both runtime placements, each byte-checked against its own pin."""
        import installer_apps_runtime as runtime
        volume = self._apps_runtime_volume()
        with self.require_custody():
            if (plan.action, plan.transaction, plan.previous, plan.target) != (
                    'update-apps', self.tx, self.old_hash, self.new_hash):
                raise CutoverRefusal(REFUSAL)
            support = self.root.parent
            try:
                prior_pin, package = self.prior['runtimeInventorySha256'], Path(self.request.incoming[0])
            except (KeyError, TypeError):
                raise CutoverRefusal(runtime.REFUSAL) from None
            prior = runtime.installed_placement(support, self.old_slots['runtime'], self.old_slots['inventory'],
                                                prior_pin, self.old_hash, volume)
            target = runtime.target_placement(support, package, self.incoming, self.new_hash, self.tx, volume)
            return {'prior': prior, 'target': target}

    def apps_target_version(self):
        """B4c (b): the user-facing version of this installer's target, for the scope's display-only
        ``targetVersion``: the delivered zeroOS app's CFBundleShortVersionString (closed charset).
        It names the installer in another installer's refusal and never decides anything."""
        import plistlib
        from installer_update_scope import target_version
        try:
            raw = immutable_input(Path(self.request.incoming[0])/'zeroOS.app/Contents/Info.plist', limit=1 << 20,
                                  require_owner=False)
            return target_version(plistlib.loads(raw).get('CFBundleShortVersionString'))
        except (OSError, ValueError, AttributeError, plistlib.InvalidFileException) as error:
            raise CutoverRefusal(REFUSAL) from error

    def place_apps_runtime(self, target):
        """Journal stage runtime-placing: the scope's target folder enters runtimes/mlx by rename."""
        import installer_apps_runtime as runtime
        volume = self._apps_runtime_volume()
        with self.require_custody():
            if target['manifestSHA256'] != self.new_hash:
                raise CutoverRefusal(REFUSAL)
            runtime.place_target(self.root.parent, target, self.tx, volume)

    def witness(self):
        from phone_link import TAILSCALE, _json
        # Observation only. Never start Tailscale or alter Serve configuration.
        executable = Path(TAILSCALE)
        if not os.path.lexists(executable):
            vpn = {'state':'absent'}
        else:
            status = _json([TAILSCALE,'status','--json'],subprocess.run)
            serve = _json([TAILSCALE,'serve','status','--json'],subprocess.run)
            if not isinstance(status,dict) or not isinstance(serve,dict):
                raise CutoverRefusal('The private connection settings could not be verified.')
            own = status.get('Self') or {}
            vpn = {'state':status.get('BackendState'),'ips':status.get('TailscaleIPs'),
                   'node':own.get('ID'),'tailnet':status.get('CurrentTailnet'),'serve':serve}
        return {'trust':self.authority.trust(),'vpn':digest(canonical(vpn))}

    def facts(self, *, previous=False, include_witness=True):
        selected = _ordinary_selected((self.old_slots if previous else self.slots)['runtime'])
        if (Path(selected['root']),Path(selected['configurationDirectory'])) != (self.data,self.config):
            raise CutoverRefusal(REFUSAL)
        store = json.loads(immutable_input(self.data/'identity/store.json',limit=64*1024*1024))
        if store['kind'] != 'zeroos-identity' or type(store['schemaVersion']) is not int:
            raise CutoverRefusal(REFUSAL)
        pairings = {'owner':store.get('remote'),'accounts':[
            [account['id'],account.get('remote')] for account in store['accounts']]}
        config = json.loads(immutable_input(self.config/'config.json',limit=65536))
        facts = {'identity':digest(canonical(store)),
                'pairings':digest(canonical(pairings)),
                'schema':digest(canonical([store['schemaVersion'],config['layoutVersion']])),
                'routes':digest(canonical(['loopback',list(PORTS),config.get('privateConnection')]))}
        if include_witness:
            facts.update(self.witness())
        return facts

    def migrate(self, plan):
        # Precommit runs no app migration: both releases must select the same
        # verified layout. Any ordinary replay belongs behind the durable door.
        if self.facts() != plan.facts:
            raise CutoverRefusal(REFUSAL)

    def start_closed(self, plan, stamp, *, door=None):
        from frontend_resources import resolve_frontend
        from installed_controller_handoff import code_directory_hash
        self.assert_quiet()
        self.require_readable_model_library(self.new_hash)
        runtime = self.slots['runtime']
        app = self.slots['controller']
        verified = self.request.incoming[0]/'zeroOS.app'
        binding = cutover_binding(verified)
        node_pin = self.incoming['runtimeInventorySha256']
        target_lock = self.staged['runtime']/'.zeroos-runtime/launcher.lock'
        held = {((runtime/'.zeroos-runtime/launcher.lock') if path==target_lock else path):fd
                for path,fd in self.held.items()}
        # The newly published release can sort before a retained release. The
        # signed controller enumerates published slots in this path order.
        order = installation_lock_paths(self.root.parent,self.config,self.data)
        if (set(order)!=set(held)
                or any(not os.path.samestat(os.fstat(fd),path.lstat()) for path,fd in held.items())):
            raise CutoverRefusal(REFUSAL)
        held = {path:held[path] for path in order}
        self.controller = InstalledControllerProcess(app,binding,code_directory_hash(verified),held,self.tx,
            digest(stamp),controller_sha256=installer.sha(verified/'Contents/MacOS/zeroOS'),
            home=self.home,manifest=resolve_frontend(runtime)['manifest'],log=subprocess.DEVNULL)
        self.record_process('controller',self.controller.process)
        self.api = InstalledApiProcess(runtime,binding['releaseID'],node_pin,self.tx,digest(stamp),
            home=self.home,record_process=self.record_process)
        return ClosedStage(self,self.controller,self.api,plan,stamp,door=door)

    def verify_previous(self, plan):
        self.assert_quiet()
        if os.path.lexists(self.receipt) and (self.app_publication.report() if self.records is not None
                                              else publication.report(self.receipt))['state']=='prepared':
            self.app_publication.reverse()
        self._assert_pair(self.prior)
        if self._mapped(self.prior):
            # B4c (c): the mapped pair's bytes, shell and placement, were read by _assert_pair; the
            # legacy inline reader would refuse the shell. Only the start probe remains.
            from installer_startup import StartupFailure, check_verified_startup
            try:
                check_verified_startup(self.old_slots['runtime'], self.prior)
            except StartupFailure as error:
                raise CutoverRefusal(REFUSAL) from error
        else:
            from installer_startup import check_release
            check_release(self.old_slots['runtime'],self.old_slots['inventory'],self.prior,context='post-use')
        facts = self.facts(previous=True,include_witness=False)
        if any(facts[key]!=value for key,value in plan.facts.items() if key not in ('trust','vpn')):
            raise CutoverRefusal(REFUSAL)

    def check_previous_start(self):
        from installer_previous_api import check_previous_api
        from installer_startup import StartupFailure

        self.require_readable_model_library(self.old_hash)
        try:
            check_previous_api(self.old_slots['runtime'],self.data,self.config,self.home)
        except StartupFailure as error:
            self.assert_quiet()
            return ('previous-startup-timeout' if error.reason=='startup-timeout' else 'previous-startup-unavailable',)
        self.assert_quiet()
        return ()



def missing_apps_moves(action, staged, slots):
    if action == 'place-apps':
        roles = ('viewer', 'controller')
    elif action == 'update-apps-absent':
        roles = installer_apply.ORDER
    else:
        raise CutoverRefusal(REFUSAL)
    return tuple(publication.Move('publish-'+role, staged[role], slots[role]) for role in roles)


class EnrolledMissingAppsDriver(InstalledDriver):
    """The signed missing-apps actions have no original application to retain or restore."""

    def __init__(self, request, delivery, selected, authority, key):
        from installer_cutover import SignedUpdateRequest, missing_apps_request_bytes
        from installer_missing_apps_admission import _classify

        if (type(request) is not SignedUpdateRequest or type(delivery) is not _AuthenticatedEnrolledDelivery
                or type(selected) is not dict or set(selected) != {'data', 'config', 'zvid'}):
            raise CutoverRefusal(REFUSAL)
        zvid = selected['zvid']
        if type(zvid) is not list or len(zvid) != 2 or zvid[0] is not False or zvid[1] is not None:
            raise CutoverRefusal(REFUSAL)
        try:
            missing_apps_request_bytes(request)
        except (IndexError, TypeError, ValueError):
            raise CutoverRefusal(REFUSAL) from None
        incoming = delivery.checked_manifest(request.incoming)
        _, start = _classify(delivery, request.incoming, incoming, request.previous[1])
        if request.previous != start.previous:
            raise CutoverRefusal(REFUSAL)
        self.delivery = delivery
        super().__init__(request, delivery.home, delivery.applications, incoming, start.manifest,
                         selected, authority, key, expected_signing=delivery.signing)
        self.moves = missing_apps_moves(request.action, self.staged, self.slots)
        self.anchors = [*self.anchors, ['missing-apps-v1', request.action]]
        self.app_publication = None

    def use_enrolled_records(self, key, volume, enrollment):
        self._bind_enrolled_records(key, volume, enrollment)
        records = self.records.missing_apps_publication(self.moves, self.request.action, self.anchors)
        self.app_publication = MissingAppsPublication(self.receipt, self.moves, self.anchors, self.verify_candidate,
                                      self.verify_retained, records=records)

    def verify_offer(self, target):
        if target != self.new_hash or self.delivery.checked_manifest(self.request.incoming) != self.incoming:
            raise CutoverRefusal(REFUSAL)

    def stage_missing_apps(self, volume):
        from installer_missing_apps_stage import copy_private_stages
        return copy_private_stages(self, volume)

    def verify_retained(self):
        raise CutoverRefusal(REFUSAL)


def _allocated_bytes(path):
    total = 0
    for root, dirs, files in os.walk(path,followlinks=False):
        total += 4096
        for name in files:
            item = (Path(root)/name).lstat()
            if stat.S_ISREG(item.st_mode):
                total += item.st_size
    return total


def _settled_read(request, home, applications, incoming, prior, authority):
    from installer_enrollment import seal_path
    from installer_volume_identity import system_data_volume
    root = home/installer.SUPPORT/'installer-cutover'
    if os.path.lexists(seal_path(root)) or os.path.lexists(root/'v2'):
        with system_data_volume() as volume:
            return _read_settlement(request, home, applications, incoming, prior, authority, volume)
    return _read_settlement(request, home, applications, incoming, prior, authority)


def _enrolled_publication_for_frontier(row, observed):
    """Check that the publication agrees with the authenticated journal frontier."""
    events = row['events']
    state = events[-1]
    if observed is None:
        # A nonterminal swap can have moved an app already. A completed
        # rollback verifies the original pair even if the swap never began.
        if ('apps-swapped' in events
                or 'apps-swapping' in events and state not in ('old-verified', 'rolled-back')):
            raise CutoverRefusal('The update publication needed by this journal is missing.')
        return None
    if 'apps-swapping' not in events:
        raise CutoverRefusal('The update publication is ahead of its authenticated journal.')
    if state == 'committed':
        allowed = ('committed',)
    elif state in ('apps-restored', 'old-verified', 'rolled-back'):
        allowed = ('rolled-back',)
        # verify_previous reverses a prepared receipt before old-verified.
        if state == 'apps-restored' and 'apps-swapped' not in events:
            allowed += ('prepared',)
    elif state in ('rollback-started', 'data-restored'):
        allowed = ('prepared', 'publishing', 'checking-startup', 'rolling-back', 'rollback-incomplete', 'rolled-back')
    elif state == 'apps-swapping':
        allowed = ('prepared', 'publishing', 'checking-startup')
    elif state == 'doors-open':
        allowed = ('checking-startup', 'committed')
    else:
        allowed = ('checking-startup',)
    if observed['state'] not in allowed:
        raise CutoverRefusal('The update publication differs from its authenticated journal.')
    return observed


def _current_enrolled_publication(driver, row):
    body = driver.app_publication.verified_record() if os.path.lexists(driver.receipt) else None
    return _enrolled_publication_for_frontier(row, body)


def _verify_enrolled_plan(plan, previous, target, *, action='update'):
    if action not in ('update', 'update-apps') or (plan.action, plan.previous, plan.target) != (action, previous, target):
        raise CutoverRefusal('The journal differs from its authenticated update scope.')


def _enrolled_commit_settled(engine, row, plan, body):
    from installer_maintenance_engine import MARKER

    return (row['events'][-1] == 'committed' and body is not None and body['state'] == 'committed'
            and engine._has_stamp(row, plan)
            and not os.path.lexists(engine.pending) and not os.path.lexists(engine.data/MARKER))


def _check_forward_placement_scope(scope, request):
    if (scope.action != 'update-apps-absent' or scope.incoming_pins != request.incoming[1:]
            or scope.prior_pins != request.previous[1:]):
        raise CutoverRefusal(REFUSAL)


def _ordinary_placement_abort(driver, scope, volume, key, reference):
    from installer_enrolled_cutover import EnrolledCutover
    from installer_missing_apps_history import read_terminal_placement
    _check_forward_placement_scope(scope, driver.request)
    retained = driver.held
    paths = installation_lock_paths(driver.root.parent, driver.config, driver.data)
    with lock_descriptions(paths, retained=retained or {}, legacy_launchers=set(paths[3:]), create_missing=False) as held:
        driver.held = held
        try:
            assert_no_cutover_marker(driver.root, driver.data)
            engine = EnrolledCutover(driver, key, volume, reference)
            if _pending_enrolled_attempt(engine, key, volume, reference) is not None:
                raise CutoverRefusal(REFUSAL)
            row, plan, publication = read_terminal_placement(engine, scope, key, volume, reference)
            if (publication is not None or row['events'] != ['approved', 'aborted']
                    or row['scope'] != engine._directory_scope()):
                raise CutoverRefusal(REFUSAL)
            return engine._report_checked(row, plan)
        finally:
            driver.held = retained


def _apps_only_outcome(driver, key, volume, reference):
    """205 S3 B4a: the outcome of an apps-only Update (v4 scope) read under its own grammar and stamp.

    Read-only. A pending record, another attempt's claim or a committed row without its control-storage
    stamp is never reported as settled; the legacy publication settlement does not apply to this action.
    """
    from installer_enrolled_cutover import EnrolledAppsOnlyCutover
    driver.use_enrolled_records(key, volume, reference)
    engine = EnrolledAppsOnlyCutover(driver, key, volume, reference)
    tx = driver.tx
    if not os.path.lexists(engine._path(tx)):
        # B4a-4: as in the legacy branch, only the existing installation lock (the caller's own held
        # description, or a read-only acquisition) proves that no issuer is still preparing.
        lock = driver.root.parent/'installation.lock'
        retained = {lock: driver.held[lock]} if isinstance(driver.held, dict) and lock in driver.held else None
        with lock_descriptions((lock,), retained=retained, create_missing=False):
            engine.assert_abandoned_preparation(tx)
        return _enrolled_outcome_state(tx, 'not-started', reason='preparation')
    pending = _pending_enrolled_attempt(engine, key, volume, reference)
    if pending is not None and pending != tx:
        raise _ForeignAttemptHold('Another signed update has first claim on recovery.')
    row, plan = engine._read(tx)
    if (plan.action, plan.previous, plan.target) != ('update-apps', driver.old_hash, driver.new_hash):
        raise CutoverRefusal(REFUSAL)
    report = engine.report(tx)
    if pending is not None or engine._pending_commit(row):
        return {**report, 'state': ('committed-recovery-required' if row['events'][-1] == 'committed'
                                    else 'recovery-required')}
    if report['state'] == 'committed':
        settled = report['stamped'] is True and report['reason'] == 'handoff'
        return {**report, 'state': 'committed-stage-retired' if settled else 'committed-recovery-required'}
    return report


def _kept_start(home, digest_value):
    """The installed release's own kept manifest (never the description starts list, L2)."""
    from installer_starting_release import _read_kept
    raw = _read_kept(home, digest_value)
    if raw is None or digest(raw) != digest_value:
        raise CutoverRefusal(REFUSAL)
    return json.loads(raw, object_pairs_hook=installer._unique_manifest_object)


def _read_settlement(request, home, applications, incoming, prior, authority, volume=None):
    support = installer.directory(home/installer.SUPPORT)
    root = support/'installer-cutover'
    tx = uuid.UUID(request.receipt[:-5]).hex
    history = root/'maintenance-history'

    def present(path):
        try:
            path.lstat()
            return True
        except FileNotFoundError:
            return False

    def early_result(state):
        return {'transaction':tx,'state':state,'events':[],'reason':None,'warnings':[],'stamped':False}

    key = reference = None
    if volume is not None:
        from installer_enrolled_cutover import derived_key
        from installer_enrollment import read_enrollment
        key = authority.receipt_key()
        body, _ = read_enrollment(root, key, volume)
        reference = digest(canonical(body))
        if not present(history/(tx+'.scope')):
            # Settlement of a transaction wholly predating enrollment remains readable.
            history = root/'v2'/'maintenance-history'
        else:
            volume = None
    for directory in (root, history, support/'installer-history'):
        if present(directory):
            private_directory(directory)
    if not present(history/(tx+'.scope')):
        staged = installer.staging_slots(support,applications,incoming['releaseID'],request.receipt[:-5])
        paths = [history/(tx+'.json'),support/'installer-history'/request.receipt,
                 staged['runtime'].parent,staged['controller'].parent]
        if volume is not None:
            paths += [root/'v2'/'publications'/request.receipt,root/'v2'/'checkpoints'/tx,
                      history/(tx+'.api'),history/(tx+'.controller')]
        if any(present(path) for path in paths):
            raise CutoverRefusal(REFUSAL)
        return early_result('not-started')
    variant = None
    if volume is None:
        key = key if key is not None else authority.receipt_key()
        scope = _authenticated_context(root,request,key)
    else:
        scope_key = derived_key(key,volume,root,reference,'scope')
        sealed = read_enrolled_scope(history, tx, scope_key, allow_missing_apps=True, allow_apps_only=True)
        if sealed.action == 'update-apps':
            # B3 review note for B4: the apps-only route's own outcome (v4 scope).
            if (tuple(sealed.incoming_pins) != tuple(request.incoming[1:])
                    or tuple(sealed.prior_pins) != tuple(request.previous[1:])):
                raise CutoverRefusal(REFUSAL)
            selected = {'data':sealed.data, 'config':sealed.config, 'zvid':[False,None]}
            driver = InstalledDriver(request,home,applications,incoming,prior,selected,authority,key)
            return _apps_only_outcome(driver, key, volume, reference)
        if sealed.action == 'update':
            scope = _authenticated_context(history.parent,request,scope_key)
        else:
            _check_forward_placement_scope(sealed, request)
            variant = sealed
            scope = {'data':sealed.data, 'config':sealed.config, 'zvid':[False,None]}
    driver = InstalledDriver(request,home,applications,incoming,prior,scope,authority,key)
    if volume is None:
        engine = InstalledCutover(driver,key)
    else:
        from installer_enrolled_cutover import EnrolledCutover
        driver.use_enrolled_records(key,volume,reference)
        if variant is not None:
            return _ordinary_placement_abort(driver, variant, volume, key, reference)
        engine = EnrolledCutover(driver,key,volume,reference)
    if not present(engine._path(tx)):
        if volume is None:
            return early_result('recovery-required')
        # An issuer may still be copying private files. Only a read-only
        # acquisition of its existing installation lock proves that it has stopped.
        with lock_descriptions((support/'installation.lock',),create_missing=False):
            engine.assert_abandoned_preparation(tx)
            return {**early_result('not-started'),'reason':'preparation'}
    result = engine.report(driver.tx)
    if volume is not None:
        row, plan = engine._read(tx)
        try:
            _verify_enrolled_plan(plan, driver.old_hash, driver.new_hash)
            bound = _current_enrolled_publication(driver, row)
            if row['events'][-1] == 'committed' and not _enrolled_commit_settled(engine, row, plan, bound):
                return {**result, 'state': 'committed-recovery-required'}
        except (OSError, ValueError, KeyError, TypeError):
            return {**result, 'state': ('committed-recovery-required' if row['events'][-1] == 'committed'
                                        else 'recovery-required')}
    if (result['state'] in ('aborted','rolled-back','rolled-back-offline')
            and engine._pending_commit(engine._read(tx)[0])):
        result['state'] = 'recovery-required'
    if result['state']=='committed':
        try:
            if ((volume is None and publication.report(driver.receipt)['state']!='committed')
                    or engine._pending_commit(engine._read(driver.tx)[0])):
                result['state']='committed-recovery-required'
                return result
            driver.verify_candidate()
            if result['reason']=='handoff':
                assert_no_cutover_marker(root,driver.data)
                # A standalone report can read the retired-stage receipt before
                # the issuer finishes releasing its final lock descriptions.
                result['state']='committed-stage-retired' if result['stamped'] else 'committed-recovery-required'
            elif not (driver.service_alive('controller',PORTS[:2])
                    and driver.service_alive('api',PORTS[2:]) and check_http(PORTS[2],200)):
                result['state']='committed-offline' if driver._retirement() else 'committed-recovery-required'
        except (OSError,ValueError,KeyError):
            result['state']='committed-recovery-required'
    return result


def _request_bytes(request):
    if request.schema == 3:
        return signed_update_request_bytes(request)
    if request.schema != 2 or request.previous[0] is None:
        raise CutoverRefusal(REFUSAL)
    return canonical({'schema':2,'action':request.action,'receipt':request.receipt,
        'incoming':[str(request.incoming[0]),*request.incoming[1:]],
        'previous':[str(request.previous[0]),*request.previous[1:]]})


def review_history(incoming_package, previous_package, incoming):
    """Only the verified signed native outcome entry may report successful enrollment review."""
    from installer_cutover import SignedUpdateRequest
    from installer_maintenance_engine import checked_sha
    request = SignedUpdateRequest('review-history',str(uuid.uuid4())+'.json',incoming_package,previous_package)
    try:
        entry = _expected_entry(request,incoming)
        result = subprocess.run([str(entry),NATIVE_FLAGS[1]],input=_request_bytes(request),
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=180,
            env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
        if len(result.stdout) > 4096:
            return None
        observed = json.loads(result.stdout)
        if canonical(observed) != result.stdout:
            return None
        if observed == {'state':'unsupported-volume'}:
            return 'unsupported-volume'
        if set(observed) == {'state','enrollment'} and observed['state'] == 'history-verified':
            return checked_sha(observed['enrollment'])
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        pass
    return None


def review_enrolled_history(request, incoming):
    """Ask the verified incoming entry for the enrolled proof of this exact checked start."""
    from installer_maintenance_engine import checked_sha

    if request.schema != 3 or request.action != 'review-enrolled-history':
        return None
    try:
        entry = _expected_entry(request, incoming)
        result = subprocess.run([str(entry), NATIVE_FLAGS[1]], input=_request_bytes(request),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=180,
            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
        if len(result.stdout) > 4096:
            return None
        observed = json.loads(result.stdout)
        if canonical(observed) != result.stdout:
            return None
        if observed == {'state': 'unsupported-volume'}:
            return 'unsupported-volume'
        if (type(observed) is dict and set(observed) == {'state', 'enrollment', 'incoming', 'previous'}
                and observed['state'] == 'history-verified'
                and observed['incoming'] == list(request.incoming[1:])
                and observed['previous'] == list(request.previous[1:])):
            return checked_sha(observed['enrollment'])
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        pass
    return None


@dataclass(frozen=True)
class _VerifiedHistoryInputs:
    """Inputs from the signed entry's own incoming and starting-manifest verifier."""
    home: Path
    applications: Path
    incoming: dict
    prior: dict
    incoming_package: tuple
    previous_package: tuple
    expected_signing: object
    start: object = None


class _AuthenticatedEnrolledDelivery:
    """Lent by the official issuer only for the lifetime of its held, verified package."""
    __slots__ = ('package', 'home', 'applications', 'signing', 'sealed_members', '_held', 'issuer', 'applications_fd',
                 '_admission_stamp')

    def __init__(self):
        raise TypeError('An official delivery requires a live verified carrier.')

    def _check_live(self):
        if self._held is None:
            raise CutoverRefusal(REFUSAL)
        self._held.check_current()

    def target_manifest_bytes(self):
        self._check_live()
        return self._held.raw

    def running_issuer(self):
        from installer_public_signing import verified_running_issuer
        from installer_release_description import _parse
        self._check_live()
        pins = _parse(self._held.raw)['cutover']
        current = verified_running_issuer(self.signing, executable_sha256=pins['issuerSHA256'],
                                          cdhash=pins['issuerCDHash'])
        if current != self.issuer:
            raise CutoverRefusal(REFUSAL)
        return current

    def _verified_manifest(self):
        from installer_official_package import verify_held_package
        manifest, actual, running = verify_held_package(self._held, dict(self.sealed_members))
        if actual != self.package or running != self.issuer:
            raise CutoverRefusal(REFUSAL)
        return manifest

    def fresh_destination_manifest(self):
        """Use the initial proof only while this action still holds the same read-only package."""
        from installer_official_package import _stamp
        from installer_public_delivery import _read_only

        self._check_live()
        if self._admission_stamp is None:
            return self.checked_manifest(self.package)
        if not _read_only(self._held) or _stamp(self._held.package_fd) != self._admission_stamp:
            raise CutoverRefusal(REFUSAL)
        self._check_live()
        if not _read_only(self._held):
            raise CutoverRefusal(REFUSAL)
        return json.loads(self._held.raw, object_pairs_hook=installer._unique_manifest_object)

    def checked_manifest(self, package):
        from installer_launcher_handoff import immutable_input
        from installer_release_description import DESCRIPTION_MEMBER, decode, read_resource, verify_carried
        from installer_signing_trust import SigningDescriptor, read_manifest_signing, same_line

        self._check_live()
        if (package != self.package or type(self.signing) is not SigningDescriptor
                or self.signing.kind != 'developer-id'):
            raise CutoverRefusal(REFUSAL)
        root = installer.directory(package[0])
        raw = immutable_input(root/'installation-package.json', limit=4*1024*1024, require_owner=False)
        if digest(raw) != package[1]:
            raise CutoverRefusal(REFUSAL)
        manifest = json.loads(raw, object_pairs_hook=installer._unique_manifest_object)
        verified = self._verified_manifest()
        if verified != manifest or not same_line(self.signing, read_manifest_signing(manifest)):
            raise CutoverRefusal(REFUSAL)
        member = self.sealed_members.get(DESCRIPTION_MEMBER)
        if member is None or read_resource(root) != member:
            raise CutoverRefusal(REFUSAL)
        installer.verify_release_description_pin(manifest, member)
        verify_carried(decode(member), {key: value for key, value in self.sealed_members.items()
                                       if key != DESCRIPTION_MEMBER})
        return manifest

    def start(self, previous_digest):
        from installer_release_description import DESCRIPTION_MEMBER, decode
        from installer_starting_release import read_start

        self._check_live()
        description = decode(self.sealed_members[DESCRIPTION_MEMBER])
        start = next((entry for entry in description['starts']
                      if entry['manifestSHA256'] == previous_digest), None)
        if start is None:
            raise CutoverRefusal(REFUSAL)
        return read_start(self.home, start, dict(self.sealed_members), expected_signing=self.signing)


def _resolve_enrolled_history(request, *, delivery=None):
    if type(delivery) is not _AuthenticatedEnrolledDelivery or request.schema != 3:
        raise CutoverRefusal(REFUSAL)
    incoming = delivery.checked_manifest(request.incoming)
    start = delivery.start(request.previous[1])
    if request.previous != start.previous:
        raise CutoverRefusal(REFUSAL)
    return _VerifiedHistoryInputs(delivery.home, delivery.applications, incoming, start.manifest,
                                 delivery.package, start.previous, delivery.signing, start)


def _assert_history_artifacts_linked(engine):
    from installer_maintenance_engine import TX

    journals = {path.stem for path in engine.history.glob('*.json')}
    for path in (engine.history.parent/'publications').iterdir():
        if not publication.RECEIPT_NAME.fullmatch(path.name) or uuid.UUID(path.stem).hex not in journals:
            raise CutoverRefusal('An unrecognized update publication requires recovery.')
    for path in (engine.history.parent/'checkpoints').iterdir():
        if not TX.fullmatch(path.name) or path.name not in journals:
            raise CutoverRefusal('An unrecognized update checkpoint requires recovery.')


def _enrolled_admission_selection(request, inputs, volume, authority, held):
    """Prove that no earlier attempt owns recovery before inspecting the start pair."""
    from installer_enrolled_cutover import EnrolledCutover, complete_layout, derived_key, layout
    from installer_enrollment import read_enrollment, system_selection, verified_enrollment, verify_empty_start
    from installer_fresh import FRESH_ATTEMPT

    support = inputs.home/installer.SUPPORT
    root = support/'installer-cutover'
    if os.path.lexists(support/FRESH_ATTEMPT):
        raise CutoverRefusal('The unfinished installation has first claim on recovery.')
    key = authority.receipt_key(create=False)
    complete = complete_layout(root)
    history = layout(root)/'maintenance-history' if complete else None
    body, _ = read_enrollment(root, key, volume)
    reference = digest(canonical(body))
    scope_key = derived_key(key, volume, root, reference, 'scope')
    selection = _selection_before_attempt(inputs.home, inputs.applications, inputs.prior, history, scope_key, volume)
    driver = InstalledDriver(request, inputs.home, inputs.applications, inputs.incoming, inputs.prior, selection,
                             authority, key, expected_signing=inputs.expected_signing)
    driver.held = held
    legacy = InstalledCutover(driver, key)
    if verified_enrollment(legacy, volume) != reference:
        raise CutoverRefusal(REFUSAL)
    if complete:
        if os.path.lexists(history/(driver.tx+'.scope')):
            raise CutoverRefusal(REFUSAL)
        driver.use_enrolled_records(key, volume, reference)
        engine = EnrolledCutover(driver, key, volume, reference)
        if _pending_enrolled_attempt(engine, key, volume, reference) is not None:
            raise CutoverRefusal('An earlier update still requires recovery.')
    else:
        system_selection(driver, volume)
        assert_no_cutover_marker(root, driver.data)
        verify_empty_start(legacy, volume, body)
    return key, selection


def _prove_enrolled_history(request, inputs, volume, authority):
    from installer_enrolled_cutover import EnrolledCutover, complete_layout
    from installer_enrollment import (read_enrollment, seal_path, system_selection,
        verified_enrollment, verify_empty_start, verify_starting_selection)
    from release_preflight import installed_release
    from restore_promotion import require_clean_off

    if (request.schema != 3 or request.action != 'review-enrolled-history'
            or type(inputs) is not _VerifiedHistoryInputs or request.incoming != inputs.incoming_package
            or request.previous != inputs.previous_package or request.previous[0] is not None):
        raise CutoverRefusal(REFUSAL)

    home, applications = inputs.home, inputs.applications
    incoming, prior = inputs.incoming, inputs.prior
    support = home/installer.SUPPORT
    root = support/'installer-cutover'
    old_runtime = installer.targets(applications, home, prior['releaseID'])['runtime']
    with lock_descriptions((support/'installation.lock',), create_missing=False) as primary:
        if not os.path.lexists(seal_path(root)):
            raise CutoverRefusal('This installer cannot verify a starting point for updates on this computer.')
        assert_no_cutover_marker(root)
        publication.assert_no_pending(support/'installer-history')
        key = census_selection = None
        if inputs.start is None:
            signing = {} if inputs.expected_signing is None else {'expected_signing': inputs.expected_signing}
            found, _, runtime = installed_release(home, applications, trusted=prior, **signing)
            if found['releaseID'] != prior['releaseID']:
                raise CutoverRefusal(REFUSAL)
        else:
            from installer_starting_release import verify_installed
            key, census_selection = _enrolled_admission_selection(request, inputs, volume, authority, primary)
            runtime = verify_installed(home, applications, inputs.start, expected_signing=inputs.expected_signing)
        if runtime != old_runtime:
            raise CutoverRefusal(REFUSAL)
        selected = _ordinary_selected(old_runtime)
        data, config = Path(selected['root']), Path(selected['configurationDirectory'])
        paths = installation_lock_paths(support, config, data)
        with lock_descriptions(paths, retained=primary, legacy_launchers=set(paths[3:]), create_missing=False) as held:
            assert_no_cutover_marker(root, data)
            checked = _ordinary_selected(old_runtime)
            if (checked['root'], checked['configurationDirectory']) != (str(data), str(config)):
                raise CutoverRefusal(REFUSAL)
            require_clean_off(home)
            selection = {'data': str(data), 'config': str(config), 'zvid': [False, None]}
            if census_selection is not None and selection != census_selection:
                raise CutoverRefusal(REFUSAL)
            if key is None:
                key = authority.receipt_key(create=False)
            driver = InstalledDriver(request, home, applications, incoming, prior, selection, authority, key)
            driver.held = held
            system_selection(driver, volume)
            legacy = InstalledCutover(driver, key)
            reference = verified_enrollment(legacy, volume)
            if complete_layout(root):
                enrolled = EnrolledCutover(driver, key, volume, reference)
                # The read-only request never owns a preparation or skips another attempt's checks.
                if os.path.lexists(enrolled.history/(driver.tx+'.scope')):
                    raise CutoverRefusal(REFUSAL)
                enrolled.assert_normal_start_allowed()
                _assert_history_artifacts_linked(enrolled)
                verify_starting_selection(enrolled, key, volume, reference)
            else:
                body, _ = read_enrollment(root, key, volume)
                if reference != digest(canonical(body)):
                    raise CutoverRefusal(REFUSAL)
                verify_empty_start(legacy, volume, body)
    return {'state': 'history-verified', 'enrollment': reference,
            'incoming': list(request.incoming[1:]), 'previous': list(request.previous[1:])}


def _review_schema3(request, *, delivery=None):
    from installer_enrollment import ExternalSelection
    from installer_volume_identity import system_data_volume

    if request.action != 'review-enrolled-history':
        raise CutoverRefusal(REFUSAL)
    options = {} if delivery is None else {'delivery': delivery}
    inputs = _resolve_enrolled_history(request, **options)
    _running_entry(request, inputs.incoming)
    try:
        with system_data_volume() as volume:
            return _prove_enrolled_history(request, inputs, volume, MacAuthority())
    except ExternalSelection:
        return {'state': 'unsupported-volume'}


def _stage_approved_update(driver, plan, enrollment, approval, *, action='update'):
    """Retain the public target manifest before the first stage operation."""
    request = driver.request
    support = driver.root.parent
    if request.schema == 3:
        from installer_enrollment import EnrollmentApproval
        from installer_fresh import MAX_KEPT_MANIFEST, write_kept_manifest
        from installer_public_signing import require_public_line
        from installer_signing_trust import read_manifest_signing, same_line

        with driver.require_custody():
            _verify_enrolled_plan(plan, driver.old_hash, driver.new_hash, action=action)
            approved = EnrollmentApproval(plan.__dict__, enrollment)
            if (request.action != 'update' or plan.transaction != driver.tx or driver.records is None
                    or approval != digest(canonical(approved.__dict__))
                    or not same_line(require_public_line(driver.expected_signing), read_manifest_signing(driver.incoming))):
                raise CutoverRefusal(REFUSAL)
            root = installer.directory(request.incoming[0])
            raw = immutable_input(root/'installation-package.json', limit=MAX_KEPT_MANIFEST, require_owner=False)
            if (digest(raw) != driver.new_hash
                    or json.loads(raw, object_pairs_hook=installer._unique_manifest_object) != driver.incoming):
                raise CutoverRefusal(REFUSAL)
            write_kept_manifest(support, driver.new_hash, raw)
    elif request.schema != 2:
        raise CutoverRefusal(REFUSAL)
    if action == 'update-apps':
        return _stage_apps_update(driver)
    installer.stage_installation(request.incoming[0],driver.incoming,os.getuid(),support,driver.applications,
                                request.receipt[:-5],request.incoming[2],include_zvid=driver.publish_zvid)


def _stage_apps_update(driver):
    """B4c (c), gate 2026-12-07: the apps-only Update stages its two apps and the target release shell.

    Never ``stage_installation`` (a full inline runtime copy the mapped reader refuses). The AI runtime
    is the engine's own private copy after its approval check (``stage_apps_runtime``). The app checks
    are the ones ``stage_installation`` makes. On any failure the folders this call created are removed.
    """
    import installer_apps_runtime as apps_runtime
    from rollback_kit import inventory

    request, incoming = driver.request, driver.incoming
    volume = driver._apps_runtime_volume()
    package = installer.directory(request.incoming[0])
    stage_apps = driver.staged['controller'].parent
    stage_runtime = driver.staged['runtime'].parent
    if (driver.publish_zvid or os.path.lexists(stage_apps) or os.path.lexists(stage_runtime)
            or stage_apps.parent != driver.applications):
        raise CutoverRefusal(REFUSAL)
    created = []
    try:
        created.append((stage_runtime, apps_runtime.stage_release_shell(
            driver.root.parent, package, incoming, driver.staged['runtime'], driver.staged['inventory'], volume)))
        stage_apps.mkdir(mode=0o700)
        created.append((stage_apps, volume.identity_at(stage_apps)))
        for app in installer.APPS:
            shutil.copytree(package/app, stage_apps/app)
            if inventory(stage_apps/app) != incoming['apps'][app]:
                raise CutoverRefusal(REFUSAL)
        installer.helper(incoming, driver.staged['viewer'], incoming.get('localSigning'), request.incoming[2])
        return tuple(created)
    except BaseException:
        for path, identity in reversed(created):
            try:
                apps_runtime.discard_stage(path, identity, volume)
            except Exception:
                pass  # Kept for inspection; an unpublished stage is never selected.
        raise


def _foreign_release_hints(view, scope, driver):
    from installer_release_payloads import namespace, verify_record
    from installer_retention import RELEASE

    if scope.incoming_pins == driver.request.incoming[1:]:
        return (driver.incoming['releaseID'],)
    if scope.incoming_pins == driver.request.previous[1:]:
        return (driver.prior['releaseID'],)
    if driver.request.schema == 3:
        from installer_starting_release import _read_kept

        raw = _read_kept(driver.home, scope.incoming_pins[0])
        if raw is not None:
            # The authenticated scope pins these bytes. This name merely locates
            # the original publication; the caller must still verify its MAC and binding.
            kept = json.loads(raw, object_pairs_hook=installer._unique_manifest_object)
            if type(kept) is not dict:
                raise CutoverRefusal(REFUSAL)
            return (installer.release_id(kept.get('releaseID')),)
    if os.path.lexists(view.retention/'used-releases'):
        folder = namespace(view)/scope.transaction
        if os.path.lexists(folder):
            private_directory(folder)
            if os.path.lexists(folder/'anchor.json'):
                anchor = verify_record(view, folder/'anchor.json')
                if anchor['package'] != scope.incoming_pins[0]:
                    raise CutoverRefusal(REFUSAL)
                return (anchor['release'],)
    with os.scandir(view.releases_folder()) as entries:
        # A name only locates a possible binding. No live app or runtime
        # contents can supply the expected release identity.
        return tuple(sorted(entry.name for entry in entries
                            if RELEASE.fullmatch(entry.name) and entry.is_dir(follow_symlinks=False)))


def _foreign_enrolled_publication(engine, scope, key, volume, reference):
    from installer_retention import EnrolledHistory, RetentionHold

    driver = engine.driver
    view = EnrolledHistory(engine, key, volume, reference, driver.applications, driver.home)
    try:
        selected = {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}
        anchors = [list(scope.incoming_pins), list(scope.prior_pins), os.getuid(), scope.transaction, selected]
        records = publication.EnrolledReceipts(engine.root, scope.transaction, key, reference, volume)
        matches = []
        for release in _foreign_release_hints(view, scope, driver):
            moves = view.moves(scope.transaction, installer.release_id(release), selected)
            try:
                body = publication._verify_binding(records.publication_path, moves, anchors,
                                                   records=records.publication(moves))
            except ValueError:
                continue
            matches.append(body)
        if len(matches) != 1:
            raise CutoverRefusal(REFUSAL)
        return matches[0]
    except (OSError, ValueError, TypeError, KeyError, RetentionHold):
        raise _ForeignAttemptHold(FOREIGN_RECOVERY_HOLD_MESSAGE) from None


def _pending_enrolled_attempt(engine, key, volume, reference):
    from installer_legacy_inventory import ENROLLMENT_TX
    from installer_maintenance_engine import MARKER, TERMINAL, TX

    _assert_history_artifacts_linked(engine)
    journals, scopes, processes = set(), set(), set()
    private_directory(engine.history)
    for path in engine.history.iterdir():
        if not TX.fullmatch(path.stem) or path.stem == ENROLLMENT_TX:
            raise CutoverRefusal(REFUSAL)
        if path.suffix == '.json':
            journals.add(path.stem)
        elif path.suffix == '.scope':
            scopes.add(path.stem)
        elif path.suffix in ('.api', '.controller'):
            processes.add(path.stem)
        else:
            raise CutoverRefusal(REFUSAL)
    if not journals <= scopes or not processes <= journals:
        raise CutoverRefusal(REFUSAL)

    markers = {}
    for path in (engine.pending, engine.data/MARKER):
        try:
            marker = read_object(path)
        except FileNotFoundError:
            continue
        tx = marker.get('transaction')
        if type(tx) is not str or tx not in journals:
            raise CutoverRefusal(REFUSAL)
        markers.setdefault(tx, []).append(marker)

    active = set()
    driver = engine.driver
    for tx in sorted(journals):
        scope = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_missing_apps=True,
                                    allow_apps_only=True)
        if scope.action == 'update-apps':
            # 205 apps-only Update: its own grammar and control-storage stamp; no data marker.
            # D10 N1: the data folder matches by identity token, never by path.
            row, plan, scope_row = engine.read_history_journal(tx)
            if (scope_row['selected']['dataIdentity'] != engine.volume.identity_at(driver.data)
                    or scope.config != str(driver.config)
                    or any(marker != engine._marker(row) for marker in markers.get(tx, ()))
                    or row['events'][-1] == 'committed' and tx not in markers and not engine._has_stamp(row, plan)):
                raise CutoverRefusal(REFUSAL)
            if tx in markers or row['events'][-1] not in TERMINAL:
                active.add(tx)
            continue
        if scope.action != 'update':
            from installer_missing_apps_history import read_terminal_placement
            if tx in markers:
                raise CutoverRefusal(REFUSAL)
            read_terminal_placement(engine, scope, key, volume, reference)
            continue
        row, plan = engine._read(tx)
        _verify_enrolled_plan(plan, scope.prior_pins[0], scope.incoming_pins[0])
        if ((scope.data, scope.config) != (str(driver.data), str(driver.config))
                or any(marker != engine._marker(row) for marker in markers.get(tx, ()))):
            raise CutoverRefusal(REFUSAL)

        if tx == driver.tx:
            if (scope.incoming_pins, scope.prior_pins) != (driver.request.incoming[1:], driver.request.previous[1:]):
                raise CutoverRefusal(REFUSAL)
            _current_enrolled_publication(driver, row)
        else:
            receipt = engine.history.parent/'publications'/(str(uuid.UUID(hex=tx))+'.json')
            try:
                body = _foreign_enrolled_publication(engine, scope, key, volume, reference) if os.path.lexists(receipt) else None
                bound = _enrolled_publication_for_frontier(row, body)
                if (row['events'][-1] == 'committed' and tx not in markers
                        and (bound is None or not engine._has_stamp(row, plan))):
                    raise CutoverRefusal(REFUSAL)
            except (OSError, ValueError, TypeError, KeyError):
                raise _ForeignAttemptHold(FOREIGN_RECOVERY_HOLD_MESSAGE) from None

        if tx in markers or row['events'][-1] not in TERMINAL:
            active.add(tx)

    if len(active) > 1:
        raise CutoverRefusal(REFUSAL)
    for tx in sorted(scopes - journals):
        scope = read_enrolled_scope(engine.history, tx, engine.scope_key, allow_apps_only=True)
        if scope.action == 'update-apps':
            # D10 N1: identity token, not path, for the data folder of an apps-only preparation.
            row = _verified_scope(read_object(engine.history/(tx+'.scope')), tx, engine.scope_key, allow_apps_only=True)
            if (row['selected']['dataIdentity'] != engine.volume.identity_at(driver.data)
                    or scope.config != str(driver.config)):
                raise CutoverRefusal(REFUSAL)
        elif (scope.data, scope.config) != (str(driver.data), str(driver.config)):
            raise CutoverRefusal(REFUSAL)
        engine._check_abandoned_preparation(tx)
    return next(iter(active), None)


def _classify_enrolled_attempt(engine, key, volume, reference):
    from installer_enrollment import enrolled_history_tip

    pending = _pending_enrolled_attempt(engine, key, volume, reference)
    driver = engine.driver
    if pending is not None and pending != driver.tx:
        raise _ForeignAttemptHold('Another signed update has first claim on recovery.')
    # The scope and both pins were verified before this authenticated journal read.
    row, plan = engine._read(driver.tx)
    if (plan.previous, plan.target) != (driver.old_hash, driver.new_hash):
        raise CutoverRefusal(REFUSAL)
    report = engine.report(driver.tx)
    if pending is not None:
        return {**report, 'state': 'recovery-required'}
    if row['events'][-1] != 'committed':
        return report
    bound = _current_enrolled_publication(driver, row)
    if not _enrolled_commit_settled(engine, row, plan, bound):
        return {**report, 'state': 'committed-recovery-required'}
    if enrolled_history_tip(engine, key, volume, reference) != driver.new_hash:
        return {**report, 'state': 'historical'}
    driver.verify_candidate()
    if report['reason'] == 'handoff':
        return {**report, 'state': 'committed-stage-retired'}
    return {**report, 'state': 'committed-offline'}


def _selection_before_attempt(home, applications, prior, history, scope_key, volume):
    """Find the marker's selected folders without looking at the installed app pair."""
    from installer_update_scope import earliest_selection

    scope = earliest_selection(history, scope_key, volume) if history is not None else None
    if scope is not None:
        return {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}

    import identity_selection
    from desktop_release import verify_release

    chosen = installer.targets(applications, home, prior['releaseID'])
    proof = installer.regular(chosen['inventory'])
    if installer.sha(proof) != prior['runtimeInventorySha256']:
        raise CutoverRefusal(REFUSAL)
    runtime = chosen['runtime']
    profile = prior['releaseProfile']
    verify_release(runtime, proof, profile=profile, context='post-use')
    if identity_selection.policy(runtime) != profile['identity']:
        raise CutoverRefusal(REFUSAL)
    selected = identity_selection.select(runtime)
    return {'data': selected['root'], 'config': selected['configurationDirectory'], 'zvid': [False, None]}


def _read_enrolled_outcome(request, delivery, volume, authority):
    from installer_enrolled_cutover import EnrolledCutover, complete_layout, derived_key, layout
    from installer_enrollment import (enrolled_history_tip, read_enrollment, seal_path, system_selection,
                                      verified_enrollment, verify_empty_start)
    from installer_fresh import FRESH_ATTEMPT

    if (type(delivery) is not _AuthenticatedEnrolledDelivery or request.schema != 3
            or request.action != 'recover'):
        raise CutoverRefusal(REFUSAL)
    incoming = delivery.checked_manifest(request.incoming)
    _running_entry(request, incoming)
    support = delivery.home/installer.SUPPORT
    root = support/'installer-cutover'
    tx = uuid.UUID(request.receipt[:-5]).hex
    with ExitStack() as locks:
        try:
            primary = locks.enter_context(lock_descriptions((support/'installation.lock',), create_missing=False))
        except BlockingIOError:
            return _enrolled_outcome_state(tx, 'busy')
        if os.path.lexists(support/FRESH_ATTEMPT):
            raise CutoverRefusal('The unfinished installation has first claim on recovery.')
        publication.assert_no_pending(support/'installer-history')
        if not os.path.lexists(seal_path(root)):
            raise CutoverRefusal(REFUSAL)
        history = layout(root)/'maintenance-history' if complete_layout(root) else None
        key = authority.receipt_key(create=False)
        body, _ = read_enrollment(root, key, volume)
        reference = digest(canonical(body))
        scope_key = derived_key(key, volume, root, reference, 'scope')
        scope = None
        if history is not None:
            try:
                scope = read_enrolled_scope(history, tx, scope_key, allow_missing_apps=True, allow_apps_only=True)
            except FileNotFoundError:
                pass
        if scope is not None and scope.action == 'update-apps':
            # B3 review note for B4: the apps-only route's own outcome. Its start is the kept manifest.
            if (tuple(scope.incoming_pins) != tuple(delivery.package[1:])
                    or tuple(scope.prior_pins) != tuple(request.previous[1:])):
                raise CutoverRefusal(REFUSAL)
            prior = _kept_start(delivery.home, scope.prior_pins[0])
            selected = {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}
            driver = InstalledDriver(request, delivery.home, delivery.applications, incoming, prior, selected,
                                     authority, key, expected_signing=delivery.signing)
            driver.held = primary
            if verified_enrollment(InstalledCutover(driver, key), volume) != reference:
                raise CutoverRefusal(REFUSAL)
            try:
                return _apps_only_outcome(driver, key, volume, reference)
            except _ForeignAttemptHold:
                return _enrolled_outcome_state(tx, 'foreign-recovery-hold')
        if scope is not None:
            def lookup(digest):
                start = delivery.start(digest)
                return start.manifest, start.previous[2]
            if scope.action == 'update':
                _, prior = bind_enrolled_start(scope, delivery.package[1:], lookup, expected_previous=request.previous)
            else:
                _check_forward_placement_scope(scope, request)
                start = delivery.start(scope.prior_pins[0])
                if start.previous != request.previous:
                    raise CutoverRefusal(REFUSAL)
                prior = start.manifest
            selected = {'data': scope.data, 'config': scope.config, 'zvid': [False, None]}
        else:
            start = delivery.start(request.previous[1])
            if start.previous != request.previous:
                raise CutoverRefusal(REFUSAL)
            prior = start.manifest
            selected = _selection_before_attempt(delivery.home, delivery.applications, prior, history, scope_key, volume)
        driver = InstalledDriver(request, delivery.home, delivery.applications, incoming, prior, selected,
                                 authority, key, expected_signing=delivery.signing)
        driver.held = primary
        legacy = InstalledCutover(driver, key)
        if verified_enrollment(legacy, volume) != reference:
            raise CutoverRefusal(REFUSAL)
        try:
            if scope is None and any(os.path.lexists(path) for path in (
                    driver.staged['runtime'].parent, driver.staged['controller'].parent, driver.receipt)):
                raise CutoverRefusal(REFUSAL)
            if history is None:
                system_selection(driver, volume)
                assert_no_cutover_marker(root, driver.data)
                verify_empty_start(legacy, volume, body)
                return _enrolled_outcome_state(tx, 'not-started')
            driver.use_enrolled_records(key, volume, reference)
            if scope is not None and scope.action != 'update':
                return _ordinary_placement_abort(driver, scope, volume, key, reference)
            engine = EnrolledCutover(driver, key, volume, reference)
            if not os.path.lexists(engine._path(tx)):
                if _pending_enrolled_attempt(engine, key, volume, reference) is not None:
                    raise _ForeignAttemptHold('Another signed update has first claim on recovery.')
                if scope is None:
                    if enrolled_history_tip(engine, key, volume, reference) != driver.old_hash:
                        raise CutoverRefusal(REFUSAL)
                    return _enrolled_outcome_state(tx, 'not-started')
                engine.assert_abandoned_preparation(tx)
                return _enrolled_outcome_state(tx, 'not-started', reason='preparation')
            return _classify_enrolled_attempt(engine, key, volume, reference)
        except _ForeignAttemptHold:
            return _enrolled_outcome_state(tx, 'foreign-recovery-hold')


def _enrolled_outcome_state(transaction, state, *, reason=None):
    return {'transaction': transaction, 'state': state, 'events': [],
            'reason': reason, 'warnings': [], 'stamped': False}


def read_outcome(request, home, applications, incoming, prior):
    """Ask the verified native Keychain owner to read its authenticated journal."""
    try:
        entry = _expected_entry(request,incoming)
        observed = subprocess.run([str(entry),NATIVE_FLAGS[1]],input=_request_bytes(request),
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,
            env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
        row = json.loads(observed.stdout)
        if (len(observed.stdout)>4096 or set(row)!={'transaction','state','events','reason','warnings','stamped'}
                or row['transaction']!=uuid.UUID(request.receipt[:-5]).hex):
            return None
        states = ('committed','committed-stage-retired','rolled-back','rolled-back-offline','aborted','not-started',
                  'committed-offline','committed-recovery-required')
        if request.schema == 3:
            states += ('historical', 'foreign-recovery-hold', 'busy')
        if row['state'] not in states:
            row['state'] = 'recovery-required'
        return row
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        return None


def enrollment_transition(incoming, prior):
    return (prior['releaseProfile']['buildVersion'], incoming['releaseProfile']['buildVersion']) == ('69199','69200')


def requires_enrolled_writer(incoming):
    return installer_apply._build(incoming) >= 69200


def _bootstrap(request, home, applications, incoming, prior, authority, *, activation_grant=None, update_progress=None):
    from installer_enrollment import seal_path
    from installer_volume_identity import system_data_volume
    root = home/installer.SUPPORT/'installer-cutover'
    enroll = enrollment_transition(incoming,prior) and request.action in ('update','review-history')
    if enroll or os.path.lexists(seal_path(root)) or os.path.lexists(root/'v2'):
        with system_data_volume() as volume:
            return _bootstrap_locked(request,home,applications,incoming,prior,authority,activation_grant,volume,update_progress=update_progress)
    if request.action == 'review-history':
        raise CutoverRefusal(REFUSAL)
    return _bootstrap_locked(request,home,applications,incoming,prior,authority,activation_grant,None,update_progress=update_progress)


def _bootstrap_locked(request, home, applications, incoming, prior, authority, activation_grant, volume, *, update_progress=None):
    from installer_enrolled_cutover import EnrolledCutover, complete_layout, derived_key, layout
    from installer_enrollment import (EnrollmentApproval, observe_enrollment, publish_enrollment,
        read_enrollment, seal_path, system_selection, verified_enrollment, verify_empty_start, verify_starting_selection)
    from installer_maintenance_engine import Plan
    from installer_transaction import assert_no_pending
    from restore_promotion import require_clean_off
    support = home/installer.SUPPORT
    root = support/'installer-cutover'
    review_only = request.action == 'review-history'
    update = request.action == 'update' or review_only
    if not update and request.action != 'recover':
        raise CutoverRefusal(REFUSAL)
    needs_grant = update and not LIVE_UPDATES_ENABLED
    if needs_grant and not allows_scoped_update(request.incoming[0],request.previous,incoming,prior,
                                                sealed_grant=activation_grant):
        raise CutoverRefusal('Live updates are disabled.')
    with lock_descriptions((support/'installation.lock',),create_missing=not review_only) as primary:
        preexisting = os.path.lexists(seal_path(root))
        if update and requires_enrolled_writer(incoming) and (
                volume is None or not preexisting and not enrollment_transition(incoming, prior)):
            raise CutoverRefusal('This installer cannot verify a starting point for updates on this computer.')
        # A missing key can never establish a new trust relationship with an archive.
        key = authority.receipt_key() if volume is not None else None
        reference = observation = None
        if volume is not None and not preexisting and os.path.lexists(root/'v2'):
            raise CutoverRefusal('The signed installation enrollment is missing.')
        if update:
            assert_no_cutover_marker(root)
            from release_preflight import installed_release
            assert_no_pending(support/'installer-history')
            installed_release(home,applications,trusted=prior)
            old = installer.targets(applications,home,prior['releaseID'])
            selected = _ordinary_selected(old['runtime'])
            require_clean_off(home)
            staged = installer.staging_slots(support,applications,incoming['releaseID'],request.receipt[:-5])
            zvid = installer_apply._zvid_plan(incoming,applications/installer.ZVID_APP,
                staged['controller'].parent/'previous'/installer.ZVID_APP,None)
            if zvid[0] and not installer.supports_zvid():
                raise CutoverRefusal(REFUSAL)
            scope = {'data':selected['root'],'config':selected['configurationDirectory'],'zvid':list(zvid)}
        else:
            private_directory(root)
            if volume is None:
                key = authority.receipt_key()
                scope = _authenticated_context(root,request,key)
            else:
                body, _ = read_enrollment(root,key,volume)
                reference = digest(canonical(body))
                scope = _authenticated_context(layout(root),request,derived_key(key,volume,root,reference,'scope'))
        driver = InstalledDriver(request,home,applications,incoming,prior,scope,authority,key)
        if volume is not None and not update:
            driver.use_enrolled_records(key,volume,reference)
        # While restoring configuration by rename the old lock can reside below
        # the authenticated checkpoint slot. Installation + promotion custody
        # still fences all entry points until the new configuration is selected.
        lock_config = driver.config
        if not update and not os.path.lexists(driver.config):
            lock_config = driver.checkpoint(root,driver.tx)._operation('config')/'failed'
        paths = installation_lock_paths(support,lock_config,driver.data,reserve_candidate=update)
        candidate_lock = driver.slots['runtime']/'.zeroos-runtime/launcher.lock'
        legacy_launchers = set(paths[3:]) - {candidate_lock}
        with ExitStack() as lease:
            retained = primary
            if not update:
                # A recovery may inherit the original lock under failed/ or the restored one
                # at its selected name. Neither role can be manufactured on reopen.
                configuration = lease.enter_context(lock_descriptions((paths[1],), create_missing=False))
                retained = {**primary, **configuration}
            held = lease.enter_context(lock_descriptions(paths, retained=retained, legacy_launchers=legacy_launchers,
                                                          create_missing=not review_only))
            driver.held = held
            legacy = InstalledCutover(driver,key) if volume is not None else None
            if not update:
                if volume is None:
                    return InstalledCutover(driver,key).recover(driver.tx)
                if verified_enrollment(legacy,volume) != reference:
                    raise CutoverRefusal(REFUSAL)
                enrolled = EnrolledCutover(driver,key,volume,reference)
                if not os.path.lexists(enrolled._path(driver.tx)):
                    enrolled.assert_abandoned_preparation(driver.tx)
                    return {'transaction':driver.tx,'state':'not-started','events':[],
                            'reason':'preparation','warnings':[],'stamped':False}
                return enrolled.recover(driver.tx)
            driver.stop()
            assert_no_cutover_marker(root,driver.data)
            old = _ordinary_selected(driver.old_slots['runtime'])
            if (old['root'],old['configurationDirectory']) != (str(driver.data),str(driver.config)):
                raise CutoverRefusal(REFUSAL)
            if volume is not None:
                system_selection(driver, volume)
                if preexisting:
                    reference = verified_enrollment(legacy,volume)
                    if complete_layout(root):
                        driver.use_enrolled_records(key,volume,reference)
                        enrolled = EnrolledCutover(driver,key,volume,reference)
                        enrolled.assert_normal_start_allowed()
                        verify_starting_selection(enrolled,key,volume,reference)
                    else:
                        body, _ = read_enrollment(root,key,volume)
                        verify_empty_start(legacy,volume,body)
                else:
                    observation = observe_enrollment(legacy,volume)
                    reference = digest(canonical(observation))
                if review_only:
                    return {'state':'history-verified','enrollment':reference}
            driver.require_readable_model_library(driver.new_hash)
            needs_backup = prior['releaseProfile']['buildVersion']=='69194'
            backup = require_69194_backup(old) if needs_backup else None
            plan = Plan(driver.tx,driver.old_hash,driver.new_hash,**driver.facts(previous=True),migration_bytes=0)
            # Approve the closed transaction before staging or writing a receipt.
            approved_plan = plan if volume is None else EnrollmentApproval(plan.__dict__,reference)
            approval = authority.confirm(approved_plan)
            if update_progress is not None and update_progress.poll():
                return {'state':'not-started'}
            if volume is not None and approval != digest(canonical(approved_plan.__dict__)):
                raise CutoverRefusal(REFUSAL)
            if needs_backup:
                selected_after_approval = _ordinary_selected(driver.old_slots['runtime'])
                if selected_after_approval != old or require_69194_backup(selected_after_approval) != backup:
                    raise RollbackBackupRefusal(ROLLBACK_BACKUP_69194)
            if needs_grant and not allows_scoped_update(request.incoming[0],request.previous,incoming,prior,
                                                        sealed_grant=activation_grant):
                raise CutoverRefusal('This installer is not authorized to update this version on this computer.')
            if volume is None:
                key = authority.receipt_key(create=True)
                driver.key = key
                root.mkdir(mode=0o700,exist_ok=True)
                private_directory(root)
                installer_apply._private_history(home)
                engine = InstalledCutover(driver,key)
                scope_root, scope_key = root, key
            else:
                if observation is not None:
                    publish_enrollment(legacy,volume,observation,plan,approval)
                elif verified_enrollment(legacy,volume) != reference:
                    raise CutoverRefusal(REFUSAL)
                scope_root = layout(root,create=True)
                scope_key = derived_key(key,volume,root,reference,'scope')
                driver.use_enrolled_records(key,volume,reference)
                engine = EnrolledCutover(driver,key,volume,reference)
            engine.assert_normal_start_allowed()
            if volume is not None:
                verify_starting_selection(engine,key,volume,reference)
            _authenticated_context(scope_root,request,scope_key,scope)
            _stage_approved_update(driver, plan, reference, approval)
            driver.retained.mkdir(mode=0o700)
            staged_runtime = driver.staged['runtime']/'.zeroos-runtime'
            staged_runtime.mkdir(mode=0o700,exist_ok=True)
            stage_lock = staged_runtime/'launcher.lock'
            with lock_descriptions((*held,stage_lock),retained=held,legacy_launchers=legacy_launchers) as all_locks:
                driver.held = all_locks
                # The operation journal consumes the already acquired native
                # approval. Native confirmation is neither cached nor reusable.
                class Approved:
                    def confirm(self, candidate):
                        if volume is not None:
                            verify_starting_selection(engine,key,volume,reference)
                        if candidate != plan or approval != digest(canonical(approved_plan.__dict__)):
                            raise CutoverRefusal(REFUSAL)
                        return approval
                try:
                    if update_progress is not None and update_progress.poll():
                        return {'state':'not-started'}
                    engine.update_progress = update_progress
                    result = engine.run(plan,None,Approved())
                    if volume is not None:
                        # Housekeeping after a committed, enrolled handoff cannot change its outcome.
                        try:
                            from installer_release_payloads import post_success
                            post_success(engine,key,volume,reference,applications,home,result)
                        except Exception:
                            pass
                    return result
                finally:
                    if driver.api is not None or driver.controller is not None:
                        driver.retire()


def _acknowledge(request):
    try:
        sys.stdout.write(json.dumps({'receipt':request.receipt})+'\n')
        sys.stdout.flush()
    except BrokenPipeError:
        pass
    finally:
        with open(os.devnull,'wb') as sink:
            os.dup2(sink.fileno(),sys.stdout.fileno())


def main(argv, *, activation_grant=None, enrolled_delivery=None):
    if len(argv)!=1 or argv[0] not in NATIVE_FLAGS:
        return 2
    try:
        request = read_signed_entry_request(sys.stdin.buffer, read_only=argv[0]==NATIVE_FLAGS[1])
        if request.schema == 3:
            if argv[0] == NATIVE_FLAGS[1] and request.action == 'recover' and enrolled_delivery is not None:
                from installer_volume_identity import system_data_volume
                with system_data_volume() as volume:
                    result = _read_enrolled_outcome(request, enrolled_delivery, volume, MacAuthority())
            else:
                options = {} if enrolled_delivery is None else {'delivery': enrolled_delivery}
                result = _review_schema3(request, **options)
            print(canonical(result).decode(), end='', flush=True)
            return 0
        home,applications,incoming,prior = _packages(request)
        _running_entry(request,incoming)
        authority = MacAuthority()
        if argv[0]==NATIVE_FLAGS[1]:
            if request.action == 'review-history':
                from installer_enrollment import ExternalSelection
                try:
                    result = _bootstrap(request,home,applications,incoming,prior,authority,activation_grant=activation_grant)
                except ExternalSelection:
                    result = {'state':'unsupported-volume'}
            else:
                result = _settled_read(request,home,applications,incoming,prior,authority)
            print(canonical(result).decode(),end='',flush=True)
            return 0
        progress = inherited_progress(request.action, writable_progress)
        options = {} if progress is None else {'update_progress':progress}
        result = _bootstrap(request,home,applications,incoming,prior,authority,activation_grant=activation_grant,**options)
        if progress is not None and progress.requested and result.get('state') == 'not-started':
            # No journal was opened. Let the dispatcher observe process exit,
            # then require the existing signed not-started/preparation read.
            return 0
        _acknowledge(request)
        return 0
    except RollbackBackupRefusal as error:
        print(error,file=sys.stderr)
        return 1
    except (OSError,ValueError,TypeError,KeyError,AttributeError,subprocess.SubprocessError):
        print(REFUSAL,file=sys.stderr)
        return 1


if __name__=='__main__':
    raise SystemExit(main(sys.argv[1:]))
