"""Confined S5 proof with two preserved digests and an independently named retained release."""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import shutil
import stat
import unittest
from unittest.mock import patch

from desktop_release import release_inventory_bytes
import native_installation as installer
from rollback_kit import encoded, inventory
from installer_volume_identity import system_data_volume


ASSEMBLY = runpy.run_path(str(Path(__file__).with_name('installer-runtime-assembly.test.py')))
A = 'a' * 64
B = 'b' * 64
C = 'c' * 64


def objects(path):
    seen = {}
    for child in (path, *path.rglob('*')):
        item = child.lstat()
        seen[child.relative_to(path)] = (item.st_ino, item.st_mode, item.st_mtime_ns,
                                        child.read_bytes() if stat.S_ISREG(item.st_mode) else None)
    return seen


class RuntimeReuseTests(unittest.TestCase):
    def setUp(self):
        a, b = [ASSEMBLY['BuildWorkspace'](self) for _ in range(2)]
        b.modify_runtime_leaf(ASSEMBLY['SITE']+'/extra.py', b'# distinct runtime B\n')
        self.a, self.b = a, b
        self.a_out, self.b_out = a.assemble(), b.assemble()
        self.home = a.root/'disposable-login'
        self.support = self.home/installer.SUPPORT
        self.parent = self.support/'runtimes/mlx'
        self.parent.mkdir(parents=True, mode=0o700)
        for p in (self.support, self.parent.parent):
            p.chmod(0o700)
        self.target = self.parent/self.a_out['installedDigest']
        self.other = self.parent/self.b_out['installedDigest']
        shutil.copytree(a.shipped, self.target, symlinks=True)
        shutil.copytree(b.shipped, self.other, symlinks=True)
        self.login = {'uid':os.getuid(), 'home':str(self.home),'username':'fixture-login'}
        self.a_ref, self.b_ref = self.reference(A,a,self.target), self.reference(B,b,self.other)
        self.census = {'selected':self.b_ref, 'retained':(self.a_ref,), 'unsettled':()}
        self.description = a.description.read_bytes()
        self.proof = a.inventory.read_bytes()
        self.pin = self.a_out['runtimeInventorySha256']
        self.locks = 0
        self.held = False

    def reference(self, manifest, build, child):
        from installer_runtime_reuse import ProtectedRelease
        with system_data_volume() as volume:
            parent_id = volume.identity_at(self.parent)
            digest_id = volume.identity_at(child)
        proof = sha256(build.inventory.read_bytes()).hexdigest()
        return ProtectedRelease(manifest, proof, child.name, {
            'manifestSHA256':manifest, 'inventorySHA256':proof, 'installedDigest':child.name,
            'volumeUUID':parent_id[0], 'parentFileID':parent_id[1], 'digestFileID':digest_id[1],
        })

    @contextmanager
    def require_custody(self):
        with installer.installation_lock(self.home, os.getuid()):
            self.held = True
            self.locks += 1
            try:
                yield
            finally:
                self.held = False

    def observe(self):
        self.assertTrue(self.held)
        return self.census

    def inspect(self, *, observe=None, volume=None):
        from installer_runtime_reuse import verify_referenced_runtime
        with system_data_volume() as data, patch('qualification.actual_account', return_value=self.login):
            return verify_referenced_runtime(self, volume or data, self.proof, self.pin, self.description,
                                             observe or self.observe)

    def held_refusal(self, **args):
        before = objects(self.parent)
        with self.assertRaises((ValueError,RuntimeError,OSError)):
            self.inspect(**args)
        self.assertEqual(objects(self.parent), before)

    def _refuse_redirect_at_open(self, path):
        # Put the alias in place only after the fixture's real installation lock is held.
        moved = path.with_name(path.name + '.saved')
        seen = []
        open_file = os.open

        def observe():
            self.assertTrue(self.held)
            path.rename(moved)
            path.symlink_to(moved, target_is_directory=True)
            return self.census

        def open_entry(name, flags, *args, **kwargs):
            if name != str(path) and name != path and name != path.name:
                return open_file(name, flags, *args, **kwargs)
            try:
                fd = open_file(name, flags, *args, **kwargs)
            except OSError:
                seen.append('refused')
                raise
            seen.append('opened')
            return fd

        try:
            with patch('installer_runtime_package.os.open', side_effect=open_entry):
                with self.assertRaises((OSError, ValueError, RuntimeError)):
                    self.inspect(observe=observe)
            self.assertEqual(seen, ['refused'])
            self.assertTrue(path.is_symlink())
        finally:
            if path.is_symlink():
                path.unlink()
                moved.rename(path)

    def test_redirected_runtimes_is_refused_at_open(self):
        self._refuse_redirect_at_open(self.parent.parent)

    def test_redirected_mlx_is_refused_at_open(self):
        self._refuse_redirect_at_open(self.parent)

    def test_redirected_digest_is_refused_at_open(self):
        self._refuse_redirect_at_open(self.target)

    def test_redirected_support_is_refused_at_open(self):
        self._refuse_redirect_at_open(self.support)

    def test_retained_a_matches_c_despite_different_selected_b_without_writing_either_tree(self):
        before = objects(self.parent)
        result = self.inspect()
        self.assertEqual(result, (self.a_ref.placement['volumeUUID'], self.parent.stat().st_ino, self.target.stat().st_ino))
        self.assertEqual(objects(self.parent),before)
        self.assertFalse(self.held)
        self.assertEqual(self.locks,1)

    def test_unsettled_references_are_checked_as_well_as_retained_and_selected(self):
        self.census = {'selected':self.b_ref, 'retained':(), 'unsettled':((self.a_ref, self.b_ref),)}
        self.inspect()
        bad = self.a_ref._replace(placement={**self.a_ref.placement,'digestFileID':1})
        self.census['unsettled'] = ((bad,self.b_ref),)
        self.held_refusal()

    def test_identical_replacement_child_and_parent_both_refuse(self):
        saved = self.a.root/'original-digest'
        self.target.chmod(0o755)
        self.target.rename(saved)
        saved.chmod(0o555)
        shutil.copytree(saved, self.target)
        self.held_refusal()
        self.target.rename(self.parent/'replacement-child')
        saved.chmod(0o755)
        saved.rename(self.target)
        self.target.chmod(0o555)
        self.parent.rename(self.parent.with_name('saved-parent'))
        old = self.parent.with_name('saved-parent')
        self.parent.mkdir(mode=0o700)
        self.target.parent.chmod(0o700)
        for child in tuple(old.iterdir()):
            child.chmod(0o755)
            child.rename(self.parent/child.name)
            (self.parent/child.name).chmod(0o555)
        self.held_refusal()

    def test_missing_unknown_conflicting_or_unreferenced_history_preserves_installed_bytes(self):
        for update in ({'retained':None}, {'retained':()}, {'retained':(self.a_ref._replace(placement=None),)},
                       {'unsettled':((self.a_ref._replace(placement={**self.a_ref.placement, 'parentFileID':23}), self.b_ref),)},
                       {'retained':(self.a_ref._replace(inventory='e'*64),)},
                       {'retained':(self.a_ref._replace(manifest='d'*64),)},
                       {'retained':(self.a_ref._replace(digest=self.b_ref.digest),)}):
            with self.subTest(update=tuple(update)):
                census = {**self.census, **update}
                self.held_refusal(observe=lambda: census)

    def test_different_volume_and_changed_history_hold(self):
        original = self.a_ref.placement
        bad = self.a_ref._replace(placement={**original,'volumeUUID':original['volumeUUID'] ^ 1})
        self.held_refusal(observe=lambda: {**self.census, 'retained':(bad,)})
        changes = iter((self.census,{**self.census, 'unsettled':((self.b_ref,self.a_ref),)}))
        self.held_refusal(observe=lambda: next(changes))

    def test_unsettled_update_requires_both_authenticated_sides(self):
        for sides in ((self.a_ref,), (None,self.b_ref), (self.b_ref,None)):
            with self.subTest(sides=len(sides)):
                self.held_refusal(observe=lambda: {**self.census, 'unsettled':(sides,)})

    def test_unrelated_protected_digest_with_conflicting_identity_also_holds(self):
        different = self.b_ref._replace(manifest=C, placement={**self.b_ref.placement, 'manifestSHA256':C,
                                                              'digestFileID':17})
        self.held_refusal(observe=lambda: {**self.census, 'retained':(self.a_ref,different)})

    def test_authenticated_pre_runtime_selected_release_has_no_placement(self):
        legacy = self.b_ref._replace(digest=None, placement=None)
        self.assertEqual(self.inspect(observe=lambda: {**self.census,'selected':legacy})[2],self.target.stat().st_ino)
        self.held_refusal(observe=lambda: {**self.census,'selected':legacy._replace(placement=self.b_ref.placement)})

    def test_bad_descriptor_pin_missing_file_or_byte_change_refuse(self):
        self.pin = '0'*64
        self.held_refusal()
        self.pin = self.a_out['runtimeInventorySha256']
        self.description = encoded({**json.loads(self.description),'files':0})
        self.held_refusal()
        self.description = self.a.description.read_bytes()
        leaf = self.target/ASSEMBLY['INTERPRETER']
        leaf.chmod(0o755)
        leaf.write_bytes(b'X'*leaf.stat().st_size)
        leaf.chmod(0o555)
        self.held_refusal()
        leaf.parent.chmod(0o755)
        leaf.unlink()
        leaf.parent.chmod(0o555)
        self.held_refusal()

    def test_only_the_approved_login_and_private_runtime_parent_may_be_observed(self):
        self.parent.chmod(0o755)
        self.held_refusal()
        self.parent.chmod(0o700)
        # Both homes exist. Only the issuer's verified login-to-driver comparison can refuse.
        self.home = self.b.root
        self.held_refusal()

    def test_empty_or_unavailable_census_never_grants_reuse_even_with_correct_bytes(self):
        for observed in (None, {}, {'selected':None,'retained':(), 'unsettled':()},
                         {**self.census, 'retained':(self.a_ref,), 'unexpected':True}):
            with self.subTest(value=repr(observed)[:12]):
                self.held_refusal(observe=lambda: observed)


if __name__ == '__main__':
    unittest.main()
