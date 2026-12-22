"""Owned release Python must keep the Controller's startup imports inside the bundle."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from installer_owned_projection import prepare

SCRIPTS = Path(__file__).resolve().parent
HOOKS = {'sitecustomize.py', 'usercustomize.py'}


class OwnedStartup(unittest.TestCase):
    def test_release_manifest_excludes_startup_hooks(self):
        manifest = json.loads((SCRIPTS/'installer_owned_release_files.json').read_bytes())
        for path in map(Path, manifest):
            with self.subTest(path=str(path)):
                self.assertNotIn(path.name.casefold(), HOOKS | {'pyvenv.cfg'})
                self.assertFalse(path.name.casefold().endswith('.pth'))
                self.assertNotIn('site-packages', [part.casefold() for part in path.parts])

    def test_controller_startup_uses_only_bundle_paths(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work).resolve()/'release'
            runtime = root/'runtime'/'python'
            runtime.parent.mkdir(parents=True)
            prepare(Path(os.environ['ZEROOS_OWNED_PYTHON_SEED']), runtime)
            probe = root/'scripts'/'probe.py'
            probe.parent.mkdir()
            probe.write_text('import json, sys\nprint(json.dumps([sys.path, sorted(sys.modules)]))\n')
            result = subprocess.run([runtime/'bin/zeroos-python', '-E', '-s', '-B', probe],
                                    cwd=work, text=True, capture_output=True, check=True, timeout=30)
            paths, modules = json.loads(result.stdout)
            self.assertTrue(paths)
            with self.subTest('import paths'):
                self.assertEqual([p for p in paths if not Path(p).is_absolute()
                                  or not Path(p).resolve().is_relative_to(root)], [])
            with self.subTest('loaded hooks'):
                self.assertFalse({'sitecustomize', 'usercustomize'}.intersection(modules))
            with self.subTest('packaged hooks'):
                self.assertFalse([p for p in runtime.rglob('*') if p.name in HOOKS])


if __name__ == '__main__':
    unittest.main()
