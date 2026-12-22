"""Fresh S8 storage for the coordinator under its Finder and installation locks.

Its only caller is installer_fresh_coordinator (Fresh Install and Finish, L153).
That caller owns verification of the signed original and running issuers and
the fenced, committed Fresh receipt and selected workspace. It must re-run those checks in the supplied observers until return.
There is no Update, bridge admission, key creation, removal or replacement here.
"""
from contextlib import contextmanager
from dataclasses import dataclass
import hmac
import os
import re
import secrets
import stat
import uuid

from backup_inventory import _rename_restore_exclusive
from installer_enrolled_cutover import derived_key
from installer_enrollment import _archive_digest, read_enrollment, seal_path
from installer_engine_floor import FloorEvidenceError, read_floor, read_witness
from installer_floor_paths import FLOOR, WITNESSES
from installer_maintenance_engine import TX, canonical, digest, private_directory, read_file
from installer_transaction import RECEIPT_NAME

_LIMIT = 8192


@dataclass(frozen=True)
class FreshProof:
    nonce: str
    receipt: str
    receipt_digest: str
    target: str
    enrollment: str
    cutover: tuple
    team: str


def _check(condition):
    if not condition:
        raise FloorEvidenceError('The verified Fresh installation evidence changed.')


@contextmanager
def _directory(path, volume, expected):
    private_directory(path)
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        def check():
            private_directory(path)
            _check(volume.identity(fd) == expected == volume.identity_at(path)
                   and os.path.samestat(os.fstat(fd), path.lstat()))
        check()
        yield fd, check
        check()
    finally:
        os.close(fd)


def _scratch(info):
    return (stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
            and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600
            and 0 <= info.st_size <= _LIMIT)


def _screen_names(directory, nonce, *, witnesses):
    # A witness directory is closed. In installer support only the floor's
    # temporary namespace belongs to this reader.
    prefix = '' if witnesses else FLOOR+'.'
    temporary = re.compile(re.escape(prefix + nonce) + r'\.tmp-[a-f0-9]{32}')
    with os.scandir(directory) as entries:
        for entry in entries:
            if witnesses and entry.name == nonce+'.json':
                continue
            if not witnesses and not entry.name.startswith(prefix):
                continue
            _check(temporary.fullmatch(entry.name) and _scratch(entry.stat(follow_symlinks=False)))


def _publish(parent, directory, name, prefix, raw, check):
    scratch = prefix + '.tmp-' + secrets.token_hex(16)
    fd = os.open(scratch, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    with os.fdopen(fd, 'w+b') as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
        check()
        _check(os.path.samestat(os.fstat(handle.fileno()), os.stat(scratch, dir_fd=directory, follow_symlinks=False))
               and read_file(parent/scratch, _LIMIT) == raw)
        _rename_restore_exclusive(directory, scratch, directory, name)
        os.fsync(directory)
        _check(os.path.samestat(os.fstat(handle.fileno()), os.stat(name, dir_fd=directory, follow_symlinks=False))
               and read_file(parent/name, _LIMIT) == raw)
        return os.fstat(handle.fileno()).st_ino


class FreshFloor:
    def __init__(self, root, volume, key, verify_attempt, original_issuer, running_issuer):
        self.root, self.support = root, root.parent
        self.volume, self.key = volume, key
        self.verify_attempt = verify_attempt
        self.original_issuer = original_issuer
        self.running_issuer = running_issuer

    def _proof(self):
        proof = self.verify_attempt()
        _check(type(proof) is FreshProof and self.root.name == 'installer-cutover'
               and type(proof.nonce) is str and TX.fullmatch(proof.nonce)
               and type(proof.receipt) is str and RECEIPT_NAME.fullmatch(proof.receipt)
               and tuple(self.volume.identity_at(self.root) or ()) == proof.cutover)
        private_directory(self.root)
        return proof

    def _record(self, proof, body, purpose, reader):
        key = derived_key(self.key, self.volume, self.root, proof.enrollment, purpose)
        raw = canonical({'body':body, 'mac':hmac.digest(key, canonical(body), 'sha256').hex()})
        reader(raw, self.key, self.volume, self.root, proof.enrollment, expected_team=proof.team)
        return raw

    def _witness(self, proof):
        body = {'format':1, 'kind':'fresh', 'transaction':proof.nonce, 'root':list(proof.cutover),
                'target':proof.target, 'enrollment':proof.enrollment, 'priorFloor':None,
                'settlement':{'nonce':proof.nonce, 'receiptSHA256':proof.receipt_digest},
                'issuer':self.original_issuer()}
        return self._record(proof, body, 'engine-witness-v1', read_witness)

    def _check_witness(self, proof, raw):
        body = read_witness(raw, self.key, self.volume, self.root, proof.enrollment, expected_team=proof.team)
        _check(body['kind'] == 'fresh' and body['transaction'] == proof.nonce
               and body['target'] == proof.target and body['root'] == list(proof.cutover)
               and body['settlement'] == {'nonce':proof.nonce, 'receiptSHA256':proof.receipt_digest})
        return body['issuer']

    def _floor(self, proof, witness):
        original = self._check_witness(proof, witness)
        current = self.running_issuer()
        body = {'format':1, 'root':list(proof.cutover), 'enrollment':proof.enrollment,
                'settledBy':digest(witness), 'writer':current, 'floor':original['engine']}
        raw = self._record(proof, body, 'engine-floor-v1', read_floor)
        _check(current['engine'] >= original['engine'])
        return raw, current['engine']

    def _verified_seal(self, proof):
        body, _ = read_enrollment(self.root, self.key, self.volume)
        artifacts = {'apps':{uuid.UUID(proof.receipt[:-5]).hex:proof.receipt_digest}, 'checkpoints':{}}
        _check(digest(canonical(body)) == proof.enrollment and body['installed'] == proof.target
               and body['archive'] == _archive_digest({}, artifacts))

    def prepare(self):
        """Create or adopt the exact initial witness before the record is sealed."""
        proof = self._proof()
        def preseal():
            _check(self._proof() == proof)
            _check(not os.path.lexists(seal_path(self.root)) and not os.path.lexists(self.support/FLOOR))
        preseal()
        folder = self.support/WITNESSES
        with _directory(self.support, self.volume, self.volume.identity_at(self.support)) as (support_fd, support_check):
            _screen_names(support_fd, proof.nonce, witnesses=False)
            support_check()
            preseal()
            try:
                os.mkdir(WITNESSES, 0o700, dir_fd=support_fd)
            except FileExistsError:
                pass
            os.fsync(support_fd)
            with _directory(folder, self.volume, self.volume.identity_at(folder)) as (fd, folder_check):
                def checked():
                    support_check()
                    folder_check()
                    _screen_names(fd, proof.nonce, witnesses=True)
                    _screen_names(support_fd, proof.nonce, witnesses=False)
                    preseal()
                checked()
                name = proof.nonce+'.json'
                if os.path.lexists(folder/name):
                    witness_id = self.volume.identity_at(folder/name)
                    witness = read_file(folder/name, _LIMIT)
                    self._floor(proof, witness)
                    os.fsync(fd)
                else:
                    witness = self._witness(proof)
                    self._floor(proof, witness)
                    def before_publish():
                        checked()
                        _check(self._witness(proof) == witness)
                        self._floor(proof, witness)
                    inode = _publish(folder, fd, name, proof.nonce, witness, before_publish)
                    witness_id = [proof.cutover[0], inode]
                checked()
                self._floor(proof, witness)
                _check(self.volume.identity_at(folder/name) == witness_id
                       and read_file(folder/name, _LIMIT) == witness)

    def settle(self):
        """Publish the first floor after verifying the exact seal and witness."""
        proof = self._proof()
        folder = self.support/WITNESSES
        with _directory(self.support, self.volume, self.volume.identity_at(self.support)) as (support_fd, support_check):
            with _directory(folder, self.volume, self.volume.identity_at(folder)) as (fd, folder_check):
                member = folder/(proof.nonce+'.json')
                witness_id = self.volume.identity_at(member)
                witness = read_file(member, _LIMIT)
                wanted, engine = self._floor(proof, witness)
                def checked():
                    support_check()
                    folder_check()
                    _screen_names(fd, proof.nonce, witnesses=True)
                    _screen_names(support_fd, proof.nonce, witnesses=False)
                    _check(self._proof() == proof
                           and self._floor(proof, witness) == (wanted, engine))
                    self._verified_seal(proof)
                    _check(read_file(member, _LIMIT) == witness and self.volume.identity_at(member) == witness_id)
                checked()
                path = self.support/FLOOR
                if os.path.lexists(path):
                    floor_id = self.volume.identity_at(path)
                else:
                    inode = _publish(self.support, support_fd, FLOOR, FLOOR+'.'+proof.nonce, wanted, checked)
                    floor_id = [proof.cutover[0], inode]
                raw = read_file(path, _LIMIT)
                row = read_floor(raw, self.key, self.volume, self.root, proof.enrollment, expected_team=proof.team)
                minimum = read_witness(witness, self.key, self.volume, self.root, proof.enrollment,
                                       expected_team=proof.team)['issuer']['engine']
                _check(row['settledBy'] == digest(witness) and row['floor'] == minimum <= engine)
                os.fsync(support_fd)
                checked()
                _check(read_file(path, _LIMIT) == raw and self.volume.identity_at(path) == floor_id)
                return row['floor']
