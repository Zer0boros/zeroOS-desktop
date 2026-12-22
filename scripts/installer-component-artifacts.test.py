"""Only synthetic release inventories and artifacts. No build, mount, install or fetch."""
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

from desktop_release import write_release_inventory
import installer_component_artifacts as artifacts
import installer_owned_python as owned


def digest(data):
    return hashlib.sha256(data).hexdigest()


class ComponentArtifactTest(unittest.TestCase):
    def setUp(self):
        scratch=tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root=Path(scratch.name).resolve()
        self.release=self.root/'release'
        self.release.mkdir()
        self.proof=self.root/'release.inventory.json'
        self.stage=self.root/'private'
        self.stage.mkdir(mode=0o700)
        self.payload=b'disposable pinned DMG byte fixture\n'
        self.image=self.root/'owner-selected.dmg'
        self.image.write_bytes(self.payload)
        self.omlx_path=self.release/artifacts.COMPONENT_PINS['omlx']
        self.omlx_path.parent.mkdir(parents=True)
        self.omlx={'schema':2,'platform':'darwin','arch':'arm64','version':'0.8.2',
                   'bundleIdentifier':'app.omlx','codeDirectoryHash':'f'*40,
                   'infoSha256':'a'*64,'codeResourcesSha256':'b'*64,'codeResourcesBytes':123,
                   'interpreter':'Python/cpython-3.11/bin/python3.11',
                   'artifact':'approved-oMLX-0.8.2.dmg','artifactSha256':digest(self.payload)}
        self.pin_sha=self.seal(self.omlx_path,self.omlx)

    def seal(self,path,value):
        path.write_text(json.dumps(value))
        write_release_inventory(self.release,self.proof)
        return digest(self.proof.read_bytes())

    def wheels(self):
        folder=self.root/'wheelhouse'
        folder.mkdir()
        versions={'mlx':'0.32.4','mlx-lm':'0.32.2','transformers':'5.7.0'}
        wheels=[]
        for package,version in versions.items():
            filename=package.replace('-','_')+'-'+version+'-py3-none-any.whl'
            data=filename.encode()
            (folder/filename).write_bytes(data)
            wheels.append({'name':filename,'sha256':digest(data),'bytes':len(data),
                           'distribution':package,'version':version})
        pin={'schema':1,'platform':'darwin','arch':'arm64','version':'0.32.4',
             'python':{'version':'3.12.4','sha256':'a'*64},'wheels':wheels}
        return folder,pin

    def test_dmgs_require_both_signed_inventory_and_exact_artifact(self):
        accepted=artifacts.load_component_pin(self.release,self.pin_sha,'omlx')
        result=artifacts.stage_approved_component(accepted,self.image,self.stage,installed_version='0.8.1')
        copied=result/accepted.artifacts[0].name
        self.assertEqual(copied.read_bytes(),self.payload)
        self.assertEqual(stat.S_IMODE(copied.stat().st_mode),0o400)
        self.assertEqual(stat.S_IMODE(result.stat().st_mode),0o700)
        self.assertNotEqual(self.image.stat().st_ino,copied.stat().st_ino)
        self.assertEqual((accepted.app_bundle_id,accepted.app_cdhash),('app.omlx','f'*40))

    def test_tampered_pin_refuses_even_when_new_fingerprint_is_self_consistent(self):
        revised={**self.omlx,'artifactSha256':digest(b'tampered')}
        self.seal(self.omlx_path,revised)
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'fingerprint'):
            artifacts.load_component_pin(self.release,self.pin_sha,'omlx')

    def test_tampered_component_file_refuses_before_making_staging_folder(self):
        pin=artifacts.load_component_pin(self.release,self.pin_sha,'omlx')
        self.image.write_bytes(b'other image')
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'approved component'):
            artifacts.stage_approved_component(pin,self.image,self.stage)
        self.assertFalse(list(self.stage.iterdir()))

    def test_symlink_fifo_and_hardlink_are_never_valid_component_sources(self):
        linked=self.root/'link.dmg'
        fifo=self.root/'fifo.dmg'
        hardlink=self.root/'hard.dmg'
        linked.symlink_to(self.image)
        os.mkfifo(fifo)
        os.link(self.image,hardlink)
        pin=artifacts.load_component_pin(self.release,self.pin_sha,'omlx')
        for path in (linked,fifo,hardlink):
            with self.subTest(name=path.name), self.assertRaises(artifacts.ComponentArtifactError):
                artifacts.stage_approved_component(pin,path,self.stage)
        self.assertFalse(list(self.stage.iterdir()))

    def test_newer_version_cannot_be_replaced_and_bad_pins_are_refused(self):
        pin=artifacts.load_component_pin(self.release,self.pin_sha,'omlx')
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'newer'):
            artifacts.stage_approved_component(pin,self.image,self.stage,installed_version='0.10.0')
        for field,value in (('platform','linux'),('arch','x64'),('artifact','../escape.dmg'),
                            ('version','0.8.2-dev'),('schema',True),('codeDirectoryHash','a'*39)):
            changed={**self.omlx,field:value}
            pin_sha=self.seal(self.omlx_path,changed)
            with self.subTest(field=field), self.assertRaises(artifacts.ComponentArtifactError):
                artifacts.load_component_pin(self.release,pin_sha,'omlx')
        self.assertFalse(list(self.stage.iterdir()))

    def test_read_detects_same_name_replacement_and_never_returns_changed_descriptor(self):
        copy=self.root/'swap'
        copy.write_bytes(self.payload)
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'changed'):
            with artifacts.stable_file(self.image,artifacts.MAX_ARTIFACT_BYTES) as (source,size):
                self.assertEqual(source.read(size),self.payload)
                os.replace(copy,self.image)

    def test_second_read_reverifies_before_returning_an_approved_stage(self):
        pin=artifacts.load_component_pin(self.release,self.pin_sha,'omlx')
        actual=artifacts.hash_artifact
        def change(path,*,expected_size=None,destination=None):
            if destination is not None:
                path.write_bytes(b'changed later')
            return actual(path,expected_size=expected_size,destination=destination)
        with patch.object(artifacts,'hash_artifact',side_effect=change):
            with self.assertRaisesRegex(artifacts.ComponentArtifactError,'changed before staging'):
                artifacts.stage_approved_component(pin,self.image,self.stage)
        self.assertEqual(len(list(self.stage.iterdir())),1)
        self.assertEqual(list(self.stage.iterdir())[0].stat().st_mode&0o777,0o700)

    def test_replaced_staging_parent_never_receives_component_bytes(self):
        pin = artifacts.load_component_pin(self.release, self.pin_sha, 'omlx')
        old_parent = self.root/'staging-retained'
        other = self.root/'other'
        other.mkdir(mode=0o700)
        actual = artifacts.hash_artifact
        def relocate(path, *, expected_size=None, destination=None):
            self.stage.rename(old_parent)
            self.stage.symlink_to(other, target_is_directory=True)
            return actual(path, expected_size=expected_size, destination=destination)
        with patch.object(artifacts, 'hash_artifact', side_effect=relocate):
            with self.assertRaisesRegex(artifacts.ComponentArtifactError, 'staging folder changed'):
                artifacts.stage_approved_component(pin, self.image, self.stage)
        self.assertFalse(list(other.iterdir()))
        self.assertFalse(list(old_parent.iterdir()))

    def test_mlx_only_accepts_exact_pinned_wheel_set_without_running_it(self):
        folder,wheels=self.wheels()
        pin_sha=self.seal(self.release/artifacts.COMPONENT_PINS['mlx'],wheels)
        pin=artifacts.load_component_pin(self.release,pin_sha,'mlx')
        staged=artifacts.stage_approved_component(pin,folder,self.stage)
        self.assertEqual({entry.name for entry in staged.iterdir()},{item['name'] for item in wheels['wheels']})
        self.assertEqual((pin.python_version,pin.python_sha256),('3.12.4','a'*64))
        for artifact in pin.artifacts:
            self.assertEqual(digest((staged/artifact.name).read_bytes()),artifact.sha256)
        (folder/'not-approved.whl').write_bytes(b'other wheel')
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'exact approved wheel folder'):
            artifacts.stage_approved_component(pin,folder,self.stage)
        (folder/'not-approved.whl').unlink()
        (folder/pin.artifacts[0].name).unlink()
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'exact approved wheel folder'):
            artifacts.stage_approved_component(pin,folder,self.stage)

    def test_mlx_refuses_unshipped_duplicate_or_wrong_wheel_pins(self):
        with self.assertRaisesRegex(artifacts.ComponentArtifactError,'no approved offline file'):
            artifacts.load_component_pin(self.release,self.pin_sha,'mlx')
        _,wheels=self.wheels()
        path=self.release/artifacts.COMPONENT_PINS['mlx']
        for invalid in ({**wheels,'version':'0.33.0'},
                        {**wheels,'wheels':wheels['wheels'][:1]},
                        {**wheels,'wheels':wheels['wheels']+[wheels['wheels'][0]]}):
            with self.assertRaises(artifacts.ComponentArtifactError):
                artifacts.load_component_pin(self.release,self.seal(path,invalid),'mlx')


    def test_mlx_seals_the_entire_owned_base_and_copies_it_without_stage_inputs(self):
        _,wheels=self.wheels()
        wheels['python']={'version':owned.VERSION,'sha256':owned.ORIGINAL_BINARY_SHA}
        area=self.release/owned.RELEASE_AREA
        python=area/owned.EXECUTABLE
        python.parent.mkdir(parents=True)
        python.write_bytes(b'owner fixture executable')
        python.chmod(0o755)
        stdlib=area/'stdlib.txt'
        stdlib.write_text('approved')
        pin_sha=self.seal(self.release/artifacts.COMPONENT_PINS['mlx'],wheels)
        candidate=self.root/'new-runtime'
        candidate.mkdir(mode=0o700)
        with patch.object(owned,'_input_snapshot',side_effect=AssertionError('Runtime read the assembly inputs')):
            pin=artifacts.load_component_pin(self.release,pin_sha,'mlx')
            self.assertEqual(pin.owned_python.root,area)
            self.assertEqual(owned.copy_owned_python(pin.owned_python,candidate),candidate/owned.CANDIDATE_AREA/owned.EXECUTABLE)
            stdlib.write_text('changed')
            with self.assertRaises(artifacts.ComponentArtifactError):
                artifacts.load_component_pin(self.release,pin_sha,'mlx')
            with self.assertRaises(owned.OwnedPythonError):
                owned.verify_owned_python(pin.owned_python)
        self.assertEqual((candidate/owned.CANDIDATE_AREA/'stdlib.txt').read_text(),'approved')

    def test_venv_accepts_only_exact_contained_python_aliases(self):
        candidate=self.root/'new-runtime'
        expected=candidate/owned.CANDIDATE_AREA/owned.EXECUTABLE
        expected.parent.mkdir(parents=True)
        expected.write_bytes(b'owner fixture executable')
        expected.chmod(0o755)
        binary=candidate/'bin'
        binary.mkdir()
        (binary/'python').symlink_to('python3.12')
        (binary/'python3').symlink_to('python3.12')
        (binary/'python3.12').symlink_to(expected)
        links=owned.make_venv_links_relative(candidate,expected)
        self.assertEqual(links['bin/python3.12'],'../'+(Path(owned.CANDIDATE_AREA)/owned.EXECUTABLE).as_posix())
        self.assertEqual((binary/'python').resolve(strict=True),expected)
        self.assertEqual(owned.validated_venv_links(candidate),links)
        (binary/'python').unlink()
        (binary/'python').symlink_to(self.image)
        with self.assertRaises(owned.OwnedPythonError):
            owned.validated_venv_links(candidate)

    def test_owned_python_assembly_refuses_other_paths_before_inspecting_inputs(self):
        with patch.object(owned,'_input_snapshot',side_effect=AssertionError('Read assembly inputs for an invalid scope')):
            with self.assertRaises(owned.OwnedPythonError):
                owned.stage_owned_python(self.release,owned.VERSION,owned.ORIGINAL_BINARY_SHA)


if __name__=='__main__':
    unittest.main()
