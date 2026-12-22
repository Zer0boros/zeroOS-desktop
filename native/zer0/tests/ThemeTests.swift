import Foundation

// Isolated in-memory theme preference only: never read/write Owner defaults or load a WK document.
@main @MainActor struct ThemeTests {
    static func main() throws {
        let ids = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String]
        let allowed = Set(ids)
        var stored: Any? = nil
        var writes = 0
        let preferences = ThemePreferences(allowedIDs: allowed, read: { stored }, write: { stored = $0; writes += 1 })
        var checks = 0
        func expect(_ value: @autoclosure () -> Bool, _ message: String) { checks += 1; precondition(value(), message) }
        expect(preferences.current == ThemePreference(mode: "dark", appearance: "steel"), "Missing preference defaults to dark Metallic")
        expect(writes == 0, "Reading a default must not write storage")
        var changes: [ThemePreference] = []
        preferences.onChange = { changes.append($0) }
        for id in ids {
            for mode in ["dark", "light"] {
                let value: [String: Any] = ["version": 1, "mode": mode, "appearance": id]
                expect(preferences.accept(value) == ThemePreference(mode: mode, appearance: id), "Every actual collection ID supports both modes")
                let reopened = ThemePreferences(allowedIDs: allowed, read: { stored }, write: { _ in fatalError("Read must not write") })
                expect(reopened.current == ThemePreference(mode: mode, appearance: id), "Independent preference survives presentation reload")
            }
        }
        let before = writes
        let malformed: [Any] = [[:], ["version": 1, "mode": "light"], ["version": true, "mode": "light", "appearance": "steel"],
            ["version": "1", "mode": "light", "appearance": "steel"], ["version": 2, "mode": "light", "appearance": "steel"],
            ["version": 1, "mode": "system", "appearance": "steel"], ["version": 1, "mode": "light", "appearance": "unknown"],
            ["version": 1, "mode": "light", "appearance": "steel", "command": "run"], ["version": 1, "mode": "light", "appearance": "#fff"], "light"]
        for value in malformed {
            expect(preferences.accept(value) == nil, "Malformed, unknown or expanded messages cannot change presentation")
            let invalidStored = ThemePreferences(allowedIDs: allowed, read: { value }, write: { _ in fatalError("Invalid read must not write") })
            expect(invalidStored.current == ThemePreference(mode: "dark", appearance: "steel"), "Malformed stored preferences fall back safely")
        }
        expect(writes == before && changes.count == before, "Rejected messages neither persist nor invoke presentation")
        let body: [String: Any] = ["version": 1, "mode": "light", "appearance": "steel"]
        func message(current: URL? = HostPolicy.entry, frame: URL? = HostPolicy.entry, main: Bool = true, scheme: String = "http", host: String = "127.0.0.1", port: Int = 8090, same: Bool = true) -> ThemePreference? {
            ThemePolicy.message(body, allowedIDs: allowed, currentURL: current, frameURL: frame, mainFrame: main, scheme: scheme, host: host, port: port, sameWebView: same)
        }
        expect(message() == ThemePreference(mode: "light", appearance: "steel"), "Trusted current main frame accepts exact theme schema")
        expect(message(current: nil) == nil && message(frame: nil) == nil && message(main: false) == nil && message(same: false) == nil, "No stale, subframe or different WK sender authority")
        expect(message(scheme: "https") == nil && message(host: "localhost") == nil && message(port: 8787) == nil, "Security origin must be the exact trusted UI")
        for raw in ["http://127.0.0.1:8090/other.html", "http://127.0.0.1:8090/zer0.html?theme=light", "http://user@127.0.0.1:8090/zer0.html", "http://localhost:8090/zer0.html"] {
            let url = URL(string: raw)!
            expect(message(current: url) == nil && message(frame: url) == nil, "Both current and frame URL retain HostPolicy exact-entry rules")
        }
        let script = ThemePresentation.initialScript(preferences.current)
        let prefix = "window.__ZER0_THEME_PREFERENCE__="
        let json = String(script.dropFirst(prefix.count).dropLast())
        let payload = try JSONSerialization.jsonObject(with: Data(json.utf8))
        expect(ThemePolicy.preference(payload, allowedIDs: allowed) == preferences.current, "Fixed initial script contains only a validated preference value")
        print("Theme policy/storage: \(checks) assertions PASS; \(ids.count) real appearance IDs; no Owner defaults, WK load, GUI, service or audio action.")
    }
}
