"""Offline release assembly from pinned, already normalized runtime fixtures."""
import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from installer_issuer_runtime import ISSUER_APP
import installer_runtime_assembly as assembly
from installer_runtime_contents import decode_descriptor, project_runtime_rows
from native_installation import APPS, verify_update_package_form
from rollback_kit import digest, encoded, inventory, inventory_digest


RELEASE = 'fixture-runtime-release'
INTERPRETER = 'Python Bin/python3.12'
INTERPRETER_BYTES = bytes.fromhex('cffaedfe') + b'disposable Mach-O marker fixture\n'
SITE = 'lib/python3.12/site-packages'
PACKAGES = {'llguidance': '1.8.0', 'mlx': '0.32.4', 'mlx-lm': '0.32.2', 'transformers': '5.24.0'}


def write_file(path, data, mode=0o444):
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    path.write_bytes(data)
    path.chmod(mode)


def snapshot(root):
    paths = (root, *root.rglob('*'))
    return {
        str(path.relative_to(root)): (
            stat.S_IMODE(path.lstat().st_mode),
            os.readlink(path) if path.is_symlink() else None if path.is_dir() else path.read_bytes(),
        )
        for path in paths
    }


def restore_writable_directories(root):
    for directory, _, _ in os.walk(root, topdown=True, followlinks=False):
        Path(directory).chmod(0o700)


class BuildWorkspace:
    def __init__(self, test):
        temp = tempfile.TemporaryDirectory(prefix='zeroos-component-test-', dir='/private/tmp')
        test.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        test.addCleanup(restore_writable_directories, self.root)
        self.inputs = self.root/'inputs'
        self.runtime = self.inputs/'runtime'
        self.lock = self.inputs/'runtime-lock.json'
        self.package = self.root/'package'
        self.release = self.package/'releases'/RELEASE
        self.inventory = self.package/'release-inventory.json'
        self.shipped = self.release/'ai-runtime'
        self.description = self.release/'ai-runtime.json'
        for name in (*APPS, ISSUER_APP):
            (self.package/name).mkdir(mode=0o700, parents=True)
        self.release.mkdir(mode=0o700, parents=True)
        write_file(self.release/'product-fixture.txt', b'unchanged staged product bytes\n')
        write_file(self.runtime/INTERPRETER, INTERPRETER_BYTES, 0o555)
        write_file(self.runtime/SITE/'installed.py', b'# disposable installed module fixture\n')

        sources = []
        for distribution, version in {'python': '3.12.14', **PACKAGES}.items():
            suffix = 'tar.gz' if distribution == 'python' else 'whl'
            artifact = distribution+'-'+version+'.'+suffix
            contents = f'{distribution} {version} synthetic build input\n'.encode()
            write_file(self.inputs/'artifacts'/artifact, contents)
            original = distribution+'/LICENSE'
            shipped = 'notices/'+original
            notice = f'{distribution} {version} synthetic notice text\n'.encode()
            write_file(self.inputs/'notices'/original, notice)
            write_file(self.runtime/shipped, notice)
            sources.append({
                'name':distribution, 'version':version, 'artifact':artifact, 'sha256':digest(contents),
                'notices':[{'original':original, 'shipped':shipped, 'sha256':digest(notice),
                            'license':'MIT', 'source':'https://example.invalid/synthetic-source/'+distribution}],
            })
        for directory in (self.runtime, *self.runtime.rglob('*')):
            if directory.is_dir():
                directory.chmod(0o555)
        self.manifest = {
            'format':'zeroos-ai-runtime-build-lock', 'version':1, 'bytecode':'none',
            'descriptor':{'architecture':'arm64', 'minimumMacOS':'26.2', 'python':'3.12.14',
                          'layout':'plain', 'interpreter':INTERPRETER, 'sitePackages':SITE,
                          'parts':['mlx-core', 'structured-coding'], 'packages':PACKAGES,
                          'spaceMarginBytes':1024},
            'treeDigest':inventory_digest(inventory(self.runtime)),
            'sources':sorted(sources, key=lambda source:source['name']),
        }
        self.seal()

    def seal(self, raw=None):
        self.lock_pin = digest(raw if raw is not None else encoded(self.manifest))
        self.lock.unlink(missing_ok=True)
        write_file(self.lock, raw if raw is not None else encoded(self.manifest))

    def modify_runtime_leaf(self, relative, contents=None, *, mode=0o444):
        path = self.runtime/relative
        parents = [parent for parent in path.parents if parent.is_relative_to(self.runtime)]
        for parent in reversed(parents):
            parent.mkdir(mode=0o700, exist_ok=True)
            parent.chmod(0o700)
        try:
            path.unlink(missing_ok=True)
            if contents is not None:
                write_file(path, contents, mode)
        finally:
            for parent in parents:
                parent.chmod(0o555)
        self.manifest['treeDigest'] = inventory_digest(inventory(self.runtime))
        self.seal()

    def assemble(self, release=RELEASE, pin=None):
        return assembly.assemble_runtime(self.root, release, self.lock_pin if pin is None else pin)


class AssemblyTests(unittest.TestCase):
    def setUp(self):
        self.fixture = BuildWorkspace(self)

    def check_refused(self, fixture=None, **options):
        fixture = self.fixture if fixture is None else fixture
        before = snapshot(fixture.root)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            fixture.assemble(**options)
        self.assertEqual(snapshot(fixture.root), before)

    def check_assembled(self, fixture, rows=None, *, interpreter=INTERPRETER):
        inputs = snapshot(fixture.inputs)
        rows = inventory(fixture.runtime) if rows is None else rows
        outcome = fixture.assemble()
        self.assertEqual(snapshot(fixture.inputs), inputs)
        self.assertEqual(inventory(fixture.shipped), rows)
        raw_description = fixture.description.read_bytes()
        descriptor = decode_descriptor(raw_description, rows)
        regular = [row for row in rows if row['type'] == 'file']
        self.assertEqual(descriptor, {
            **fixture.manifest['descriptor'], 'format':'zeroos-ai-runtime', 'version':1,
            'contentDigest':fixture.manifest['treeDigest'], 'installedDigest':fixture.manifest['treeDigest'],
            'files':len(regular), 'bytes':sum(row['bytes'] for row in regular),
        })
        self.assertEqual(raw_description, encoded(descriptor))
        release_rows = inventory(fixture.release)
        raw_inventory = fixture.inventory.read_bytes()
        release_proof = {'schema':1, 'files':release_rows, 'digest':inventory_digest(release_rows)}
        self.assertEqual(raw_inventory, (json.dumps(release_proof, sort_keys=True, indent=2)+'\n').encode())
        self.assertEqual(outcome, {
            'contentDigest':fixture.manifest['treeDigest'], 'installedDigest':fixture.manifest['treeDigest'],
            'runtimeInventorySha256':digest(raw_inventory),
            'machO':[{'path':interpreter, 'role':'interpreter', 'sha256':digest(INTERPRETER_BYTES)}],
        })
        self.assertEqual(project_runtime_rows(json.loads(raw_inventory)['files']), rows)
        self.assertEqual((fixture.release/'product-fixture.txt').read_bytes(), b'unchanged staged product bytes\n')
        return raw_description, raw_inventory

    def test_publishes_exact_runtime_and_canonical_release_evidence(self):
        self.check_assembled(self.fixture)
        manifest = {'releaseID':RELEASE, 'cutover':{}}
        write_file(self.fixture.package/'installation-package.json', encoded(manifest))
        verify_update_package_form(self.fixture.package, manifest)
        self.assertEqual(len(tuple(self.fixture.package.iterdir())), 6)

    def test_two_distinct_build_prefixes_produce_identical_bytes(self):
        other = BuildWorkspace(self)
        self.assertNotEqual(self.fixture.root, other.root)
        self.assertEqual(self.check_assembled(self.fixture), self.check_assembled(other))

    def test_venv_alias_keeps_exact_link_mode_and_resolved_interpreter_role(self):
        fixture = self.fixture
        entry = 'bin/python3.12'
        alias = fixture.runtime/'bin/python'
        fixture.modify_runtime_leaf(INTERPRETER)
        fixture.modify_runtime_leaf(entry, INTERPRETER_BYTES, mode=0o555)
        alias.parent.chmod(0o700)
        try:
            alias.symlink_to('python3.12')
            os.lchmod(alias, 0o777)
        finally:
            alias.parent.chmod(0o555)
        fixture.manifest['descriptor'].update(layout='venv', interpreter='bin/python')
        fixture.manifest['treeDigest'] = inventory_digest(inventory(fixture.runtime))
        fixture.seal()
        old_mask = os.umask(0o077)
        try:
            self.check_assembled(fixture, interpreter=entry)
        finally:
            os.umask(old_mask)
        installed = fixture.shipped/'bin/python'
        self.assertEqual(os.readlink(installed), 'python3.12')
        self.assertEqual(stat.S_IMODE(installed.lstat().st_mode), 0o777)
        self.assertEqual(installed.resolve(strict=True), fixture.shipped/entry)

    def test_refuses_replaced_publication_directory_without_writing_to_either_directory(self):
        fixture = self.fixture
        temp = tempfile.TemporaryDirectory(prefix='zeroos-component-test-', dir='/private/tmp')
        self.addCleanup(temp.cleanup)
        outside = Path(temp.name)
        self.addCleanup(restore_writable_directories, outside)
        target, detached = outside/'sentinel', outside/'detached'
        target.mkdir(mode=0o700)
        write_file(target/'unchanged', b'disposable outside sentinel\n')
        untouched_target = snapshot(target)
        untouched_release = snapshot(fixture.release)
        verify = assembly._verify_build_inputs

        def replace_release(*args, **kwargs):
            verify(*args, **kwargs)
            fixture.release.rename(detached)
            fixture.release.symlink_to(target, target_is_directory=True)

        refused = False
        with patch.object(assembly, '_verify_build_inputs', side_effect=replace_release) as replaced:
            try:
                fixture.assemble()
            except (ValueError, RuntimeError, OSError):
                refused = True
            finally:
                replaced.assert_called_once()
                self.assertTrue(fixture.release.is_symlink())
                try:
                    self.assertEqual(snapshot(target), untouched_target)
                    self.assertEqual(snapshot(detached), untouched_release)
                    self.assertFalse(fixture.inventory.exists())
                finally:
                    fixture.release.unlink()
                    detached.rename(fixture.release)
        self.assertTrue(refused)

    def test_refuses_untrusted_lock_pin_and_release_path(self):
        self.check_refused(pin='0'*64)
        self.check_refused(release='../escape')

    def test_refuses_noncanonical_duplicate_and_unknown_lock_keys(self):
        fixture = self.fixture
        canonical = encoded(fixture.manifest)
        unexpected = {**fixture.manifest, 'unexpected':True}
        for raw in (b' '+canonical, b'{"version":1,'+canonical[1:], encoded(unexpected)):
            with self.subTest(raw=raw[:28]):
                fixture.seal(raw)
                self.check_refused()

    def test_refuses_changed_artifact_bytes_and_untrusted_artifact_path(self):
        fixture = self.fixture
        first = fixture.manifest['sources'][0]
        artifact = fixture.inputs/'artifacts'/first['artifact']
        expected = artifact.read_bytes()
        artifact.unlink()
        write_file(artifact, b'not the hashed artifact\n')
        self.check_refused()
        artifact.unlink()
        write_file(artifact, expected)
        original = first['artifact']
        first['artifact'] = '../artifacts/'+original
        fixture.seal()
        self.check_refused()

    def test_refuses_pinned_artifact_mtime_change_during_measurement(self):
        fixture = self.fixture
        source = fixture.manifest['sources'][0]
        artifact = fixture.inputs/'artifacts'/source['artifact']
        initial = artifact.stat()
        changed_mtime = initial.st_mtime_ns - 2_000_000_000
        measure = assembly._measure
        changed = []

        def observe(stream, size, destination=None):
            if not os.path.samestat(os.fstat(stream.fileno()), initial):
                return measure(stream, size, destination)

            def read(amount):
                chunk = stream.read(amount)
                if chunk and not changed:
                    os.utime(artifact, ns=(initial.st_atime_ns, changed_mtime))
                    changed.append(artifact.stat().st_mtime_ns)
                return chunk

            return measure(SimpleNamespace(read=read), size, destination)

        before = snapshot(fixture.root)
        with patch.object(assembly, '_measure', side_effect=observe):
            with self.assertRaisesRegex(assembly.RuntimeContentsError, 'Runtime file changed during assembly'):
                fixture.assemble()
        self.assertEqual(changed, [changed_mtime])
        self.assertEqual(digest(artifact.read_bytes()), source['sha256'])
        self.assertEqual(snapshot(fixture.root), before)

    def test_refuses_foreign_artifact_link_with_the_same_bytes(self):
        fixture = self.fixture
        first = fixture.manifest['sources'][0]
        artifact = fixture.inputs/'artifacts'/first['artifact']
        same_bytes = fixture.root/'same-artifact'
        artifact.rename(same_bytes)
        artifact.symlink_to(same_bytes)
        self.check_refused()

    def test_refuses_removed_and_changed_input_notices(self):
        fixture = self.fixture
        notice = fixture.manifest['sources'][0]['notices'][0]
        original = fixture.inputs/'notices'/notice['original']
        original.unlink()
        self.check_refused()
        write_file(original, b'substituted notice with no matching proof\n')
        self.check_refused()

    def test_refuses_removed_and_changed_shipped_notices_even_with_recomputed_tree_pin(self):
        fixture = self.fixture
        notice = fixture.manifest['sources'][0]['notices'][0]
        fixture.modify_runtime_leaf(notice['shipped'])
        self.check_refused()
        fixture.modify_runtime_leaf(notice['shipped'], b'wrong notice in the runtime proof\n')
        self.check_refused()

    def test_refuses_hardlinked_runtime_bytes_with_a_matching_tree_pin(self):
        fixture = self.fixture
        original = fixture.runtime/SITE/'installed.py'
        os.link(original, fixture.root/'unowned-python-link')
        self.check_refused()

    def test_refuses_unnormalized_mode_pin_and_nonexecutable_interpreter(self):
        fixture = self.fixture
        fixture.modify_runtime_leaf(SITE+'/installed.py', b'writable runtime fixture\n', mode=0o644)
        self.check_refused()
        fixture.modify_runtime_leaf(SITE+'/installed.py', b'normalized runtime fixture\n')
        fixture.modify_runtime_leaf(INTERPRETER, b'nonexecutable runtime entry\n')
        self.check_refused()

    def test_normalizes_working_modes_to_the_independent_tree_pin(self):
        fixture = self.fixture
        normalized = inventory(fixture.runtime)
        fixture.runtime.chmod(0o755)
        (fixture.runtime/'Python Bin').chmod(0o755)
        (fixture.runtime/INTERPRETER).chmod(0o755)
        (fixture.runtime/SITE/'installed.py').chmod(0o644)
        self.check_assembled(fixture, normalized)

    def test_refuses_model_weight_entries_even_with_recomputed_tree_pin(self):
        for relative in ('weights.safetensors', 'weights.gguf'):
            with self.subTest(relative=relative):
                fixture = BuildWorkspace(self)
                fixture.modify_runtime_leaf(relative, b'inert excluded file fixture\n')
                self.check_refused(fixture)

    def test_refuses_unstripped_wheels_bytecode_and_nested_python_app(self):
        for relative in ('unused.whl', SITE+'/cache.pyc', 'Python.app/Contents/Info.plist',
                         SITE+'/typer/.agents/skills/typer/SKILL.md', SITE+'/.Vite/test.json'):
            with self.subTest(relative=relative):
                fixture = BuildWorkspace(self)
                fixture.modify_runtime_leaf(relative, b'unstripped build fixture\n')
                self.check_refused(fixture)

    def test_dangling_shell_link_leaves_no_publication_and_corrected_retry_works(self):
        fixture = self.fixture
        dangling = fixture.release/'dangling-shell-link'
        dangling.symlink_to('absent-shell-target')
        self.check_refused()
        self.assertFalse(any(path.exists() for path in (fixture.shipped, fixture.description, fixture.inventory)))
        dangling.unlink()
        self.check_assembled(fixture)

    def test_inventory_size_refusal_leaves_no_publication_and_corrected_retry_works(self):
        fixture = self.fixture
        # A small temporary limit reaches the real whole-release size check.
        with patch.object(assembly, '_INVENTORY_LIMIT', 8):
            self.check_refused()
        self.assertFalse(any(path.exists() for path in (fixture.shipped, fixture.description, fixture.inventory)))
        self.check_assembled(fixture)

    def test_refuses_each_existing_publication_slot_without_overwriting(self):
        for column in ('description', 'inventory', 'shipped'):
            with self.subTest(existing=column):
                fixture = BuildWorkspace(self)
                path = getattr(fixture, column)
                if column == 'shipped':
                    write_file(path/'custody-marker', b'preserve this existing tree\n')
                else:
                    write_file(path, b'preserve these existing bytes\n')
                self.check_refused(fixture)

    def test_refuses_nonprivate_workspaces_and_redirected_inputs(self):
        fixture = self.fixture
        fixture.root.chmod(0o755)
        self.check_refused()
        fixture.root.chmod(0o700)
        relocated = fixture.root/'redirected'
        fixture.inputs.rename(relocated)
        fixture.inputs.symlink_to(relocated, target_is_directory=True)
        self.check_refused()


if __name__ == '__main__':
    unittest.main()
