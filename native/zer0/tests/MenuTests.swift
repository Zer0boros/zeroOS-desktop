import AppKit
import WebKit

// Hidden AppKit menu component; only injected memory preferences and command capture.
@main @MainActor struct MenuTests {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let appearances = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [[String: String]]
        let ids = Set(appearances.map { $0["id"]! })
        var stored: Any?; var writes = 0
        let themes = ThemePreferences(allowedIDs: ids, read: { stored }, write: { stored = $0; writes += 1 })
        var enabled: Set<MenuCommand> = []
        var clicks: [[String: String]] = []
        let menus = ApplicationMenus(appearances: appearances, preference: { themes.current }, available: { enabled.contains($0) },
            send: { command, value in if let payload = command.payload(value: value, allowedIDs: ids) { clicks.append(payload) } })
        themes.onChange = { _ in menus.refreshChecks() }
        var checks = 0
        func expect(_ value: @autoclosure () -> Bool, _ message: String) { checks += 1; precondition(value(), message) }
        func menu(_ title: String) -> NSMenu { menus.bar.items.first { $0.title == title }!.submenu! }
        func entry(_ title: String, _ parent: String) -> NSMenuItem { menu(parent).items.first { $0.title == title }! }
        func titles(_ value: NSMenu) -> [String] { value.items.filter { !$0.isSeparatorItem }.map { $0.title } }
        expect(menus.bar.items.map { $0.title } == ["ZER0", "File", "Edit", "Conversation", "View", "Window", "Help"], "Conventional complete native hierarchy")
        let expected: [String: [String]] = [
            "ZER0": ["About ZER0", "Settings…", "Hide ZER0", "Hide Others", "Show All", "Quit ZER0"],
            "File": ["New Chat", "Open Project…", "Close Window"],
            "Edit": ["Undo", "Redo", "Cut", "Copy", "Paste", "Select All"],
            "Conversation": ["Stop", "Continue", "History"],
            "View": ["Toggle Sidebar", "Toggle Context Panel", "Appearance", "Dark Mode", "Light Mode"],
            "Window": ["Minimize", "Zoom", "Enter Full Screen", "Bring All to Front"],
            "Help": ["Keyboard Shortcuts", "Connection Diagnostics"]]
        for (parent, names) in expected { expect(titles(menu(parent)) == names, "No inert or invented menu entries in \(parent)") }
        let appearanceMenu = entry("Appearance", "View").submenu!
        expect(titles(appearanceMenu) == appearances.map { $0["name"]! } && appearances.count == 11, "Menu names derive the actual eleven APPEARANCES")
        for (parent, title, key, modifiers) in [
            ("ZER0", "Settings…", ",", NSEvent.ModifierFlags.command), ("ZER0", "Quit ZER0", "q", .command),
            ("ZER0", "Hide ZER0", "h", .command), ("ZER0", "Hide Others", "h", [.command, .option]),
            ("File", "New Chat", "n", .command), ("File", "Open Project…", "o", .command), ("File", "Close Window", "w", .command),
            ("Edit", "Undo", "z", .command), ("Edit", "Redo", "z", [.command, .shift]),
            ("Edit", "Cut", "x", .command), ("Edit", "Copy", "c", .command), ("Edit", "Paste", "v", .command), ("Edit", "Select All", "a", .command),
            ("Window", "Minimize", "m", .command), ("Window", "Enter Full Screen", "f", [.command, .control])] {
            let item = entry(title, parent)
            expect(item.keyEquivalent == key && item.keyEquivalentModifierMask == modifiers, "Conventional keyboard equivalent for \(title)")
        }
        for (parent, title, action) in [
            ("ZER0", "About ZER0", "orderFrontStandardAboutPanel:"), ("ZER0", "Hide ZER0", "hide:"), ("ZER0", "Hide Others", "hideOtherApplications:"),
            ("ZER0", "Show All", "unhideAllApplications:"), ("ZER0", "Quit ZER0", "terminate:"), ("File", "Close Window", "performClose:"),
            ("Edit", "Undo", "undo:"), ("Edit", "Redo", "redo:"), ("Edit", "Cut", "cut:"), ("Edit", "Copy", "copy:"), ("Edit", "Paste", "paste:"), ("Edit", "Select All", "selectAll:"),
            ("Window", "Minimize", "performMiniaturize:"), ("Window", "Zoom", "performZoom:"), ("Window", "Enter Full Screen", "toggleFullScreen:"), ("Window", "Bring All to Front", "arrangeInFront:")] {
            let item = entry(title, parent)
            expect(item.target == nil && item.action == Selector(action), "\(title) stays in the native first-responder chain")
        }
        let newChat = entry("New Chat", "File"), stop = entry("Stop", "Conversation"), continueTask = entry("Continue", "Conversation")
        expect(!menus.validateMenuItem(newChat) && !menus.validateMenuItem(stop) && !menus.validateMenuItem(continueTask), "Unknown web state disables commands")
        menus.selected(stop); expect(clicks.isEmpty, "Disabled commands never dispatch")
        let fileMenu = menu("File")
        expect(!fileMenu.items.contains { ["Open in Split View", "Open in New Window"].contains($0.title) }, "Normal native menus omit additional view commands; policy machinery remains closed")
        enabled = Set(MenuCommand.allCases)
        for (index, appearance) in appearances.enumerated() {
            for mode in ["dark", "light"] {
                let value: [String: Any] = ["version": 1, "mode": mode, "appearance": appearance["id"]!]
                themes.accept(value) // Same accepted Settings -> native preference path.
                expect(appearanceMenu.items[index].state == .on && appearanceMenu.items.filter { $0.state == .on }.count == 1, "Every appearance has one native checkmark")
                expect(entry("Dark Mode", "View").state == (mode == "dark" ? .on : .off) && entry("Light Mode", "View").state == (mode == "light" ? .on : .off), "Independent checked modes")
                expect(themes.current == ThemePreferences(allowedIDs: ids, read: { stored }, write: { _ in fatalError("Read cannot persist") }).current, "Shared existing preference survives reload")
                menus.selected(appearanceMenu.items[index]); expect(clicks.last == ["command": "appearance", "value": appearance["id"]!], "Native appearance click emits only the allowed intent")
            }
        }
        expect(writes == 22, "Exactly one injected write per accepted Settings preference")
        menus.selected(entry("Light Mode", "View")); expect(clicks.last == ["command": "mode", "value": "light"], "Mode click uses web theme pipeline intent")
        for title in ["Settings…", "New Chat", "Open Project…"] { let parent = title == "Settings…" ? "ZER0" : "File"; menus.selected(entry(title, parent)) }
        expect(clicks.suffix(3).map { $0["command"]! } == ["settings", "newChat", "openProject"], "Menu callbacks retain closed actions")
        enabled = []; menus.selected(newChat); expect(clicks.last == ["command": "openProject"], "Late invalidation rechecks availability at click")
        expect(MenuPolicy.enabled(["version":1,"enabled":[]]) == [], "Empty offline/unknown state accepted")
        expect(MenuPolicy.enabled(["version":1,"enabled":MenuCommand.allCases.map { $0.rawValue }]) == Set(MenuCommand.allCases), "Only the closed enum is accepted")
        for value: Any in [["version":true,"enabled":[]], ["version":1,"enabled":["run"]], ["version":1,"enabled":["stopTask","stopTask"]], ["version":1,"enabled":[],"script":"run"], ["version":2,"enabled":[]], "run"] { expect(MenuPolicy.enabled(value) == nil, "Reject arbitrary or expanded native state") }
        func trusted(current: URL? = HostPolicy.entry, frame: URL? = HostPolicy.entry, main: Bool = true, scheme: String = "http", host: String = "127.0.0.1", port: Int = 8090, same: Bool = true) -> Bool {
            MenuPolicy.trusted(currentURL: current, frameURL: frame, mainFrame: main, scheme: scheme, host: host, port: port, sameWebView: same)
        }
        expect(trusted(), "Existing exact main-frame guard accepts only trusted local UI")
        expect(!trusted(current:nil) && !trusted(frame:nil) && !trusted(main:false) && !trusted(same:false), "No unknown document, subframe or different WK sender")
        expect(!trusted(scheme:"https") && !trusted(host:"localhost") && !trusted(port:8787), "Exact security origin preserved")
        for raw in ["http://127.0.0.1:8090/other.html", "http://127.0.0.1:8090/zer0.html?x=1", "http://owner@127.0.0.1:8090/zer0.html", "file:///tmp/zer0.html"] {
            expect(!trusted(current:URL(string:raw)) && !trusted(frame:URL(string:raw)), "Current and frame URLs both exact")
        }
        for command in MenuCommand.allCases {
            let value = command == .appearance ? "teal" : command == .mode ? "light" : nil
            let script = MenuPolicy.script(command, value:value, allowedIDs:ids)!
            let prefix = "window.dispatchEvent(new CustomEvent('zer0:menu',{detail:"
            let json = String(script.dropFirst(prefix.count).dropLast("}));".count))
            let payload = try JSONSerialization.jsonObject(with:Data(json.utf8)) as! [String:String]
            expect(payload == command.payload(value:value,allowedIDs:ids), "Fixed native event serializes only known values")
        }
        expect(MenuPolicy.script(.settings,value:"run",allowedIDs:ids) == nil && MenuPolicy.script(.appearance,value:"unknown",allowedIDs:ids) == nil && MenuPolicy.script(.mode,value:"system",allowedIDs:ids) == nil, "No generic execution path")
        let open:[String:Any] = ["version":1,"action":"new-window","access":"user","conversationId":"c_example_123"]
        expect(ConversationOpenRequest(open)?.conversationId == "c_example_123","Closed identified open request")
        for access in ["user","advanced","admin"] {var v=open;v["access"]=access;expect(ConversationOpenRequest(v)?.access == access,"Known scoped access only")}
        for (key,value):(String,Any) in [("version",true),("version",2),("action","navigate"),("access","root"),("conversationId",""),("conversationId",String(repeating:"a",count:201)),("conversationId","   "),("conversationId","x\0"),("url","http://example.org")] {
            var v=open;v[key]=value;expect(ConversationOpenRequest(v)==nil,"Malformed or expanded open rejected")
        }
        var historical=open;historical["conversationId"]="old/path?query#identity\""
        expect(ConversationOpenRequest(historical)?.conversationId == historical["conversationId"] as? String,"Historical IDs are data, never path or script authority")
        let request=ConversationOpenRequest(open)!
        let json=try JSONSerialization.jsonObject(with:Data(request.bootstrap.dropFirst("window.__ZER0_CONVERSATION_OPEN__=".count).dropLast().utf8)) as! [String:Any]
        expect(Set(json.keys)==["version","access","conversationId"] && json["conversationId"] as? String == request.conversationId,"Bootstrap is data only, with action omitted")
        expect(ConversationOpenPolicy.allowed(documentReady:true,currentURL:HostPolicy.entry,frameURL:HostPolicy.entry,mainFrame:true,scheme:"http",host:"127.0.0.1",port:8090,sameWebView:true),"Exact loaded main frame can request a window")
        expect(!ConversationOpenPolicy.allowed(documentReady:false,currentURL:HostPolicy.entry,frameURL:HostPolicy.entry,mainFrame:true,scheme:"http",host:"127.0.0.1",port:8090,sameWebView:true),"An unloaded document cannot open a window")
        for (current,frame,main,scheme,host,port,same) in [
            (HostPolicy.entry,HostPolicy.entry,false,"http","127.0.0.1",8090,true),
            (HostPolicy.entry,HostPolicy.entry,true,"http","127.0.0.1",8090,false),
            (HostPolicy.entry,HostPolicy.entry,true,"http","127.0.0.1",8787,true),
            (URL(string:"http://127.0.0.1:8090/other.html")!,HostPolicy.entry,true,"http","127.0.0.1",8090,true),
            (HostPolicy.entry,URL(string:"http://127.0.0.1:8090/other.html")!,true,"http","127.0.0.1",8090,true)] {
            expect(!ConversationOpenPolicy.allowed(documentReady:true,currentURL:current,frameURL:frame,mainFrame:main,scheme:scheme,host:host,port:port,sameWebView:same),"Foreign, navigated, subframe and different WebView opens refuse")
        }
        let bridge = MenuBridge(allowedIDs:ids)
        expect(!bridge.available(.stopTask), "No WK document means no command authority")
        bridge.invalidate();expect(bridge.enabled.isEmpty, "Invalidation resets availability")
        print("Hidden native menus/policy: \(checks) assertions PASS; 11 appearances × 2 modes; injected preferences only; no window, WK load, GUI, service or Owner data action.")
    }
}
