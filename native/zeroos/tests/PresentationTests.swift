import Foundation
@main @MainActor struct PresentationTests {
    static func main() async {
        var backend = BackendObservation.unavailable, frontend = FrontendObservation.unavailable
        let host = ControllerHost(observe: { ControllerObservation(backend: backend, frontend: frontend) }, makeLauncher: { fatalError("Presentation must never launch") })
        precondition(ControllerPresentation(host: host).title == "zeroOS is off", "Initial defaults are not an actual service observation")
        for (lifecycle, title, moving) in [("off", "Ready to open", false), ("starting", "Starting…", true), ("ready", "zeroOS Ready", false), ("active", "zeroOS Active", false), ("recovery", "Recovery", false), ("startup_failed", "Startup failed", false)] {
            backend = .available(lifecycle: lifecycle); frontend = .compatible
            await host.refresh();let presentation = ControllerPresentation(host: host)
            precondition(presentation.title == title && presentation.moving == moving)
            precondition(presentation.elapsed == nil, "External startup has no invented local elapsed clock")
            precondition(!host.canShutdown && !host.canStart, "Presentation cannot adopt external service custody")
        }
        // RB3 #7: An external interface does not get the owned launcher automatic Start guidance.
        backend = .available(lifecycle: "off"); frontend = .compatible
        await host.refresh();precondition(ControllerPresentation(host: host).guidance == "Open zeroOS, then sign in and start zeroOS.", "External Open offers the ordinary manual Start guidance")
        backend = .available(lifecycle: "ready"); frontend = .unavailable
        await host.refresh();precondition(ControllerPresentation(host: host).title == "Backend API available", "Public READY without matching interface is not operational READY")
        backend = .unavailable; frontend = .compatible
        await host.refresh();precondition(ControllerPresentation(host: host).title == "Interface available")
        backend = .unrecognized; frontend = .unavailable
        await host.refresh();precondition(ControllerPresentation(host: host).title == "Services not verified" && !host.canStart)
        backend = .available(lifecycle: "ready"); frontend = .incompatible
        await host.refresh();precondition(ControllerPresentation(host: host).title == "Interface mismatch" && !host.canOpenBrowser)
        print("Observed controller stage projection and absent Runtime-stage/elapsed authority PASS")
    }
}
