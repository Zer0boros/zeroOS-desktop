import AppKit

@MainActor final class ChecklistFixtureLauncher: ControllerLauncher {
    var isRunning = true
    var exitCode: Int32?
    var sample: ControllerStartupSnapshot?
    var changed: (() -> Void)?
    func watchStartup(_ changed: @escaping () -> Void) { self.changed = changed }
    func startupSnapshot(at now: Double) -> ControllerStartupSnapshot? { sample }
    func requestGracefulStop() { isRunning = false; exitCode = 0 }
}

@main @MainActor struct StartupChecklistTests {
    static func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }

    static func main() async {
        NSApplication.shared.setActivationPolicy(.prohibited)
        await verifyController(tall: false)
        await verifyController(tall: true)
        print("Compact and manually enlarged controller remain stable during startup, failure, recovery and shutdown")
    }

    static func verifyController(tall: Bool) async {
        var backend = BackendObservation.unavailable
        let launcher = ChecklistFixtureLauncher()
        var opens: [URL] = []
        var checkingProbe: (() -> Void)?
        let host = ControllerHost(observe: {
            checkingProbe?()
            return ControllerObservation(backend: backend, frontend: backend == .unavailable ? .unavailable : .compatible)
        }, makeLauncher: { launcher })
        let view = ControllerWindow(host: host, openBrowser: { opens.append($0) }, reduceMotion: { true })
        defer { view.dispose() }
        let root = view.window.contentView!
        precondition(root.bounds.size == NSSize(width: 540, height: 370))
        if tall {
            // The old checklist used a 620 × 800 window. A user-selected size must also be respected.
            view.window.setFrame(NSRect(origin: view.window.frame.origin, size: NSSize(width: 620, height: 800)), display: false)
        }
        let initialFrame = view.window.frame
        func verifyLayout() {
            root.layoutSubtreeIfNeeded()
            precondition(!view.window.isVisible && view.window.frame == initialFrame)
            let labels = descendants(root).compactMap { ($0 as? NSTextField)?.stringValue }
            precondition(Set(labels).isDisjoint(with: ControllerStartupSnapshot.names), "No duplicate native checklist")
            for button in [view.startButton, view.openButton, view.shutdownButton] {
                precondition(!button.isHiddenOrHasHiddenAncestor && root.bounds.contains(button.convert(button.bounds, to: root)))
            }
        }
        var sawChecking = false
        checkingProbe = {
            if host.phase == .checking {
                sawChecking = true
                precondition(view.statusLabel.stringValue == "Starting…")
                verifyLayout()
            }
        }
        verifyLayout()
        await host.start()
        checkingProbe = nil
        precondition(sawChecking)
        backend = .available(lifecycle: "starting")
        await host.refresh()
        verifyLayout()
        precondition(view.statusLabel.stringValue == "Starting…" && opens.isEmpty)
        let rows = ControllerStartupSnapshot.names.map {
            ControllerStartupSnapshot.Stage(name: $0, state: "ready", message: "Synthetic")
        }
        for (lifecycle, title) in [("recovery", "Recovery"), ("startup_failed", "Startup failed"), ("ready", "zeroOS Ready")] {
            launcher.sample = ControllerStartupSnapshot(sequence: 1, lifecycle: lifecycle, message: "", stages: rows)
            launcher.changed?()
            verifyLayout()
            precondition(view.statusLabel.stringValue == title && !view.detailLabel.stringValue.isEmpty)
            precondition(opens.isEmpty, "No browser handoff without an explicit Open")
        }
        precondition(view.openButton.isEnabled)
        view.openZeroOS()
        let deadline = Date().addingTimeInterval(2)
        while opens.isEmpty && Date() < deadline { try? await Task.sleep(nanoseconds: 1_000_000) }
        precondition(opens == [URL(string: "http://127.0.0.1:8080/")!], "Open uses the existing trusted handoff once")
        let settled = await host.shutdown()
        precondition(settled && view.statusLabel.stringValue == "zeroOS is off")
        verifyLayout()
    }
}
