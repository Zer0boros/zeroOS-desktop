"""Exercise the actual signing call boundaries without starting Apple tools."""
import hashlib
import io
import os
from pathlib import Path
import pwd
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import installer_release_command as command
import installer_release_issuer as issuer
import installer_s4_emitter as emitter


class BoundaryReached(Exception):
    pass


class SignerEnvironment(unittest.TestCase):
    def test_helper_uses_account_home_only_for_signing(self):
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            plan = {'developerRoot': '/fixture/Developer'}
            with patch.dict(os.environ, {'HOME': '/fixture/decoy'}), \
                    patch.object(emitter, 'official_requirement', return_value='fixture'), \
                    patch.object(subprocess, 'run', side_effect=BoundaryReached) as run:
                with self.assertRaises(BoundaryReached):
                    emitter.sign_output(work, plan, {}, 'a' * 40)
            self.assertEqual(run.call_args.kwargs['timeout'], 1800)
            self.assertEqual(run.call_args.kwargs['env'], {
                'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': pwd.getpwuid(os.getuid()).pw_dir,
                'TMPDIR': str(work / 'tmp'), 'DEVELOPER_DIR': plan['developerRoot']})

    def test_issuer_signer_sees_account_home(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            profile = root / 'fixture-profile'
            profile.write_bytes(b'fixture')
            profile.chmod(0o600)
            (root / issuer.ISSUER_APP / issuer.ISSUER_PROFILE).parent.mkdir(parents=True)
            values = {'signing': {}, 'certificate': 'a' * 40}
            from types import SimpleNamespace
            expected = SimpleNamespace(entitlement_profile=hashlib.sha256(b'fixture').hexdigest())
            with patch.dict(os.environ, {'HOME': '/fixture/decoy'}), \
                    patch.object(issuer, 'public_signing_line', return_value=expected), \
                    patch.object(issuer, 'entitlements', return_value={}), \
                    patch.object(issuer, 'checked_profile'), \
                    patch.object(issuer, 'official_requirement', return_value='fixture'), \
                    patch.object(subprocess, 'run', side_effect=BoundaryReached) as run:
                with self.assertRaises(BoundaryReached):
                    issuer.sign_issuer(root, values, profile)
            self.assertIn('--sign', run.call_args.args[0])
            self.assertEqual(run.call_args.kwargs['timeout'], 1800)
            self.assertEqual(run.call_args.kwargs['env'], {
                'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': pwd.getpwuid(os.getuid()).pw_dir})

    def test_private_key_limits_and_unchanged_tool_defaults(self):
        from installer_owned_sign_release import sign_code
        root = Path(__file__).resolve().parents[1]
        seal = runpy.run_path(str(root / 'native/zeroos/build-paired.py'))['_seal']
        with patch.object(subprocess, 'run') as run:
            for label, invoke, seconds in (
                ('owned and ordinary leaves', lambda: sign_code('fixture', 'a' * 40), 1800),
                ('paired app', lambda: seal(['/usr/bin/codesign', '--sign', 'fixture']), 1800),
                ('AppleTools private key', lambda: command.AppleTools._run('/usr/bin/codesign', '--sign', 'fixture'), 1800),
                ('AppleTools verify', lambda: command.AppleTools._run('/usr/bin/codesign', '--verify', 'fixture'), 600),
                ('compiler', lambda: emitter._run(['fixture'], root, {}), 300),
            ):
                with self.subTest(call=label):
                    invoke()
                    self.assertEqual(run.call_args.kwargs['timeout'], seconds)

    def test_apple_failure_text_only_reaches_terminal(self):
        with tempfile.TemporaryDirectory() as folder:
            inputs = Path(folder) / 'inputs.json'
            inputs.write_bytes(b'{}')
            for tool, diagnostic, output, message in (
                ('notarytool', b'notary error', b'private stdout', 'notary error'),
                ('stapler', 'stapler error', b'private stdout', 'stapler error'),
                ('stapler', b'', b'stapler stdout error', 'stapler stdout error'),
                ('clang', b'unrelated error', b'private stdout', None),
            ):
                for tty in (False, True):
                    with self.subTest(tool=tool, tty=tty, message=message):
                        error = subprocess.CalledProcessError(1, ('/usr/bin/xcrun', tool, 'fixture'),
                                                              output=output, stderr=diagnostic)
                        with patch.object(command, 'load_inputs', side_effect=error), patch(
                                'sys.stderr', new_callable=io.StringIO) as terminal:
                            terminal.isatty = lambda: tty
                            self.assertEqual(command.main(['--inputs', str(inputs)]), 2)
                        self.assertEqual((message or 'unrelated error') in terminal.getvalue(), tty and bool(message))
                        self.assertNotIn('private stdout', terminal.getvalue())

    def test_stapled_ticket_reader_retains_failure_output(self):
        from installer_official_package_build import _check_stapled_ticket
        with patch.object(subprocess, 'run') as run:
            _check_stapled_ticket(Path('fixture'))
        self.assertTrue(run.call_args.kwargs.get('capture_output'))

    def test_command_reports_only_signer_stderr_on_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            inputs = Path(folder) / 'inputs.json'
            inputs.write_bytes(b'{}')
            for operation, tty, show in [('--sign', True, True), ('--display', True, False),
                                         ('--sign', False, False)]:
                with self.subTest(operation=operation, tty=tty):
                    error = subprocess.CalledProcessError(1, ['/usr/bin/codesign', operation, 'fixture'],
                                                          output=b'fixture stdout', stderr=b'fixture diagnostic\n')
                    with patch.object(command, 'load_inputs', side_effect=error), \
                            patch('sys.stderr', new_callable=io.StringIO) as terminal:
                        terminal.isatty = lambda: tty
                        self.assertEqual(command.main(['--inputs', str(inputs)]), 2)
                    self.assertEqual('fixture diagnostic' in terminal.getvalue(), show)
                    self.assertNotIn('fixture stdout', terminal.getvalue())


if __name__ == '__main__':
    unittest.main()
