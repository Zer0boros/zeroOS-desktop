import AppKit
import WebKit

// Real hidden host/menu integration, never order/show/activate or load a WK document.
@main @MainActor struct MenuHostTests {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let appearances = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [[String: String]]
        let ids = Set(appearances.map { $0["id"]! })
        var stored: Any?; var writes = 0
        let themes = ThemePreferences(allowedIDs: ids, read: { stored }, write: { stored = $0; writes += 1 })
        let session = SessionHost(probe: { .unavailable })
        let host = WindowHost(session: session, themePreferences: themes, frameAutosaveName: "")
        let menus = ApplicationMenus(appearances: appearances, preference: { host.currentMenuPreference },
            available: { host.menuBridge.available($0) }, send: { _, _ in fatalError("No menu delivery without trusted loaded document") })
        host.onMenuThemeChange = { menus.refreshChecks() }
        let web = host.window.contentView!.subviews.compactMap { $0 as? WKWebView }.first!
        var checks = 0
        func expect(_ value: @autoclosure () -> Bool, _ message: String) { checks += 1; precondition(value(), message) }
        let view = menus.bar.items.first { $0.title == "View" }!.submenu!
        let choices = view.items.first { $0.title == "Appearance" }!.submenu!
        let dark = view.items.first { $0.title == "Dark Mode" }!, light = view.items.first { $0.title == "Light Mode" }!
        let marker = web.configuration.userContentController.userScripts.first { $0.source == MenuPolicy.bootstrap }
        expect(marker?.isForMainFrameOnly == true && marker?.injectionTime == .atDocumentStart, "Native shortcut marker is injected at trusted main-frame document start")
        expect(host.menuBridge.allowedIDs == ids && web.url == nil && !host.window.isVisible, "Native availability has only real IDs and no loaded/visible document")
        for command in MenuCommand.allCases { expect(!host.menuBridge.available(command), "No document means no command is available") }
        for (index, entry) in appearances.enumerated() {
            for mode in ["dark", "light"] {
                themes.accept(["version": 1, "mode": mode, "appearance": entry["id"]!])
                expect(host.currentMenuPreference == themes.current, "Host reads the same preference")
                expect(host.window.appearance?.name == (mode == "dark" ? .darkAqua : .aqua), "Settings preference still applies actual native chrome")
                expect(choices.items[index].state == .on && choices.items.filter { $0.state == .on }.count == 1, "Host accepted theme callback updates menu checkmarks")
                expect(dark.state == (mode == "dark" ? .on : .off) && light.state == (mode == "light" ? .on : .off), "Mode callback keeps native checked state")
                let scripts = web.configuration.userContentController.userScripts
                expect(scripts.contains { $0 === marker } && scripts.filter { $0.source.hasPrefix("window.__ZER0_THEME_PREFERENCE__=") }.count == 1, "Theme bootstrap refresh preserves the menu marker and single preference script")
                expect(web.url == nil && !host.window.isVisible, "Theme synchronization has no document/GUI/lifecycle side effect")
            }
        }
        expect(writes == 22, "Only the existing injected theme preference is persisted")
        host.webView(web, didStartProvisionalNavigation: nil)
        expect(host.menuBridge.enabled.isEmpty, "Navigation invalidates menu state")
        host.webView(web, didFailProvisionalNavigation: nil, withError: NSError(domain: "fixture", code: 1))
        expect(host.menuBridge.enabled.isEmpty, "Failed load invalidates menu state")
        host.webViewWebContentProcessDidTerminate(web)
        expect(host.menuBridge.enabled.isEmpty, "Presentation process loss invalidates menu state")
        host.webView(web, didFinish: nil)
        expect(host.menuBridge.enabled.isEmpty && !host.menuBridge.available(.stopTask), "A finish callback cannot enable commands without exact loaded document")
        expect(!host.windowShouldClose(host.window) && !host.window.isVisible, "Close hides and retains the presentation without lifecycle action")
        let collection=WindowHostCollection()
        expect(collection.retain(host),"First existing host retained")
        for _ in 0..<3 {expect(collection.retain(WindowHost(session:session,themePreferences:themes,frameAutosaveName:"")),"Bounded hidden host retained")}
        expect(collection.hosts.count==4,"Exactly four retained hosts")
        let fifth=WindowHost(session:session,themePreferences:themes,frameAutosaveName:"")
        expect(!collection.retain(fifth),"A distinct fifth slot honestly refuses, even with all four hidden")
        fifth.dispose()
        collection.becameKey(collection.hosts[2])
        expect(collection.reopenHost === collection.hosts[2],"Reopen preserves the last keyed hidden host and unsent state")
        let other=collection.hosts[1]
        collection.becameKey(other)
        expect(collection.focusedHost(keyWindow:other.window) === other,"Menus resolve exact key host")
        expect(collection.focusedHost(keyWindow:NSWindow())==nil,"Foreign windows have no menu authority")
        let quitBody:[String:Any] = ["version":1,"taskActive":true,"taskAwaitingAccess":false,"taskStatusUnknown":false,"sendUnconfirmed":false,"actionUnconfirmed":false,"unsentDraft":false]
        host.quitBridge.state.accept(try QuitProjection(quitBody))
        var draftBody=quitBody;draftBody["taskActive"]=false;draftBody["unsentDraft"]=true
        other.quitBridge.state.accept(try QuitProjection(draftBody))
        expect(collection.quitFlags.taskActive && collection.quitFlags.unsentDraft,"Quit warning aggregates active work and another host's draft")
        expect(!other.windowShouldClose(other.window) && collection.quitFlags.unsentDraft,"Hidden close retains draft quit flags")
        expect(collection.quitFlags.taskActive,"Closing one view never clears another active task")
        let warning=QuitState.warning(collection.quitFlags)
        expect(warning.contains("unsent message") && warning.contains("continue in zeroOS"),"Aggregate warning covers work and drafts")
        let statusFields=collection.hosts.map{host in Mirror(reflecting:host).children.first(where:{$0.label=="status"})!.value as! NSTextField}
        let connection=ConnectionProjection(["version":1,"attempt":1,"status":"online","stage":"complete","backend":"available","session":"verified","lifecycle":"ready","model":"unavailable","product":"not_activated","code":"NOT_ACTIVATED","httpStatus":409,"elapsedSeconds":2])!
        session.presentConnection(connection)
        expect(statusFields.allSatisfy{$0.stringValue=="Connected to zeroOS"},"One session publication updates all retained host subscribers")
        other.dispose();session.presentConnection(nil)
        expect(statusFields[1].stringValue=="Connected to zeroOS" && statusFields[0].stringValue=="Waiting for zeroOS","Disposal detaches only its host subscription")
        for retained in collection.hosts {expect(!retained.window.isVisible,"Collection never shows a product window");retained.dispose()}
        print("Hidden native menu/theme/host integration: \(checks) assertions PASS; no document load, visible window, service, audio or Owner data action.")
    }
}
