"""Maintenance state for an explicitly enrolled, system-Data-only installation."""
import hmac
import os
import stat
import uuid

from installer_cutover import SignedUpdateRequest
from installer_legacy_inventory import ENROLLMENT_TX
from installer_maintenance_engine import (
    APPS_ONLY_DOORS, AppsOnlyCutover, CutoverRefusal, FORWARD, MARKER, Plan, TERMINAL, TX, _validate_apps_only_events,
    assert_no_cutover_marker, canonical, checked_sha, place_record, private_directory, read_object,
)
from installer_production_issuer import InstalledCutover, _current_enrolled_publication, _verified_scope
from installer_transaction import _sync, verify_recovery_slots
from installer_update_scope import (APPS_ONLY_SCOPE, EnrolledUpdateScope, apps_only_runtime, publish_apps_only_scope,
                                   publish_missing_apps_scope, read_enrolled_scope)


STORES = ('maintenance-history','publications','checkpoints')
MISSING_APPS_HOLD = 'The installation did not finish. Keep zeroOS closed.'


class MissingAppsLocalStop(Exception):
    """The live issuer observed a known local stop before its first marker attempt."""


def _cancel_requested(progress):
    requested = progress.poll()
    if type(requested) is not bool:
        raise CutoverRefusal(MISSING_APPS_HOLD)
    return requested


def complete_layout(root):
    """A partial, completely empty namespace can be finished after a new normal approval."""
    base = root/'v2'
    if not os.path.lexists(base):
        return False
    private_directory(base)
    found = {entry.name for entry in base.iterdir()}
    if not found <= set(STORES):
        raise CutoverRefusal('The enrolled storage contains an unknown entry.')
    for name in found:
        private_directory(base/name)
    if found == set(STORES):
        return True
    if any(any((base/name).iterdir()) for name in found):
        raise CutoverRefusal('Incomplete enrolled storage contains earlier work.')
    return False


def layout(root, *, create=False):
    """Every v2 store is anchored below the existing private cutover directory."""
    private_directory(root)
    base = root / 'v2'
    stores = (base, *(base/name for name in STORES))
    for path in stores:
        if create and not os.path.lexists(path):
            path.mkdir(mode=0o700)
            _sync(path.parent)
        private_directory(path)
    return base


def derived_key(key, volume, root, enrollment, purpose):
    material = canonical([purpose, volume.identity_at(root), enrollment])
    return hmac.digest(key, b'zeroos/installed-cutover/v2\0' + material, 'sha256')


def _validate_missing_apps_events(events):
    if type(events) is not list or not events:
        raise CutoverRefusal('The Install-over-missing-apps journal order is invalid.')
    if events != ['approved', 'aborted'] and events != list(FORWARD[:len(events)]):
        raise CutoverRefusal('The Install-over-missing-apps journal order is invalid.')


def _require_missing_apps_absence(paths):
    for path in paths:
        try:
            path.lstat()
        except FileNotFoundError:
            continue
        raise CutoverRefusal(MISSING_APPS_HOLD)


class EnrolledCutover(InstalledCutover):
    journal_schema = 2
    marker_scope = 'installed-cutover-v2'

    def __init__(self, driver, key, volume, enrollment):
        super().__init__(driver, derived_key(key, volume, driver.root, enrollment, 'maintenance'))
        self.volume = volume
        self.enrollment_key = key
        self.enrollment = enrollment
        self.scope_key = derived_key(key,volume,driver.root,enrollment,'scope')
        self.history = layout(self.root) / 'maintenance-history'

    def _root_identity(self):
        private_directory(self.root)
        return self.volume.identity_at(self.root)

    def _stable_directory(self, path):
        from installer_checkpoint_set import _identity
        old = _identity(path)
        found = self.volume.identity_at(path)
        if found is None or found[1] != old[1] or _identity(path) != old:
            raise CutoverRefusal('The selected maintenance directory changed.')
        return found

    def _directory_scope(self):
        return {'data': self._stable_directory(self.data),
                'config': self._stable_directory(self.driver.config), 'releases': self._release_scope()}

    def _release_scope(self):
        return self._stable_directory(self.driver.slots['runtime'].parent)

    def _missing_apps_scope_for(self, request):
        tx = self.driver.tx
        if (type(request) is not SignedUpdateRequest or request.schema != 4
                or request.action not in ('place-apps', 'update-apps-absent')
                or request.receipt != str(uuid.UUID(hex=tx))+'.json' or request.previous[0] is not None):
            raise CutoverRefusal(MISSING_APPS_HOLD)
        return EnrolledUpdateScope(tx, request.incoming[1:], request.previous[1:], str(self.data),
                                   str(self.driver.config), request.action)

    def read_missing_apps_journal(self, request):
        """Bind the enrolled journal to a verified issuer request and its authenticated scope."""
        expected = self._missing_apps_scope_for(request)
        tx = expected.transaction
        scope = read_enrolled_scope(self.history, tx, self.scope_key, allow_missing_apps=True)
        if scope != expected:
            raise CutoverRefusal(MISSING_APPS_HOLD)
        raw = read_object(self._path(tx))
        row, plan = self._decode_authenticated_journal(tx, raw, Plan.validate_missing_apps,
                                                       _validate_missing_apps_events)
        if (plan.action != scope.action or plan.previous != scope.prior_pins[0]
                or plan.target != scope.incoming_pins[0] or row['root'] != self._root_identity()
                or row['scope'] != self._directory_scope()):
            raise CutoverRefusal(MISSING_APPS_HOLD)
        if row['events'] == ['approved', 'aborted']:
            if row['reason'] not in ('space', 'interrupted', 'stop'):
                raise CutoverRefusal(MISSING_APPS_HOLD)
            assert_no_cutover_marker(self.root, self.data)
        return row, plan

    def _missing_apps_pre_marker(self, plan):
        tx = plan.transaction
        _require_missing_apps_absence((
            self.pending, self.data/MARKER, self.driver.slots['viewer'], self.driver.slots['controller'],
            self.driver.receipt, self.root.parent/'installer-history'/(str(uuid.UUID(hex=tx))+'.json'),
            self._stamp_path(plan), self.history.parent/'checkpoints'/tx,
            self.history/(tx+'.api'), self.history/(tx+'.controller'),
            self.data.parent/('.zeroos-maintenance-'+tx+'-data'),
            self.driver.config.parent/('.zeroos-maintenance-'+tx+'-config'),
        ))

    def run_missing_apps(self, request, plan, approval, preparation, progress):
        """Run the cutoff under original custody. The issuer must supply authenticated preparation."""
        plan.validate_missing_apps()
        checked_sha(approval)
        scope = self._missing_apps_scope_for(request)
        if (self.update_progress is not None or plan.transaction != scope.transaction or plan.action != scope.action
                or plan.previous != scope.prior_pins[0] or plan.target != scope.incoming_pins[0]):
            raise CutoverRefusal(MISSING_APPS_HOLD)

        def prove():
            self._missing_apps_pre_marker(plan)
            preparation.verify(request, plan, approval)

        def prove_approved(record):
            prove()
            current, bound_plan = self.read_missing_apps_journal(request)
            if (current != record or bound_plan != plan or current['events'] != ['approved']
                    or current['reason'] is not None):
                raise CutoverRefusal(MISSING_APPS_HOLD)

        def room(before_staging):
            result = preparation.has_space(before_staging)
            if type(result) is not bool:
                raise CutoverRefusal(MISSING_APPS_HOLD)
            return result

        with self._custody():
            try:
                self.assert_normal_start_allowed()
                stage_roles = ('controller',) if plan.action == 'place-apps' else ('controller', 'runtime')
                stage_parents = [self.driver.staged[role].parent for role in stage_roles]
                scope_path = self.history/(scope.transaction+'.scope')
                _require_missing_apps_absence((scope_path, self._path(plan.transaction), *stage_parents))
                prove()
                early_reason = 'interrupted' if _cancel_requested(progress) else (None if room(True) else 'space')
                if early_reason is not None:
                    return {'transaction': plan.transaction, 'state': 'not-started', 'events': [],
                            'reason': early_reason, 'warnings': [], 'stamped': False}
                publish_missing_apps_scope(self.history, scope, self.scope_key, self.volume,
                                           self._stable_directory(self.history))
                staged = preparation.stage()
                prove()
                stamp = preparation.stamp
                record = self._place_approved(plan, self._directory_scope(), approval, stamp)

                try:
                    cancel = _cancel_requested(progress)
                except MissingAppsLocalStop:
                    reason = 'stop'
                else:
                    reason = 'interrupted' if cancel else (None if room(False) else 'space')
                if reason is not None:
                    prove_approved(record)
                    preparation.discard(staged)
                    _require_missing_apps_absence(stage_parents)
                    prove_approved(record)
                    self._advance(record, 'aborted', reason)
                    final = self.read_missing_apps_journal(request)
                    if final != (record, plan):
                        raise CutoverRefusal(MISSING_APPS_HOLD)
                    if reason == 'interrupted':
                        progress.accept()
                    return self._report_checked(*final)

                progress.close()
                prove_approved(record)
                # This call is the cutoff even when the kernel result is unknown.
                place_record(self.pending, self._marker(record))
                def check_space():
                    if not room(False):
                        raise CutoverRefusal(MISSING_APPS_HOLD)

                self._run_after_marker(plan, record, stamp, check_space, placement=preparation)
                return self._report_checked(*self.read_missing_apps_journal(request))
            except Exception:
                raise CutoverRefusal(MISSING_APPS_HOLD) from None

    def _verify_explicit_recovery(self, record, plan):
        if getattr(self.driver, 'expected_signing', None) is None:
            return
        stage = record['events'][-1]
        if stage in TERMINAL and not any(os.path.lexists(path) for path in (self.pending, self.data/MARKER)):
            return
        try:
            observed = _current_enrolled_publication(self.driver, record)
            if stage in ('approved', 'space-checked'):
                if os.path.lexists(self.data/MARKER):
                    raise CutoverRefusal('The data checkpoint marker is ahead of its update.')
                return
            if observed is None:
                self._verify_previous_pair(plan)
            else:
                verify_recovery_slots(self.driver.receipt, self.driver.moves, anchors=self.driver.anchors,
                                      expected=observed, stamped=self._has_stamp(record, plan),
                                      records=self.driver.app_publication.records)
        except (OSError, ValueError):
            raise CutoverRefusal('This update could not be finished because the apps could not be verified. '
                                 'Your files were kept. Keep zeroOS closed.') from None

    def assert_abandoned_preparation(self, tx):
        """An exclusive scope can survive staging. Only the operation journal permits live writes."""
        if not TX.fullmatch(tx) or tx == ENROLLMENT_TX:
            raise CutoverRefusal('The update preparation cannot be identified.')
        assert_no_cutover_marker(self.root,self.data)
        self._check_abandoned_preparation(tx)

    def _check_abandoned_preparation(self, tx):
        """The census has already authenticated global markers and validated the transaction name."""
        if not TX.fullmatch(tx) or tx == ENROLLMENT_TX:
            raise CutoverRefusal('The update preparation cannot be identified.')
        scope = _verified_scope(read_object(self.history/(tx+'.scope')),tx,self.scope_key,allow_apps_only=True)
        pins, selected = scope['packages'], scope['selected']
        # D10 N1: an apps-only preparation names its data folder by identity token, not by path.
        same_data = (selected['dataIdentity'] == self.volume.identity_at(self.data) if scope['schema'] == APPS_ONLY_SCOPE
                     else selected['data'] == str(self.data))
        if (not isinstance(pins,list) or len(pins) != 2 or
                any(not isinstance(entry,list) or len(entry) != 2 or not isinstance(entry[1],str) for entry in pins)
                or checked_sha(pins[0][0]) == checked_sha(pins[1][0])
                or not same_data or selected['config'] != str(self.driver.config)):
            raise CutoverRefusal('An earlier preparation belongs to a different installation scope.')
        operation = str(uuid.UUID(hex=tx))
        stores = self.history.parent
        contrary = [self._path(tx),self.history/(tx+'.api'),self.history/(tx+'.controller'),
                    stores/'checkpoints'/tx,stores/'publications'/(operation+'.json'),
                    self.root.parent/'installer-history'/(operation+'.json'),
                    self.data/('.zeroos-maintenance-door-'+tx),
                    self.root/APPS_ONLY_DOORS/('.zeroos-maintenance-door-'+tx)]
        for role,path in (('data',self.data),('config',self.driver.config)):
            contrary.append(path.parent/('.zeroos-maintenance-'+tx+'-'+role))
        if any(os.path.lexists(path) for path in contrary):
            raise CutoverRefusal('The earlier update has evidence of work beyond preparation.')
        # The copier can leave either private staging tree. Its only path for
        # displaced installed apps is "previous", which must be absent or empty.
        for parent in (self.driver.applications,self.root.parent):
            staged = parent/('.zeroos-stage-'+operation)
            if not os.path.lexists(staged):
                continue
            info = staged.lstat()
            if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
                    or staged.resolve(strict=True) != staged or self.volume.identity_at(staged) is None):
                raise CutoverRefusal('The earlier update has an unrecognized staging folder.')
            if parent == self.driver.applications and os.path.lexists(staged/'previous'):
                retained = staged/'previous'
                private_directory(retained)
                if self.volume.identity_at(retained) is None or any(retained.iterdir()):
                    raise CutoverRefusal('The earlier update may contain displaced installed apps.')

    def read_history_journal(self, tx):
        """Read a historical event under its own scope, separately from the recovery grammar."""
        from installer_missing_apps_history import read_terminal_placement
        from installer_update_scope import _scope_from_row
        scope = _verified_scope(read_object(self.history/(tx+'.scope')), tx, self.scope_key, allow_missing_apps=True,
                                allow_apps_only=True)
        if scope['schema'] == 3:
            row, plan, _ = read_terminal_placement(self, _scope_from_row(tx, scope), self.enrollment_key,
                                                    self.volume, self.enrollment)
        elif scope['schema'] == APPS_ONLY_SCOPE:
            # Read-only: the apps-only grammar under the journal key. Recovery stays with its own engine.
            private_directory(self.history)
            row, plan = self._decode_authenticated_journal(tx, read_object(self._path(tx)), Plan.validate_update_apps,
                                                           _validate_apps_only_events)
            if (row['root'] != self._root_identity()
                    or [pins[0] for pins in scope['packages']] != [plan.target, plan.previous]
                    or row['scope']['data'] != scope['selected']['dataIdentity']):
                raise CutoverRefusal('The maintenance journal belongs to a different scope.')
        else:
            row, plan = self._read(tx)
        return row, plan, scope

    def assert_normal_start_allowed(self):
        assert_no_cutover_marker(self.root, self.data)
        private_directory(self.history)
        journals = set()
        contexts = set()
        other = set()
        for path in self.history.iterdir():
            if not TX.fullmatch(path.stem) or path.suffix not in ('.json','.scope','.api','.controller'):
                raise CutoverRefusal('An unrecognized update record requires recovery.')
            if path.suffix == '.json':
                journals.add(path.stem)
            elif path.suffix == '.scope':
                contexts.add(path.stem)
            else:
                other.add(path.stem)
        if (not journals <= contexts or not other <= journals
                or self.driver.tx == ENROLLMENT_TX):
            raise CutoverRefusal('An earlier update has an unsettled transaction record.')
        for tx in journals:
            row, _, _ = self.read_history_journal(tx)
            if row['events'][-1] not in TERMINAL:
                raise CutoverRefusal('An unfinished cutover requires recovery.')
        for tx in contexts - journals - {self.driver.tx}:
            self.assert_abandoned_preparation(tx)


def _data_store(data):
    """The live content-layout storeId, read only."""
    from content_layout import read_layout
    return read_layout(data)['storeId']


def _config_digest(config):
    from content_layout import regular
    from installer_maintenance_engine import digest
    return digest(regular(config/'config.json', 65536))


class EnrolledAppsOnlyCutover(AppsOnlyCutover, EnrolledCutover):
    """The 205 apps-only Update of an enrolled installation (gate 2026-12-06).

    Its pending record is ``installer-cutover/pending.json`` and its stamp is
    ``installer-cutover/doors/.zeroos-maintenance-door-<tx>``. It writes nothing in the data root,
    prepares no checkpoint and creates no sibling markers. The public route activates it later.
    Before its journal it publishes the v4 scope (lead decision A1) with both runtime placements,
    which the driver must supply from authenticated evidence; without them it refuses before any write.
    """

    def _apps_driver(self, plan, hook):
        method = getattr(self.driver, hook, None)
        request = self.driver.request
        if (method is None or tuple(request.incoming[1:2]) != (plan.target,)
                or tuple(request.previous[1:2]) != (plan.previous,)):
            raise CutoverRefusal('The app runtime of this update could not be verified. Nothing was changed.')
        return method

    def _apps_preflight(self, plan):
        # Review F1: before approval only reads (prior placement bytes, target package, space).
        self._apps_driver(plan, 'apps_runtime_preflight')(plan)
        if self.volume.identity_at(self.data) != self._directory_scope()['data']:
            raise CutoverRefusal('The selected workspace folder changed. Nothing was changed.')

    def _stage_runtime(self, plan):
        # Review F1: the private copy starts after approval. A scope record means the name is spent;
        # without one, an own-transaction copy is residue of an interrupted attempt and is replaced.
        stage = self._apps_driver(plan, 'stage_apps_runtime')
        if os.path.lexists(self.history/(plan.transaction+'.scope')):
            raise CutoverRefusal('The transaction already has a scope record.')
        stage(self.volume, residue=True)

    def _apps_scope(self, plan):
        runtime = self._apps_driver(plan, 'apps_runtime_placements')(plan)
        request = self.driver.request
        scope = EnrolledUpdateScope(plan.transaction, tuple(request.incoming[1:]), tuple(request.previous[1:]),
                                    str(self.data), str(self.driver.config), 'update-apps')
        # D10 gate item 3: the closed v4 selection, observed read-only on the startup disk. Adoption is B5.
        selection = {'dataIdentity': self.volume.identity_at(self.data), 'dataStore': _data_store(self.data),
                     'configSha256': _config_digest(self.driver.config)}
        if selection['dataIdentity'] != self._directory_scope()['data']:
            raise CutoverRefusal('The selected workspace folder changed. Nothing was changed.')
        # B4c (b): the display-only version of this attempt's target installer (never a decision).
        version = self._apps_driver(plan, 'apps_target_version')()
        # Refuse a malformed record before approval, not after it.
        apps_only_runtime({'schema': APPS_ONLY_SCOPE, 'transaction': plan.transaction, 'action': 'update-apps',
                           'packages': [list(request.incoming[1:]), list(request.previous[1:])],
                           'selected': {**selection, 'data': scope.data, 'config': scope.config,
                                        'zvid': [False, None]}, 'runtime': runtime, 'targetVersion': version})
        return scope, runtime, selection, self.volume.identity_at(self.history), version

    def _publish_apps_scope(self, plan, placement):
        scope, runtime, selection, history, version = placement
        publish_apps_only_scope(self.history, scope, runtime, self.scope_key, self.volume, history, selection=selection,
                                target_version=version)

    def _place_runtime(self, plan):
        # Lead decision A2: only the authenticated scope names the folder that enters runtimes/mlx.
        place = getattr(self.driver, 'place_apps_runtime', None)
        row = _verified_scope(read_object(self.history/(plan.transaction+'.scope')), plan.transaction,
                              self.scope_key, allow_apps_only=True)
        if place is None or row['schema'] != APPS_ONLY_SCOPE:
            raise CutoverRefusal('The app runtime of this update could not be verified.')
        place(row['runtime']['target'])
