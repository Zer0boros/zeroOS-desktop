"""Authenticated bytes supplied by a disposable fixture, independent of production writers."""
from hashlib import sha256
import hmac
from pathlib import Path
import tempfile
import unittest

from installer_enrolled_cutover import derived_key
from installer_enrollment import _tag as seal_tag
from installer_maintenance_engine import canonical
import installer_engine_floor as records

DEVICE_KEY = bytes(range(32))
ENROLLMENT = sha256(b'enrollment').hexdigest()
TARGET = sha256(b'app package').hexdigest()
OTHER = sha256(b'different').hexdigest()
TX = '1' * 32
TEAM = 'T' * 10
ISSUER = {'team': TEAM, 'identifier': 'local.zeroos.installer.entry', 'role': 'issuer',
          'executableSHA256': OTHER, 'engine': 2}


class Volume:
    def __init__(self):
        self.identity = [11, 42]

    def identity_at(self, root):
        return list(self.identity)


class AuthenticatedRecords(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.volume = Volume()

    def witness(self, kind='fresh'):
        binding = {'nonce': TX, 'receiptSHA256': OTHER} if kind == 'fresh' else {'journalBinding': OTHER}
        return {'format': 1, 'kind': kind, 'transaction': TX, 'enrollment': ENROLLMENT,
                'root': [11, 42], 'target': TARGET, 'settlement': binding,
                'issuer': dict(ISSUER), 'priorFloor': None}

    def floor(self):
        return {'format': 1, 'enrollment': ENROLLMENT, 'root': [11, 42], 'floor': 3,
                'settledBy': OTHER, 'writer': {**ISSUER, 'engine': 3}}

    def tag(self, body, purpose):
        key = derived_key(DEVICE_KEY, self.volume, self.root, ENROLLMENT, purpose)
        return hmac.digest(key, canonical(body), 'sha256').hex()

    def raw(self, body, purpose, tag=None):
        return canonical({'body': body, 'mac': self.tag(body, purpose) if tag is None else tag})

    def read(self, raw, floor=False, **kwargs):
        reader = records.read_floor if floor else records.read_witness
        return reader(raw, kwargs.get('key', DEVICE_KEY), self.volume, self.root,
                      kwargs.get('enrollment', ENROLLMENT), expected_team=kwargs.get('team', TEAM))

    def test_exact_fresh_update_and_floor_envelopes(self):
        for body in (self.witness(), self.witness('update')):
            self.assertEqual(self.read(self.raw(body, 'engine-witness-v1')), body)
        body = self.floor()
        self.assertEqual(self.read(self.raw(body, 'engine-floor-v1'), floor=True), body)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_witness_and_floor_refuse_all_other_domain_tags(self):
        for body, role in ((self.witness(), 'engine-witness-v1'), (self.floor(), 'engine-floor-v1')):
            tags = {purpose: self.tag(body, purpose) for purpose in ('engine-witness-v1', 'engine-floor-v1')}
            journal_key = derived_key(DEVICE_KEY, self.volume, self.root, ENROLLMENT, 'maintenance')
            tags['journal'] = hmac.digest(journal_key, b'journal\0'+canonical(body), 'sha256').hex()
            tags['seal'] = seal_tag(DEVICE_KEY, body)
            for supplied, tag in tags.items():
                with self.subTest(role=role, supplied=supplied):
                    if supplied != role:
                        with self.assertRaises(records.FloorEvidenceError):
                            self.read(self.raw(body, role, tag), floor=role=='engine-floor-v1')
            self.assertEqual(len(set(tags.values())), 4)

    def test_wrong_device_enrollment_team_volume_and_root_refuse(self):
        for floor, body, role in ((True, self.floor(), 'engine-floor-v1'),
                                  (False, self.witness(), 'engine-witness-v1')):
            self.volume.identity = [11, 42]
            raw = self.raw(body, role)
            for kw in ({'enrollment': OTHER}, {'key': b'x'*32}, {'key': b'short'}, {'team': 'X'*10}):
                with self.assertRaises(records.FloorEvidenceError):
                    self.read(raw, floor, **kw)
            for identity in ([12, 42], [11, 43]):
                self.volume.identity = identity
                with self.assertRaises(records.FloorEvidenceError):
                    self.read(raw, floor)
                with self.assertRaises(records.FloorEvidenceError):
                    self.read(self.raw(body, role), floor)

    def test_fresh_nonce_and_prior_floor_are_closed(self):
        for key, value in (('transaction', '0'*32), ('priorFloor', OTHER), ('format', True)):
            body = {**self.witness(), key: value}
            with self.assertRaises(records.FloorEvidenceError):
                self.read(self.raw(body, 'engine-witness-v1'))

    def test_update_binding_and_prior_digest_are_closed(self):
        for value in (self.witness()['settlement'], {'journalBinding': OTHER, 'extra': 1}, {'journalBinding': 'short'}):
            body = {**self.witness('update'), 'settlement': value}
            with self.assertRaises(records.FloorEvidenceError):
                self.read(self.raw(body, 'engine-witness-v1'))
        body = {**self.witness('update'), 'priorFloor': OTHER}
        self.assertEqual(self.read(self.raw(body, 'engine-witness-v1')), body)
        body['priorFloor'] = ''
        with self.assertRaises(records.FloorEvidenceError):
            self.read(self.raw(body, 'engine-witness-v1'))

    def test_unverified_role_version_or_executable_shape_refuse(self):
        for field, value in (('role', 'outer'), ('identifier', 'example.test'), ('team', TEAM+'\n'),
                             ('executableSHA256', 'x'*64), ('engine', True), ('engine', 1),
                             ('engine', 1_000_000_000), ('engine', '2')):
            body = self.witness()
            body['issuer'][field] = value
            with self.assertRaises(records.FloorEvidenceError):
                self.read(self.raw(body, 'engine-witness-v1'))

    def test_closed_bounded_canonical_envelope(self):
        body = self.witness()
        raw = self.raw(body, 'engine-witness-v1')
        for invalid in (raw[:-1], raw.replace(b'"format":1', b'"format":1,"format":1'),
                        raw.replace(b'"mac":', b'"extra":1,"mac":'), b'['*2000+b']'*2000,
                        b' '*9000+raw, raw.replace(b'"format":1', b'"format":true')):
            with self.assertRaises(records.FloorEvidenceError):
                self.read(invalid)
        for key, value in (('root', [True, 42]), ('root', [11, 0]), ('unknown', 0), ('kind', 'open')):
            body = {**self.witness(), key: value}
            with self.assertRaises(records.FloorEvidenceError):
                self.read(self.raw(body, 'engine-witness-v1'))

    def test_floor_retains_actual_writers_number_and_provenance(self):
        for field, value in (('floor', 1), ('floor', 4), ('floor', True), ('settledBy', 'invalid'),
                             ('writer', {**ISSUER, 'identifier': 'example.other'})):
            body = {**self.floor(), field: value}
            with self.assertRaises(records.FloorEvidenceError):
                self.read(self.raw(body, 'engine-floor-v1'), True)

    def test_tampering_without_retag_and_foreign_envelope(self):
        body = self.witness()
        original = self.raw(body, 'engine-witness-v1')
        with self.assertRaises(records.FloorEvidenceError):
            self.read(original.replace(TARGET.encode(), OTHER.encode()))
        for body, purpose, floor in ((self.floor(), 'engine-witness-v1', False),
                                    (self.witness(), 'engine-floor-v1', True)):
            with self.assertRaises(records.FloorEvidenceError):
                self.read(self.raw(body, purpose), floor)

if __name__ == '__main__':
    unittest.main()
