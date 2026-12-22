"""Exercise the Python root rules and the disposable native consumer on the same paths."""
import os
from pathlib import Path
import secrets
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from installer_fixture_scope import (COMPONENT_ROOT, MAINTENANCE_ROOT, PROJECTION_ROOT, TREE,
                                     component_test_root, maintenance_custody_scope_swift,
                                     maintenance_custody_test_root, maintenance_test_root, scope_names_javascript)


SOURCE = Path(__file__).resolve().parents[1]


class FixtureScope(unittest.TestCase):
    def setUp(self):
        owner = tempfile.TemporaryDirectory(prefix='zeroos-component-test-scope-', dir=TREE)
        self.addCleanup(owner.cleanup)
        self.root = Path(owner.name)

    def test_patterns_are_exact_and_allow_both_platform_temp_name_punctuation(self):
        for prefix, grammar, maximum in [('component', COMPONENT_ROOT, 60), ('maintenance', MAINTENANCE_ROOT, 50)]:
            with self.subTest(prefix=prefix):
                stem = f'zeroos-{prefix}-test-'
                for suffix in ['a_9-Zz', '0' * maximum]:
                    self.assertIsNotNone(grammar.fullmatch(stem + suffix))
                for suffix in ['short', '0' * (maximum + 1), 'ALONG.6', 'ABCDEF\n', 'ABCDEF\x00', 'ABCDEF/']:
                    self.assertIsNone(grammar.fullmatch(stem + suffix))

    def test_each_scope_accepts_only_its_own_private_root(self):
        self.assertEqual(component_test_root(self.root), self.root)
        with tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-scope-', dir=TREE) as value:
            maintenance = Path(value)
            self.assertEqual(maintenance_test_root(maintenance), maintenance)
            for check, path in [(maintenance_test_root, self.root), (component_test_root, maintenance)]:
                with self.assertRaises(ValueError):
                    check(path)

    def test_javascript_uses_the_same_closed_name_grammars(self):
        node_guard = (SOURCE/'scripts/installer-fixture-scope.mjs').read_text(encoding='utf-8')
        self.assertIn(scope_names_javascript(), node_guard.splitlines())
        for prefix in ('validate-safe', 'launcher-projection'):
            self.assertIsNotNone(PROJECTION_ROOT.fullmatch(f'zeroos-{prefix}-a_9-Zz'))
            self.assertIsNone(PROJECTION_ROOT.fullmatch(f'zeroos-{prefix}-a_9-Zz\n'))
        self.assertIsNone(PROJECTION_ROOT.fullmatch('zeroos-maintenance-test-a_9-Zz'))

    def test_refuses_inexact_mode_including_special_bits(self):
        for mode in [0o750, 0o500, 0o1700]:
            with self.subTest(mode=oct(mode)):
                self.root.chmod(mode)
                self.assertEqual(stat.S_IMODE(self.root.stat().st_mode), mode)
                with self.assertRaises(ValueError):
                    component_test_root(self.root)
        self.root.chmod(0o700)
        # macOS strips setuid/setgid from ordinary directory chmod. Check these
        # metadata values without requiring root or a different filesystem.
        current = self.root.lstat()
        for mode in [0o2700, 0o4700]:
            with self.subTest(mode=oct(mode)):
                observed = os.stat_result([stat.S_IFDIR | mode, *current[1:]])
                with patch.object(Path, 'lstat', return_value=observed):
                    with self.assertRaises(ValueError):
                        component_test_root(self.root)

    def test_refuses_root_or_unmatched_owner(self):
        with patch('installer_fixture_scope.os.getuid', return_value=0):
            with self.assertRaises(ValueError):
                component_test_root(self.root)
        with patch('installer_fixture_scope.os.getuid', return_value=os.getuid() + 1):
            with self.assertRaises(ValueError):
                component_test_root(self.root)

    def test_refuses_aliases_subdirectories_and_non_directories(self):
        with self.assertRaises(ValueError):
            component_test_root(Path('/tmp') / self.root.name)
        nested = self.root / self.root.name
        nested.mkdir(0o700)
        with self.assertRaises(ValueError):
            component_test_root(nested)
        with tempfile.NamedTemporaryFile(prefix='zeroos-component-test-scope-', dir=TREE) as file:
            with self.assertRaises(ValueError):
                component_test_root(file.name)
        with tempfile.TemporaryDirectory(prefix='zeroos-component-test-alias-', dir=TREE) as value:
            alias = Path(value)
            alias.rmdir()
            alias.symlink_to(self.root, target_is_directory=True)
            try:
                with self.assertRaises(ValueError):
                    component_test_root(alias)
            finally:
                alias.unlink()

    @unittest.skipUnless(os.uname().sysname == 'Darwin', 'macOS Swift fixture')
    def test_native_uses_generated_rules_and_refuses_the_same_paths(self):
        rules = self.root / 'FixtureScopeRules.swift'
        rules.write_text(maintenance_custody_scope_swift(), encoding='utf-8')
        main = self.root / 'main.swift'
        main.write_text('''import Darwin
let custody = CommandLine.arguments.dropFirst().first == "--maintenance-custody"
for candidate in CommandLine.arguments.dropFirst(custody ? 2 : 1) {
    let accepted = custody
        ? ComponentFixtureScope.openRoot(candidate, parent: MaintenanceCustodyScopeRules.parent,
                                         name: MaintenanceCustodyScopeRules.name)
        : ComponentFixtureScope.openRoot(candidate)
    if let descriptor = accepted {
        close(descriptor)
        print("accepted")
    } else {
        print("refused")
    }
}
''', encoding='utf-8')
        binary = self.root / 'scope-check'
        subprocess.run(['/usr/bin/xcrun', 'swiftc', '-module-cache-path', str(self.root/'swift-cache'),
                        str(SOURCE/'native/zeroos/ComponentFixtureScope.swift'), str(rules), str(main), '-o', str(binary)],
                       check=True, timeout=60)
        with (tempfile.TemporaryDirectory(prefix='zeroos-component-test-scope-', dir=TREE) as open_root,
              tempfile.TemporaryDirectory(prefix='zeroos-component-test-scope-', dir=TREE) as special_root,
              tempfile.TemporaryDirectory(prefix='zeroos-component-test-alias-', dir=TREE) as link_root):
            Path(open_root).chmod(0o750)
            Path(special_root).chmod(0o1700)
            Path(link_root).rmdir()
            Path(link_root).symlink_to(self.root, target_is_directory=True)
            try:
                candidates = [str(self.root), '/tmp/' + self.root.name, self.root.as_posix() + '\n',
                              '/private/tmp//' + self.root.name, '/private/tmp/./' + self.root.name,
                              self.root.as_posix() + '/', open_root, special_root, link_root, str(rules)]
                expected = []
                for value in candidates:
                    try:
                        component_test_root(value)
                        expected.append('accepted')
                    except (OSError, ValueError):
                        expected.append('refused')
                self.assertEqual(expected, ['accepted'] + ['refused'] * (len(candidates) - 1))
                checked = subprocess.run([str(binary), *candidates], check=True, timeout=15, text=True, capture_output=True)
                self.assertEqual(checked.stdout.splitlines(), expected)
            finally:
                Path(link_root).unlink()

        custody = TREE / ('zeroos-maintenance-test-' + secrets.token_hex(8))
        custody.mkdir(mode=0o700)
        self.addCleanup(custody.rmdir)
        with tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-scope-', dir=TREE) as wrong_name:
            candidates = [str(custody), '/tmp/' + custody.name, str(custody) + '\n', wrong_name, str(self.root)]
            expected = []
            for value in candidates:
                try:
                    maintenance_custody_test_root(value)
                    expected.append('accepted')
                except (OSError, ValueError):
                    expected.append('refused')
            self.assertEqual(expected, ['accepted'] + ['refused'] * (len(candidates) - 1))
            checked = subprocess.run([str(binary), '--maintenance-custody', *candidates], check=True, timeout=15,
                                     text=True, capture_output=True)
            self.assertEqual(checked.stdout.splitlines(), expected)


if __name__ == '__main__':
    unittest.main()
