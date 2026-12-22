"""REVIEW2 L8: restore-zeroos-data.sh runs every helper with one interpreter, /usr/bin/python3.

A python3 placed first on PATH is never used; the system interpreter still reaches the runtime
and inventory steps (the run then stops at the stub inventory's refusal).
"""
import os, re, shutil, subprocess, tempfile, unittest
from pathlib import Path

SOURCES = Path(__file__).resolve().parent
SYSTEM_PYTHON = Path('/usr/bin/python3')


class RestoreUsesOnePython(unittest.TestCase):
    def test_source_uses_one_fixed_interpreter_selector(self):
        source = (SOURCES / 'restore-zeroos-data.sh').read_text()
        self.assertIn('backup-python.sh', source)
        code = [line for line in source.splitlines() if not line.lstrip().startswith('#')]
        bare = [line for line in code if re.search(r'(^|[\s($`])python3\b', line) and 'python=/usr/bin/python3' not in line]
        self.assertEqual(bare, [], 'every helper runs through "$python"')

    @unittest.skipUnless(SYSTEM_PYTHON.exists(), '/usr/bin/python3 absent')
    def test_a_python3_first_on_path_is_never_used(self):
        with tempfile.TemporaryDirectory(prefix='review2-l8-') as d:
            root = Path(d).resolve(); release = root / 'release'; scripts = release / 'scripts'; scripts.mkdir(parents=True)
            shutil.copyfile(SOURCES / 'backup-python.sh', scripts / 'backup-python.sh')
            shutil.copyfile(SOURCES / 'restore-zeroos-data.sh', scripts / 'restore-zeroos-data.sh')
            (scripts / 'qualify-zeroos-restore.ts').touch()
            loader = release / 'node_modules/tsx/dist/loader.mjs'; loader.parent.mkdir(parents=True); loader.touch()
            reached = root / 'reached'
            (scripts / 'owned_runtime.py').write_text(f"import sys\nopen({str(reached)!r},'a').write('runtime '+sys.executable+'\\n')\nprint('/nonexistent/synthetic-node')\n")
            (scripts / 'backup_inventory.py').write_text(
                f"import sys\nopen({str(reached)!r},'a').write('inventory '+sys.argv[1]+' '+sys.executable+'\\n')\n"
                "sys.exit(0 if sys.argv[1].startswith('cleanup') else 7)\n")
            log = root / 'path-python3.log'; shims = root / 'bin'; shims.mkdir()
            (shims / 'python3').write_text(f'#!/bin/sh\nprintf "%s\\n" "$*" >> {str(log)!r}\nexec {str(SYSTEM_PYTHON)!r} "$@"\n')
            (shims / 'python3').chmod(0o755)
            backup = root / 'backup'; backup.mkdir()
            env = dict(os.environ, PATH=f'{shims}{os.pathsep}{os.environ.get("PATH", "")}', TMPDIR=str(root), HOME=str(root / 'home'))
            result = subprocess.run(['/bin/bash', str(scripts / 'restore-zeroos-data.sh'), str(backup)], env=env,
                                    capture_output=True, text=True, timeout=60)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(log.exists(), f'PATH python3 was used: {log.read_text() if log.exists() else ""}')
            steps = reached.read_text().splitlines()
            self.assertTrue(any(s.startswith('runtime ') for s in steps), steps)
            self.assertTrue(any(s.startswith('inventory restore ') for s in steps), steps)


if __name__ == '__main__':
    unittest.main()
