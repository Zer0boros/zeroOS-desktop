import AppKit
@main @MainActor struct CoreMotionTests {
    static func main() async {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let core = CoreIdentityView(frame: NSRect(x: 0, y: 0, width: 140, height: 140))
        core.layoutSubtreeIfNeeded()
        func orbit(active: Bool) -> CAShapeLayer {
            precondition(core.motionEnabled, "Visible idle/READY core must retain decorative motion")
            let lights = core.layer!.sublayers!.filter { $0.animation(forKey: "observedWork") != nil }
            precondition(lights.count == 1, "Exactly one travelling segment across every state")
            let continuous = core.layer!.sublayers!.flatMap { layer in (layer.animationKeys() ?? []).compactMap {layer.animation(forKey: $0)} }.filter {$0.repeatCount == .infinity}
            precondition(continuous.count == 1, "No second continuous animation under another key")
            let light = lights[0] as! CAShapeLayer
            let animation = light.animation(forKey: "observedWork") as! CABasicAnimation
            precondition(animation.keyPath == "transform.rotation.z" && animation.repeatCount == .infinity)
            let period = animation.duration / Double(light.speed)
            precondition(abs(period - (active ? 7.4 : 11)) < 0.001, "Calm 11s and active 7.4s effective rotation")
            return light
        }
        var backend = BackendObservation.unavailable
        let host = ControllerHost(observe: { ControllerObservation(backend: backend, frontend: backend == .unavailable ? .unavailable : .compatible) }, makeLauncher: { fatalError("Motion tests never launch") })
        let unknown = ControllerPresentation(host: host)
        precondition(unknown.title == "zeroOS is off" && !unknown.moving)
        core.present(unknown.tone, moving: unknown.moving, reduceMotion: false, visible: true)
        let light = orbit(active: false)
        let ambientAlpha = light.strokeColor!.alpha, ambientGlow = light.shadowOpacity
        await host.refresh()
        let unavailable = ControllerPresentation(host: host)
        precondition(unavailable.title == "zeroOS is off" && !unavailable.moving)
        core.present(unavailable.tone, moving: unavailable.moving, reduceMotion: false, visible: true); _ = orbit(active: false)
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            core.appearance = NSAppearance(named: appearance)
            for _ in 0..<4 {
                for lifecycle in ["off", "starting", "ready", "active", "recovery", "startup_failed"] {
                    backend = .available(lifecycle: lifecycle); await host.refresh()
                    let state = ControllerPresentation(host: host)
                    precondition(state.moving == (lifecycle == "starting"), "Decorative motion cannot change the truthful activity projection")
                    let before = light.convertTime(CACurrentMediaTime(), from: nil)
                    core.present(state.tone, moving: state.moving, reduceMotion: false, visible: true)
                    precondition(abs(light.convertTime(CACurrentMediaTime(), from: nil) - before) < 0.1, "Emphasis changes preserve the layer's local clock rather than jumping the segment")
                    _ = orbit(active: state.moving)
                    if state.moving {precondition(light.strokeColor!.alpha > ambientAlpha && light.shadowOpacity > ambientGlow)}
                    else {precondition(light.strokeColor!.alpha <= ambientAlpha, "READY/failure/recovery are ambient, not progress claims")}
                }
            }
            core.layoutSubtreeIfNeeded()
            precondition(core.layer!.sublayers!.allSatisfy { $0.frame.width.isFinite && $0.frame.height.isFinite })
        }
        // Same single segment and active emphasis for actual shutdown pending.
        core.present(.working, moving: true, reduceMotion: false, visible: true); _ = orbit(active: true)
        core.present(.working, moving: true, reduceMotion: true, visible: true)
        precondition(!core.motionEnabled && core.layer!.sublayers!.allSatisfy { $0.animationKeys()?.isEmpty ?? true }, "Reduced Motion disables orbit and transition")
        core.present(.ready, moving: false, reduceMotion: false, visible: true)
        _ = orbit(active: false)
        for _ in 0..<6 {
            core.present(.ready, moving: false, reduceMotion: false, visible: false)
            precondition(!core.motionEnabled && core.layer!.sublayers!.allSatisfy { $0.animationKeys()?.isEmpty ?? true }, "Hidden/minimized core pauses all motion")
            core.present(.ready, moving: false, reduceMotion: false, visible: true); _ = orbit(active: false)
        }
        core.stopMotion();precondition(!core.motionEnabled)
        print("Ambient UNKNOWN/OFF/READY/ACTIVE/failure/recovery; active STARTING/shutdown; continuous phase, one orbit, Reduce Motion toggle, repeated hide/resume, Dark/Light PASS; no window shown")
    }
}
