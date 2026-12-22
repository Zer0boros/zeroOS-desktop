"""The live, approved writer for an enrolled Install over two absent applications."""
from contextlib import ExitStack
from dataclasses import replace
import json
import os
import secrets

from installed_controller_handoff import MAX_LOCK_DESCRIPTIONS, lock_descriptions
from installer_enrolled_cutover import EnrolledCutover, MISSING_APPS_HOLD
from installer_floor_paths import FLOOR
from installer_fresh import write_kept_manifest
from installer_launcher_handoff import immutable_input
from installer_maintenance_engine import CutoverRefusal, MARKER, Plan, canonical, digest, read_file, read_object
from installer_missing_apps_admission import admitted_missing_apps_writer
from installer_missing_apps_consent import consent_digest
from installer_missing_apps_space import can_fit, measure_footprint, observe_capacity, placement_budgets
from installer_update_engine_floor import UpdateFloor
import native_installation as installation


class _Writer(EnrolledCutover):
    def _advance(self, record, stage, reason=None, *, checkpoint=None, warnings=()):
        super()._advance(record, stage, reason, checkpoint=checkpoint, warnings=warnings)
        if stage == 'checks-passed' and self.floor is not None:
            self.floor.prepare()


class _Preparation:
    def __init__(self, engine, admission, key, plan, stamp, resources):
        self.engine, self.driver = engine, engine.driver
        self.admission, self.key, self.plan = admission, key, plan
        self.stamp, self.resources = stamp, resources
        self.private_stage = None
        destinations = [self.driver.data, self.driver.config, self.driver.applications]
        if plan.action == 'update-apps-absent':
            destinations.append(self.driver.root.parent)
        self.destinations = {}
        for path in destinations:
            info = path.lstat()
            self.destinations[path] = (info.st_dev, info.st_ino)

    def verify(self, request, plan, approval):
        if (request != self.driver.request or plan != self.plan or
                approval != consent_digest(self.driver, self.engine.volume, self.key, self.admission, plan, digest(self.stamp))):
            raise CutoverRefusal(MISSING_APPS_HOLD)

    def has_space(self, before_staging):
        driver = self.driver
        capacities = {path: observe_capacity(path, pin) for path, pin in self.destinations.items()}
        selected = {role: measure_footprint((path,), capacities[path]) for role, path in
                    (('data', driver.data), ('config', driver.config))}
        package = driver.request.incoming[0]
        apps = tuple(package/app for app in installation.APPS) if before_staging else tuple(
            driver.staged[role] for role in ('controller', 'viewer'))
        app_inventories = {path: driver.incoming['apps'][name] for path, name in zip(apps, installation.APPS)}
        selected['apps'] = measure_footprint(apps, capacities[driver.applications], extra_directories=1,
                                             inventories=app_inventories)
        runtime = None
        if self.plan.action == 'update-apps-absent':
            paths = ((package/'releases'/driver.incoming['releaseID'], package/'release-inventory.json') if before_staging
                     else (driver.staged['runtime'], driver.staged['inventory']))
            raw = immutable_input(paths[1], limit=16*1024*1024, require_owner=False)
            if digest(raw) != driver.incoming['runtimeInventorySha256']:
                raise CutoverRefusal(MISSING_APPS_HOLD)
            signed_sizes = {paths[0]: json.loads(raw, object_pairs_hook=installation._unique_manifest_object)['files'],
                            paths[1]: [{'path': '.', 'type': 'file', 'bytes': len(raw)}]}
            runtime = measure_footprint(paths, capacities[driver.root.parent], extra_directories=2,
                                        inventories=signed_sizes)
            # Include the target launcher's private, empty lock file in the forward budget.
            runtime = replace(runtime, regular_sizes=(*runtime.regular_sizes, 0))
        budgets = placement_budgets(self.plan.action, **selected, runtime=runtime, migration_bytes=self.plan.migration_bytes)
        free = {}
        for path, pin in self.destinations.items():
            current = observe_capacity(path, pin)
            if capacities[path].block_bytes != current.block_bytes:
                raise CutoverRefusal(MISSING_APPS_HOLD)
            free[current.volume] = min(free.get(current.volume, current.free_bytes), current.free_bytes)
        return can_fit(free, budgets[0 if before_staging else 1])

    def stage(self):
        self.private_stage = self.driver.stage_missing_apps(self.engine.volume)
        return self.private_stage

    def discard(self, stage):
        if stage is None or stage is not self.private_stage:
            raise CutoverRefusal(MISSING_APPS_HOLD)
        stage.discard()

    def publish(self, plan, row):
        driver = self.driver
        if (plan != self.plan or self.engine.read_missing_apps_journal(driver.request) != (row, plan)
                or row['events'][-1] != 'apps-swapping' or read_object(self.engine.pending) != self.engine._marker(row)
                or read_object(driver.data/MARKER) != self.engine._marker(row)):
            raise CutoverRefusal(MISSING_APPS_HOLD)
        driver.require_readable_model_library(plan.target)
        self.private_stage.verify_for_publication()
        raw = read_manifest_bytes(driver)
        write_kept_manifest(driver.root.parent, driver.new_hash, raw)
        if plan.action == 'update-apps-absent':
            runtime_state = driver.staged['runtime']/'.zeroos-runtime'
            runtime_state.mkdir(mode=0o700, exist_ok=True)
            installation.directory(runtime_state)
            lock = runtime_state/'launcher.lock'
            if os.path.lexists(lock):
                raise CutoverRefusal(MISSING_APPS_HOLD)
            driver.held = self.resources.enter_context(lock_descriptions((*driver.held, lock), retained=driver.held,
                                                                        legacy_launchers=set(tuple(driver.held)[3:])))
        driver.app_publication.begin()
        driver.app_publication.publish_closed()

    def settle(self, plan, row):
        engine, driver = self.engine, self.driver
        if (plan != self.plan or engine.read_missing_apps_journal(driver.request) != (row, plan)
                or row['events'][-1] != 'committed' or row['reason'] != 'handoff'
                or not engine._has_stamp(row, plan) or driver.app_publication.verified_record()['state'] != 'committed'
                or read_object(engine.pending) != engine._marker(row) or read_object(driver.data/MARKER) != engine._marker(row)):
            raise CutoverRefusal(MISSING_APPS_HOLD)
        driver.app_publication.verify_placement()
        if engine.floor is not None:
            engine.floor.settle()
        elif digest(read_file(driver.root.parent/FLOOR, 8192)) != self.admission.floor:
            raise CutoverRefusal(MISSING_APPS_HOLD)


def read_manifest_bytes(driver):
    driver.verify_offer(driver.new_hash)
    raw = immutable_input(driver.request.incoming[0]/'installation-package.json', limit=4*1024*1024, require_owner=False)
    if digest(raw) != driver.new_hash:
        raise CutoverRefusal(MISSING_APPS_HOLD)
    return raw


def install_missing_apps(request, delivery, volume, authority, running_issuer, progress=None):
    with ExitStack() as presentation:
        result, native, transaction = _install(request, delivery, volume, authority, running_issuer, progress, presentation)
        if native is not None:
            native.outcome(result, transaction)
        return result


def _install(request, delivery, volume, authority, running_issuer, progress, presentation):
    with admitted_missing_apps_writer(request, delivery, volume, authority, running_issuer) as (driver, admission, key):
        if request.action == 'update-apps-absent' and len(driver.held) >= MAX_LOCK_DESCRIPTIONS:
            raise CutoverRefusal(MISSING_APPS_HOLD)
        driver.require_readable_model_library(driver.new_hash)
        engine = _Writer(driver, key, volume, admission.enrollment)
        engine.floor = (UpdateFloor(engine, key, admission.enrollment, delivery.signing.team, running_issuer,
                                    lambda: admission.floor) if request.action == 'update-apps-absent' else None)
        plan = Plan(driver.tx, driver.old_hash, driver.new_hash, **driver.facts(previous=True),
                    migration_bytes=0, action=request.action)
        stamp = canonical({'transaction': driver.tx, 'release': engine._stamp_release(plan), 'token': secrets.token_hex(32)})
        with ExitStack() as resources:
            preparation = _Preparation(engine, admission, key, plan, stamp, resources)
            pin = consent_digest(driver, volume, key, admission, plan, digest(stamp))
            if authority.approve_missing_apps(request.action, pin) != pin:
                raise CutoverRefusal(MISSING_APPS_HOLD)
            native = progress is None
            if native:
                from installer_missing_apps_progress import NativePlacementProgress
                progress = NativePlacementProgress(request.action, pin)
                presentation.callback(progress.finish)
            try:
                result = engine.run_missing_apps(request, plan, pin, preparation, progress)
                if request.action == 'update-apps-absent' and result['state'] == 'committed':
                    from installer_release_payloads import post_success
                    post_success(engine, key, volume, admission.enrollment, driver.applications, driver.home, result)
                if native and result['state'] == 'not-started' and result['reason'] == 'interrupted':
                    progress.accept()
                return result, progress if native else None, plan.transaction
            finally:
                if driver.api is not None or driver.controller is not None:
                    driver.retire()
