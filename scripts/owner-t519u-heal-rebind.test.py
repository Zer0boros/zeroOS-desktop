"""Owner t519u: a stale run heals itself on Start; a moved device number re-binds the same folder."""
import json
import os
import signal
import tempfile
import unittest
from pathlib import Path
import launcher
import qualification


class HealStaleRun(unittest.TestCase):
    def runtime(self, pids):
        d = Path(tempfile.mkdtemp())
        for name, pid in pids.items():
            (d / (name + '.pid')).write_text(str(pid))
        return d

    def test_heals_only_own_processes_when_launcher_is_gone(self):
        rt = self.runtime({'launcher': 999001, 'api': 999002, 'ui': 999003})
        killed, live = [], {999002, 999003}
        def alive(pid): return pid in live
        def command_of(pid): return str(launcher.ROOT) + '/server' if pid == 999002 else '/usr/bin/other'
        def kill(pid, sig):
            killed.append((pid, sig)); live.discard(pid)
        healed = launcher.heal_stale_run(rt, alive=alive, command_of=command_of, kill=kill, sleep=lambda s: None)
        self.assertEqual(healed, [999002])
        self.assertEqual(killed, [(999002, signal.SIGTERM)])
        self.assertEqual(sorted(p.name for p in rt.iterdir()), [])

    def test_leaves_a_live_launcher_alone(self):
        rt = self.runtime({'launcher': 999001, 'api': 999002})
        healed = launcher.heal_stale_run(rt, alive=lambda pid: True, command_of=lambda pid: str(launcher.ROOT),
                                         kill=lambda *a: self.fail('must not kill'), sleep=lambda s: None)
        self.assertEqual(healed, [])
        self.assertTrue((rt / 'api.pid').exists())

    def test_nothing_recorded_is_a_no_op(self):
        rt = self.runtime({})
        self.assertEqual(launcher.heal_stale_run(rt, kill=lambda *a: self.fail('must not kill')), [])


class Rebind(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp()).resolve()
        os.chmod(self.dir, 0o700)
        self.path = self.dir / 'binding.json'
        self.expected = {'schema': 1, 'uid': os.getuid(), 'account': 'example', 'home': '/Users/example', 'root': '/x/data',
                         'parentDevice': 17, 'parentInode': 42}

    def write(self, value):
        self.path.write_text(json.dumps(value)); os.chmod(self.path, 0o600)

    def test_only_device_number_changed_rebinds(self):
        self.write({**self.expected, 'parentDevice': 16777230})
        self.assertTrue(qualification.rebind(self.path, self.expected, os.getuid()))
        self.assertEqual(json.loads(self.path.read_text()), self.expected)

    def test_anything_else_refuses(self):
        for change in ({'parentInode': 43}, {'root': '/y/data'}, {'account': 'other'}, {'parentDevice': '17'}):
            self.write({**self.expected, 'parentDevice': 99, **change})
            self.assertFalse(qualification.rebind(self.path, self.expected, os.getuid()), change)

    def test_identical_or_extra_keys_refuse(self):
        self.write(self.expected)
        self.assertFalse(qualification.rebind(self.path, self.expected, os.getuid()))
        self.write({**self.expected, 'parentDevice': 99, 'extra': 1})
        self.assertFalse(qualification.rebind(self.path, self.expected, os.getuid()))


if __name__ == '__main__':
    unittest.main()
