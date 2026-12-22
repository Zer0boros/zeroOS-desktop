"""205 seed gate (docs/architecture-gates/2026-12-07-205-restore-schema3-seed.md §6): the first-use check accepts the
exact fresh schema-3 Identity seed with an EMPTY remote section on a Personal access release, and nothing else.

Synthetic homes only, real product writers: the seed comes from qualification.prepare, dataRoot.create and
initializeIdentityStore (run through tsx, with and without {remotePreview:true}) and qualification.finish, exactly as the
Fresh install's Setup makes it. portable_restore.stopped_environment is a pure reader; nothing is restored or backed up.
"""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest

import identity_selection as ids
from login_binding import create as bind_login, expected_record
from native_installation import installation_lock
import portable_restore
import qualification as q

layout = runpy.run_path(str(Path(__file__).with_name('u28-fresh-layout2.test.py')))
WORKSPACE = 'zeroos-qualification'
SEED = 'Destination is not the exact fresh Identity seed'
CREATE_REMOTE = layout['CREATE'].replace("initializeIdentityStore(path.join(root,'identity'));",
                                         "initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});")


class FreshSeed(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assert CREATE_REMOTE != layout['CREATE']
        cls.saved = (q._selected, ids._selected)
        cls.temp = tempfile.TemporaryDirectory(prefix='restore-seed-')
        top = Path(cls.temp.name).resolve()
        cls.home = top/'home'
        cls.home.mkdir(mode=0o700)
        cls.release = top/'release'
        cls.release.mkdir()
        cls.account = {'uid': os.getuid(), 'username': 'synthetic', 'home': str(cls.home)}
        policy = {'schema': 2, 'mode': 'production-required', 'scope': 'production', 'binding': 'login-record-v1',
                  'namespace': None, 'workspace': WORKSPACE}
        with installation_lock(cls.home, os.getuid()):
            bind_login(expected_record(cls.account, WORKSPACE))
        raw = json.dumps(policy).encode()
        (cls.release/'identity-build.json').write_bytes(raw)
        import hashlib
        (cls.release/'backend-release.json').write_text(json.dumps({'identityPolicySha256': hashlib.sha256(raw).hexdigest()}))
        cls.workspace = cls.home/WORKSPACE
        cls.config = cls.workspace/'.zeroos'
        cls.root = cls.workspace/'data'
        cls.pristine = {}
        # The schema-2 seed: a release without the marker. The schema-3 seed: the same steps with the marker.
        for name, script, marker in (('v2', layout['CREATE'], False), ('v3', CREATE_REMOTE, True)):
            q._selected = ids._selected = None
            cls.set_marker(marker)
            root = Path(q.prepare(cls.release, account=cls.account))
            subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', script, str(root)],
                           cwd=layout['REPO'], check=True, timeout=120, env={**os.environ, 'HOME': str(cls.home)})
            q.finish(cls.release, account=cls.account)
            cls.pristine[name] = top/('pristine-'+name)
            shutil.copytree(cls.workspace, cls.pristine[name], symlinks=True)
            shutil.rmtree(cls.workspace)
        q._selected, ids._selected = cls.saved

    @classmethod
    def tearDownClass(cls):
        q._selected, ids._selected = cls.saved
        cls.temp.cleanup()

    @classmethod
    def set_marker(cls, present):
        marker = cls.release/'personal-access.json'
        if os.path.lexists(marker):
            marker.unlink()
        if present:
            marker.write_text('{}')

    def seed(self, name, marker):
        shutil.rmtree(self.workspace, ignore_errors=True)
        shutil.copytree(self.pristine[name], self.workspace, symlinks=True)
        self.set_marker(marker)

    def store(self):
        return json.loads((self.root/'identity/store.json').read_bytes())

    def edit(self, change):
        path = self.root/'identity/store.json'
        value = json.loads(path.read_bytes())
        change(value)
        path.write_bytes((json.dumps(value, indent=2)+'\n').encode())

    def check(self):
        return portable_restore.stopped_environment(self.config, self.workspace, self.root, self.release)

    def refused(self, name, marker, change=lambda value: None, message=SEED):
        self.seed(name, marker)
        self.edit(change)
        with self.assertRaisesRegex(ValueError, message):
            self.check()

    def test_the_fixture_seeds_are_the_real_birth_shapes(self):
        self.seed('v2', False)
        self.assertEqual((self.store()['schemaVersion'], 'remote' in self.store()), (2, False))
        self.seed('v3', True)
        store = self.store()
        self.assertEqual(store['schemaVersion'], 3)
        self.assertEqual(set(store), q.FRESH_STORE_KEYS | {'remote'})
        self.assertTrue(q.fresh_remote(store['remote']))
        self.assertEqual(json.loads((self.config/'config.json').read_bytes()), {'dataRoot': str(self.root), 'layoutVersion': 2})

    def test_schema3_empty_remote_seed_on_a_personal_access_release_is_virgin(self):
        self.seed('v3', True)
        environment = self.check()
        self.assertEqual(environment['kind'], 'virgin')
        self.assertEqual(set(environment), {'kind', 'seed'})

    def test_schema3_seed_without_the_personal_access_marker_refuses(self):
        self.refused('v3', False)
        # A marker that is a link is not a Personal package (qualification.personal_access_release).
        self.seed('v3', False)
        (self.release/'personal-access.json').symlink_to(self.release/'identity-build.json')
        try:
            with self.assertRaisesRegex(ValueError, SEED):
                self.check()
        finally:
            (self.release/'personal-access.json').unlink()

    def test_schema3_remote_with_content_or_another_shape_refuses(self):
        def remote(**change):
            return lambda value: value['remote'].update(change)
        cases = {
            'one invitation': lambda value: value['remote']['invitations'].append({'id': 'x'}),
            'one credential': lambda value: value['remote']['credentials'].append({'id': 'x'}),
            'blocked true': remote(blocked=True),
            'blocked 0': remote(blocked=0),
            'revision 2': remote(revision=2),
            'version 2': remote(version=2),
            'version true': remote(version=True),
            'revision true': remote(revision=True),
            'short handle': remote(userHandle='a'*42),
            'handle not a string': remote(userHandle=None),
            'extra remote key': remote(enrolledAuthority={}),
            'missing remote key': lambda value: value['remote'].pop('invitations'),
            'remote not an object': lambda value: value.update(remote=[]),
            'remote null': lambda value: value.update(remote=None),
            'no remote': lambda value: value.pop('remote'),
        }
        for name, change in cases.items():
            with self.subTest(name):
                self.refused('v3', True, change)

    def test_any_other_key_or_value_difference_refuses(self):
        def second_account(value):
            value['accounts'].append(dict(value['accounts'][0], id='second'))
        cases = {
            'management': lambda value: value.update(management={}),
            'enrolledAuthority': lambda value: value.update(enrolledAuthority={}),
            'roles': lambda value: value.update(roles=[]),
            'epoch 2': lambda value: value.update(epoch=2),
            'revision 2': lambda value: value.update(revision=2),
            'two activity rows': lambda value: value['activity'].append(dict(value['activity'][0])),
            'other activity kind': lambda value: value['activity'][0].update(kind='account-held'),
            'second account': second_account,
            'account held': lambda value: value['accounts'][0].update(hold={'reason': 'x'}),
            'account lifecycle': lambda value: value['accounts'][0].update(lifecycle='held'),
            'auth run used': lambda value: value['authRun'].update(generation=1),
            'recovery': lambda value: value.update(recovery={}),
        }
        for seed, marker in (('v3', True), ('v2', True), ('v2', False)):
            for name, change in cases.items():
                with self.subTest(seed=seed, marker=marker, case=name):
                    self.refused(seed, marker, change)
        with self.subTest('schema 3 store with an empty remote but schemaVersion 2'):
            self.refused('v3', True, lambda value: value.update(schemaVersion=2))
        with self.subTest('schema 2 store at schemaVersion 3 without remote'):
            self.refused('v2', True, lambda value: value.update(schemaVersion=3))

    def test_restore_evidence_and_tree_still_refuse(self):
        def evidence():
            path = self.root/'identity/restore-promotion.json'
            value = json.loads(path.read_bytes())
            value.update(epoch=1, operationId='0'*8+'-0000-4000-8000-'+'0'*12)
            path.write_bytes(json.dumps(value).encode())
        self.seed('v3', True)
        evidence()
        with self.assertRaisesRegex(ValueError, SEED):
            self.check()
        self.seed('v3', True)
        (self.root/'conversations/admin.json').write_text('{}')
        with self.assertRaisesRegex(ValueError, 'contains existing data'):
            self.check()

    def test_schema2_seed_is_unchanged(self):
        for marker in (False, True):
            with self.subTest(marker=marker):
                self.seed('v2', marker)
                self.assertEqual(self.check()['kind'], 'virgin')
        with self.subTest('schema 2 carrying the empty remote'):
            self.seed('v3', True)
            remote = self.store()['remote']
            self.refused('v2', True, lambda value: value.update(remote=remote))
            self.refused('v2', False, lambda value: value.update(remote=remote))


class FreshRemote(unittest.TestCase):
    """F2: the empty remote section has integer version and revision 1; True is not 1 here."""
    good = {'version': 1, 'revision': 1, 'blocked': False, 'userHandle': 'A'*43, 'credentials': [], 'invitations': []}

    def test_the_empty_remote_section_is_fresh(self):
        self.assertTrue(q.fresh_remote(dict(self.good)))

    def test_true_is_not_version_or_revision_one(self):
        for key in ('version', 'revision'):
            with self.subTest(key):
                self.assertFalse(q.fresh_remote({**self.good, key: True}))
                self.assertFalse(q.fresh_remote({**self.good, key: 1.0}))


if __name__ == '__main__':
    unittest.main()
