import AppKit
import WebKit
import ObjectiveC

// AppKit still restores a real saved-frame string. Only its defaults storage is
// replaced, before NSApplication exists: no CFPreferences/HOME isolation assumption.
private final class FrameDefaults: UserDefaults {
    static let memory = FrameDefaults(suiteName: "local.zeroos.saved-frame.fixture.\(UUID().uuidString)")!
    var values: [String: Any] = [:]
    var frameReads = 0
    override func object(forKey key: String) -> Any? {
        if key.hasPrefix("NSWindow Frame Run29-") {
            frameReads += 1
            if values[key] != nil { FileHandle.standardOutput.write(Data("APPKIT_READ_SEEDED_FRAME\n".utf8)) }
        }
        return values[key]
    }
    override func set(_ value: Any?, forKey key: String) { values[key] = value }
    override func removeObject(forKey key: String) { values.removeValue(forKey: key) }
    override func register(defaults: [String: Any]) {
        values.merge(defaults) { existing, _ in existing }
    }
    override func synchronize() -> Bool { true }
    @objc class func fixtureStandard() -> UserDefaults { memory }
    static func install() {
        let original = class_getClassMethod(UserDefaults.self, NSSelectorFromString("standardUserDefaults"))!
        let replacement = class_getClassMethod(FrameDefaults.self, #selector(fixtureStandard))!
        method_setImplementation(original, method_getImplementation(replacement))
        precondition(UserDefaults.standard === memory, "AppKit defaults must be the in-memory fixture")
    }
}

private final class ResizeWitness: @unchecked Sendable {
    // Synchronous AppKit notifications and construction both run on the main thread.
    var constructing = false, restorationResizes = 0, laterResizes = 0
}

private enum HeadlessFrameFixture {
    static var frames: [String: NSRect] = [:]
    static func installIfNeeded() {
        guard NSScreen.screens.isEmpty else { return }
        let original = class_getInstanceMethod(NSWindow.self, NSSelectorFromString("setFrameAutosaveName:"))!
        let fixture = class_getInstanceMethod(NSWindow.self, #selector(NSWindow.run29AutosaveFixture(_:)))!
        method_exchangeImplementations(original, fixture)
    }
}

private extension NSWindow {
    @objc func run29AutosaveFixture(_ name: String) -> Bool {
        let result = run29AutosaveFixture(name) // Original AppKit autosave registration/reader.
        if let frame = HeadlessFrameFixture.frames[name] {
            SavedFrameTests.note("HEADLESS_BOUNDARY_SETFRAME delegate=\(delegate == nil ? "nil" : "registered"); actual saved-frame restoration NOT QUALIFIED")
            // The screenless host ignores frameDescriptor's zero screen rectangle.
            // This explicit fallback delivers a REAL synchronous AppKit resize at
            // the same initializer boundary, without a production hook or manual
            // call to windowDidResize. It is not claimed as saved-frame restoration.
            setFrame(frame, display: false)
        }
        return result
    }
}

@main @MainActor struct SavedFrameTests {
    nonisolated static func note(_ value: String) {
        FileHandle.standardOutput.write(Data((value + "\n").utf8))
    }
    static func main() {
        FrameDefaults.install()
        NSApplication.shared.setActivationPolicy(.prohibited)
        NSApplication.shared.finishLaunching()
        note("FIXTURE_SCREEN_COUNT \(NSScreen.screens.count)")
        HeadlessFrameFixture.installIfNeeded()
        let scenario = CommandLine.arguments[1]
        let name = "Run29-\(UUID().uuidString)"
        let key = "NSWindow Frame \(name)"
        let size: NSSize?
        switch scenario {
        case "none": size = nil
        case "normal", "repeat": size = NSSize(width: 1280, height: 800)
        case "minimum": size = NSSize(width: 1080, height: 720)
        case "smaller": size = NSSize(width: 800, height: 520)
        default: fatalError("Unknown fixture scenario")
        }
        var seedFrame: NSRect?
        if let size {
            let seed = NSWindow(contentRect: .zero, styleMask: [.titled, .resizable], backing: .buffered, defer: false)
            seed.setFrame(NSRect(origin: NSPoint(x: 40, y: 40), size: size), display: false)
            seedFrame = seed.frame
            HeadlessFrameFixture.frames[name] = seed.frame
            FrameDefaults.memory.values[key] = seed.frameDescriptor
            note("SEED \(scenario): \(seed.frameDescriptor)")
        }
        let witness = ResizeWitness()
        let observer = NotificationCenter.default.addObserver(forName: NSWindow.didResizeNotification, object: nil, queue: nil) { notification in
            guard let window = notification.object as? NSWindow, window.title == "ZER0" else { return }
            if witness.constructing {
                witness.restorationResizes += 1
                note("APPKIT_RESIZE_DURING_INIT frame=\(window.frame) delegate=\(window.delegate == nil ? "nil" : "registered")")
            } else { witness.laterResizes += 1 }
        }
        defer { NotificationCenter.default.removeObserver(observer) }
        for iteration in 0..<(scenario == "repeat" ? 3 : 1) {
            let readsBefore = FrameDefaults.memory.frameReads
            let resizesBefore = witness.restorationResizes
            let session = SessionHost(probe: { fatalError("Saved-frame fixture must never probe a service") })
            let themes = ThemePreferences(allowedIDs: ["steel"], read: { nil }, write: { _ in })
            witness.constructing = true
            note("CONSTRUCT \(scenario) iteration=\(iteration)")
            let host = WindowHost(session: session, themePreferences: themes, frameAutosaveName: name, reduceMotion: { true })
            witness.constructing = false
            note("AFTER_CONSTRUCTION frame=\(host.window.frame) notifications=\(witness.restorationResizes)")
            precondition(host.window.delegate === host, "Completed host handles later real resize notifications")
            if let expected = seedFrame {
                precondition(FrameDefaults.memory.frameReads > readsBefore, "AppKit must read the seeded frame through isolated defaults")
                precondition(witness.restorationResizes > resizesBefore, "Actual restoration must resize during construction")
                if scenario != "smaller" {
                    precondition(host.window.frame == expected, "Saved position and size must restore exactly for supported frames")
                } else if !NSScreen.screens.isEmpty {
                    precondition(host.window.frame.width >= 1080 && host.window.frame.height >= 720, "Existing AppKit minimum-size clamping remains effective")
                    note("SMALL_FRAME_CLAMPED \(host.window.frame)")
                } else {
                    note("SMALL_FRAME_HEADLESS_GEOMETRY_ONLY \(host.window.frame); restoration clamping NOT QUALIFIED")
                }
            }
            let fields = Dictionary(uniqueKeysWithValues: Mirror(reflecting: host).children.compactMap { c in c.label.map { ($0, c.value) } })
            let panel = fields["servicesPanel"] as! ServicesPanelView
            let details = fields["detailsButton"] as! NSButton
            let scroll = fields["servicesScroll"] as! NSScrollView
            for field in ["headingWidth", "scrollWidth", "scrollHeight"] {
                let constraint = fields[field] as? NSLayoutConstraint
                precondition(constraint?.isActive == true, "All layout constraints must exist after restoration")
            }
            precondition(panel.isDescendant(of: host.window.contentView!), "Restored panel stays in the native content hierarchy")
            func contained() {
                let bounds = host.window.contentView!.bounds, frame = panel.frame
                precondition(frame.minX >= bounds.minX + 12 && frame.maxX <= bounds.maxX - 12 && frame.minY >= bounds.minY + 12 && frame.maxY <= bounds.maxY - 68, "Final and later panel layout stays in the body")
            }
            // Check final initializer layout before any explicit updateStatus/resize.
            contained()
            let laterBefore = witness.laterResizes
            host.window.setContentSize(NSSize(width: 1200, height: 760))
            precondition(witness.laterResizes > laterBefore, "AppKit, not a manually invoked callback, must notify later resizing")
            contained()
            let originalResponder = host.window.firstResponder
            (fields["servicesButton"] as! NSButton).performClick(nil)
            details.performClick(nil)
            contained()
            precondition(scroll.frame.height > 0 && scroll.frame.height <= 240 && scroll.documentView!.frame.height > scroll.contentSize.height, "Expanded diagnostics scroll internally")
            details.performClick(nil)
            contained()
            panel.cancelOperation(nil)
            precondition(panel.isHidden && host.window.firstResponder === originalResponder, "Close restores focus")
            precondition(!host.window.isVisible, "Fixture never shows a window or loads a document")
            // Retain original saved fixture for repeat restoration; prevent later test
            // resize from becoming the next saved frame and unregister before disposal.
            host.window.setFrameAutosaveName("")
            host.dispose(); session.dispose()
            if let size, scenario == "repeat" {
                let seed = NSWindow(contentRect: .zero, styleMask: [.titled, .resizable], backing: .buffered, defer: false)
                seed.setFrame(NSRect(origin: NSPoint(x: 40, y: 40), size: size), display: false)
                FrameDefaults.memory.values[key] = seed.frameDescriptor
            }
            note("CONSTRUCTION_AND_LAYOUT_PASS \(scenario) iteration=\(iteration)")
        }
        precondition(UserDefaults.standard === FrameDefaults.memory, "Defaults isolation remains installed")
        note("PASS \(scenario) witness.restorationResizes=\(witness.restorationResizes) witness.laterResizes=\(witness.laterResizes) defaults=IN_MEMORY_ONLY")
    }
}
