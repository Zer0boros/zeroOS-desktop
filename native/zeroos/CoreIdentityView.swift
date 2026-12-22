import AppKit
import QuartzCore

/// Cached, appearance-aware ceremony backdrop; no redraw loop or extra motion.
@MainActor final class ControllerBackgroundView:NSVisualEffectView {
    private let finish=CAGradientLayer()
    override init(frame:NSRect) {
        super.init(frame:frame)
        material = .windowBackground;blendingMode = .behindWindow;state = .active
        wantsLayer=true;layer!.insertSublayer(finish,at:0)
        finish.startPoint=CGPoint(x:0,y:1);finish.endPoint=CGPoint(x:1,y:0)
        updateFinish()
    }
    required init?(coder:NSCoder){fatalError("Programmatic controller only")}
    private func updateFinish() {
        let light=effectiveAppearance.bestMatch(from:[.aqua,.darkAqua]) == .aqua
        let colors=light ? [NSColor(srgbRed:0.97,green:0.98,blue:0.97,alpha:0.94),NSColor(srgbRed:0.90,green:0.94,blue:0.92,alpha:0.94)] : [NSColor(srgbRed:0.025,green:0.04,blue:0.035,alpha:0.96),NSColor(srgbRed:0.06,green:0.10,blue:0.085,alpha:0.96)]
        CATransaction.begin();CATransaction.setDisableActions(true);finish.colors=colors.map{$0.cgColor};CATransaction.commit()
    }
    override func viewDidChangeEffectiveAppearance(){super.viewDidChangeEffectiveAppearance();updateFinish()}
    override func layout(){super.layout();CATransaction.begin();CATransaction.setDisableActions(true);finish.frame=bounds;CATransaction.commit()}
}

/// Native adaptation of Mark.tsx/zero-mark shell, reflected face and specular
/// material. One decorative 11s orbit; observed work uses the browser's 7.4s pace.
@MainActor final class CoreIdentityView: NSView {
    private let halo = CAGradientLayer(), shell = CAGradientLayer(), face = CAGradientLayer(), specular = CAGradientLayer()
    private let edge = CAShapeLayer(), travellingLight = CAShapeLayer(), glyph = CAShapeLayer(), accent = CAShapeLayer()
    private var tone = ControllerPresentation.Tone.quiet
    private var emphasized = false
    private(set) var motionEnabled = false
    override var intrinsicContentSize: NSSize { NSSize(width: 140, height: 140) }
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        setAccessibilityElement(true); setAccessibilityRole(.image); setAccessibilityLabel("zeroOS core")
        halo.type = .radial; halo.startPoint = CGPoint(x: 0.5, y: 0.5); halo.endPoint = CGPoint(x: 1, y: 1)
        shell.startPoint = CGPoint(x: 0.1, y: 0.9); shell.endPoint = CGPoint(x: 0.9, y: 0.1)
        face.startPoint = CGPoint(x: 0, y: 1); face.endPoint = CGPoint(x: 1, y: 0)
        specular.type = .radial; specular.startPoint = CGPoint(x: 0.28, y: 0.8); specular.endPoint = CGPoint(x: 0.95, y: 0.2)
        for material in [halo, shell, face, specular] { layer!.addSublayer(material) }
        for material in [edge, travellingLight, glyph, accent] { layer!.addSublayer(material) }
        edge.fillColor = nil; edge.lineWidth = 1
        travellingLight.fillColor = nil; travellingLight.lineWidth = 1.5; travellingLight.lineCap = .round
        travellingLight.strokeStart = 0; travellingLight.strokeEnd = 0.14
        glyph.fillColor = nil; glyph.lineWidth = 3
        glyph.strokeColor = NSColor(white: 0.97, alpha: 1).cgColor
        accent.fillColor = NSColor(red: 0.75, green: 0.97, blue: 0.87, alpha: 1).cgColor
        updateMaterials()
    }
    required init?(coder: NSCoder) { fatalError("Programmatic native identity only") }
    private func updateMaterials() {
        let light = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua
        func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor { NSColor(srgbRed: r, green: g, blue: b, alpha: a).cgColor }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        shell.colors = [color(0.12, 0.23, 0.20), color(0.035, 0.06, 0.06), color(0.07, 0.14, 0.12)]
        face.colors = [color(0.9, 1, 0.95, 0.16), color(0.9, 1, 0.95, 0.015), color(0.42, 0.78, 0.63, 0.28)]
        face.locations = [0, 0.4, 1]
        specular.colors = [color(1, 1, 1, 0.15), color(1, 1, 1, 0)]
        halo.colors = [color(0.3, 0.7, 0.52, light ? 0.17 : 0.22), color(0.3, 0.7, 0.52, 0)]
        edge.strokeColor = color(0.5, 0.85, 0.69, 0.25)
        travellingLight.strokeColor = tone == .caution ? color(0.87, 0.67, 0.39, emphasized ? 0.85 : 0.42) : color(0.68, 0.96, 0.81, emphasized ? 0.85 : 0.42)
        travellingLight.shadowColor = travellingLight.strokeColor; travellingLight.shadowOpacity = emphasized ? 0.35 : 0.12; travellingLight.shadowRadius = 2
        halo.opacity = tone == .ready ? 0.9 : tone == .working ? 0.7 : 0.35
        CATransaction.commit()
    }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); updateMaterials() }
    override func layout() {
        super.layout()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        let size = min(bounds.width, bounds.height), center = CGPoint(x: bounds.midX, y: bounds.midY)
        let orb = CGRect(x: center.x - size * 0.39, y: center.y - size * 0.39, width: size * 0.78, height: size * 0.78)
        halo.frame = bounds
        for material in [shell, face, specular] { material.frame = orb; material.cornerRadius = orb.width / 2; material.masksToBounds = true }
        for material in [edge, travellingLight] {
            material.frame = orb; material.path = CGPath(ellipseIn: CGRect(origin: .zero, size: orb.size).insetBy(dx: 0.75, dy: 0.75), transform: nil)
        }
        // Exact normal Mark 30×42 proportions and short internal accent. UIKit/SVG
        // y-down rotation -32° becomes +32° in AppKit's y-up coordinates.
        let scale = size / 118
        var markTransform = CGAffineTransform(translationX: center.x, y: center.y).scaledBy(x: 0.82 * scale, y: scale)
        glyph.frame = bounds; glyph.path = CGPath(ellipseIn: CGRect(x: -13.5, y: -19.5, width: 27, height: 39), transform: &markTransform)
        glyph.lineWidth = 3 * scale
        var accentTransform = markTransform.rotated(by: 32 * .pi / 180)
        accent.frame = bounds; accent.path = CGPath(roundedRect: CGRect(x: -5, y: -1.5, width: 10, height: 3), cornerWidth: 1.5, cornerHeight: 1.5, transform: &accentTransform)
        CATransaction.commit()
    }
    func present(_ newTone: ControllerPresentation.Tone, moving: Bool, reduceMotion: Bool, visible: Bool) {
        let changed = tone != newTone || emphasized != moving
        let previousColor = travellingLight.presentation()?.strokeColor ?? travellingLight.strokeColor
        tone = newTone; emphasized = moving; updateMaterials()
        // `moving` remains the trusted activity projection. Visibility controls
        // decorative motion independently; idle/READY do not imply backend work.
        let animate = visible && !reduceMotion
        if animate {
            if travellingLight.animation(forKey: "observedWork") == nil {
                let orbit = CABasicAnimation(keyPath: "transform.rotation.z")
                orbit.fromValue = 0; orbit.toValue = Double.pi * 2; orbit.duration = 11; orbit.repeatCount = .infinity
                travellingLight.add(orbit, forKey: "observedWork")
            }
            let speed = Float(11 / (moving ? 7.4 : 11))
            if travellingLight.speed != speed {
                // Adjust this existing layer's clock without restarting the orbit.
                let now = CACurrentMediaTime()
                let local = travellingLight.convertTime(now, from: nil)
                let parent = travellingLight.superlayer!.convertTime(now, from: nil)
                CATransaction.begin(); CATransaction.setDisableActions(true)
                travellingLight.speed = speed; travellingLight.timeOffset = local; travellingLight.beginTime = parent
                CATransaction.commit()
            }
        } else { stopMotion() }
        motionEnabled = animate
        if changed && visible && !reduceMotion {
            let settle = CABasicAnimation(keyPath: "opacity"); settle.fromValue = 0.4; settle.toValue = halo.opacity; settle.duration = 0.42
            halo.add(settle, forKey: "observedTransition")
            let emphasis = CABasicAnimation(keyPath: "strokeColor"); emphasis.fromValue = previousColor; emphasis.toValue = travellingLight.strokeColor; emphasis.duration = 0.42
            travellingLight.add(emphasis, forKey: "observedEmphasis")
        } else if reduceMotion || !visible { halo.removeAllAnimations() }
    }
    func stopMotion() {
        travellingLight.removeAllAnimations(); halo.removeAllAnimations(); motionEnabled = false
        CATransaction.begin(); CATransaction.setDisableActions(true)
        travellingLight.speed = 1; travellingLight.timeOffset = 0; travellingLight.beginTime = 0
        CATransaction.commit()
    }
}
