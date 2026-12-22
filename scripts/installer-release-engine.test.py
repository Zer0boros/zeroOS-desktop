"""Qualification reuse is measured on the official issuer builder's actual output."""
import base64
import io
import json
from hashlib import sha256
from pathlib import Path
import runpy
import unittest
import zipfile

from installer_release_description import DESCRIPTION_MEMBER, carried_member
from installer_update_policy import _encoded
from installer_owned_native_paths import ISSUER_LOAD_ORDER
from installer_release_engine import AUTHORITY_ROLES, engine_identity


SCRIPTS = Path(__file__).resolve().parent
FIXTURE = runpy.run_path(str(SCRIPTS/'installer-public-native-trust.test.py'))
PAYLOAD = runpy.run_path(str(SCRIPTS/'installer-entry-build.py'))['_payload']


def changed_member(program, name, mutate):
    first, rest = program.split('\n', 1)
    source = io.BytesIO(base64.b64decode(first[6:-1]))
    dest = io.BytesIO()
    with zipfile.ZipFile(source) as before, zipfile.ZipFile(dest, 'w') as after:
        for entry in before.infolist():
            raw = before.read(entry)
            after.writestr(entry, mutate(raw) if entry.filename == name else raw)
    return 'DATA='+repr(base64.b64encode(dest.getvalue()).decode('ascii'))+'\n'+rest


class EngineEvidenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.members = FIXTURE['candidate_members']()
        cls.signer = FIXTURE['signing']()
        cls.program = cls.emit(cls.members)
        cls.authority = {role: ('synthetic '+role).encode() for role in AUTHORITY_ROLES}
        cls.authority['nativeModules'] = {name: name.encode() for name in ISSUER_LOAD_ORDER}

    @classmethod
    def emit(cls, members, **overrides):
        opts = dict(qualification=False, unified_official=True, release_members=members, official_signing=cls.signer)
        return PAYLOAD(SCRIPTS.parent, **{**opts, **overrides})

    def test_digest_is_stable_across_release_contents_and_carried_names(self):
        value = json.loads(self.members[DESCRIPTION_MEMBER])
        start = value['starts'][0]
        old_name = carried_member(start['manifestSHA256'])
        added = self.members[old_name]+b'\n'
        digest = sha256(added).hexdigest()
        value['appsPayloadSha256'] = 'b'*64
        value['target']['buildVersion'] = '69206'
        value['starts'].append({**start, 'manifestSHA256':digest})
        value['starts'].sort(key=lambda row: row['manifestSHA256'])
        members = {**self.members, DESCRIPTION_MEMBER:_encoded(value), carried_member(digest):added}
        first = engine_identity(self.program, self.authority)
        self.assertEqual({'closureSHA256','authoritySHA256'}, first.keys())
        for result in first.values():
            self.assertRegex(result, '^[0-9a-f]{64}$')
        self.assertEqual(first, engine_identity(self.emit(members), dict(reversed(self.authority.items()))))

    def test_code_and_contract_from_real_zip_are_measured(self):
        first = engine_identity(self.program, self.authority)
        for name in ('installer_unified_entry.py', 'validation_network_profile.py', 'shared/contracts/contentLayout.json'):
            with self.subTest(member=name):
                changed = changed_member(self.program, name, lambda raw:raw+b'\n')
                self.assertNotEqual(first['closureSHA256'], engine_identity(changed, self.authority)['closureSHA256'])

    def test_each_outside_authority_input_is_mandatory_and_measured(self):
        first = engine_identity(self.program, self.authority)
        for name, raw in self.authority.items():
            short = dict(self.authority)
            short.pop(name)
            with self.subTest(field=name), self.assertRaises(ValueError):
                engine_identity(self.program, short)
            changed = dict(self.authority)
            changed[name] = {**raw, 'Python':b'another binary'} if name == 'nativeModules' else raw+b'!'
            with self.subTest(field=name):
                value = engine_identity(self.program, changed)
                self.assertNotEqual(first['authoritySHA256'], value['authoritySHA256'])
                self.assertEqual(first['closureSHA256'], value['closureSHA256'])
        for extras in ({'unexpected':b'new'}, {'nativeModules':{}}, {'nativeModules':{'Python3':b'old interpreter'}},
                       {'nativeModules':{'../Python3':b'outside'}}, {'signingIdentity':None}, {'profile':b''}):
            with self.subTest(invalid=list(extras)), self.assertRaises(ValueError):
                engine_identity(self.program, {**self.authority, **extras})

    def test_executable_wrapper_and_embedded_signer_are_measured(self):
        first = engine_identity(self.program, self.authority)
        modified = self.program.replace('sys.meta_path.insert(0', 'sys.meta_path.insert(1')
        signer = self.emit(self.members, official_signing=FIXTURE['signing']('FIXTURE'+'XYZ'))
        for changed in (modified, signer):
            with self.subTest():
                value = engine_identity(changed, self.authority)
                self.assertNotEqual(first['authoritySHA256'], value['authoritySHA256'])
                self.assertEqual(first['closureSHA256'], value['closureSHA256'])

    def test_nonpublic_signing_line_in_otherwise_valid_program_is_refused(self):
        signing = {'schema':2, 'kind':'self', 'entitlementProfile':self.signer['entitlementProfile'],
                   'identifiers':{role:value+'.self' for role,value in self.signer['identifiers'].items()},
                   'selfSigner':'ad-hoc'}
        before, = [line for line in self.program.splitlines(keepends=True) if line.startswith('official_signing=')]
        after = 'official_signing='+repr(signing)+'\n'
        self.assertEqual(self.program.count(before), 1)
        with self.assertRaises(ValueError):
            engine_identity(self.program.replace(before, after), self.authority)

    def test_unverified_release_substitutions_are_refused(self):
        original = self.program
        member = next(name for name in self.members if name != DESCRIPTION_MEMBER)
        for program in (original.replace(repr(member), repr(member+'x')), changed_member(original, member, lambda raw:raw+b'!'),
                        original.replace('release_members={name:', 'release_members={alt:'),
                        self.emit(self.members, official_signing=None), PAYLOAD(SCRIPTS.parent, qualification=False)):
            with self.subTest(), self.assertRaises(ValueError):
                engine_identity(program, self.authority)


class EngineLockTests(unittest.TestCase):
    """205 X4: the approved engine lock is produced by committed code and pins the code closure."""
    @classmethod
    def setUpClass(cls):
        cls.members = FIXTURE['candidate_members']()
        cls.signer = FIXTURE['signing']()
        cls.program = PAYLOAD(SCRIPTS.parent, qualification=False, unified_official=True,
                              release_members=cls.members, official_signing=cls.signer)
        cls.profile = {'releaseID':'zeroos-release-69205', 'buildVersion':'69205',
                       'productCommit':'4'*40, 'productTree':'5'*40}

    def test_lock_is_canonical_and_pins_the_closure_and_engine_version(self):
        from installer_release_engine import engine_lock, inspect_engine
        raw = engine_lock(self.program, '2')
        value = json.loads(raw)
        self.assertEqual(set(value), {'schema', 'engineVersion', 'closureSHA256', 'codeMembers'})
        self.assertEqual((value['schema'], value['engineVersion']), (1, '2'))
        authority = {role: b'x' for role in AUTHORITY_ROLES}
        authority['nativeModules'] = {name: b'x' for name in ISSUER_LOAD_ORDER}
        self.assertEqual(value['closureSHA256'], inspect_engine(self.program, authority)[0]['closureSHA256'])
        self.assertIn('installer_unified_entry.py', value['codeMembers'])
        self.assertNotIn(DESCRIPTION_MEMBER, value['codeMembers'])
        self.assertNotEqual(engine_lock(self.program, '3'), raw)
        changed = changed_member(self.program, 'installer_unified_entry.py', lambda data: data+b'\n')
        self.assertNotEqual(engine_lock(changed, '2'), raw)

    def test_reference_lock_recreates_the_sitting_lock_from_the_checkout(self):
        from installer_release_engine import engine_lock, reference_lock
        # Release data (description, starts) never changes the engine lock.
        self.assertEqual(reference_lock(SCRIPTS.parent, self.signer, self.profile, '2'),
                         engine_lock(self.program, '2'))


if __name__ == '__main__':
    unittest.main()
