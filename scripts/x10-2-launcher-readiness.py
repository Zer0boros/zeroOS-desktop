#!/usr/bin/env python3
"""Synthetic X10.2 launcher readiness and owned-cleanup regressions."""
from __future__ import annotations

import importlib.util
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("zeroos_launcher_x10_2", ROOT / "scripts/launcher.py")
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("Could not load launcher module")
launcher = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(launcher)


class FakeClock:
    def __init__(self, now: float = 0.0, on_sleep=None):
        self.now = now
        self.on_sleep = on_sleep

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds
        if self.on_sleep:
            self.on_sleep()


class FakeChild:
    def __init__(self, poll_result=None, pid: int = 41001):
        self.poll_result = poll_result
        self.pid = pid
        self.stdout = io.BytesIO()

    def poll(self):
        if callable(self.poll_result):
            return self.poll_result()
        return self.poll_result


class LauncherReadinessTests(unittest.TestCase):
    def setUp(self) -> None:
        launcher.requested_exit = False

    def tearDown(self) -> None:
        launcher.requested_exit = False

    def clock_patches(self, clock: FakeClock):
        return (
            mock.patch.object(launcher.time, "monotonic", clock.monotonic),
            mock.patch.object(launcher.time, "sleep", clock.sleep),
        )

    def test_api_ready_before_deadline_then_ui_then_browser(self) -> None:
        clock = FakeClock()
        events: list[str] = []
        alive = FakeChild()
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with (
            monotonic_patch,
            sleep_patch,
            mock.patch.object(launcher, "STARTUP_TIMEOUT", 1),
            mock.patch.object(launcher, "owned_api", side_effect=lambda: clock.now >= 0.4),
            mock.patch.object(launcher, "ui_ready", return_value=True),
            mock.patch.object(launcher, "mark", side_effect=lambda _runtime, label: events.append(label)),
            mock.patch.object(launcher, "open_browser", side_effect=lambda _runtime: events.append("browser")),
        ):
            self.assertTrue(launcher.handoff_browser_when_ready([alive], Path("synthetic-runtime")))
        self.assertEqual(events, ["api_endpoint_available", "ui_endpoint_available", "browser"])
        self.assertLess(clock.now, 1)

    def test_ui_ready_but_api_never_ready_blocks_browser(self) -> None:
        clock = FakeClock()
        ui_ready = mock.Mock(return_value=True)
        browser = mock.Mock()
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with (
            monotonic_patch,
            sleep_patch,
            mock.patch.object(launcher, "STARTUP_TIMEOUT", 0.6),
            mock.patch.object(launcher, "owned_api", return_value=False),
            mock.patch.object(launcher, "ui_ready", ui_ready),
            mock.patch.object(launcher, "open_browser", browser),
        ):
            with self.assertRaisesRegex(RuntimeError, "Owned API readiness timed out"):
                launcher.handoff_browser_when_ready([FakeChild()], Path("synthetic-runtime"))
        ui_ready.assert_not_called()
        browser.assert_not_called()

    def test_ui_uses_the_same_bounded_startup_window(self) -> None:
        clock = FakeClock()
        browser = mock.Mock()
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with (
            monotonic_patch,
            sleep_patch,
            mock.patch.object(launcher, "STARTUP_TIMEOUT", 0.6),
            mock.patch.object(launcher, "owned_api", side_effect=lambda: clock.now >= 0.4),
            mock.patch.object(launcher, "ui_ready", return_value=False),
            mock.patch.object(launcher, "open_browser", browser),
        ):
            with self.assertRaisesRegex(RuntimeError, "UI readiness timed out"):
                launcher.handoff_browser_when_ready([FakeChild()], Path("synthetic-runtime"))
        self.assertAlmostEqual(clock.now, 0.6)
        browser.assert_not_called()

    def test_child_exit_preempts_readiness(self) -> None:
        clock = FakeClock()
        child = FakeChild(lambda: 17 if clock.now >= 0.2 else None)
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with monotonic_patch, sleep_patch:
            with self.assertRaisesRegex(RuntimeError, "launched process exited"):
                launcher.wait_ready(lambda: False, [child], 1, "synthetic timeout")
        self.assertEqual(clock.now, 0.2)

    def test_wrong_api_instance_is_not_owned(self) -> None:
        cases = (
            ({}, False),
            ({"ok": True, "service": "other-api", "launcherSessionValid": True}, False),
            ({"ok": True, "service": "zeroos-supervisor-api", "launcherSessionValid": False}, False),
            ({"ok": True, "service": "zeroos-supervisor-api", "launcherSessionValid": True}, True),
        )
        for response, expected in cases:
            with self.subTest(response=response), mock.patch.object(launcher, "request", return_value=response) as request:
                self.assertIs(launcher.owned_api(), expected)
                request.assert_called_once_with("/health")

    def test_deadline_edge_fails_before_accepting_readiness(self) -> None:
        clock = FakeClock(now=1)
        ready = mock.Mock(return_value=True)
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with monotonic_patch, sleep_patch:
            with self.assertRaisesRegex(RuntimeError, "edge timeout"):
                launcher.wait_ready(ready, [FakeChild()], 1, "edge timeout")
        ready.assert_not_called()

    def test_cancellation_returns_without_handoff(self) -> None:
        def cancel() -> None:
            launcher.requested_exit = True

        clock = FakeClock(on_sleep=cancel)
        browser = mock.Mock()
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with (
            monotonic_patch,
            sleep_patch,
            mock.patch.object(launcher, "STARTUP_TIMEOUT", 1),
            mock.patch.object(launcher, "owned_api", return_value=False),
            mock.patch.object(launcher, "open_browser", browser),
        ):
            self.assertFalse(launcher.handoff_browser_when_ready([FakeChild()], Path("synthetic-runtime")))
        browser.assert_not_called()

    def test_unconfirmed_shutdown_never_reports_off(self) -> None:
        clock = FakeClock()
        messages: list[str] = []
        monotonic_patch, sleep_patch = self.clock_patches(clock)
        with (
            monotonic_patch,
            sleep_patch,
            mock.patch.object(launcher, "SHUTDOWN_TIMEOUT", 0.6),
            mock.patch.object(launcher, "owned_api", return_value=True),
            mock.patch.object(launcher, "request", return_value={"lifecycle": "stopping"}),
            mock.patch.object(launcher, "log", side_effect=lambda *args, **_kwargs: messages.append(" ".join(map(str, args)))),
        ):
            self.assertFalse(launcher.graceful_stop())
        self.assertEqual(messages, ["Shutdown timeout: OFF was not verified; next start may require Recovery."])
        self.assertFalse(any(message.startswith("Verified lifecycle OFF") for message in messages))

    def test_cleanup_failure_is_truthful_and_scoped_to_owned_children(self) -> None:
        first, second = FakeChild(pid=41001), FakeChild(pid=41002)
        messages: list[str] = []
        with (
            mock.patch.object(launcher, "graceful_stop", return_value=False),
            mock.patch.object(launcher, "terminate_groups", side_effect=OSError("synthetic cleanup failure")) as terminate,
            mock.patch.object(launcher, "log", side_effect=lambda *args, **_kwargs: messages.append(" ".join(map(str, args)))),
        ):
            self.assertFalse(launcher.cleanup_owned_processes([first, second]))
        terminate.assert_called_once_with([second, first])
        self.assertTrue(any("cleanup failed" in message for message in messages))
        self.assertFalse(any("Verified lifecycle OFF" in message for message in messages))

    def test_confirmed_off_and_owned_cleanup_are_reported_together(self) -> None:
        child = FakeChild()
        messages: list[str] = []
        with (
            mock.patch.object(launcher, "graceful_stop", return_value=True),
            mock.patch.object(launcher, "terminate_groups") as terminate,
            mock.patch.object(launcher, "log", side_effect=lambda *args, **_kwargs: messages.append(" ".join(map(str, args)))),
        ):
            self.assertTrue(launcher.cleanup_owned_processes([child]))
        terminate.assert_called_once_with([child])
        self.assertEqual(messages, ["Verified lifecycle OFF and launcher-owned process cleanup."])

    def test_readiness_failure_routes_owned_children_through_cleanup_without_browser(self) -> None:
        original_cwd = Path.cwd()
        api_child, ui_child = FakeChild(pid=42001), FakeChild(pid=42002)
        browser = mock.Mock()
        cleanup = mock.Mock(return_value=False)
        with tempfile.TemporaryDirectory(prefix="zeroos-x10-2-") as temporary:
            temporary_root = Path(temporary)
            (temporary_root / "node_modules/tsx/dist").mkdir(parents=True)
            (temporary_root / "node_modules/tsx/dist/loader.mjs").write_text("// synthetic\n")
            try:
                with (
                    mock.patch.object(launcher, "ROOT", temporary_root),
                    mock.patch.object(launcher, "mark"),
                    mock.patch.object(launcher.fcntl, "flock"),
                    mock.patch.object(launcher, "port_busy", return_value=False),
                    mock.patch.object(launcher, "resolve_owned_node", return_value="/synthetic/node"),
                    mock.patch.object(launcher, "fixed_recovery_observer", return_value=("/synthetic/observer", "a" * 64)),
                    mock.patch.object(launcher.subprocess, "Popen", side_effect=[api_child, ui_child]),
                    mock.patch.object(launcher, "handoff_browser_when_ready", side_effect=RuntimeError("Owned API readiness timed out")),
                    mock.patch.object(launcher, "open_browser", browser),
                    mock.patch.object(launcher, "cleanup_owned_processes", cleanup),
                    mock.patch.object(launcher, "log"),
                ):
                    self.assertEqual(launcher.main(), 1)
            finally:
                os.chdir(original_cwd)
        cleanup.assert_called_once_with([api_child, ui_child])
        browser.assert_not_called()

    def test_legitimate_existing_launcher_is_left_untouched(self) -> None:
        original_cwd = Path.cwd()
        messages: list[str] = []
        with tempfile.TemporaryDirectory(prefix="zeroos-x10-2-") as temporary:
            try:
                port_busy = mock.Mock(side_effect=AssertionError("port check must follow lock ownership"))
                popen = mock.Mock(side_effect=AssertionError("must not spawn"))
                cleanup = mock.Mock(side_effect=AssertionError("must not clean another launch"))
                with (
                    mock.patch.object(launcher, "ROOT", Path(temporary)),
                    mock.patch.object(launcher, "mark"),
                    mock.patch.object(launcher.fcntl, "flock", side_effect=BlockingIOError),
                    mock.patch.object(launcher, "port_busy", port_busy),
                    mock.patch.object(launcher.subprocess, "Popen", popen),
                    mock.patch.object(launcher, "cleanup_owned_processes", cleanup),
                    mock.patch.object(launcher, "log", side_effect=lambda *args, **_kwargs: messages.append(" ".join(map(str, args)))),
                ):
                    self.assertEqual(launcher.main(), 1)
            finally:
                os.chdir(original_cwd)
        port_busy.assert_not_called()
        popen.assert_not_called()
        cleanup.assert_not_called()
        self.assertEqual(messages, ["A launcher already owns this project. No processes changed."])


if __name__ == "__main__":
    unittest.main(verbosity=2)
