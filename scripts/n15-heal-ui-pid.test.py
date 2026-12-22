"""N15 (SetupScriptEngineer RECEIPT-S2): the stale-run cleanup reads the pid file the launcher actually writes.

main() writes `<runtime>/<name>.pid` for each child of launch_commands(), whose UI child is named 'ui', so the
file is ui.pid. The cleanup used to look for frontend.pid, so a leftover UI was never stopped (Start then refused on
the UI port). The pid identity and process checks before any signal are unchanged.
Routine-safe: temp runtime folders, injected alive/command_of/kill/sleep and /health; no process is signalled."""
import signal, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher

OLD, API, UI = 999501, 999502, 999503


class HealReadsUiPid(unittest.TestCase):
    def run_heal(self, pids, live, owned):
        rt = Path(tempfile.mkdtemp())
        for name, pid in pids.items():
            (rt / (name + '.pid')).write_text(str(pid))
        killed = []
        def kill(pid, sig):
            killed.append((pid, sig)); live.discard(pid)
        with mock.patch.object(launcher, 'request', lambda *a, **k: {}):  # API not answering: ordinary cleanup
            healed = launcher.heal_stale_run(rt, alive=lambda pid: pid in live,
                                             command_of=lambda pid: str(launcher.ROOT) if pid in owned else '/usr/bin/other',
                                             kill=kill, sleep=lambda s: None)
        return rt, healed, killed

    def test_child_names_match_what_the_cleanup_reads(self):
        names = [name for name, _ in launcher.launch_commands(launcher.ROOT, 'node')]
        self.assertEqual(names, ['api', 'ui'])
        source = Path(launcher.__file__).read_text()
        self.assertIn("(runtime / (name + '.pid')).write_text(str(child.pid))", source)
        self.assertNotIn("'frontend')", source)

    def test_a_leftover_ui_is_stopped_and_its_pid_file_removed(self):
        rt, healed, killed = self.run_heal({'launcher': OLD, 'api': API, 'ui': UI}, {API, UI}, {API, UI})
        self.assertEqual(sorted(healed), [API, UI])
        self.assertIn((UI, signal.SIGTERM), killed)
        self.assertEqual(sorted(p.name for p in rt.iterdir()), [])

    def test_a_ui_pid_naming_someone_elses_process_is_never_signalled(self):
        rt, healed, killed = self.run_heal({'launcher': OLD, 'ui': UI}, {UI}, set())
        self.assertEqual(healed, []); self.assertEqual(killed, [])
        self.assertFalse((rt / 'ui.pid').exists())  # stale record only; the process is untouched

    def test_a_dead_ui_pid_is_not_signalled(self):
        rt, healed, killed = self.run_heal({'launcher': OLD, 'ui': UI}, set(), {UI})
        self.assertEqual(healed, []); self.assertEqual(killed, [])

    def test_a_live_launcher_still_blocks_the_cleanup(self):
        rt, healed, killed = self.run_heal({'launcher': OLD, 'api': API, 'ui': UI}, {OLD, API, UI}, {OLD, API, UI})
        self.assertEqual(healed, []); self.assertEqual(killed, [])
        self.assertTrue((rt / 'ui.pid').exists())


if __name__ == '__main__':
    unittest.main()
