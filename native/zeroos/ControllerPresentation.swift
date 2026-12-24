import Foundation

/// Read-only copy/material projection of existing observations. No inferred
/// runtime milestones, new polling, commands, percentage or completion authority.
struct ControllerPresentation {
    enum Tone: Equatable { case quiet, working, ready, caution }
    let title: String
    let guidance: String
    let tone: Tone
    let moving: Bool
    let elapsed: String?
    let startupWaitExpired: Bool
    @MainActor init(host: ControllerHost) {
        let lifecycle=host.presentationLifecycle
        let pending = host.pending || host.phase == .checking
        var expired = false
        switch host.phase {
        case .idle:
            title = "zeroOS is off"; guidance = "Press Start."
            tone = .quiet; moving = false
        case .checking:
            title = "Starting…"; guidance = "Checking this computer and its installation destinations."
            tone = .working; moving = true
        case .shutdownPending:
            title = "Shutting down…"; guidance = "Finishing safely."
            tone = .working; moving = true
        case .shutdownComplete:
            title = "zeroOS is off"; guidance = "Shut down finished. Press Start to use it again."
            tone = .quiet; moving = false
        case .startupFailedClean:
            if host.message == ControllerHost.installationCheckMessage {
                title = "Installation check needed"; guidance = host.message
            } else {
                title = "Startup failed"; guidance = "That startup attempt stopped safely."
            }
            tone = .caution; moving = false
        case .uncertain:
            title = "Outcome unconfirmed"; guidance = host.packagedHelpersDamaged ? "Please reinstall zeroOS." : "Keep this window open. Press Start again; a stale run cleans itself up."
            tone = .caution; moving = false
        default:
            if lifecycle == "startup_failed" {
                title = "Startup failed"; guidance = "Open zeroOS when available to inspect the startup and recovery status."
                tone = .caution; moving = false
            } else if lifecycle == "recovery" {
                title = "Recovery"; guidance = "Use the existing zeroOS recovery interface when available."
                tone = .caution; moving = false
            } else if host.stopObserved {
                // t1945u: during and after a stop, never fall through to the startup copy.
                title = "Shutting down…"; guidance = "Finishing safely."
                tone = .working; moving = true
            } else if host.observation.frontend == .incompatible {
                title = "Interface mismatch"; guidance = "Use the matching zeroOS release. Interface compatibility is not verified."
                tone = .caution; moving = host.pending
            } else if host.observation.backend == .unrecognized {
                title = "Services not verified"; guidance = "Another program is using zeroOS ports. Close it, then press Start."
                tone = .caution; moving = host.pending
            } else if host.startupWaitExpired {
                title = "Services aren't responding."; guidance = "Shut down, then Start again."
                tone = .caution; moving = false; expired = true
            } else if host.hasRunningLauncher && !host.canOpenBrowser {
                title = "Starting…"; guidance = "Getting zeroOS ready."
                tone = .working; moving = true
            } else if host.observation.frontend == .compatible && ["ready","active"].contains(lifecycle) {
                title = lifecycle == "active" ? "zeroOS Active" : "zeroOS Ready"
                guidance = "Open zeroOS to use Chat and Users & Access."
                tone = .ready; moving = false
            } else if lifecycle == "starting" {
                title = "Starting…"; guidance = "Getting zeroOS ready."
                tone = .working; moving = true
            } else if lifecycle == "off" {
                title = "Ready to open"
                guidance = host.canStartFromOpen ? "Open zeroOS and sign in. It starts by itself." : "Open zeroOS, then sign in and start zeroOS."
                tone = .quiet; moving = false
            } else if case .available = host.observation.backend {
                title = "Backend API available"; guidance = "Getting zeroOS ready."
                tone = .working; moving = host.pending
            } else if host.observation.frontend == .compatible {
                title = "Interface available"; guidance = "Open zeroOS to see its status."
                tone = .quiet; moving = host.pending
            } else {
                title = "zeroOS is off"; guidance = "Press Start."
                tone = .quiet; moving = false
            }
        }
        startupWaitExpired = expired
        elapsed = pending && !expired ? "Waiting · \(host.elapsedSeconds)s elapsed" : nil
    }
}
