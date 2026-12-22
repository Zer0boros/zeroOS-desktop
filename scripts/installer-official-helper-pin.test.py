"""Public helper verifier, synthetic Mach-O, compile-only DR and in-memory lock evidence."""
from dataclasses import replace
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest

import key_helper_pin as local
from installer_signing_trust import ROLES, official_requirement, read_manifest_signing
import installer_official_helper_pin as official


SYNT = runpy.run_path(str(Path(__file__).with_name('key-helper-pin.test.py')))['synthetic_helper']
HELPER = local.IDENTIFIER


def line(team='FIXTUREABC', helper=HELPER):
    roles = {role: 'local.fixture.role'+str(index) for index, role in enumerate(ROLES)}
    roles['helper'] = helper
    return read_manifest_signing({'schema':3, 'signing':{
        'schema':2, 'kind':'developer-id', 'team':team, 'identifiers':roles, 'entitlementProfile':'a'*64}})


class OfficialHelperPinTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.apps = Path(tmp.name)
        self.viewer = self.apps/'ZER0.app'
        self.helper = self.viewer/local.HELPER_RELATIVE
        self.helper.parent.mkdir(parents=True)
        self.expected = line()
        self.observed = []
        self.after = lambda: None
        self.lock_bytes = b'fixture component-lock bytes from signed manifest'
        self.strict = True
        self.requirement = official_requirement(self.expected, 'helper')
        req_file = self.apps/'fixture.dr'
        subprocess.run(['/usr/bin/csreq','-r='+self.requirement,'-b',str(req_file)],check=True,capture_output=True)
        self.sealed = req_file.read_bytes()
        self.set_image(SYNT())
        self.apps_fd = os.open(self.apps, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close,self.apps_fd)
        self.viewer_fd = os.open(self.viewer, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close,self.viewer_fd)

    def set_image(self, image):
        self.helper.write_bytes(image)
        self.helper.chmod(0o755)
        self.digest = sha256(image).hexdigest()
        self.cdhash = local.code_signature(image)['cdhash']
        self.lock_facts = official.HelperComponent(self.digest,4,69204)
        self.pin = {'schema':2,'kind':'developer-id','role':'helper','team':self.expected.team,
                    'identifier':HELPER,'helperVersion':4,'arch':'arm64','size':len(image),
                    'sha256':self.digest,'cdhash':self.cdhash,'codeDirectoryFlags':local.REQUIRED_FLAGS,
                    'componentLockSHA256':sha256(self.lock_bytes).hexdigest()}

    def read_lock(self, raw):
        self.assertEqual(raw, self.lock_bytes)
        return self.lock_facts

    def observe(self, fd, requirement):
        self.observed.append((requirement, os.fstat(fd).st_ino))
        self.assertEqual(requirement,self.requirement)
        result = official.HelperSignature(self.sealed, self.strict, self.digest, self.cdhash)
        self.after()
        return result

    def verify(self, *, raw=None, lock=None, reader=None, observer=None, expected=None):
        return official.verify_helper(raw if raw is not None else json.dumps(self.pin).encode(),
            expected or self.expected, self.lock_bytes if lock is None else lock,
            self.apps_fd, self.viewer_fd, read_component=reader or self.read_lock,
            observe_signature=observer or self.observe)

    def test_exact_member_checks_signature_and_preserves_previous_identity(self):
        reply = self.verify()
        self.assertEqual(reply.identity, self.digest+':'+self.cdhash)
        self.assertEqual(reply.minimum_peer_build, 69204)
        self.assertEqual(self.observed, [(self.requirement,self.helper.stat().st_ino)])

    def test_exact_digests_must_remain_lowercase(self):
        pin = dict(self.pin)
        for key in ('sha256', 'cdhash', 'componentLockSHA256'):
            pin[key] = pin[key].upper()
        self.assert_refused(pin)

    def test_same_superset_flags_in_pin_and_image_refuse(self):
        flags = local.REQUIRED_FLAGS | 2
        self.set_image(SYNT(flags=flags))
        self.pin['codeDirectoryFlags'] = flags
        with self.assertRaises(official.HelperRefusal):
            self.verify()

    def test_old_helper_generation_even_with_matching_component_lock_refuses(self):
        self.pin['helperVersion'] = 3
        self.lock_facts = replace(self.lock_facts, generation=3)
        with self.assertRaises(official.HelperRefusal):
            self.verify()

    def test_same_wrong_identifier_in_pin_and_image_refuses(self):
        identifier = 'local.fixture.other'
        self.set_image(SYNT(identifier=identifier))
        self.pin['identifier'] = identifier
        with self.assertRaises(official.HelperRefusal):
            self.verify()

    def test_missing_unknown_and_repeated_fields(self):
        for key in self.pin:
            with self.subTest(key=key):
                self.assert_refused({k:v for k,v in self.pin.items() if k != key})
        self.assert_refused(dict(self.pin,more=3))
        for key in ('schema','componentLockSHA256','identifier'):
            data=json.dumps(self.pin).encode()
            repeated=json.dumps({key:self.pin[key]}).encode()[:-1]+b','+data[1:]
            with self.assertRaises(official.HelperRefusal): self.verify(raw=repeated)
        for data in (b'null',b'[]',b'{}',b' '*4097,b'\xff'):
            with self.assertRaises(official.HelperRefusal): self.verify(raw=data)

    def assert_refused(self, pin):
        with self.assertRaises(official.HelperRefusal): self.verify(raw=json.dumps(pin).encode())

    def test_closed_fields_types_and_domains(self):
        for key, values in {
            'schema':[1,True,2.0], 'helperVersion':[3,5,True,4.0], 'size':[True,0,local.MAX_HELPER+1],
            'codeDirectoryFlags':[True,0,local.REQUIRED_FLAGS+2], 'kind':['self','legacy-local'],
            'team':['OTHERAB123','fixtureabc'], 'role':['issuer'], 'identifier':['local.fixture.other'],
            'arch':['universal'], 'cdhash':['A'*40,'f'*39], 'sha256':['f'*63,'g'*64],
            'componentLockSHA256':['F'*64,'f'*63]
        }.items():
            for value in values:
                with self.subTest(key=key,value=value): self.assert_refused({**self.pin,key:value})

    def test_independent_official_line_and_fixed_helper_identifier(self):
        for expected in [line('OTHERAB123'),line(helper='local.fixture.other'),
                         replace(self.expected,kind='self'),replace(self.expected,kind='legacy-local')]:
            with self.subTest(expected=expected), self.assertRaises(official.HelperRefusal):
                self.verify(expected=expected)
        other=line(helper='local.fixture.other')
        self.pin['identifier']='local.fixture.other'
        with self.assertRaises(official.HelperRefusal): self.verify(expected=other)

    def test_component_lock_digest_checked_before_reading_any_facts(self):
        called=[]
        def reader(raw):
            called.append(raw)
            return self.lock_facts
        with self.assertRaises(official.HelperRefusal): self.verify(lock=b'different bytes',reader=reader)
        self.assertEqual(called,[])

    def test_authenticated_component_binds_image_generation_and_peer_floor(self):
        for name,value in [('sha256','3'*64),('generation',3),('generation',True),
                           ('minimum_peer_build',0),('minimum_peer_build',True),
                           ('minimum_peer_build',1_000_000_000)]:
            fact=replace(self.lock_facts, **{name:value})
            with self.subTest(field=name), self.assertRaises(official.HelperRefusal):
                self.verify(reader=lambda _:fact)
        self.assertEqual(self.observed,[])

    def test_helper_bytes_and_arm64_code_directory_are_measured_independently(self):
        for field,value in [('size',self.pin['size']+1),('sha256','3'*64),('cdhash','7'*40)]:
            with self.subTest(field=field): self.assert_refused({**self.pin,field:value})
        self.helper.write_bytes(SYNT(cputype=0x01000007))
        raw=self.helper.read_bytes()
        self.pin['sha256']=sha256(raw).hexdigest()
        self.lock_facts=replace(self.lock_facts,sha256=self.pin['sha256'])
        with self.assertRaises(official.HelperRefusal): self.verify()

    def test_correct_digests_cannot_override_identifier_flags_or_entitlements(self):
        for image in [SYNT(identifier='local.fixture.other'),SYNT(flags=0),
                      SYNT(extra=[(5,b'12345678')]),
                      SYNT(extra=[(7,b'12345678')])]:
            self.helper.write_bytes(image)
            self.pin.update(size=len(image),sha256=sha256(image).hexdigest())
            self.lock_facts=replace(self.lock_facts,sha256=self.pin['sha256'])
            try: self.pin['cdhash']=local.code_signature(image)['cdhash']
            except local.HelperPinError: pass
            with self.assertRaises(official.HelperRefusal): self.verify()

    def test_compiled_own_requirement_and_external_result_both_required(self):
        self.sealed=official.compiled_helper_requirement(line('OTHERAB123'))
        with self.assertRaises(official.HelperRefusal): self.verify()
        self.sealed=official.compiled_helper_requirement(self.expected)
        for result in (False,1,None):
            self.strict=result
            with self.assertRaises(official.HelperRefusal): self.verify()

    def test_observed_signature_must_match_exact_held_bytes_and_cdhash(self):
        for change in ({'sha256':'5'*64},{'cdhash':'6'*40}):
            def different(fd,dr):
                return replace(self.observe(fd,dr),**change)
            with self.subTest(change=change), self.assertRaises(official.HelperRefusal):
                self.verify(observer=different)

    def test_unavailable_evidence_fails_closed(self):
        def boom(*_):
            raise OSError('synthetic unavailable provider')
        for fn in ({'reader':boom},{'observer':boom},{'reader':lambda _:None},{'observer':lambda *_:None}):
            with self.assertRaisesRegex(official.HelperRefusal,'cannot be verified'): self.verify(**fn)

    def test_only_unique_regular_executable_is_accepted(self):
        sibling=self.helper.with_name('sibling')
        sibling.write_bytes(b'other')
        with self.assertRaises(official.HelperRefusal): self.verify()
        sibling.unlink()
        self.helper.chmod(0o644)
        with self.assertRaises(official.HelperRefusal): self.verify()
        self.helper.chmod(0o775)
        with self.assertRaises(official.HelperRefusal): self.verify()
        self.helper.chmod(0o755)
        os.link(self.helper,self.apps/'alias')
        with self.assertRaises(official.HelperRefusal): self.verify()
        self.helper.unlink()
        self.helper.symlink_to(self.apps/'alias')
        with self.assertRaises(official.HelperRefusal): self.verify()

    def test_viewer_identity_and_exact_file_remain_bound_across_observation(self):
        def swap():
            original=self.helper.with_name('old')
            self.helper.rename(original)
            self.helper.write_bytes(original.read_bytes())
            self.helper.chmod(0o755)
            original.unlink()
        self.after=swap
        with self.assertRaises(official.HelperRefusal): self.verify()
        self.after=lambda:self.viewer.rename(self.viewer.with_name('moved'))
        with self.assertRaises(official.HelperRefusal): self.verify()

    def test_same_file_edit_and_restoration_while_its_signature_is_checked_refuses(self):
        def changed_and_restored():
            original = self.helper.read_bytes()
            self.helper.write_bytes(original[:-1]+b'Q')
            self.helper.write_bytes(original)
        self.after = changed_and_restored
        with self.assertRaises(official.HelperRefusal): self.verify()

    def test_changed_ancestor_or_content_after_observation_refuses(self):
        def change():
            raw=self.helper.read_bytes()
            self.helper.write_bytes(raw[:-1]+b'Q')
        self.after=change
        with self.assertRaises(official.HelperRefusal): self.verify()
        self.helper.write_bytes(SYNT())
        def ancestor():
            self.helper.parent.rename(self.viewer/'real')
            self.helper.parent.symlink_to(self.viewer/'real',target_is_directory=True)
        self.after=ancestor
        with self.assertRaises(official.HelperRefusal): self.verify()


if __name__ == '__main__':
    unittest.main()
