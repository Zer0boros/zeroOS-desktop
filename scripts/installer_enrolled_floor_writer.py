"""Public enrolled mutation owner, entered only after independent admission.

The public native resolver must supply the verified running issuer. There is
no default native observation, schema-2 adapter or no-floor bridge here.
"""
import os
import re

import installer_floor_admission as admission
from installer_engine_floor import _issuer, read_floor, read_witness
from installer_enrolled_cutover import EnrolledCutover
from installer_enrollment import EnrollmentApproval, read_enrollment
from installer_fresh_engine_floor import FLOOR, WITNESSES, _directory, _scratch
from installer_maintenance_engine import CutoverRefusal, canonical, checked_sha, digest
from installer_production_issuer import _pending_enrolled_attempt, _verify_enrolled_plan
from installer_public_signing import require_public_line
from installer_signing_trust import read_manifest_signing, same_line
from installer_update_engine_floor import UpdateFloor
from installer_starting_release import _read_kept


def _require(condition, message='This update needs recovery. Keep zeroOS closed.'):
    if not condition:
        raise CutoverRefusal(message)


class EnrolledFloorWriter(EnrolledCutover):
    """For an admitted Update or its exact recovery under existing custody.

    verified_issuer(line) must observe the actual strictly verified running
    code, including its whole executable digest and signed engine number.
    New admission and own recovery use their separate canonical readers.
    """
    def __init__(self, driver, key, volume, enrollment, *, verified_issuer):
        _require(type(driver.request.schema) is int and driver.request.schema == 3
                 and driver.records is not None and driver.request.action in ('update', 'recover'), admission.HOLD)
        expected = require_public_line(driver.expected_signing)
        _require(same_line(expected, read_manifest_signing(driver.incoming))
                 and same_line(expected, read_manifest_signing(driver.prior)), admission.HOLD)
        super().__init__(driver, key, volume, enrollment)
        def running():
            _require(expected == require_public_line(driver.expected_signing), admission.HOLD)
            row = verified_issuer(expected)
            _issuer(row, expected.team)
            if driver.request.action == 'update':
                _require(row['executableSHA256'] == driver.incoming['cutover']['issuerSHA256'], admission.HOLD)
            return row

        self._admission = None
        self.floor = UpdateFloor(self, key, enrollment, expected.team, running, self._missing_prior)

    @staticmethod
    def _missing_prior():
        raise CutoverRefusal('This update needs recovery. Keep zeroOS closed.')

    def _floor_and_issuer(self, refusal):
        floor = self.floor
        seal, _ = read_enrollment(self.root, floor.key, self.volume)
        _require(digest(canonical(seal)) == floor.enrollment and self._root_identity() == floor.root_id, refusal)
        _, raw, previous = floor._record(floor.support/FLOOR, read_floor)
        current = floor.issuer()
        _require(current['engine'] >= previous['floor'], refusal)
        return digest(raw), previous, current

    def approve_before_staging(self, plan):
        self._admission = None
        with self.driver.require_custody():
            _require(self.driver.request.action == 'update' and plan.transaction == self.driver.tx, admission.HOLD)
            plan.validate()
            _verify_enrolled_plan(plan, self.driver.old_hash, self.driver.new_hash)
            prior = admission.selected_floor(self.driver, self.volume, self.floor.key,
                                             self.floor.enrollment, self.floor.issuer)
            self.driver.require_readable_model_library(plan.target)
            approved_plan = EnrollmentApproval(plan.__dict__, self.floor.enrollment)
            confirmation = self.driver.authority.confirm(approved_plan)
            _require(confirmation == digest(canonical(approved_plan.__dict__)), admission.HOLD)
            self._admission = (digest(canonical(plan.__dict__)), checked_sha(prior), confirmation)
            return confirmation

    def run(self, plan, grant=None, authority=None):
        # The approval owner has staged this exact plan under its held locks.
        # Do not start a new admission over that staging or reuse one for another run.
        admitted, self._admission = self._admission, None
        with self.driver.require_custody():
            _require(grant is None and authority is None and self.driver.request.action == 'update'
                     and admitted is not None and admitted[0] == digest(canonical(plan.__dict__)), admission.HOLD)
            prior, _, _ = self._floor_and_issuer(admission.HOLD)
            _require(prior == admitted[1] and _read_kept(self.driver.home, self.driver.new_hash) is not None, admission.HOLD)
            class AlreadyApproved:
                def confirm(self, candidate):
                    _require(digest(canonical(candidate.__dict__)) == admitted[0])
                    return admitted[2]

            self.floor.previous_floor_digest = lambda: prior
            try:
                return super().run(plan, None, AlreadyApproved())
            finally:
                self.floor.previous_floor_digest = self._missing_prior

    def _select(self, expected, target):
        if (expected, target) == (self.driver.old_hash, self.driver.new_hash):
            _require(_read_kept(self.driver.home, target) is not None)
        return super()._select(expected, target)

    def recover(self, transaction=None):
        with self.driver.require_custody():
            floor = self.floor
            _require(self.driver.request.action == 'recover' and transaction == self.driver.tx, admission.HOLD)
            _require(_pending_enrolled_attempt(self, floor.key, self.volume, floor.enrollment) == transaction, admission.HOLD)
            # A crash can leave only an unrenamed private witness. Its bytes
            # never authorize recovery. Later new admission checks *all* owners.
            folder = floor.support/WITNESSES
            with _directory(folder, self.volume, floor.witness_id) as (fd, check):
                with os.scandir(fd) as entries:
                    for entry in entries:
                        if entry.name.startswith(transaction) and entry.name != transaction+'.json':
                            _require(re.fullmatch(r'\.tmp-[0-9a-f]{32}', entry.name[len(transaction):])
                                     and _scratch(entry.stat(follow_symlinks=False)))
                check()
            with _directory(floor.support, self.volume, floor.support_id) as (fd, check):
                floor._screen_scratch(fd)
                check()
            observed, previous, current = self._floor_and_issuer('This update needs recovery. Keep zeroOS closed.')
            row, plan = self._read(transaction)
            path = floor.support/WITNESSES/(transaction+'.json')
            if os.path.lexists(path):
                _, raw, witness = floor._record(path, read_witness)
                _require(witness['kind'] == 'update' and witness['transaction'] == transaction
                         and witness['settlement']['journalBinding'] == row['binding']
                         and witness['target'] == plan.target and 'checks-passed' in row['events']
                         and current['engine'] >= witness['issuer']['engine'])
                prior = checked_sha(witness['priorFloor'])
                if previous['settledBy'] == digest(raw):
                    _require(row['events'][-1] == 'committed' and self._has_stamp(row, plan)
                             and previous['writer']['engine'] == previous['floor'] >= witness['issuer']['engine'])
                else:
                    _require(prior == observed)
                # The authenticated, exact attempt retains its admitted reference
                # even after its forward settlement replaced the previous floor.
                previous_observer = floor.previous_floor_digest
                try:
                    floor.previous_floor_digest = lambda: prior
                    return super().recover(transaction)
                finally:
                    floor.previous_floor_digest = previous_observer
            _require('doors-opening' not in row['events'])
            prior = admission.recovery_prior_floor(self.driver, self.volume, floor.key, floor.enrollment, floor.issuer)
            _require(checked_sha(prior) == observed and self._read(transaction)[0] == row)
            return super().recover(transaction)

    def _advance(self, record, stage, reason=None, *, checkpoint=None, warnings=()):
        super()._advance(record, stage, reason, checkpoint=checkpoint, warnings=warnings)
        if stage == 'checks-passed':
            self.floor.prepare()

    def _clear(self, record):
        if record['events'][-1] == 'committed':
            self.floor.settle()
        super()._clear(record)
