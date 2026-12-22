"""S4 contract fixtures. Selectors and consumers below are test doubles, never product wiring."""
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile
import unittest
from unittest.mock import Mock, patch

from desktop_release import release_inventory_bytes, write_release_inventory
from installer_runtime_assembly import assemble_runtime
from installer_runtime_contents import DESCRIPTOR, MAX_DESCRIPTOR, RuntimeContentsError, project_runtime_rows, verified_descriptor
from rollback_kit import encoded, inventory, inventory_digest
from zeroos_doctor import proof_rows


SUPPORT = Path('Library/Application Support/zeroOS')
PROOF_LIMIT = 16*1024*1024
SITE = 'lib/python3.12/site-packages'
RELEASE = 'fixture-selected-release'


class FixtureRefusal(ValueError):
    pass


@dataclass(frozen=True)
class FixtureAuthority:
    home: Path
    release: str
    inventory_pin: str
    may_use_legacy_release: bool = False


@dataclass(frozen=True)
class FixtureChoice:
    path: Path
    target: Path
    identity: tuple
    part: str
    site: Path
    capabilities: tuple


def read_at_most(path, limit):
    if path.resolve(strict=True) != path or not path.is_file():
        raise FixtureRefusal('unverified-runtime')
    with path.open('rb') as handle:
        raw = handle.read(limit+1)
    if len(raw) > limit:
        raise FixtureRefusal('unverified-runtime')
    return raw


def observed_name(path):
    entry = path.lstat()
    return (entry.st_dev, entry.st_ino, entry.st_mode, entry.st_size, entry.st_mtime_ns)


def observe_choice(path, site, part, capabilities=()):
    target = path.resolve(strict=True)
    return FixtureChoice(path, target, (observed_name(path), observed_name(target)), part, site, capabilities)


class FixtureConsumer:
    def __init__(self, authority):
        self.authority = authority

    def anchored_rows(self):
        store = self.authority.home/SUPPORT/'releases'
        raw = read_at_most(store/(self.authority.release+'.inventory.json'), PROOF_LIMIT)
        if sha256(raw).hexdigest() != self.authority.inventory_pin:
            raise FixtureRefusal('unverified-inventory')
        return store/self.authority.release, list(proof_rows(raw).values())

    def shipped(self):
        try:
            release, rows = self.anchored_rows()
            path = release/DESCRIPTOR
            names = tuple(row['path'] for row in rows)
            if DESCRIPTOR not in names and not any(name == 'ai-runtime' or name.startswith('ai-runtime/') for name in names):
                if self.authority.may_use_legacy_release and not os.path.lexists(path):
                    raise FixtureRefusal('shipped-runtime-not-declared')
            if os.path.lexists(release/'ai-runtime'):
                raise FixtureRefusal('unverified-runtime')
            descriptor = verified_descriptor(read_at_most(path, MAX_DESCRIPTOR), rows)
            runtime = self.authority.home/SUPPORT/'runtimes/mlx'/descriptor['installedDigest']
            if not os.path.lexists(runtime):
                raise FixtureRefusal('shipped-runtime-not-installed')
            if runtime.resolve(strict=True) != runtime or not runtime.is_dir():
                raise FixtureRefusal('unverified-runtime')
            by_path = {row['path']: row for row in project_runtime_rows(rows)}
            name = runtime/descriptor['interpreter']
            path = name
            while by_path[path.relative_to(runtime).as_posix()]['type'] == 'symlink':
                target = os.readlink(path)
                if target != by_path[path.relative_to(runtime).as_posix()]['target']:
                    raise FixtureRefusal('unverified-runtime')
                path = Path(os.path.normpath(path.parent/target))
            row = by_path[path.relative_to(runtime).as_posix()]
            raw = read_at_most(path, row['bytes'])
            if (path.stat().st_mode & 0o777 != row['mode'] or len(raw) != row['bytes']
                    or sha256(raw).hexdigest() != row['sha256'] or name.resolve(strict=True) != path):
                raise FixtureRefusal('unverified-runtime')
            site = runtime/descriptor['sitePackages']
            if site.resolve(strict=True) != site or not site.is_dir():
                raise FixtureRefusal('unverified-runtime')
            return observe_choice(name, site, 'shipped', tuple(descriptor['parts']))
        except FixtureRefusal:
            raise
        except RuntimeContentsError as failure:
            reason = ('shipped-runtime-unsupported' if str(failure) == 'Unsupported AI runtime descriptor.'
                      else 'unverified-runtime')
            raise FixtureRefusal(reason) from None
        except (OSError, KeyError, ValueError):
            raise FixtureRefusal('unverified-runtime') from None

    def applicable_legacy(self, lane, *, selected=None, environment_home=None, colocated=None):
        if selected is not None:
            return selected/'runtime/mlx'
        if lane == 'recall' and colocated is not None and (colocated/'bin/python').exists():
            return colocated
        if not environment_home or not Path(environment_home).is_absolute():
            raise FixtureRefusal('legacy-root-unconfigured')
        return Path(environment_home)/'ZeroOS/runtime/mlx'

    def select_interpreter(self, lane, **legacy):
        root = self.applicable_legacy(lane, **legacy)
        try:
            # Fixture no-follow observation of every existing ancestor before a missing leaf is trusted.
            for parent in reversed(root.parents):
                try:
                    ancestor = parent.lstat()
                except FileNotFoundError:
                    break
                if not stat.S_ISDIR(ancestor.st_mode) or parent.resolve(strict=True) != parent:
                    raise FixtureRefusal('legacy-unavailable')
            try:
                entry = root.lstat()
            except FileNotFoundError:
                pass
            else:
                if not root.is_dir():
                    raise FixtureRefusal('legacy-unavailable')
                if any(root.iterdir()) or stat.S_ISLNK(entry.st_mode):
                    python = root/'bin/python'
                    if not python.is_file() or python.stat().st_mode & 0o111 == 0:
                        raise FixtureRefusal('legacy-interpreter-unavailable')
                    return observe_choice(python, root/SITE, 'legacy')
        except OSError:
            raise FixtureRefusal('legacy-unavailable') from None
        return self.shipped()

    def select(self, lane, *, model_present=True, **legacy):
        choice = self.select_interpreter(lane, **legacy)
        if lane == 'recall' and choice.part == 'shipped' and 'recall' not in choice.capabilities:
            raise FixtureRefusal('recall-part-missing')
        if not model_present:
            raise FixtureRefusal('model-missing')
        return choice

    def spawn_after_probe(self, lane, probe, spawn, **selection):
        choice = self.select(lane, **selection)
        probe(choice.path)
        if self.select(lane, **selection) != choice:
            raise FixtureRefusal('selection-changed')
        spawn(choice.path)

    def dependencies(self, lane='chat', **selection):
        # Placement observes interpreter paths independently of model readiness and optional parts.
        selection.pop('model_present', None)
        choice = self.select_interpreter(lane, **selection)
        return (choice.path, choice.target) if choice.target != choice.path else (choice.path,)

    def observed_settings(self, choice, distribution):
        release, rows = self.anchored_rows()
        approved = verified_descriptor(read_at_most(release/DESCRIPTOR, MAX_DESCRIPTOR), rows)['packages'][distribution]
        if choice.part == 'legacy' and not (choice.path.parent.parent/'pyvenv.cfg').is_file():
            return approved, None, 'unknown'
        locators = sorted(choice.site.glob(distribution+'-*.dist-info/METADATA'))
        if len(locators) != 1:
            return approved, None, 'unknown'
        try:
            lines = read_at_most(locators[0], 4096).decode('utf-8').splitlines()
            versions = [line.removeprefix('Version: ') for line in lines if line.startswith('Version: ')]
        except (OSError, FixtureRefusal, UnicodeError):
            return approved, None, 'unknown'
        observed = versions[0] if len(versions) == 1 and versions[0] else None
        return approved, observed, 'unknown' if observed is None else 'matches' if observed == approved else 'differs'


class RuntimeConsumerFixtureTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-component-test-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.home = self.root/'verified-home'
        self.selected = self.root/'selected-workspace'
        self.env_home = self.root/'other-home'
        for folder in (self.home, self.selected, self.env_home):
            folder.mkdir()
        self.release = self.home/SUPPORT/'releases'/RELEASE
        self.proof = self.release.with_suffix('.inventory.json')
        self.package = self.root/'package'/'releases'/RELEASE
        self.runtime = None

    @staticmethod
    def write(path, content, mode=0o444):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        path.chmod(mode)

    def assemble(self, *, parts=('text',), layout='plain', version=1):
        self.package.mkdir(parents=True)
        self.write(self.package/'release-shell-fixture', b'unchanged synthetic release shell')
        inputs = self.root/'inputs'
        prepared = inputs/'runtime'
        executable = prepared/('bin/python3.12' if layout == 'plain' else 'owned/bin/python3.12')
        self.write(executable, bytes.fromhex('cffaedfe')+b'fixture executable sentinel, never run', 0o555)
        if layout == 'venv':
            (prepared/'bin').mkdir()
            alias = prepared/'bin/python'
            alias.symlink_to('../owned/bin/python3.12')
            os.chmod(alias, 0o777, follow_symlinks=False)
            self.write(prepared/'pyvenv.cfg', b'fixture owned base metadata\n')
        self.write(prepared/SITE/'mlx-0.31.dist-info/METADATA', b'Name: mlx\nVersion: 0.31\n')
        sources = []
        for name, approved_version in (('mlx', '0.31'), ('python', '3.12.11')):
            artifact = f'{name}-{approved_version}.fixture'
            contents = f'{name} {approved_version} synthetic artifact\n'.encode()
            notice = f'{name} {approved_version} synthetic notice\n'.encode()
            original = name+'/LICENSE'
            shipped = 'notices/'+original
            self.write(inputs/'artifacts'/artifact, contents)
            self.write(inputs/'notices'/original, notice)
            self.write(prepared/shipped, notice)
            sources.append({'name': name, 'version': approved_version, 'artifact': artifact,
                            'sha256': sha256(contents).hexdigest(),
                            'notices': [{'original': original, 'shipped': shipped, 'license': 'MIT',
                                         'sha256': sha256(notice).hexdigest(),
                                         'source': 'https://example.invalid/fixture/'+name}]})
        for folder in (prepared, *(path for path in prepared.rglob('*') if path.is_dir())):
            folder.chmod(0o555)
        self.addCleanup(self.make_removable, prepared)
        rows = inventory(prepared)
        interpreter = 'bin/python3.12' if layout == 'plain' else 'bin/python'
        lock = encoded({'format': 'zeroos-ai-runtime-build-lock', 'version': 1, 'bytecode': 'none',
                        'treeDigest': inventory_digest(rows), 'sources': sources,
                        'descriptor': {'architecture': 'arm64', 'minimumMacOS': '26.2', 'python': '3.12.11',
                                       'layout': layout, 'interpreter': interpreter, 'sitePackages': SITE,
                                       'parts': list(parts), 'packages': {'mlx': '0.31'}, 'spaceMarginBytes': 0}})
        self.write(inputs/'runtime-lock.json', lock)
        emitted = assemble_runtime(self.root, RELEASE, sha256(lock).hexdigest())
        self.addCleanup(self.make_removable, self.package)
        source_proof = self.root/'package'/'release-inventory.json'
        inventory_bytes = source_proof.read_bytes()
        self.assertEqual(sha256(inventory_bytes).hexdigest(), emitted['runtimeInventorySha256'])
        release_rows = list(proof_rows(inventory_bytes).values())
        raw = (self.package/DESCRIPTOR).read_bytes()
        descriptor = verified_descriptor(raw, release_rows)
        self.assertEqual(descriptor['installedDigest'], emitted['installedDigest'])
        self.assertEqual(project_runtime_rows(release_rows), rows)
        self.release.mkdir(parents=True)
        shutil.copyfile(source_proof, self.proof)
        shutil.copy2(self.package/DESCRIPTOR, self.release/DESCRIPTOR)
        shutil.copy2(self.package/'release-shell-fixture', self.release/'release-shell-fixture')
        self.assertEqual(self.proof.read_bytes(), inventory_bytes)
        self.assertEqual(inventory(self.release), [row for row in release_rows
                                                 if not (row['path'] == 'ai-runtime'
                                                         or row['path'].startswith('ai-runtime/'))])
        if version != 1:
            self.write(self.release/DESCRIPTOR, encoded({**json.loads(raw), 'version': version}), 0o644)
            changed = next(row for row in inventory(self.release) if row['path'] == DESCRIPTOR)
            self.proof.write_bytes(release_inventory_bytes([changed if row['path'] == DESCRIPTOR else row
                                                           for row in release_rows]))
        self.runtime = self.home/SUPPORT/'runtimes/mlx'/emitted['installedDigest']
        self.runtime.parent.mkdir(parents=True)
        shutil.copytree(self.package/'ai-runtime', self.runtime, symlinks=True)
        self.addCleanup(self.make_removable, self.runtime)
        self.assertEqual(inventory(self.runtime), rows)
        return self.authority()

    @staticmethod
    def make_removable(path):
        if path.is_dir() and not path.is_symlink():
            for folder in (path, *(child for child in path.rglob('*') if child.is_dir() and not child.is_symlink())):
                folder.chmod(0o700)

    def authority(self, *, legacy=False):
        return FixtureConsumer(FixtureAuthority(self.home, RELEASE, sha256(self.proof.read_bytes()).hexdigest(), legacy))

    def test_selected_release_uses_actual_s1_decoder_and_projected_runtime(self):
        resolver = self.assemble()
        initial = inventory(self.runtime)
        with patch(__name__+'.verified_descriptor', wraps=verified_descriptor) as decode:
            chosen = resolver.select('chat', environment_home=self.env_home)
        self.assertEqual(chosen.path, self.runtime/'bin/python3.12')
        self.assertEqual(decode.call_count, 1)
        self.assertFalse((self.release/'ai-runtime').exists())
        self.assertEqual(inventory(self.runtime), initial)

    def test_inventory_sha_precedes_descriptor_or_interpreter_reads(self):
        resolver = self.assemble()
        self.proof.write_bytes(self.proof.read_bytes()+b' ')
        with patch(__name__+'.verified_descriptor', side_effect=AssertionError('descriptor before pin')):
            with self.assertRaisesRegex(FixtureRefusal, 'unverified-inventory'):
                resolver.select('chat', selected=self.selected)

    def test_wrong_verified_home_cannot_discover_another_homes_runtime(self):
        right = self.assemble()
        sibling_release = self.env_home/SUPPORT/'releases'/RELEASE
        sibling_release.parent.mkdir(parents=True)
        shutil.copytree(self.release, sibling_release)
        shutil.copyfile(self.proof, sibling_release.with_suffix('.inventory.json'))
        wrong = FixtureConsumer(FixtureAuthority(self.env_home, RELEASE, right.authority.inventory_pin))
        self.assertEqual(right.select('chat', environment_home=self.env_home).target,
                         self.runtime/'bin/python3.12')
        with self.assertRaisesRegex(FixtureRefusal, 'shipped-runtime-not-installed'):
            wrong.select('chat', environment_home=self.home)

    def test_same_selection_reaches_probe_and_simulated_spawn(self):
        resolver = self.assemble(parts=('recall', 'text'))
        before = inventory(self.root)
        executable = self.runtime/'bin/python3.12'
        for lane in ('chat', 'coding', 'recall'):
            probe, spawn = Mock(), Mock()
            resolver.spawn_after_probe(lane, probe, spawn, selected=self.selected)
            probe.assert_called_once_with(executable)
            spawn.assert_called_once_with(executable)
        self.assertEqual(inventory(self.root), before)

    def test_same_bytes_replacement_after_preflight_refuses_spawn(self):
        resolver = self.assemble()
        python = self.runtime/'bin/python3.12'
        second = self.root/'replacement'
        self.write(second, python.read_bytes(), 0o555)
        python.parent.chmod(0o700)
        spawn = Mock()
        with self.assertRaisesRegex(FixtureRefusal, 'selection-changed'):
            resolver.spawn_after_probe('coding', lambda path: os.replace(second, path), spawn, selected=self.selected)
        spawn.assert_not_called()

    def test_only_absent_and_empty_legacy_trees_fall_through(self):
        resolver = self.assemble()
        legacy = self.selected/'runtime/mlx'
        self.assertEqual(resolver.select('chat', selected=self.selected).part, 'shipped')
        legacy.mkdir(parents=True)
        self.assertEqual(resolver.select('chat', selected=self.selected).part, 'shipped')
        self.write(legacy/'keeps-legacy-present', b'synthetic')
        with self.assertRaisesRegex(FixtureRefusal, 'legacy-interpreter-unavailable'):
            resolver.select('chat', selected=self.selected)
        self.write(legacy/'bin/python', b'legacy executable sentinel, never run', 0o555)
        self.assertEqual(resolver.select('chat', selected=self.selected).path, legacy/'bin/python')
        with patch.object(Path, 'iterdir', side_effect=PermissionError):
            with self.assertRaisesRegex(FixtureRefusal, 'legacy-unavailable'):
                resolver.select('chat', selected=self.selected)
        legacy.rename(self.selected/'runtime/saved')
        legacy.symlink_to(self.root/'does-not-exist')
        with self.assertRaisesRegex(FixtureRefusal, 'legacy-unavailable'):
            resolver.select('chat', selected=self.selected)

    def test_recall_colocated_precedence_does_not_change_chat(self):
        resolver = self.assemble(parts=('recall', 'text'))
        colocated = self.root/'model-colocated'
        fallback = self.env_home/'ZeroOS/runtime/mlx'
        for root in (colocated, fallback):
            self.write(root/'bin/python', b'never run', 0o555)
        options = {'colocated': colocated, 'environment_home': self.env_home}
        self.assertEqual(resolver.select('chat', **options).path, fallback/'bin/python')
        self.assertEqual(resolver.select('recall', **options).path, colocated/'bin/python')
        self.assertEqual(resolver.select('recall', selected=self.selected, **options).part, 'shipped')
        (colocated/'bin/python').unlink()
        self.assertEqual(resolver.select('recall', **options).path, fallback/'bin/python')
        with self.assertRaisesRegex(FixtureRefusal, 'legacy-root-unconfigured'):
            resolver.select('chat', environment_home='relative')

    def test_indeterminate_legacy_ancestry_never_allows_shipped_fallback(self):
        resolver = self.assemble()
        parent = self.selected/'runtime'
        self.write(parent, b'unexpected non-directory')
        with self.assertRaisesRegex(FixtureRefusal, 'legacy-unavailable'):
            resolver.select('chat', selected=self.selected)
        parent.unlink()
        observe = Path.lstat

        def blocked(path):
            if path == parent/'mlx':
                raise PermissionError('synthetic denied observation')
            return observe(path)

        with patch.object(Path, 'lstat', blocked):
            with self.assertRaisesRegex(FixtureRefusal, 'legacy-unavailable'):
                resolver.select('chat', selected=self.selected)

    def test_shipped_absence_capability_and_model_have_distinct_results(self):
        resolver = self.assemble()
        with self.assertRaisesRegex(FixtureRefusal, 'recall-part-missing'):
            resolver.select('recall', selected=self.selected)
        with self.assertRaisesRegex(FixtureRefusal, 'model-missing'):
            resolver.select('chat', selected=self.selected, model_present=False)
        old = self.runtime.with_name('offline-tree')
        self.runtime.rename(old)
        self.addCleanup(self.make_removable, old)
        with self.assertRaisesRegex(FixtureRefusal, 'shipped-runtime-not-installed'):
            resolver.select('chat', selected=self.selected)
        (self.release/DESCRIPTOR).unlink()
        write_release_inventory(self.release, self.proof)
        with self.assertRaisesRegex(FixtureRefusal, 'shipped-runtime-not-declared'):
            self.authority(legacy=True).select('chat', selected=self.selected)
        with self.assertRaisesRegex(FixtureRefusal, 'unverified-runtime'):
            self.authority().select('chat', selected=self.selected)

    def test_validly_pinned_new_descriptor_version_is_unsupported(self):
        resolver = self.assemble(version=2)
        with self.assertRaisesRegex(FixtureRefusal, 'shipped-runtime-unsupported'):
            resolver.select('chat', selected=self.selected)

    def test_partial_or_inline_installed_evidence_does_not_fall_through(self):
        resolver = self.assemble()
        (self.release/'ai-runtime').mkdir()
        with self.assertRaisesRegex(FixtureRefusal, 'unverified-runtime'):
            resolver.select('chat', selected=self.selected)
        (self.release/'ai-runtime').rmdir()
        (self.release/DESCRIPTOR).unlink()
        with self.assertRaisesRegex(FixtureRefusal, 'unverified-runtime'):
            self.authority(legacy=True).select('chat', selected=self.selected)

    def test_corrupt_shipped_interpreter_is_never_used(self):
        resolver = self.assemble()
        entry = self.runtime/'bin/python3.12'
        entry.chmod(0o755)
        self.write(entry, b'altered sentinel', 0o555)
        with self.assertRaisesRegex(FixtureRefusal, 'unverified-runtime'):
            resolver.select('chat', selected=self.selected)

    def test_plain_settings_reports_approved_observed_and_unknown_separately(self):
        resolver = self.assemble()
        chosen = resolver.select('chat', selected=self.selected)
        self.assertEqual(resolver.observed_settings(chosen, 'mlx'), ('0.31', '0.31', 'matches'))
        metadata = chosen.site/'mlx-0.31.dist-info/METADATA'
        metadata.chmod(0o644)
        self.write(metadata, b'Name: mlx\nVersion: 0.32\n')
        self.assertEqual(resolver.observed_settings(chosen, 'mlx'), ('0.31', '0.32', 'differs'))
        metadata.parent.chmod(0o700)
        metadata.unlink()
        self.assertEqual(resolver.observed_settings(chosen, 'mlx'), ('0.31', None, 'unknown'))

    def test_venv_alias_and_legacy_settings_are_observed_independently(self):
        resolver = self.assemble(layout='venv')
        chosen = resolver.select('chat', selected=self.selected)
        self.assertEqual(chosen.path, self.runtime/'bin/python')
        self.assertEqual(chosen.target, self.runtime/'owned/bin/python3.12')
        self.assertEqual(resolver.observed_settings(chosen, 'mlx'), ('0.31', '0.31', 'matches'))
        legacy = self.selected/'runtime/mlx'
        self.write(legacy/'bin/python', b'legacy executable sentinel, never run', 0o555)
        self.write(legacy/'pyvenv.cfg', b'fixture venv marker\n')
        self.write(legacy/SITE/'mlx-0.30.dist-info/METADATA', b'Name: mlx\nVersion: 0.30\n')
        chosen = resolver.select('coding', selected=self.selected)
        self.assertEqual(resolver.observed_settings(chosen, 'mlx'), ('0.31', '0.30', 'differs'))

    def test_data_root_observer_enumerates_exact_shipped_alias_and_legacy_path(self):
        resolver = self.assemble(layout='venv')
        with self.assertRaisesRegex(FixtureRefusal, 'model-missing'):
            resolver.select('chat', selected=self.selected, model_present=False)
        shipped = resolver.dependencies(selected=self.selected, model_present=False)
        self.assertEqual(shipped, (self.runtime/'bin/python', self.runtime/'owned/bin/python3.12'))
        self.assertEqual(resolver.dependencies('recall', selected=self.selected, model_present=False), shipped)
        self.assertTrue(all(not path.is_relative_to(self.selected) for path in shipped))
        python = self.selected/'runtime/mlx/bin/python'
        self.write(python, b'legacy executable sentinel, never run', 0o555)
        self.assertEqual(resolver.dependencies(selected=self.selected), (python,))


if __name__ == '__main__':
    unittest.main()
