"""Digest-pinned predecessor selection without a previous package directory."""
from copy import deepcopy
from hashlib import sha256
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import installer_starting_release as starting
import native_installation as installer
from installer_release_description import DESCRIPTION_MEMBER, carried_member
from installer_signing_trust import read_manifest_signing
from installer_update_policy import _encoded


def manifest(*, tool_bytes=b'old installed adapter'):
    profile = {
        'schema': 3, 'releaseID': 'prior', 'buildVersion': '69204',
        'productCommit': '1'*40, 'productTree': '2'*40,
        'frontendDigest': '3'*64, 'launcherSha256': '4'*64,
        'controllerIntentsSha256': '5'*64, 'productInventorySha256': '6'*64,
        'qualifiedInventorySha256': '7'*64, 'frontendHelperSha256': '8'*64,
        'identity': {'schema': 2, 'mode': 'production-required', 'scope': 'production',
                     'binding': 'login-record-v1', 'namespace': None, 'workspace': 'zeroos-qualification'},
    }
    identifiers = {role: f'local.fixture.{name}' for role, name in (
        ('zeroOS.app','controller'), ('ZER0.app','viewer'), ('helper','helper'),
        ('issuer','issuer'), ('carrier','carrier'), ('outer','outer'))}
    return {
        'schema': 3, 'layout': 'application-support', 'releaseID': 'prior', 'frontendDigest': '3'*64,
        'releaseProfile': profile, 'runtimeInventorySha256': '9'*64, 'matchedManifestSha256': 'a'*64,
        'releaseDescriptionSHA256': 'b'*64, 'apps': {'zeroOS.app': [], 'ZER0.app': []},
        'signing': {'schema': 2, 'kind': 'developer-id', 'team': 'FIXTUREABC', 'identifiers': identifiers,
                    'entitlementProfile': 'c'*64},
        'keyHelper': {'sha256': 'd'*64, 'cdhash': 'e'*40, 'identifier': identifiers['helper']},
        'cutover': {'issuerCDHash': '8'*40, 'issuerSHA256': 'f'*64, 'issuerProfileSHA256': '0'*64},
        'installationProfile': {
            'schema': 2, 'layout': 'application-support', 'baseCommit': '1'*40, 'baseTree': '2'*40,
            'frontendDigest': '3'*64, 'controllerReleaseSourceSha256': '3'*64,
            'installationToolSha256': sha256(tool_bytes).hexdigest(),
            'deployment': {'kind': 'current-account-retained', 'applications': '/Applications'},
        },
        'sourceBinding': {'productCommit': '1'*40, 'productTree': '2'*40,
                          'controllerSourceHashes': {'native/zeroos/ControllerRelease.swift': '3'*64}},
    }


def sealed_start(value, *, raw=None, **changes):
    raw = installer.encoded(value) if raw is None else raw
    profile = value['releaseProfile']
    start = {key: profile[key] for key in ('buildVersion', 'productCommit', 'productTree')}
    start.update(manifestSHA256=sha256(raw).hexdigest(), manifest='mac-or-carried', adapter=None)
    start.update(changes)
    description = {
        'format': 'zeroos-release-description', 'version': 1, 'engine': 1,
        'target': {'releaseID': 'incoming', 'buildVersion': '69205', 'productCommit': '4'*40,
                   'productTree': '5'*40, 'runtimeInventorySha256': 'c'*64, 'matchedManifestSha256': 'd'*64},
        'appsPayloadSha256': '8'*64, 'starts': [start], 'steps': [],
    }
    members = {DESCRIPTION_MEMBER: _encoded(description)}
    if start['manifest'] == 'mac-or-carried':
        members[carried_member(start['manifestSHA256'])] = raw
    return start, members, raw


class StartingReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-starting-release-')
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name).resolve()
        self.support = self.home/installer.SUPPORT
        self.support.mkdir(parents=True, mode=0o700)
        self.directory = self.support/'installer-starting'
        self.directory.mkdir(mode=0o700)
        self.value = manifest()
        self.signing = read_manifest_signing(self.value)
        self.start, self.members, self.raw = sealed_start(self.value)
        self.pin = self.start['manifestSHA256']
        self.kept = self.directory/(self.pin+'.json')

    def read(self, start=None, members=None):
        return starting.read_start(self.home, self.start if start is None else start,
                                   self.members if members is None else members,
                                   expected_signing=self.signing)

    def put(self, raw=None):
        self.kept.write_bytes(self.raw if raw is None else raw)
        self.kept.chmod(0o600)

    def permit_future_helper_pin(self):
        return patch.object(starting, '_validate_official_helper_pin', return_value=None)

    def test_exact_kept_manifest_wins_and_result_prevents_dict_mutation(self):
        self.put()
        with self.permit_future_helper_pin():
            verified = self.read()
        self.assertEqual(verified.source, 'kept')
        self.assertEqual(verified.home, self.home)
        self.assertEqual(verified.previous, (None, self.pin, 'd'*64+':'+'e'*40))
        self.assertEqual(verified.manifest, self.value)
        verified.manifest['keyHelper']['sha256'] = '8'*64
        self.assertEqual(verified.manifest['keyHelper']['sha256'], 'd'*64)

    def test_missing_or_changed_kept_copy_uses_authenticated_carry_only(self):
        with self.permit_future_helper_pin():
            self.assertEqual(self.read().source, 'carried')
            self.put(b'changed')
            self.assertEqual(self.read().source, 'carried')
            with self.assertRaisesRegex(starting.StartRefusal, 'installed version is missing'):
                self.read(members={DESCRIPTION_MEMBER: self.members[DESCRIPTION_MEMBER]})
            with self.assertRaises(starting.StartRefusal):
                self.read(members={**self.members, carried_member(self.pin): self.raw+b' '})
        self.assertEqual(self.kept.read_bytes(), b'changed')

    def test_unsafe_kept_file_and_directory_fall_back_without_repair(self):
        other = self.home/'source'
        other.write_bytes(self.raw)
        other.chmod(0o600)
        with self.permit_future_helper_pin():
            self.put()
            self.kept.chmod(0o644)
            self.assertEqual(self.read().source, 'carried')
            self.assertEqual(self.kept.stat().st_mode & 0o777, 0o644)
            self.kept.unlink()
            self.kept.symlink_to(other)
            self.assertEqual(self.read().source, 'carried')
            self.assertTrue(self.kept.is_symlink())
            self.kept.unlink()
            os.link(other, self.kept)
            self.assertEqual(self.read().source, 'carried')
            self.assertEqual(self.kept.stat().st_nlink, 2)
            self.kept.unlink()
            self.put(b' '*(4*1024*1024+1))
            self.assertEqual(self.read().source, 'carried')
            self.put()
            self.directory.chmod(0o755)
            self.assertEqual(self.read().source, 'carried')
            self.assertEqual(self.directory.stat().st_mode & 0o777, 0o755)
            moved = self.directory.with_name('moved')
            self.directory.rename(moved)
            self.directory.symlink_to(moved, target_is_directory=True)
            self.assertEqual(self.read().source, 'carried')

    def test_kept_file_owned_by_another_user_is_missing(self):
        self.put()
        fstat = os.fstat
        kept_id = self.kept.stat().st_ino

        def observe(fd):
            actual = fstat(fd)
            if actual.st_ino == kept_id:
                return SimpleNamespace(st_mode=actual.st_mode, st_uid=os.getuid()+1, st_nlink=actual.st_nlink)
            return actual

        with self.permit_future_helper_pin(), patch('os.fstat', side_effect=observe):
            self.assertEqual(self.read().source, 'carried')

    def test_custody_is_rechecked_after_read_in_both_parents(self):
        self.put()
        from login_binding import _read_bytes

        for name, location in (('kept', self.directory), ('support', self.support)):
            def read_and_replace(*args):
                raw = _read_bytes(*args)
                location.rename(location.with_name('moved'))
                location.mkdir(mode=0o700)
                return raw
            with self.subTest(name=name), self.permit_future_helper_pin(), \
                    patch.object(starting, '_read_bytes', side_effect=read_and_replace):
                self.assertEqual(self.read().source, 'carried')
            location.rmdir()
            location.with_name('moved').rename(location)

    def test_digest_match_with_false_build_commit_or_tree_refuses(self):
        for key, invalid in [('buildVersion', '69201'), ('productCommit', 'e'*40), ('productTree', 'e'*40)]:
            start, members, raw = sealed_start(self.value, **{key: invalid})
            self.put(raw)
            with self.subTest(field=key), self.permit_future_helper_pin(), \
                    self.assertRaises(starting.StartRefusal):
                self.read(start, members)

    def test_exact_row_must_be_named_in_the_sealed_description(self):
        with self.permit_future_helper_pin():
            for row in ({**self.start, 'productTree': 'e'*40}, {**self.start, 'manifestSHA256':'0'*64}):
                with self.subTest(row=row), self.assertRaises(starting.StartRefusal):
                    self.read(row)
            with self.assertRaises(starting.StartRefusal):
                self.read(members={carried_member(self.pin): self.raw})

    def test_private_mac_only_start_refused_even_when_kept_copy_matches(self):
        start, members, raw = sealed_start(self.value, buildVersion='69203', manifest='mac',
                                           adapter='local-69203-v1')
        self.put(raw)
        with self.permit_future_helper_pin(), self.assertRaisesRegex(starting.StartRefusal, 'older version'):
            self.read(start, members)

    def test_duplicate_keys_and_invalid_public_structure_refuse(self):
        duplicate = self.raw.replace(b'"releaseID": "prior",', b'"releaseID":"prior","releaseID": "prior",', 1)
        cases = [sealed_start(self.value, raw=duplicate)]
        for field in ('sourceBinding', 'installationProfile', 'cutover', 'apps', 'signing', 'keyHelper'):
            malformed = deepcopy(self.value)
            malformed[field] = {}
            cases.append(sealed_start(malformed))
        for field in ('localSigning', 'zVid', 'activationGrantSHA256', 'other'):
            cases.append(sealed_start({**self.value, field: 'bad'}))
        with self.permit_future_helper_pin():
            for index, (start, members, _) in enumerate(cases):
                with self.subTest(index=index), self.assertRaises(starting.StartRefusal):
                    self.read(start, members)

    def test_rejects_mismatched_pin_facts_and_deployment(self):
        checks = (
            ('relative issuer digest', lambda m: m['cutover'].update(issuerSHA256='../issuer')),
            ('schema', lambda m: m.update(schema=True)),
            ('frontend', lambda m: m.update(frontendDigest='e'*64)),
            ('source adapter', lambda m: m['installationProfile'].update(baseCommit='4'*40)),
            ('source binding', lambda m: m['sourceBinding']['controllerSourceHashes'].update(
                {'native/zeroos/ControllerRelease.swift': '6'*64})),
            ('layout', lambda m: m['installationProfile']['deployment'].update(applications='~/Applications')),
            ('helper pins', lambda m: m['keyHelper'].update(sha256='e'*63)),
            ('helper role', lambda m: m['keyHelper'].update(identifier='local.someone.else')),
        )
        with self.permit_future_helper_pin():
            for label, change in checks:
                malformed = deepcopy(self.value)
                change(malformed)
                start, members, _ = sealed_start(malformed)
                with self.subTest(label=label), self.assertRaises(starting.StartRefusal):
                    self.read(start, members)

    def test_independent_official_signer_required_and_s4_seam_closed(self):
        for expected in (None, self.value['signing'], read_manifest_signing(
                {**self.value, 'signing': {**self.value['signing'], 'team':'NOTOURSABC'}})):
            with self.subTest(expected=expected), self.permit_future_helper_pin(), \
                    self.assertRaises(starting.StartRefusal):
                starting.read_start(self.home, self.start, self.members, expected_signing=expected)
        with self.assertRaisesRegex(starting.StartRefusal, 'key helper'):
            self.read()

    def test_live_pair_helper_and_installed_deployment_source_checked(self):
        applications = self.home/'Applications'
        applications.mkdir()
        runtime = self.support/'releases/prior'
        (runtime/'scripts').mkdir(parents=True)
        tool = runtime/'scripts/native_installation.py'
        tool.write_bytes(b'old installed adapter')
        with self.permit_future_helper_pin():
            verified = self.read()
        result = ({'status':'PASS', 'releaseID':'prior'}, {}, runtime)
        with patch.object(starting, 'installed_release', return_value=result) as pair, \
                patch.object(starting, '_verify_official_helper', return_value=None) as helper:
            self.assertEqual(starting.verify_installed(self.home, applications, verified,
                                                       expected_signing=self.signing), runtime)
            pair.assert_called_once_with(self.home, applications, trusted=self.value, expected_signing=self.signing)
            helper.assert_called_once_with(applications/'ZER0.app', self.value['keyHelper'], self.signing)
            tool.write_bytes(b'different installed adapter')
            with self.assertRaises(starting.StartRefusal):
                starting.verify_installed(self.home, applications, verified, expected_signing=self.signing)
        with patch.object(starting, 'installed_release', side_effect=ValueError('bad installed pair')), \
                patch.object(starting, '_verify_official_helper') as helper, self.assertRaises(starting.StartRefusal):
            starting.verify_installed(self.home, applications, verified, expected_signing=self.signing)
        helper.assert_not_called()
        with patch.object(starting, 'installed_release', return_value=result), self.assertRaisesRegex(
                starting.StartRefusal, 'key helper'):
            starting.verify_installed(self.home, applications, verified, expected_signing=self.signing)
        with patch.object(starting, 'installed_release') as pair, self.assertRaises(starting.StartRefusal):
            starting.verify_installed(self.home/'other', applications, verified, expected_signing=self.signing)
        pair.assert_not_called()


class AbsentRuntimeTests(unittest.TestCase):
    read = StartingReleaseTests.read
    permit_future_helper_pin = StartingReleaseTests.permit_future_helper_pin

    def setUp(self):
        StartingReleaseTests.setUp(self)
        self.applications = self.home/'Applications'
        self.applications.mkdir()
        self.slots = installer.targets(self.applications,self.home,'prior')
        self.runtime = self.slots['runtime']
        tool = self.runtime/'scripts/native_installation.py'
        tool.parent.mkdir(parents=True)
        tool.write_bytes(b'old installed adapter')
        self.inventory = self.slots['inventory']
        self.inventory.write_bytes(b'synthetic exact release inventory')
        self.value['runtimeInventorySha256'] = sha256(self.inventory.read_bytes()).hexdigest()
        self.start,self.members,_ = sealed_start(self.value)
        with self.permit_future_helper_pin():
            self.verified = self.read()
        self.data = self.home/'synthetic-data'
        self.config = self.data/'.zeroos'
        self.config.mkdir(parents=True)
        self.selection = {'root':str(self.data),'configurationDirectory':str(self.config)}
        self.volume = SimpleNamespace(identity_at=lambda p:[42,p.lstat().st_ino] if os.path.lexists(p) else None)
        self.folders = {role:self.volume.identity_at(item) for role,item in (
            ('applications',self.applications),('data',self.data),('config',self.config))}

    def invoke(self):
        return starting.verify_absent_runtime(self.home,self.applications,self.verified,
            expected_signing=self.signing, volume=self.volume, settled_folders=self.folders)

    def test_detached_runtime_verifies_before_observing_the_selected_folders(self):
        with patch('desktop_release.verify_release') as verify, \
             patch('identity_selection.policy',return_value=self.value['releaseProfile']['identity']), \
             patch('identity_selection.select',return_value=self.selection) as select:
            result = self.invoke()
        self.assertEqual(result,self.runtime)
        verify.assert_called_once_with(self.runtime,self.inventory,profile=self.value['releaseProfile'],context='post-use')
        select.assert_called_once_with(self.runtime)
        self.assertFalse(os.path.lexists(self.slots['controller']))
        self.assertFalse(os.path.lexists(self.slots['viewer']))

    def test_occupied_slot_or_different_tool_refuses_before_loading_selection(self):
        with patch('desktop_release.verify_release') as verify, \
             patch('identity_selection.select') as select:
            self.slots['viewer'].symlink_to(self.runtime)
            with self.assertRaises(starting.StartRefusal):
                self.invoke()
            self.assertTrue(self.slots['viewer'].is_symlink())
            self.slots['viewer'].unlink()
            (self.runtime/'scripts/native_installation.py').write_bytes(b'wrong')
            with self.assertRaises(starting.StartRefusal):
                self.invoke()
        verify.assert_not_called()
        select.assert_not_called()

    def test_changed_selection_or_app_appearance_during_runtime_check_refuses(self):
        with patch('desktop_release.verify_release'), \
             patch('identity_selection.policy',return_value=self.value['releaseProfile']['identity']):
            self.folders['data'] = [43,self.data.stat().st_ino]
            with patch('identity_selection.select',return_value=self.selection), self.assertRaises(starting.StartRefusal):
                self.invoke()
            self.folders['data'] = self.volume.identity_at(self.data)
            def changed(_):
                self.slots['controller'].mkdir()
                return self.selection
            with patch('identity_selection.select',side_effect=changed), self.assertRaises(starting.StartRefusal):
                self.invoke()
            self.assertTrue(self.slots['controller'].is_dir())


if __name__ == '__main__':
    unittest.main()
