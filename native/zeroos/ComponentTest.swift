import AppKit
import Darwin
import Foundation
import LocalAuthentication
import Security

private enum Component: String, CaseIterable {
    case mlx, omlx
    var title: String { self == .mlx ? "MLX" : "oMLX" }
}
private enum Operation: String { case update, recover }
private enum ComponentError: Error { case invalidProtocol, previousIntact }
private struct ComponentBinding: Decodable {
    let profile: String
    let root: [UInt64]
}

private func canonicalComponentURL(_ url: URL) -> URL? {
    // Foundation's macOS URL resolver retains /tmp for locations on this volume.
    // The worker compares POSIX paths and rejects symlink aliases.
    guard let path = realpath(url.path, nil) else { return nil }
    defer { free(path) }
    return URL(fileURLWithPath: String(cString: path))
}

private func verifiedComponentApp() -> Bool {
    var code: SecStaticCode?
    let flags = SecCSFlags(rawValue: UInt32(kSecCSStrictValidate | kSecCSCheckAllArchitectures))
    return Bundle.main.bundleIdentifier == "local.zeroos.component-test"
        && SecStaticCodeCreateWithPath(Bundle.main.bundleURL as CFURL, SecCSFlags(), &code) == errSecSuccess
        && code.map { SecStaticCodeCheckValidity($0, flags, nil) == errSecSuccess } == true
}

private final class ComponentPipe: @unchecked Sendable {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let queue = DispatchQueue(label: "local.zeroos.component-test")
    private var buffered = Data()

    init(resources: URL, root: URL) throws {
        guard verifiedComponentApp() else { throw ComponentError.invalidProtocol }
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.arguments = ["-I", "-S", "-B", "-c",
            "import runpy,sys; sys.path.insert(0,sys.argv[1]); runpy.run_path(sys.argv[1]+'/component_update_worker.py',run_name='__main__')",
            resources.appendingPathComponent("worker").path]
        process.currentDirectoryURL = root
        process.environment = ["PATH": "/usr/bin:/bin", "HOME": root.path, "TMPDIR": root.path]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        try? input.fileHandleForReading.close()
        try? output.fileHandleForWriting.close()
    }

    func write(_ row: [String: String]) throws {
        var bytes = try JSONSerialization.data(withJSONObject: row)
        guard bytes.count < 16383 else { throw ComponentError.invalidProtocol }
        bytes.append(10)
        try input.fileHandleForWriting.write(contentsOf: bytes)
    }

    func cancel() { try? input.fileHandleForWriting.close() }

    func read() async throws -> [String: String] {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { [self] in
                do {
                    while buffered.count < 16384 {
                        if let end = buffered.firstIndex(of: 10) {
                            let line = buffered.prefix(upTo: end)
                            let row = try JSONDecoder().decode([String: String].self, from: line)
                            buffered.removeSubrange(...end)
                            continuation.resume(returning: row)
                            return
                        }
                        guard let bytes = try output.fileHandleForReading.read(upToCount: 1), !bytes.isEmpty else {
                            throw ComponentError.invalidProtocol
                        }
                        buffered.append(bytes)
                    }
                    throw ComponentError.invalidProtocol
                } catch { continuation.resume(throwing: error) }
            }
        }
    }

    func finish() async -> Int32 {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                process.waitUntilExit()
                try? output.fileHandleForReading.close()
                continuation.resume(returning: process.terminationStatus)
            }
        }
    }
}

@main
@MainActor
private final class ComponentTest: NSObject, NSApplicationDelegate {
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 310),
                                  styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    private let status = NSTextField(wrappingLabelWithString: "Choose a component and its verified offline files.")
    private let choices = NSPopUpButton()
    private lazy var choose = NSButton(title: "Update from file…", target: self, action: #selector(pick))
    private lazy var recover = NSButton(title: "Recover interrupted update…", target: self, action: #selector(restore))
    private var busy = false {
        didSet { choose.isEnabled = !busy; recover.isEnabled = !busy; choices.isEnabled = !busy }
    }
    private var authentication: LAContext?

    static func main() {
        let app = NSApplication.shared
        let delegate = ComponentTest()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        let menu = NSMenu()
        let anchor = NSMenuItem()
        let application = NSMenu()
        application.addItem(withTitle: "Quit Component Test", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        anchor.submenu = application
        menu.addItem(anchor)
        app.mainMenu = menu
        app.run()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "zeroOS Component Update Test"
        let title = NSTextField(labelWithString: "Offline component updates")
        title.font = NSFont.systemFont(ofSize: 24, weight: .semibold)
        var rows: [NSView] = [title]
        #if ZEROOS_COMPONENT_TEST
        let explanation = NSTextField(wrappingLabelWithString: "This signed test app updates only components in its disposable folder. Turn the test component off before updating it.")
        explanation.textColor = .secondaryLabelColor
        explanation.preferredMaxLayoutWidth = 488
        rows.append(explanation)
        #endif
        choices.addItems(withTitles: Component.allCases.map(\.title))
        choices.setAccessibilityLabel("Component")
        choose.bezelStyle = .rounded
        recover.bezelStyle = .rounded
        choose.keyEquivalent = "\r"
        let actions = NSStackView(views: [choose, recover])
        actions.orientation = .horizontal
        actions.spacing = 10
        rows.append(contentsOf: [choices, actions, status])
        let stack = NSStackView(views: rows)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 15
        stack.translatesAutoresizingMaskIntoConstraints = false
        let view = NSView()
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        view.addSubview(stack)
        // AppKit exposes status text as static text. Give it a status description and announce changes politely.
        status.setAccessibilityRole(.staticText)
        status.setAccessibilityRoleDescription("status")
        status.setAccessibilityLabel("Update status")
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 26),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -26),
            stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 24),
            status.widthAnchor.constraint(lessThanOrEqualToConstant: 488),
        ])
        window.contentView = view
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        Task { @MainActor in
            await Task.yield()
            captureTestView("component-start")
        }
    }

    private func captureTestView(_ name: String) {
        #if ZEROOS_COMPONENT_TEST
        // Capture this disposable app's content only. Never capture system authorization dialogs.
        guard CommandLine.arguments.contains("--capture-test-ui"), verifiedComponentApp(), let view = window.contentView,
              let resource = Bundle.main.url(forResource: "component-test", withExtension: "json"),
              let data = try? Data(contentsOf: resource),
              let binding = try? JSONDecoder().decode(ComponentBinding.self, from: data),
              binding.profile == "installer-component-qualification-v1",
              let root = ComponentFixtureScope.openRoot(Bundle.main.bundleURL.deletingLastPathComponent().path)
        else { return }
        defer { close(root) }
        var directory = stat()
        guard fstat(root, &directory) == 0,
              binding.root == [UInt64(truncatingIfNeeded: directory.st_dev), UInt64(directory.st_ino)],
              let image = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        view.cacheDisplay(in: view.bounds, to: image)
        guard let png = image.representation(using: .png, properties: [:]) else { return }
        let output = openat(root, name + ".png", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard output >= 0 else { return }
        let file = FileHandle(fileDescriptor: output, closeOnDealloc: true)
        try? file.write(contentsOf: png)
        #endif
    }

    private func showStatus(_ message: String) {
        guard status.stringValue != message else { return }
        status.stringValue = message
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        busy ? .terminateCancel : .terminateNow
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !busy }

    @objc private func pick() {
        guard !busy, let component = selectedComponent else { return }
        let panel = NSOpenPanel()
        panel.prompt = "Verify"
        panel.message = component == .mlx ? "Choose the verified MLX files." : "Choose the verified oMLX image."
        panel.canChooseFiles = component == .omlx
        panel.canChooseDirectories = component == .mlx
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = false
        panel.beginSheetModal(for: window) { [weak self] answer in
            guard answer == .OK, let selected = panel.url else { return }
            self?.start(component, .update, selected: selected)
        }
    }

    @objc private func restore() {
        guard !busy, let component = selectedComponent else { return }
        start(component, .recover)
    }

    private var selectedComponent: Component? {
        Component.allCases.first { $0.title == choices.titleOfSelectedItem }
    }

    private func failureMessage(previousIntact: Bool = false) {
        showStatus(previousIntact
            ? "The update could not be completed. The previous version is still in place. Check the verified files, or choose Recover interrupted update if an update was left unfinished."
            : "The update could not be completed. Its final state could not be verified. Choose Recover interrupted update to check it.")
    }

    private func start(_ component: Component, _ operation: Operation, selected: URL? = nil) {
        guard !busy, let resources = Bundle.main.resourceURL else { return }
        busy = true
        window.standardWindowButton(.closeButton)?.isEnabled = false
        showStatus(operation == .update ? "Verifying offline files…" : "Checking the interrupted update…")
        Task {
            var capture = "component-refused"
            defer {
                busy = false
                window.standardWindowButton(.closeButton)?.isEnabled = true
                captureTestView(capture)
            }
            guard let root = canonicalComponentURL(Bundle.main.bundleURL.deletingLastPathComponent()),
                  let workerResources = canonicalComponentURL(resources) else { failureMessage(); return }
            let pipe: ComponentPipe
            do { pipe = try ComponentPipe(resources: workerResources, root: root) }
            catch { failureMessage(); return }
            do {
                var request = ["component": component.rawValue, "operation": operation.rawValue]
                if let selected {
                    guard let parent = canonicalComponentURL(selected.deletingLastPathComponent())
                    else { throw ComponentError.invalidProtocol }
                    request["selected"] = parent.appendingPathComponent(selected.lastPathComponent).path
                }
                try pipe.write(request)
                let offer = try await pipe.read()
                if offer == ["kind": "previous-intact"] { throw ComponentError.previousIntact }
                guard Set(offer.keys) == ["kind", "component", "operation", "version", "digest"],
                      offer["kind"] == "approval", offer["component"] == component.rawValue,
                      offer["operation"] == operation.rawValue, let version = offer["version"],
                      version.range(of: #"^[0-9]{1,4}(\.[0-9]{1,4}){2}$"#, options: .regularExpression) != nil,
                      let digest = offer["digest"], digest.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil
                else { throw ComponentError.invalidProtocol }
                let subject = operation == .update ? "Update \(component.title) to \(version)" : "Recover the \(component.title) \(version) update"
                guard await confirm(subject: subject),
                      await authorize(reason: subject + " in the disposable zeroOS test folder"),
                      window.isVisible else {
                    pipe.cancel()
                    _ = await pipe.finish()
                    showStatus("Approval cancelled or unavailable.")
                    capture = "component-cancelled"
                    return
                }
                showStatus(operation == .update ? "Updating the component…" : "Recovering the component…")
                try pipe.write(["kind": "approve", "digest": digest])
                pipe.cancel()
                let result = try await pipe.read()
                if result == ["kind": "previous-intact"] { throw ComponentError.previousIntact }
                guard await pipe.finish() == 0, Set(result.keys) == ["kind", "result"], result["kind"] == "finished"
                else { throw ComponentError.invalidProtocol }
                switch result["result"] {
                case "updated": showStatus("\(component.title) \(version) is verified and ready to use. You can turn it back on.")
                case "recovered": showStatus("The component update was recovered.")
                case "already-current": showStatus("The verified version is already selected.")
                default: throw ComponentError.invalidProtocol
                }
                capture = "component-" + component.rawValue + "-" + operation.rawValue
            } catch {
                pipe.cancel()
                _ = await pipe.finish()
                failureMessage(previousIntact: error as? ComponentError == .previousIntact)
            }
        }
    }

    private func confirm(subject: String) async -> Bool {
        // Long offline image verification can finish while another app is frontmost.
        // Leave the version-bound sheet available. Only authorize() can ask macOS.
        guard window.isVisible else { return false }
        showStatus("Verified. Review the update in this window.")
        let alert = NSAlert()
        alert.messageText = subject + "?"
        alert.informativeText = "This will update only this component, in this copy, to the version shown above. Your chats and files will not be changed."
        alert.addButton(withTitle: "Approve on this computer")
        alert.addButton(withTitle: "Cancel")
        return await withCheckedContinuation { continuation in
            alert.beginSheetModal(for: window) { response in continuation.resume(returning: response == .alertFirstButtonReturn) }
        }
    }

    private func authorize(reason: String) async -> Bool {
        guard NSApplication.shared.isActive else { return false }
        let context = LAContext()
        authentication = context
        context.touchIDAuthenticationAllowableReuseDuration = 0
        defer { context.invalidate(); authentication = nil }
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
        return await withCheckedContinuation { continuation in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
                continuation.resume(returning: ok)
            }
        }
    }
}
