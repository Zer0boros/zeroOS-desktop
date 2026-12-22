from copy import deepcopy
from hashlib import sha256
import hmac
from importlib import import_module
import os
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import Mock, patch

from installer_maintenance_engine import CutoverRefusal, canonical


TX = '0'*32
INCOMING = ('1'*64, '2'*64+':'+'3'*40)
PRIOR = ('4'*64, '5'*64+':'+'6'*40)
KEY = b'fixture update scope key material'[:32]
SELECTION = {'dataIdentity': [1 << 100, 7], 'dataStore': 'store-0', 'configSha256': '9'*64}
# B4c (b), gate 2026-12-07 §5: the closed, display-only version of the attempt's target installer.
VERSION = '1.2.0'


class UpdateScopeTests(unittest.TestCase):
    def setUp(self):
        self.module = import_module('installer_update_scope')
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-update-scope-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.history = self.root/'maintenance-history'
        self.history.mkdir(mode=0o700)
        self.path = self.history/(TX+'.scope')
        self.selection = {'data': str(self.root/'workspace/data'),
                          'config': str(self.root/'workspace/.zeroos'), 'zvid': [False, None]}
        self.body = {'schema': 1, 'transaction': TX, 'packages': [list(INCOMING), list(PRIOR)],
                     'selected': self.selection}

    @staticmethod
    def _envelope(body, key=KEY):
        return {'body': body, 'mac': hmac.new(key, b'installed-scope\0'+canonical(body), sha256).hexdigest()}

    def write(self, body=None, *, key=KEY):
        self.path.write_bytes(canonical(self._envelope(self.body if body is None else body, key)))
        self.path.chmod(0o600)

    def read(self, tx=TX):
        return self.module.read_enrolled_scope(self.history, tx, KEY)

    def test_existing_scope_bytes_and_legacy_fields_still_authenticate(self):
        body = {**self.body, 'packages': [[INCOMING[0], 'legacy'], [PRIOR[0], 'legacy']],
                'selected': {**self.selection, 'zvid': [True, 'recorded']}}
        envelope = self._envelope(body)
        self.assertEqual(self.module._scope_mac(KEY, body), envelope['mac'])
        self.assertIs(self.module._verified_scope(envelope, TX, KEY), body)

    def test_read_and_bind_exact_scope_pins_without_writing(self):
        self.write()
        before = self.path.read_bytes()
        scope = self.read()
        self.assertEqual((scope.transaction, scope.incoming_pins, scope.prior_pins), (TX, INCOMING, PRIOR))
        self.assertEqual((scope.data, scope.config), (self.selection['data'], self.selection['config']))
        manifest = {'releaseID': 'verified-prior'}
        resolve = Mock(return_value=(manifest, PRIOR[1]))
        self.assertEqual(self.module.bind_enrolled_start(scope, INCOMING, resolve, expected_previous=(None, *PRIOR)),
                         ((None, *PRIOR), manifest))
        resolve.assert_called_once_with(PRIOR[0])
        self.assertEqual(list(self.history.iterdir()), [self.path])
        self.assertEqual(self.path.read_bytes(), before)

    def test_missing_scope_creates_nothing(self):
        with self.assertRaises(FileNotFoundError):
            self.read()
        self.assertEqual(list(self.history.iterdir()), [])

    def test_untrusted_or_renamed_scope_refuses_before_prior_resolution(self):
        resolve = Mock(side_effect=AssertionError('attempted to resolve an unauthenticated prior'))
        for body, key, tx in ((self.body, b'wrong key', TX),
                              ({**self.body, 'transaction': 'e'*32}, KEY, TX),
                              (self.body, KEY, '../'+TX)):
            self.write(body, key=key)
            original = self.path.read_bytes()
            with self.subTest(key=key, tx=tx), self.assertRaises(CutoverRefusal):
                self.module.bind_enrolled_start(self.read(tx), INCOMING, resolve)
            self.assertEqual(self.path.read_bytes(), original)
        resolve.assert_not_called()

    def test_missing_apps_scope_has_an_explicit_action_and_exact_pins(self):
        for action, prior in (('place-apps', INCOMING), ('update-apps-absent', PRIOR)):
            with self.subTest(action=action):
                self.write({**self.body, 'schema':3, 'action':action, 'packages':[list(INCOMING), list(prior)]})
                with self.assertRaises(CutoverRefusal):
                    self.read()
                observed = self.module.read_enrolled_scope(self.history, TX, KEY, allow_missing_apps=True)
                self.assertEqual((observed.action, observed.incoming_pins, observed.prior_pins), (action, INCOMING, prior))
                resolver = Mock(side_effect=AssertionError('ordinary binder must never see a variant'))
                with self.assertRaises(CutoverRefusal):
                    self.module.bind_enrolled_start(observed, INCOMING, resolver)
                resolver.assert_not_called()

    def test_missing_apps_scope_rejects_unknown_action_weak_opt_in_and_wrong_pin_relation(self):
        equal = [list(INCOMING), list(INCOMING)]
        normal = [list(INCOMING), list(PRIOR)]
        for changes in (
            {'schema':1, 'action':'place-apps', 'packages':equal},
            {'schema':2, 'action':'place-apps', 'packages':equal},
            {'schema':3, 'action':'update', 'packages':normal},
            {'schema':3, 'action':'place-apps', 'packages':normal},
            {'schema':3, 'action':'update-apps-absent', 'packages':equal},
            {'schema':3, 'action':'place-apps', 'packages':[list(INCOMING), [INCOMING[0], PRIOR[1]]]},
            {'schema':3, 'action':None, 'packages':equal},
            {'schema':3, 'action':'place-apps', 'packages':equal, 'keep':True},
        ):
            with self.subTest(changes=changes):
                self.write({**self.body, **changes})
                with self.assertRaises(CutoverRefusal):
                    self.module.read_enrolled_scope(self.history, TX, KEY, allow_missing_apps=True)
        self.write({**self.body, 'schema':3, 'action':'place-apps', 'packages':equal})
        for opt_in in (False, 1, 'true', None):
            with self.subTest(opt_in=opt_in), self.assertRaises(CutoverRefusal):
                self.module.read_enrolled_scope(self.history, TX, KEY, allow_missing_apps=opt_in)

    def test_scope_read_never_accepts_noncanonical_even_if_mac_matches(self):
        self.path.write_bytes(canonical(self._envelope(self.body)).replace(b'"schema":', b'"schema":1,"schema":'))
        self.path.chmod(0o600)
        with self.assertRaises(CutoverRefusal):
            self.read()
        self.path.write_bytes(canonical({'body': self.body, 'mac': 'é'*64}))
        with self.assertRaises(CutoverRefusal):
            self.read()

    def test_exact_package_pins_and_version_are_required_even_with_a_valid_mac(self):
        for changes in ({'schema': True}, {'schema': 2}, {'packages': [list(INCOMING)]},
                        {'packages': [list(INCOMING), list(INCOMING)]},
                        {'packages': [[INCOMING[0], 'unverified'], list(PRIOR)]},
                        {'packages': [list(INCOMING), ['A'*64, PRIOR[1]]]},
                        {'packages': [list(INCOMING), [*PRIOR, 'extra']]},
                        {'packages': [list(INCOMING), None]}):
            with self.subTest(changes=changes):
                self.write({**self.body, **changes})
                with self.assertRaises(CutoverRefusal):
                    self.read()

    def test_scope_requires_absolute_selected_folders_and_disallows_zvid(self):
        for changed in ({'data': 'relative'}, {'data': '/tmp/../foo'}, {'config': '\0invalid'},
                        {'config': None}, {'zvid': [True, None]}, {'zvid': [0, None]}, {'zvid': [False, {}]}):
            with self.subTest(changed=changed):
                body = deepcopy(self.body)
                body['selected'].update(changed)
                self.write(body)
                with self.assertRaises(CutoverRefusal):
                    self.read()

    def test_foreign_incoming_or_wire_prior_pin_never_resolves_a_start(self):
        self.write()
        scope = self.read()
        resolve = Mock(side_effect=AssertionError('attempted to resolve a start after pin disagreement'))
        for incoming, previous in ((('a'*64, INCOMING[1]), None), ((INCOMING[0], PRIOR[1]), None),
                                   (INCOMING, (self.root/'prior', *PRIOR)),
                                   (INCOMING, (None, 'b'*64, PRIOR[1])),
                                   (INCOMING, (None, PRIOR[0], INCOMING[1]))):
            with self.subTest(incoming=incoming, previous=previous), self.assertRaises(CutoverRefusal):
                self.module.bind_enrolled_start(scope, incoming, resolve, expected_previous=previous)
        resolve.assert_not_called()

    def test_prior_helper_must_match_the_verified_predecessor_manifest(self):
        self.write()
        resolve = Mock(return_value=({'releaseID': 'verified-prior'}, INCOMING[1]))
        with self.assertRaises(CutoverRefusal):
            self.module.bind_enrolled_start(self.read(), INCOMING, resolve)
        resolve.assert_called_once_with(PRIOR[0])

    def test_insecure_history_and_scope_file_custody_refuse(self):
        self.write()
        self.history.chmod(0o755)
        with self.assertRaises(CutoverRefusal):
            self.read()
        self.history.chmod(0o700)
        self.path.chmod(0o644)
        with self.assertRaises(CutoverRefusal):
            self.read()
        self.path.chmod(0o600)
        other = self.root/'copy'
        os.link(self.path, other)
        with self.assertRaises(CutoverRefusal):
            self.read()
        self.path.unlink()
        self.path.symlink_to(other)
        with self.assertRaises(CutoverRefusal):
            self.read()

    def test_history_directory_replacement_during_read_is_refused(self):
        self.write()
        read_object = self.module.read_object

        def replaced(path):
            envelope = read_object(path)
            self.history.rename(self.root/'first-history')
            self.history.mkdir(mode=0o700)
            self.write()
            return envelope

        with patch.object(self.module, 'read_object', side_effect=replaced), self.assertRaises(CutoverRefusal):
            self.read()

        def disappeared(path):
            self.history.rename(self.root/'second-history')
            return read_object(path)

        with patch.object(self.module, 'read_object', side_effect=disappeared), self.assertRaises(CutoverRefusal):
            self.read()


    def test_variant_scope_is_exclusive_mac_covered_and_keeps_old_readers_closed(self):
        scope = self.module.EnrolledUpdateScope(TX, INCOMING, INCOMING, self.selection['data'],
                                                self.selection['config'], 'place-apps')
        volume = SimpleNamespace(identity=lambda fd: [1, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [1, path.lstat().st_ino])
        expected = [1, self.history.lstat().st_ino]
        self.module.publish_missing_apps_scope(self.history, scope, KEY, volume, expected)
        before = self.path.read_bytes()
        allowed = {**self.body, 'schema':3, 'action':'place-apps', 'packages':[list(INCOMING), list(INCOMING)]}
        self.assertEqual(before, canonical(self._envelope(allowed)))
        self.assertEqual(self.module.read_enrolled_scope(self.history, TX, KEY, allow_missing_apps=True), scope)
        with self.assertRaises(CutoverRefusal):
            self.read()
        with self.assertRaises(CutoverRefusal):
            self.module.publish_missing_apps_scope(self.history, scope, KEY, volume, expected)
        self.assertEqual(self.path.read_bytes(), before)

    def test_variant_scope_refuses_invalid_actions_pins_paths_and_unverified_directory(self):
        scope = self.module.EnrolledUpdateScope(TX, INCOMING, PRIOR, self.selection['data'],
                                                self.selection['config'], 'update-apps-absent')
        volume = SimpleNamespace(identity=lambda fd: [1, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [1, path.lstat().st_ino])
        expected = [1, self.history.lstat().st_ino]
        for variant in (replace(scope, action='update'), replace(scope, action='place-apps'),
                        replace(scope, prior_pins=INCOMING), replace(scope, data='relative'),
                        replace(scope, transaction='../'+TX)):
            with self.subTest(scope=variant), self.assertRaises(CutoverRefusal):
                self.module.publish_missing_apps_scope(self.history, variant, KEY, volume, expected)
        with self.assertRaises(CutoverRefusal):
            self.module.publish_missing_apps_scope(self.history, scope, b'bad key', volume, expected)
        self.history.rename(self.root/'old-history')
        self.history.mkdir(mode=0o700)
        with self.assertRaises(CutoverRefusal):
            self.module.publish_missing_apps_scope(self.history, scope, KEY, volume, expected)
        self.assertEqual(list(self.history.iterdir()), [])
        self.assertEqual(list((self.root/'old-history').iterdir()), [])

    def test_scope_held_history_change_never_produces_a_valid_appearance_in_another_directory(self):
        scope = self.module.EnrolledUpdateScope(TX, INCOMING, PRIOR, self.selection['data'],
                                                self.selection['config'], 'update-apps-absent')
        volume = SimpleNamespace(identity=lambda fd: [1, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [1, path.lstat().st_ino])
        expected = [1, self.history.lstat().st_ino]
        real_sync = os.fsync
        def swap(fd):
            if self.path.is_file():
                self.history.rename(self.root/'old-history')
                self.history.mkdir(mode=0o700)
            real_sync(fd)
        with patch.object(self.module.os, 'fsync', side_effect=swap), self.assertRaises(CutoverRefusal):
            self.module.publish_missing_apps_scope(self.history, scope, KEY, volume, expected)
        self.assertFalse(self.path.exists())
        self.assertTrue((self.root/'old-history'/self.path.name).exists())

    @staticmethod
    def _placement(manifest, digest='7'*64, file_id=11):
        return {'manifestSHA256': manifest, 'inventorySHA256': '8'*64, 'installedDigest': digest,
                'volumeUUID': 1 << 100, 'parentFileID': 10, 'digestFileID': file_id}

    def test_apps_only_scope_v4_records_both_runtime_placements_and_keeps_old_readers_closed(self):
        runtime = {'prior': self._placement(PRIOR[0]), 'target': self._placement(INCOMING[0], '9'*64, 12)}
        scope = self.module.EnrolledUpdateScope(TX, INCOMING, PRIOR, self.selection['data'],
                                                self.selection['config'], 'update-apps')
        volume = SimpleNamespace(identity=lambda fd: [1, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [1, path.lstat().st_ino])
        expected = [1, self.history.lstat().st_ino]
        self.module.publish_apps_only_scope(self.history, scope, runtime, KEY, volume, expected, selection=SELECTION,
                                            target_version=VERSION)
        before = self.path.read_bytes()
        body = {**self.body, 'schema': 4, 'action': 'update-apps', 'targetVersion': VERSION, 'runtime': runtime,
                'selected': {**self.selection, **SELECTION}}
        self.assertEqual(before, canonical(self._envelope(body)))
        self.assertEqual(self.module.read_enrolled_scope(self.history, TX, KEY, allow_apps_only=True), scope)
        self.assertEqual(self.module.apps_only_runtime(body), runtime)
        for legacy in ({}, {'allow_missing_apps': True}):
            with self.subTest(reader=legacy), self.assertRaises(CutoverRefusal):
                self.module.read_enrolled_scope(self.history, TX, KEY, **legacy)
        with self.assertRaises(CutoverRefusal):
            self.module.publish_apps_only_scope(self.history, scope, runtime, KEY, volume, expected,
                                                selection=SELECTION, target_version=VERSION)
        self.assertEqual(self.path.read_bytes(), before)

    def test_apps_only_scope_v4_refuses_mismatched_or_malformed_runtime_placements(self):
        good = {'prior': self._placement(PRIOR[0]), 'target': self._placement(INCOMING[0])}
        body = {**self.body, 'schema': 4, 'action': 'update-apps', 'targetVersion': VERSION, 'runtime': good,
                'selected': {**self.selection, **SELECTION}}
        self.assertEqual(self.module.apps_only_runtime(body), good)
        broken = [
            {'prior': good['target'], 'target': good['prior']},
            {'prior': good['prior']},
            {**good, 'target': {**good['target'], 'digestFileID': 0}},
            {**good, 'target': {**good['target'], 'volumeUUID': True}},
            {**good, 'target': {**good['target'], 'installedDigest': 'x'}},
            {**good, 'target': {**good['target'], 'extra': 1}},
        ]
        for runtime in broken:
            with self.subTest(runtime=runtime), self.assertRaises(CutoverRefusal):
                self.module.apps_only_runtime({**body, 'runtime': runtime})
        for variant in ({**body, 'action': 'update'}, {**body, 'schema': 3},
                        {key: value for key, value in body.items() if key != 'runtime'}):
            with self.subTest(body=variant), self.assertRaises(CutoverRefusal):
                self.module.apps_only_runtime(variant)
            with self.subTest(envelope=variant), self.assertRaises(CutoverRefusal):
                self.module._verified_scope(self._envelope(variant), TX, KEY, allow_apps_only=True)
        scope = self.module.EnrolledUpdateScope(TX, INCOMING, PRIOR, self.selection['data'],
                                                self.selection['config'], 'update-apps-absent')
        volume = SimpleNamespace(identity=lambda fd: [1, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [1, path.lstat().st_ino])
        with self.assertRaises(CutoverRefusal):
            self.module.publish_apps_only_scope(self.history, scope, good, KEY, volume,
                                                [1, self.history.lstat().st_ino], selection=SELECTION,
                                                target_version=VERSION)
        self.assertEqual(list(self.history.iterdir()), [])

    def test_apps_only_scope_v4_target_version_is_closed_display_only_and_under_the_mac(self):
        """B4c (b): targetVersion names the installer that may finish an interrupted attempt. It is a
        required, closed field covered by the scope MAC; it never replaces the package pins."""
        runtime = {'prior': self._placement(PRIOR[0]), 'target': self._placement(INCOMING[0])}
        body = {**self.body, 'schema': 4, 'action': 'update-apps', 'targetVersion': VERSION, 'runtime': runtime,
                'selected': {**self.selection, **SELECTION}}
        self.assertEqual(self.module._verified_scope(self._envelope(body), TX, KEY, allow_apps_only=True), body)
        for version in ('', '1', '12.0.3.4', '1.2.3.4.5', '1.2-beta', ' 1.2', '1..2', '12345.1', 1, None,
                        '1.2\n', '\u0661.2'):
            variant = {**body, 'targetVersion': version}
            expected = version in ('1', '12.0.3.4')
            with self.subTest(version=version):
                if expected:
                    self.module.apps_only_runtime(variant)
                else:
                    with self.assertRaises(CutoverRefusal):
                        self.module.apps_only_runtime(variant)
        missing = {key: value for key, value in body.items() if key != 'targetVersion'}
        with self.assertRaises(CutoverRefusal):
            self.module._verified_scope(self._envelope(missing), TX, KEY, allow_apps_only=True)
        # Under the MAC: a changed version with the old MAC refuses.
        envelope = self._envelope(body)
        envelope['body'] = {**body, 'targetVersion': '9.9.9'}
        with self.assertRaises(CutoverRefusal):
            self.module._verified_scope(envelope, TX, KEY, allow_apps_only=True)
        scope = self.module.EnrolledUpdateScope(TX, INCOMING, PRIOR, self.selection['data'],
                                                self.selection['config'], 'update-apps')
        volume = SimpleNamespace(identity=lambda fd: [1, os.fstat(fd).st_ino],
                                 identity_at=lambda path: [1, path.lstat().st_ino])
        for version in ('', '1.2-beta', None):
            with self.subTest(publish=version), self.assertRaises(CutoverRefusal):
                self.module.publish_apps_only_scope(self.history, scope, runtime, KEY, volume,
                                                    [1, self.history.lstat().st_ino], selection=SELECTION,
                                                    target_version=version)
        self.assertEqual(list(self.history.iterdir()), [])

    def test_apps_only_scope_v4_selection_is_closed_and_reads_an_adopted_external_folder(self):
        """D10 gate item 3: 205-A reads the record 205-B writes after an adoption (B5)."""
        runtime = {'prior': self._placement(PRIOR[0]), 'target': self._placement(INCOMING[0])}
        external = ['external', '0123ABCD-0000-4000-8000-00000000ABCD', '18446744073709551615', 'store-1']
        adopted = {**self.selection, **SELECTION, 'dataIdentity': external,
                   'adoptedFrom': {'path': self.selection['data'], 'identity': [1 << 100, 5], 'store': 'store-0'}}
        body = {**self.body, 'schema': 4, 'action': 'update-apps', 'targetVersion': VERSION, 'runtime': runtime, 'selected': adopted}
        self.assertEqual(self.module._verified_scope(self._envelope(body), TX, KEY, allow_apps_only=True), body)
        self.write(body)
        self.assertEqual(self.module.read_enrolled_scope(self.history, TX, KEY, allow_apps_only=True).action,
                         'update-apps')
        bad = [{**adopted, 'unknown': 1}, {**adopted, 'zvid': [True, None]}, {**adopted, 'dataStore': 'no/store'},
               {**adopted, 'configSha256': 'x'}, {k: v for k, v in adopted.items() if k != 'dataStore'},
               {**adopted, 'dataIdentity': ['external', external[1].lower(), *external[2:]]},
               {**adopted, 'dataIdentity': [*external[:2], str(2**64), external[3]]},
               {**adopted, 'dataIdentity': [1, 0]}, {**adopted, 'dataIdentity': [True, 5]},
               {**adopted, 'adoptedFrom': {**adopted['adoptedFrom'], 'extra': 1}},
               {**adopted, 'adoptedFrom': {**adopted['adoptedFrom'], 'path': 'relative'}}]
        for selected in bad:
            with self.subTest(selected=selected), self.assertRaises(CutoverRefusal):
                self.module._verified_scope(self._envelope({**body, 'selected': selected}), TX, KEY,
                                            allow_apps_only=True)


if __name__ == '__main__':
    unittest.main()
