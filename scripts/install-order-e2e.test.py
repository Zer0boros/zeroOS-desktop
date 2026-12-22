#!/usr/bin/env python3
"""Install order (69120): the real-package E2E rehearsal must pass on this commit (scripts/install-order-e2e.py).
Revert proof: `python3 scripts/install-order-e2e.py --commit e6bf18b` fails (setup refuses at load time; the
install dry run passes where apply refuses)."""
import subprocess,sys,unittest
from pathlib import Path
HERE=Path(__file__).resolve().parent

class InstallOrderE2E(unittest.TestCase):
    def test_real_package_fresh_home_setup_then_install(self):
        r=subprocess.run([sys.executable,'-B',str(HERE/'install-order-e2e.py')],capture_output=True,text=True,timeout=1200)
        self.assertEqual(r.returncode,0,r.stdout[-6000:]+r.stderr[-3000:])
        self.assertIn('E2E RESULT: PASS',r.stdout)
        self.assertNotIn('CHECK FAIL',r.stdout)

if __name__=='__main__':unittest.main()
