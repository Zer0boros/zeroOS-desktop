import AppKit
import WebKit
import CoreFoundation

/// Closed Owner UI intents. No caller-supplied JavaScript, URL, filesystem or process command.
enum MenuCommand: String, CaseIterable {
    case settings, newChat, openProject, openSplit, openWindow, stopTask, continueTask, toggleSidebar, toggleContext, history, shortcuts, diagnostics, appearance, mode
    func payload(value: String? = nil, allowedIDs: Set<String>) -> [String: String]? {
        switch self {
        case .appearance: guard let value, allowedIDs.contains(value) else { return nil }; return ["command": rawValue, "value": value]
        case .mode: guard let value, ["dark", "light"].contains(value) else { return nil }; return ["command": rawValue, "value": value]
        default: guard value == nil else { return nil }; return ["command": rawValue]
        }
    }
}

enum MenuPolicy {
    static let bootstrap = "window.__ZER0_NATIVE_MENUS__=true;"
    static func enabled(_ body: Any) -> Set<MenuCommand>? {
        guard let value = body as? [String: Any], Set(value.keys) == ["version", "enabled"],
              let version = value["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              let names = value["enabled"] as? [String], Set(names).count == names.count else { return nil }
        let commands = names.compactMap(MenuCommand.init(rawValue:))
        guard commands.count == names.count else { return nil }
        return Set(commands)
    }
    static func trusted(currentURL: URL?, frameURL: URL?, mainFrame: Bool, scheme: String, host: String, port: Int, sameWebView: Bool) -> Bool {
        guard sameWebView, mainFrame, scheme == "http", host == "127.0.0.1", port == 8090,
              let currentURL, HostPolicy.navigationAllowed(currentURL, mainFrame: true),
              let frameURL, HostPolicy.navigationAllowed(frameURL, mainFrame: true) else { return false }
        return true
    }
    static func script(_ command: MenuCommand, value: String?, allowedIDs: Set<String>) -> String? {
        guard let payload = command.payload(value: value, allowedIDs: allowedIDs),
              let json = try? JSONSerialization.data(withJSONObject: payload, options: .sortedKeys) else { return nil }
        return "window.dispatchEvent(new CustomEvent('zer0:menu',{detail:" + String(decoding: json, as: UTF8.self) + "}));"
    }
}

@MainActor final class MenuBridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    private(set) var enabled: Set<MenuCommand> = []
    var onShowLocalServices: (() -> Void)?
    var onSetUpNewPairing: (() -> Void)?
    private var documentReady = false
    let allowedIDs: Set<String>
    init(allowedIDs: Set<String>) { self.allowedIDs = allowedIDs; super.init() }
    func invalidate() { enabled = []; documentReady = false }
    func documentDidFinish() {
        guard let webView, let url = webView.url, HostPolicy.navigationAllowed(url, mainFrame: true) else { invalidate(); return }
        documentReady = true
        webView.evaluateJavaScript("window.dispatchEvent(new Event('zer0:menu-ready'));", completionHandler: nil)
    }
    func available(_ command: MenuCommand) -> Bool {
        guard documentReady, let webView, let url = webView.url, HostPolicy.navigationAllowed(url, mainFrame: true) else { return false }
        return enabled.contains(command)
    }
    func send(_ command: MenuCommand, value: String? = nil) {
        guard available(command), let script = MenuPolicy.script(command, value: value, allowedIDs: allowedIDs) else { return }
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard documentReady, let webView, MenuPolicy.trusted(currentURL: webView.url, frameURL: frame.request.url,
              mainFrame: frame.isMainFrame, scheme: origin.protocol, host: origin.host, port: origin.port,
              sameWebView: message.webView === webView) else { return }
        if message.body as? String == "set-up-new-pairing" {
            onSetUpNewPairing?()
            return
        }
        if message.body as? String == "show-local-services" {
            onShowLocalServices?()
            return
        }
        guard let commands = MenuPolicy.enabled(message.body) else { return }
        enabled = commands
    }
}

/// NSMenu component; its native selectors remain in AppKit's responder chain.
@MainActor final class ApplicationMenus: NSObject, NSMenuItemValidation, NSMenuDelegate {
    let bar = NSMenu()
    let windows = NSMenu(title: "Window")
    let help = NSMenu(title: "Help")
    private let available: (MenuCommand) -> Bool
    private let send: (MenuCommand, String?) -> Void
    private let preference: () -> ThemePreference
    private var commands: [ObjectIdentifier: (MenuCommand, String?)] = [:]
    init(appearances: [[String: String]], preference: @escaping () -> ThemePreference,
         available: @escaping (MenuCommand) -> Bool, send: @escaping (MenuCommand, String?) -> Void,
         aboutTarget: AnyObject? = nil, aboutAction: Selector? = nil) {
        self.preference = preference; self.available = available; self.send = send
        super.init()
        let app = submenu("ZER0")
        native(app, "About ZER0", "orderFrontStandardAboutPanel:")
        if let aboutTarget, let aboutAction { app.items[0].target = aboutTarget; app.items[0].action = aboutAction }
        app.addItem(.separator()); item(app, "Settings…", .settings, key: ",")
        app.addItem(.separator()); native(app, "Hide ZER0", "hide:", key: "h")
        native(app, "Hide Others", "hideOtherApplications:", key: "h", modifiers: [.command, .option])
        native(app, "Show All", "unhideAllApplications:")
        app.addItem(.separator()); native(app, "Quit ZER0", "terminate:", key: "q")
        let file = submenu("File")
        item(file, "New Chat", .newChat, key: "n"); item(file, "Open Project…", .openProject, key: "o")
        file.addItem(.separator()); native(file, "Close Window", "performClose:", key: "w")
        let edit = submenu("Edit")
        native(edit, "Undo", "undo:", key: "z"); native(edit, "Redo", "redo:", key: "z", modifiers: [.command, .shift])
        edit.addItem(.separator())
        for (title, action, key) in [("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] { native(edit, title, action, key: key) }
        let task = submenu("Conversation")
        item(task, "Stop", .stopTask); item(task, "Continue", .continueTask); task.addItem(.separator()); item(task, "History", .history)
        let view = submenu("View")
        item(view, "Toggle Sidebar", .toggleSidebar); item(view, "Toggle Context Panel", .toggleContext)
        view.addItem(.separator())
        let appearance = NSMenu(title: "Appearance"); appearance.delegate = self
        let appearanceItem = NSMenuItem(title: "Appearance", action: nil, keyEquivalent: ""); appearanceItem.submenu = appearance; view.addItem(appearanceItem)
        for entry in appearances { if let id = entry["id"], let name = entry["name"] { item(appearance, name, .appearance, value: id) } }
        view.addItem(.separator()); item(view, "Dark Mode", .mode, value: "dark"); item(view, "Light Mode", .mode, value: "light")
        append(windows)
        native(windows, "Minimize", "performMiniaturize:", key: "m"); native(windows, "Zoom", "performZoom:")
        native(windows, "Enter Full Screen", "toggleFullScreen:", key: "f", modifiers: [.command, .control])
        windows.addItem(.separator()); native(windows, "Bring All to Front", "arrangeInFront:")
        append(help); item(help, "Keyboard Shortcuts", .shortcuts); item(help, "Connection Diagnostics", .diagnostics)
        refreshChecks()
    }
    private func append(_ menu: NSMenu) { let top = NSMenuItem(title: menu.title, action: nil, keyEquivalent: ""); top.submenu = menu; bar.addItem(top); menu.delegate = self }
    private func submenu(_ title: String) -> NSMenu { let menu = NSMenu(title: title); append(menu); return menu }
    private func native(_ menu: NSMenu, _ title: String, _ action: String, key: String = "", modifiers: NSEvent.ModifierFlags = .command) {
        let entry = NSMenuItem(title: title, action: Selector(action), keyEquivalent: key); entry.keyEquivalentModifierMask = modifiers; menu.addItem(entry)
    }
    private func item(_ menu: NSMenu, _ title: String, _ command: MenuCommand, value: String? = nil, key: String = "") {
        let entry = NSMenuItem(title: title, action: #selector(selected(_:)), keyEquivalent: key)
        entry.target = self; menu.addItem(entry); commands[ObjectIdentifier(entry)] = (command, value)
    }
    @objc func selected(_ item: NSMenuItem) {
        guard let (command, value) = commands[ObjectIdentifier(item)], available(command) else { return }
        send(command, value)
    }
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard let (command, _) = commands[ObjectIdentifier(menuItem)] else { return false }
        refreshChecks(); return available(command)
    }
    func menuNeedsUpdate(_ menu: NSMenu) { refreshChecks() }
    func refreshChecks() {
        let current = preference()
        func visit(_ menu: NSMenu) {
            for item in menu.items {
                if let (command, value) = commands[ObjectIdentifier(item)] {
                    item.state = (command == .appearance && value == current.appearance || command == .mode && value == current.mode) ? .on : .off
                }
                if let submenu = item.submenu { visit(submenu) }
            }
        }
        visit(bar)
    }
}
