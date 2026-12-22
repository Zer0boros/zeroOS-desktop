"""Opt-in actual disposable child group; no app, listener or canonical data."""
import os
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher

@unittest.skipUnless(os.environ.get('ZEROOS_PRIVATE_PROCESS_TEST') == '1', 'explicit synthetic process qualification only')
class GroupCustody(unittest.TestCase):
    def test_existing_launcher_retires_descendant_after_parent_death(self):
        descendant = 'import signal,time;signal.signal(signal.SIGTERM,signal.SIG_IGN);print("ready",flush=True);time.sleep(120)'
        parent_code = 'import subprocess,sys,time; p=subprocess.Popen([sys.executable,"-c",'+repr(descendant)+'],stdout=subprocess.PIPE,text=True);p.stdout.readline();print(p.pid,flush=True);time.sleep(120)'
        parent = subprocess.Popen([sys.executable, '-c', parent_code], stdout=subprocess.PIPE, text=True, start_new_session=True)
        child_pid = 0
        try:
            child_pid = int(parent.stdout.readline())
            parent.kill(); parent.wait(timeout=5)
            os.kill(child_pid, 0)
            launcher.terminate_groups([parent])
            for _ in range(100):
                try: os.kill(child_pid, 0)
                except ProcessLookupError: break
                time.sleep(.02)
            else: self.fail('owned descendant survived existing launcher group retirement')
        finally:
            try: os.killpg(parent.pid, signal.SIGKILL)
            except ProcessLookupError: pass
            parent.wait(timeout=5)
            parent.stdout.close()

if __name__ == '__main__': unittest.main()
