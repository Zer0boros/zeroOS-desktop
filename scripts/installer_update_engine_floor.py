"""Authenticated Update observations while the issuer holds the installation locks."""
import hmac
import os
import secrets
import re

from installer_enrolled_cutover import derived_key
from installer_enrollment import _archive_digest, read_enrollment
from installer_engine_floor import read_floor, read_witness
from installer_fresh_engine_floor import FLOOR, WITNESSES, _directory, _publish, _scratch
from installer_maintenance_engine import CutoverRefusal, MARKER, canonical, digest, read_file, read_object
from installer_production_issuer import _current_enrolled_publication, _pending_enrolled_attempt, _verify_enrolled_plan
from installer_update_scope import _verified_scope, read_enrolled_scope


def _require(condition):
    if not condition:
        raise CutoverRefusal('The update evidence could not be verified. Keep zeroOS closed.')


def forward_proof(engine, *, committed, floor_already_settled=False):
    """Check the selected target before opening doors or before clearing markers."""
    driver = engine.driver
    with driver.require_custody():
        _require(driver.expected_signing is not None)
        if driver.request.schema == 4:
            _require(driver.request.action == 'update-apps-absent')
            row, plan = engine.read_missing_apps_journal(driver.request)
            scope = read_enrolled_scope(engine.history, driver.tx, engine.scope_key, allow_missing_apps=True)
        else:
            _require(driver.request.schema == 3)
            row, plan = engine._read(driver.tx)
            apps_only = plan.action == 'update-apps'
            scope = read_enrolled_scope(engine.history, driver.tx, engine.scope_key, allow_apps_only=apps_only)
            if apps_only:
                # 205 apps-only witness: the v4 scope names the data folder by identity token (D10 N1).
                body = _verified_scope(read_object(engine.history/(driver.tx+'.scope')), driver.tx,
                                       engine.scope_key, allow_apps_only=True)
                _require(scope.action == 'update-apps' and (plan.previous, plan.target) == (driver.old_hash, driver.new_hash)
                         and body['selected']['dataIdentity'] == engine.volume.identity_at(driver.data))
            else:
                _verify_enrolled_plan(plan, driver.old_hash, driver.new_hash)
        _require(scope.incoming_pins == tuple(driver.request.incoming[1:])
                 and scope.prior_pins == tuple(driver.request.previous[1:])
                 and (plan.action == 'update-apps' or scope.data == str(driver.data))
                 and scope.config == str(driver.config))
        stage = 'committed' if committed else 'checks-passed'
        _require(row['events'][-1] == stage)
        engine._forward_scope(row)
        marker = engine._marker(row)
        _require(read_object(engine.pending) == marker)
        if plan.action == 'update-apps':
            # The apps-only Update keeps its pending record and stamp in installer control storage only.
            _require(not os.path.lexists(engine.data/MARKER))
        else:
            try:
                _require(read_object(engine.data/MARKER) == marker)
            except FileNotFoundError:
                # _clear removes the data marker first. Only an authenticated,
                # already settled floor permits this read-only completion.
                _require(committed and floor_already_settled)
        publication = _current_enrolled_publication(driver, row)
        _require(publication is not None and engine._has_stamp(row, plan) == committed)
        driver.verify_candidate()
        return row['binding']


class UpdateFloor:
    """Floor-aware enrolled updates only. Bridge admission has a separate owner.

    The issuer supplies independent, verified observations under its locks:
    its signed identity and the selected prior settlement's floor digest.
    Neither can be taken from this transaction's request or from directory names.
    """
    def __init__(self, engine, key, enrollment, team, issuer, previous_floor_digest):
        self.engine = engine
        self.key = key
        self.enrollment = enrollment
        self.team = team
        self.issuer = issuer
        self.previous_floor_digest = previous_floor_digest
        self.support = engine.root.parent
        self.tx = engine.driver.tx
        self.root_id = engine.volume.identity_at(engine.root)
        self.support_id = engine.volume.identity_at(self.support)
        self.witness_id = engine.volume.identity_at(self.support/WITNESSES)
        _require(self.root_id and self.support_id and self.witness_id
                 and self.root_id[0] == self.support_id[0] == self.witness_id[0])

    def _record(self, path, reader):
        inode = self.engine.volume.identity_at(path)
        raw = read_file(path, 8192)
        body = reader(raw, self.key, self.engine.volume, self.engine.root, self.enrollment,
                      expected_team=self.team)
        _require(inode is not None and inode == self.engine.volume.identity_at(path))
        return inode, raw, body

    def _signed(self, purpose, reader, body):
        signing_key = derived_key(self.key, self.engine.volume, self.engine.root, self.enrollment, purpose)
        raw = canonical({'body':body, 'mac':hmac.digest(signing_key, canonical(body), 'sha256').hex()})
        reader(raw, self.key, self.engine.volume, self.engine.root, self.enrollment, expected_team=self.team)
        return raw

    def _binding(self, committed, *, floor_already_settled=False):
        seal, _ = read_enrollment(self.engine.root, self.key, self.engine.volume)
        _require(digest(canonical(seal)) == self.enrollment and self.root_id == self.engine._root_identity()
                 and self.team == self.engine.driver.expected_signing.team)
        return forward_proof(self.engine, committed=committed, floor_already_settled=floor_already_settled)

    def _common(self):
        return {'format':1, 'root':self.root_id, 'enrollment':self.enrollment}

    def _finished_scratch_owner(self, transaction):
        member = self.support/WITNESSES/(transaction+'.json')
        _, _, witness = self._record(member, read_witness)
        _require(witness['transaction'] == transaction)
        if witness['kind'] == 'fresh':
            from installer_fresh import FRESH_ATTEMPT
            from installer_legacy_evidence import read_legacy_artifact_hashes
            seal, _ = read_enrollment(self.engine.root, self.key, self.engine.volume)
            artifacts = read_legacy_artifact_hashes(self.engine.driver)
            _require(not os.path.lexists(self.support/FRESH_ATTEMPT)
                     and witness['target'] == seal['installed'] and digest(canonical(seal)) == self.enrollment
                     and list(artifacts['apps'].values()) == [witness['settlement']['receiptSHA256']]
                     and not artifacts['checkpoints'] and seal['archive'] == _archive_digest({}, artifacts))
            return
        _require(_pending_enrolled_attempt(self.engine, self.key, self.engine.volume, self.enrollment)
                 in (None, self.tx))
        # Either grammar: an earlier apps-only Update is read under its own v4 scope and journal grammar.
        row, plan, _ = self.engine.read_history_journal(transaction)
        _require(row['events'][-1] in ('committed', 'rolled-back', 'aborted')
                 and witness['settlement']['journalBinding'] == row['binding']
                 and witness['target'] == plan.target)

    def _screen_scratch(self, fd):
        prefix = FLOOR+'.'
        with os.scandir(fd) as entries:
            for entry in entries:
                if not entry.name.startswith(prefix):
                    continue
                match = re.fullmatch(r'([a-f0-9]{32})\.tmp-[a-f0-9]{32}', entry.name[len(prefix):])
                _require(match and _scratch(entry.stat(follow_symlinks=False)))
                if match[1] != self.tx:
                    self._finished_scratch_owner(match[1])
                # This observer never needs to open or unlink old scratch.

    def prepare(self):
        folder = self.support/WITNESSES
        name = self.tx+'.json'
        path = self.support/FLOOR
        with _directory(self.support, self.engine.volume, self.support_id) as (support_fd, support_check):
            with _directory(folder, self.engine.volume, self.witness_id) as (fd, folder_check):
                prior = self._record(path, read_floor)
                binding = self._binding(False)
                original = self.issuer()
                prior_digest = digest(prior[1])
                body = {**self._common(), 'kind':'update', 'transaction':self.tx,
                        'target':self.engine.driver.new_hash, 'settlement':{'journalBinding':binding},
                        'issuer':original, 'priorFloor':prior_digest}
                witness = self._signed('engine-witness-v1', read_witness, body)
                def check():
                    support_check()
                    folder_check()
                    self._screen_scratch(support_fd)
                    _require(self._binding(False) == binding and self.previous_floor_digest() == prior_digest
                             and self._record(path, read_floor) == prior and self.issuer() == original
                             and original['engine'] >= prior[2]['floor'])
                check()
                if os.path.lexists(folder/name):
                    inode = self.engine.volume.identity_at(folder/name)[1]
                    os.fsync(fd)
                else:
                    inode = _publish(folder, fd, name, self.tx, witness, check)
                check()
                identity, raw, _ = self._record(folder/name, read_witness)
                _require(identity == [self.root_id[0], inode] and raw == witness)

    def settle(self):
        folder = self.support/WITNESSES
        path = self.support/FLOOR
        with _directory(self.support, self.engine.volume, self.support_id) as (fd, support_check):
            with _directory(folder, self.engine.volume, self.witness_id) as (_, folder_check):
                member = folder/(self.tx+'.json')
                witness = self._record(member, read_witness)
                body = witness[2]
                prior = self._record(path, read_floor)
                current = self.issuer()
                original = body['issuer']['engine']
                target = self.engine.driver.new_hash
                floor = {**self._common(), 'settledBy':digest(witness[1]), 'writer':current,
                         'floor':current['engine']}
                wanted = self._signed('engine-floor-v1', read_floor, floor)
                already_settled = prior[2]['settledBy'] == floor['settledBy']
                def check():
                    support_check()
                    folder_check()
                    self._screen_scratch(fd)
                    _require(self._record(member, read_witness) == witness and current == self.issuer()
                             and body['kind'] == 'update' and body['transaction'] == self.tx
                             and body['target'] == target and body['priorFloor'] == self.previous_floor_digest()
                             and body['settlement']['journalBinding'] == self._binding(True, floor_already_settled=already_settled)
                             and current['engine'] >= max(original, prior[2]['floor']))
                check()
                if already_settled:
                    _require(prior[2]['writer']['engine'] == prior[2]['floor'] >= original and self._record(path, read_floor) == prior)
                    os.fsync(fd)
                    return prior[2]['floor']
                _require(digest(prior[1]) == body['priorFloor'])
                scratch = FLOOR+'.'+self.tx+'.tmp-'+secrets.token_hex(16)
                flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
                with os.fdopen(os.open(scratch, flags, 0o600, dir_fd=fd), 'wb') as f:
                    f.write(wanted)
                    f.flush()
                    os.fsync(f.fileno())
                    check()
                    _require(self._record(path, read_floor) == prior
                             and read_file(self.support/scratch, 8192) == wanted
                             and os.path.samestat(os.fstat(f.fileno()), os.stat(scratch, dir_fd=fd, follow_symlinks=False)))
                    os.replace(scratch, FLOOR, src_dir_fd=fd, dst_dir_fd=fd)
                    os.fsync(fd)
                    check()
                    identity, raw, _ = self._record(path, read_floor)
                    _require(raw == wanted and identity == [self.root_id[0], os.fstat(f.fileno()).st_ino])
                return current['engine']
