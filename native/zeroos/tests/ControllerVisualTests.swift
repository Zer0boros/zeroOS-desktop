import AppKit

@MainActor final class VisualFixtureLauncher: ControllerLauncher {
    var isRunning = true
    var exitCode: Int32?
    var signals = 0
    func requestGracefulStop() { signals += 1 }
}

@main @MainActor struct ControllerVisualTests {
    static func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    static func main() async {
        NSApplication.shared.setActivationPolicy(.prohibited)
        var backend = BackendObservation.unavailable, frontend = FrontendObservation.unavailable
        var launches = 0, opens = 0, now = 100.0
        let launcher = VisualFixtureLauncher()
        let host = ControllerHost(observe: { ControllerObservation(backend: backend, frontend: frontend) },
                                  makeLauncher: { launches += 1; return launcher }, now: { now },
                                  sleep: { launcher.isRunning = false; launcher.exitCode = 0 })
        var reduced = false, preferenceReads = 0
        let view = ControllerWindow(host: host, openBrowser: { _ in opens += 1 }, reduceMotion: { preferenceReads += 1; return reduced })
        defer { view.dispose() }
        let root = view.window.contentView!
        let identity = descendants(root).first { $0.accessibilityLabel() == "zeroOS core" }
        precondition(identity != nil, "Native startup must include the accessible zeroOS core identity")
        root.layoutSubtreeIfNeeded()
        precondition(root.bounds.maxY - identity!.convert(identity!.bounds, to: root).maxY < 45, "Core should not leave excessive unused space above the startup content")
        precondition(!view.window.isVisible && launches == 0 && opens == 0, "Construction is inert and hidden")
        precondition(view.startButton.isEnabled && !view.openButton.isEnabled && !view.shutdownButton.isEnabled)
        for preference in [true, false, true, false] {
            reduced = preference
            let before = preferenceReads
            NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
            for _ in 0..<30 {if preferenceReads > before {break};await Task.yield()}
            precondition(preferenceReads > before, "Live accessibility notification must re-read Reduce Motion without reopening")
            precondition(!view.core.motionEnabled, "An invisible window stays paused regardless of motion preference")
        }
        await host.start()
        precondition(launches == 1 && !view.startButton.isEnabled && view.shutdownButton.isEnabled)
        now = 108; backend = .available(lifecycle: "starting"); frontend = .compatible
        await host.refresh()
        precondition(view.statusLabel.stringValue == "Starting…")
        precondition(view.elapsedLabel.stringValue == "Waiting · 8s elapsed")
        precondition(!view.detailLabel.stringValue.contains("Model loaded") && !view.detailLabel.stringValue.contains("Runtime initialized"), "Missing finer observations cannot create milestones")
        backend = .available(lifecycle: "ready"); await host.refresh()
        precondition(view.statusLabel.stringValue == "zeroOS Ready" && view.openButton.isEnabled)
        precondition(view.elapsedLabel.isHidden, "Completed startup does not retain a competing waiting indicator")
        backend = .available(lifecycle: "active"); await host.refresh()
        precondition(view.statusLabel.stringValue == "zeroOS Active")
        backend = .available(lifecycle: "recovery"); await host.refresh()
        precondition(view.statusLabel.stringValue == "Recovery" && !host.isOperational)
        backend = .available(lifecycle: "startup_failed"); await host.refresh()
        precondition(view.statusLabel.stringValue == "Startup failed")
        // Owner t519u: the controller shows only Start, Open zeroOS, Shut down and one status line; no Details drawer.
        precondition(!descendants(root).contains { ($0 as? NSButton).map { $0.title.contains("Details") && !$0.isHiddenOrHasHiddenAncestor } ?? false }, "No visible Details control")
        for appearance in [NSAppearance.Name.darkAqua, .aqua] {
            view.window.appearance = NSAppearance(named: appearance)
            for size in [NSSize(width: 480, height: 340), NSSize(width: 480, height: 370), NSSize(width: 540, height: 420), NSSize(width: 800, height: 580)] {
                view.window.setContentSize(size); root.layoutSubtreeIfNeeded()
                for control in [view.startButton, view.openButton, view.shutdownButton] {
                    precondition(root.bounds.contains(control.convert(control.bounds, to: root)), "Essential controls stay inside resized window")
                }
            }
        }
        let before = launches
        view.windowDidMiniaturize(Notification(name: NSWindow.didMiniaturizeNotification, object: view.window))
        precondition(!view.core.motionEnabled)
        view.windowDidDeminiaturize(Notification(name: NSWindow.didDeminiaturizeNotification, object: view.window))
        precondition(!view.core.motionEnabled, "A hidden test window cannot resume until actually visible")
        precondition(!view.windowShouldClose(view.window) && launches == before && launcher.signals == 0, "Close only hides; no implicit startup/shutdown")
        let settled = await host.shutdown(); precondition(settled)
        precondition(view.statusLabel.stringValue == "zeroOS is off" && launcher.signals == 1)
        precondition(view.statusLabel.stringValue != "OFF", "Launcher settlement cannot fabricate Supervisor OFF")
        print("Native identity/stage/elapsed/Details/layout/appearance/control preservation PASS; hidden fixtures only")
    }
}
