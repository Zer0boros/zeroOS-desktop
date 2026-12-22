import AppKit

@MainActor final class PreviewLauncher: ControllerLauncher {
    var isRunning = true
    var exitCode: Int32?
    func requestGracefulStop() { fatalError("Preview must not request shutdown") }
}

/// Only synthetic, hidden, offscreen rendering. Never capture an Owner screen.
@main @MainActor struct VisualPreviews {
    static func canvas(_ size: NSSize, draw: () -> Void) -> NSBitmapImageRep {
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)!
        draw(); NSGraphicsContext.restoreGraphicsState(); return rep
    }
    static func save(_ rep: NSBitmapImageRep, _ path: URL) throws {
        try rep.representation(using: .png, properties: [:])!.write(to: path)
    }
    static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let pair = URL(fileURLWithPath: CommandLine.arguments[1]), out = URL(fileURLWithPath: CommandLine.arguments[2])
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let system = NSImage(contentsOf: pair.appendingPathComponent("zeroOS.app/Contents/Resources/zeroOS.icns"))!
        let viewer = NSImage(contentsOf: pair.appendingPathComponent("ZER0.app/Contents/Resources/ZER0.icns"))!
        let comparison = canvas(NSSize(width: 880, height: 560)) {
            for (index, light) in [false, true].enumerated() {
                let y = CGFloat(index) * 280
                (light ? NSColor(white: 0.94, alpha: 1) : NSColor(white: 0.06, alpha: 1)).setFill()
                NSRect(x: 0, y: y, width: 880, height: 280).fill()
                let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 14, weight: .medium), .foregroundColor: light ? NSColor.black : NSColor.white]
                ("zeroOS — system core" as NSString).draw(at: NSPoint(x: 30, y: y + 238), withAttributes: attributes)
                ("ZER0 — coding client (unchanged)" as NSString).draw(at: NSPoint(x: 450, y: y + 238), withAttributes: attributes)
                for (column, size) in [32, 64, 128].enumerated() {
                    let x = CGFloat(30 + column * 130), dimension = CGFloat(size)
                    for (offset, image) in [(CGFloat(0), system), (CGFloat(420), viewer)] {
                        image.draw(in: NSRect(x: x + offset, y: y + 72, width: dimension, height: dimension), from: .zero, operation: .sourceOver, fraction: 1)
                        ("\(size) px" as NSString).draw(at: NSPoint(x: x + offset, y: y + 38), withAttributes: attributes)
                    }
                }
            }
        }
        try save(comparison, out.appendingPathComponent("zeroOS-ZER0-icon-comparison.png"))
        for mode in ["dark", "light"] {
            for stage in ["off", "starting", "ready", "recovery", "startup_failed"] {
                var backend = BackendObservation.unavailable, now = 100.0
                let host = ControllerHost(observe: { ControllerObservation(backend: backend, frontend: backend == .unavailable ? .unavailable : .compatible) }, makeLauncher: { PreviewLauncher() }, now: { now })
                let view = ControllerWindow(host: host, openBrowser: { _ in fatalError("No browser in previews") }, reduceMotion: { true })
                view.window.appearance = NSAppearance(named: mode == "dark" ? .darkAqua : .aqua)
                await host.refresh()
                if stage != "off" { await host.start(); now=108; backend = .available(lifecycle: stage); await host.refresh() }
                let root = view.window.contentView!
                root.layoutSubtreeIfNeeded()
                if let rep = root.bitmapImageRepForCachingDisplay(in: root.bounds) {
                    root.cacheDisplay(in: root.bounds, to: rep)
                    try save(rep, out.appendingPathComponent("native-\(stage)-\(mode).png"))
                }
                precondition(!view.window.isVisible, "Offscreen previews never show an application")
                view.dispose()
            }
        }
        print("Offscreen native synthetic previews and actual icon comparison; no desktop capture/window/service")
    }
}
