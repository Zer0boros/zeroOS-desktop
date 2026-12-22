"""Interpreter selection only. Synthetic helpers only. No backup, restore or user data."""
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class BackupInterpreter(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.release = self.root / 'releases' / 'fixture'
        self.scripts = self.release / 'scripts'
        self.scripts.mkdir(parents=True)
        self.selector = self.scripts / 'backup-python.sh'
        source = Path(__file__).with_name(self.selector.name)
        if source.exists():
            shutil.copyfile(source,self.selector)
        self.binary = self.release / 'runtime/python/bin/zeroos-python'

    def resolve(self, selector=None):
        return subprocess.run(['/bin/bash',str(selector or self.selector)],capture_output=True,text=True,
                              env={'PATH':'/usr/bin:/bin','ZEROOS_PYTHON':'/untrusted'})

    def test_selects_exact_release_interpreter(self):
        self.binary.parent.mkdir(parents=True)
        self.binary.touch(mode=0o700)
        result = self.resolve()
        self.assertEqual((result.returncode,result.stdout.strip()),(0,str(self.binary)),result.stderr)

    def test_missing_release_interpreter_refuses_without_system_fallback(self):
        result = self.resolve()
        self.assertNotEqual(result.returncode,0)
        self.assertIn('reinstall',result.stderr)
        self.assertFalse(result.stdout)

    def test_symlinked_runtime_refuses(self):
        outside = self.root / 'outside'
        relative = self.binary.relative_to(self.release / 'runtime')
        (outside/relative).parent.mkdir(parents=True)
        (outside/relative).touch(mode=0o700)
        (self.release/'runtime').symlink_to(outside,target_is_directory=True)
        self.assertIn('reinstall',self.resolve().stderr)

    def test_development_uses_fixed_interpreter(self):
        development=self.root/'checkout'/'scripts'
        development.mkdir(parents=True)
        target=development/self.selector.name
        if self.selector.exists():
            shutil.copyfile(self.selector,target)
        self.assertEqual(self.resolve(target).stdout.strip(),'/usr/bin/python3')

    def test_packaged_commands_refuse_before_opening_data(self):
        for name, args in [('backup-zeroos-data.sh', []), ('verify-zeroos-data-backup.sh', ['unopened']),
                           ('restore-zeroos-data.sh', ['unopened'])]:
            with self.subTest(script=name):
                command = self.scripts / name
                shutil.copyfile(Path(__file__).with_name(name), command)
                shim = self.root/'python3'
                marker = self.root/'path-python-ran'
                shim.write_text(f'#!/bin/sh\ntouch "{marker}"\nexit 99\n')
                shim.chmod(0o700)
                env = {'PATH':str(self.root)+':/usr/bin:/bin', 'HOME':str(self.root), 'ZEROOS_PYTHON':'/untrusted'}
                result = subprocess.run(['/bin/bash', str(command), *args], env=env, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('reinstall', result.stderr)
                self.assertIn('could not select the release interpreter',result.stderr)
                self.assertFalse(marker.exists())

    def test_symlinked_binary_refuses(self):
        self.binary.parent.mkdir(parents=True)
        self.binary.symlink_to('/usr/bin/python3')
        self.assertIn('reinstall', self.resolve().stderr)

    def test_marker_alone_selects_packaged_mode(self):
        other = self.root / 'elsewhere'
        self.release.rename(other)
        (other / 'backend-release.json').touch()
        self.assertIn('reinstall', self.resolve(other / 'scripts' / self.selector.name).stderr)

    def test_helper_ignores_python_environment_and_user_site(self):
        command = self.scripts / 'verify-zeroos-data-backup.sh'
        shutil.copyfile(Path(__file__).with_name(command.name), command)
        self.binary.parent.mkdir(parents=True)
        self.binary.write_text('#!/bin/sh\nexec /usr/bin/python3 "$@"\n')
        self.binary.chmod(0o700)
        helper = self.scripts / 'backup_inventory.py'
        helper.write_text("import sys,site\nassert sys.flags.ignore_environment and sys.dont_write_bytecode\n"
                          "assert not site.ENABLE_USER_SITE\nprint('isolated fixture')\n")
        env = dict(PATH='/usr/bin:/bin', HOME=str(self.root), PYTHONUSERBASE=str(self.root/'user'),
                   PYTHONHOME=str(self.root/'missing'), PYTHONPATH=str(self.root/'import-path'))
        site_dir = subprocess.check_output(['/usr/bin/python3','-s','-c','import site; print(site.getusersitepackages())'],
                                           env=dict(PATH=env['PATH'], HOME=env['HOME'], PYTHONUSERBASE=env['PYTHONUSERBASE']),text=True)
        user_site = Path(site_dir.strip())
        user_site.mkdir(parents=True)
        token = self.root / 'user-site-loaded'
        (user_site/'fixture.pth').write_text(f"import pathlib; pathlib.Path({str(token)!r}).touch()\n")
        for home in (True, False):
            if not home:
                env.pop('PYTHONHOME')
            result = subprocess.run(['/bin/bash',str(command),'unused'],env=env,capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('isolated fixture',result.stdout)
            self.assertFalse(token.exists())

    def test_all_three_scripts_use_the_selector(self):
        for name in ('backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh'):
            code=Path(__file__).with_name(name).read_text()
            with self.subTest(script=name):
                self.assertIn('backup-python.sh',code)
                self.assertNotIn('command -v python3',code)
                for line in code.splitlines():
                    if line.lstrip().startswith('#'):
                        continue
                    self.assertNotRegex(line,r'(?:^|[\s($`/])python3\b')
                    for args in re.findall(r'"\$python" (.*)',line):
                        if args.startswith('-I -B '):
                            self.assertRegex(args,r'^-I -B -(?:c | )')
                        else:
                            self.assertRegex(args,r'^-E -s -B "(?:\$inventory_helper|\$script_dir/owned_runtime.py)"')


if __name__ == '__main__':
    unittest.main()
