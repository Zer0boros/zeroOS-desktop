import Foundation
import CoreFoundation
import WebKit

/// Closed decoration preference. It owns no zeroOS state, credential or lifecycle command.
struct ThemePreference: Equatable {
    let mode: String
    let appearance: String
    var dictionary: [String: Any] { ["version": 1, "mode": mode, "appearance": appearance] }
    static let initial = ThemePreference(mode: "dark", appearance: "steel")
}

enum ThemePolicy {
    static func preference(_ body: Any, allowedIDs: Set<String>) -> ThemePreference? {
        guard let value = body as? [String: Any], Set(value.keys) == ["version", "mode", "appearance"],
              let version = value["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              let mode = value["mode"] as? String, ["dark", "light"].contains(mode),
              let appearance = value["appearance"] as? String, allowedIDs.contains(appearance) else { return nil }
        return ThemePreference(mode: mode, appearance: appearance)
    }
    static func message(_ body: Any, allowedIDs: Set<String>, currentURL: URL?, frameURL: URL?, mainFrame: Bool,
                        scheme: String, host: String, port: Int, sameWebView: Bool) -> ThemePreference? {
        guard sameWebView, mainFrame, scheme == "http", host == "127.0.0.1", port == 8090,
              let currentURL, HostPolicy.navigationAllowed(currentURL, mainFrame: true),
              let frameURL, HostPolicy.navigationAllowed(frameURL, mainFrame: true) else { return nil }
        return preference(body, allowedIDs: allowedIDs)
    }
}

@MainActor final class ThemePreferences {
    nonisolated static let storageKey = "zer0-theme-v1"
    let allowedIDs: Set<String>
    private(set) var current: ThemePreference
    var onChange: ((ThemePreference) -> Void)?
    private let write: ([String: Any]) -> Void
    init(allowedIDs: Set<String> = Set(Bundle.main.object(forInfoDictionaryKey: "ZER0AppearanceIDs") as? [String] ?? []),
         read: () -> Any? = { UserDefaults.standard.object(forKey: ThemePreferences.storageKey) },
         write: @escaping ([String: Any]) -> Void = { UserDefaults.standard.set($0, forKey: ThemePreferences.storageKey) }) {
        self.allowedIDs = allowedIDs
        self.write = write
        current = read().flatMap { ThemePolicy.preference($0, allowedIDs: allowedIDs) } ?? .initial
    }
    @discardableResult func accept(_ body: Any) -> ThemePreference? {
        guard let preference = ThemePolicy.preference(body, allowedIDs: allowedIDs) else { return nil }
        write(preference.dictionary)
        current = preference
        onChange?(preference)
        return preference
    }
}

@MainActor final class ThemePresentation: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    let preferences: ThemePreferences
    init(preferences: ThemePreferences) { self.preferences = preferences; super.init() }
    static func initialScript(_ preference: ThemePreference) -> String {
        // JSON serialization produces a value, never a caller-supplied script or URL.
        let json = try! JSONSerialization.data(withJSONObject: preference.dictionary, options: .sortedKeys)
        return "window.__ZER0_THEME_PREFERENCE__=" + String(decoding: json, as: UTF8.self) + ";"
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard let webView, let preference = ThemePolicy.message(message.body, allowedIDs: preferences.allowedIDs,
              currentURL: webView.url, frameURL: frame.request.url, mainFrame: frame.isMainFrame,
              scheme: origin.protocol, host: origin.host, port: origin.port, sameWebView: message.webView === webView),
              let saved = preferences.accept(preference.dictionary) else {
            replyHandler(nil, "Theme message outside the trusted ZER0 main frame or schema."); return
        }
        replyHandler(saved.dictionary, nil)
    }
}
