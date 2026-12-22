import AppKit
import WebKit

/** Hidden component construction only: never show, order, activate, record, connect or start services. */
@main @MainActor struct ChromeTests {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let ids = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))) as! [String]
        var storedTheme: Any? = nil
        var themeWrites = 0
        let themes = ThemePreferences(allowedIDs: Set(ids), read: { storedTheme }, write: { storedTheme = $0; themeWrites += 1 })
        let session=SessionHost(probe:{ .unavailable })
        let host=WindowHost(session:session, themePreferences:themes, frameAutosaveName:"")
        var checks=0
        func expect(_ value:@autoclosure()->Bool,_ message:String) { checks += 1; precondition(value(),message) }
        expect(!host.window.isVisible,"A presentation test must never show its window")
        expect(host.window.styleMask.contains(.fullSizeContentView),"The web header must occupy the native titlebar area")
        expect(host.window.titleVisibility == .hidden,"No duplicate native title")
        expect(host.window.titlebarAppearsTransparent,"Native titlebar must not add a separate painted band")
        let darkRoom = NSColor(srgbRed: 9/255, green: 11/255, blue: 18/255, alpha: 1)
        expect(host.window.backgroundColor == darkRoom,"Native background must share the actual dark room endpoint")
        for type:NSWindow.ButtonType in [.closeButton,.miniaturizeButton,.zoomButton] {
            let button=host.window.standardWindowButton(type)
            expect(button != nil && button?.isHidden == false,"Actual AppKit traffic lights remain present")
            expect(button?.action != nil,"Native traffic-light action remains attached")
        }
        let root=host.window.contentView!
        root.layoutSubtreeIfNeeded()
        let web=root.subviews.compactMap { $0 as? WKWebView }.first!
        expect(abs(web.frame.maxY-root.bounds.maxY)<1,"No native services strip displaces the web top edge")
        expect(!root.subviews.contains { $0 is NSStackView },"Service commands must not create a stacked root strip")
        expect(web.configuration.websiteDataStore.isPersistent == false,"Ephemeral WK session behavior remains")
        expect(host.window.styleMask.contains(.titled) && host.window.styleMask.contains(.resizable),"Native titlebar/resize support stays")
        expect(host.window.minSize == NSSize(width:1080,height:720),"Accepted desktop minimum stays")
        let marker=web.configuration.userContentController.userScripts.first { $0.source.contains("zer0NativeChrome") }
        expect(marker?.isForMainFrameOnly == true && marker?.injectionTime == .atDocumentStart,"Chrome marker stays one-way and main-frame-only")
        let themeScript=web.configuration.userContentController.userScripts.first { $0.source.hasPrefix("window.__ZER0_THEME_PREFERENCE__=") }
        expect(themeScript?.isForMainFrameOnly == true && themeScript?.injectionTime == .atDocumentStart,"Validated initial theme is available before frontend startup")
        let unrelatedScript=WKUserScript(source:"void 0;",injectionTime:.atDocumentEnd,forMainFrameOnly:false)
        web.configuration.userContentController.addUserScript(unrelatedScript)
        func nextDocumentTheme() throws -> ThemePreference? {
            let scripts=web.configuration.userContentController.userScripts.filter { $0.source.hasPrefix("window.__ZER0_THEME_PREFERENCE__=") }
            expect(scripts.count == 1,"Theme updates keep exactly one next-document bootstrap")
            expect(scripts[0].isForMainFrameOnly && scripts[0].injectionTime == .atDocumentStart,"Updated bootstrap keeps its main-frame document-start boundary")
            expect(web.configuration.userContentController.userScripts.contains { $0 === marker } && web.configuration.userContentController.userScripts.contains { $0 === unrelatedScript },"Refreshing the bootstrap preserves other native user-script objects")
            let json=String(scripts[0].source.dropFirst("window.__ZER0_THEME_PREFERENCE__=".count).dropLast())
            return ThemePolicy.preference(try JSONSerialization.jsonObject(with:Data(json.utf8)),allowedIDs:Set(ids))
        }
        let defaultBootstrap=try nextDocumentTheme()
        expect(defaultBootstrap == ThemePreference(mode:"dark",appearance:"steel"),"The initial next-document bootstrap matches the default preference")
        expect(web.url == nil && themeWrites == 0,"Hidden construction reads an isolated theme without loading a URL or writing preferences")
        let nativeButtons = [NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].map { host.window.standardWindowButton($0)! }
        themes.accept(["version":1,"mode":"light","appearance":"ember"])
        let lightBootstrap=try nextDocumentTheme()
        expect(lightBootstrap == ThemePreference(mode:"light",appearance:"ember"),"The next document must restore the most recently accepted native theme")
        let lightRoom=NSColor(srgbRed:231/255,green:235/255,blue:241/255,alpha:1)
        expect(host.window.appearance?.name == .aqua && host.window.backgroundColor == lightRoom,"A valid light preference updates the real native chrome")
        expect(web.underPageBackgroundColor == lightRoom,"WK empty area participates in the native light room")
        expect(root.subviews.filter { $0.wantsLayer }.contains { $0.layer?.backgroundColor == lightRoom.cgColor },"The body fallback background follows light mode")
        expect(!host.window.isVisible,"Theme changes never show a window or change lifecycle custody")
        let lightWrites=themeWrites
        themes.accept(["version":1,"mode":"dark","appearance":"steel","command":"connect"])
        expect(host.window.appearance?.name == .aqua && themeWrites == lightWrites,"An expanded payload changes neither native chrome nor storage")
        themes.accept(["version":1,"mode":"dark","appearance":"deep"])
        let darkBootstrap=try nextDocumentTheme()
        expect(darkBootstrap == ThemePreference(mode:"dark",appearance:"deep"),"Repeated theme updates replace the bootstrap without duplication or stale appearance IDs")
        expect(host.window.appearance?.name == .darkAqua && host.window.backgroundColor == darkRoom && web.underPageBackgroundColor == darkRoom,"Returning to dark keeps native surfaces cohesive")
        for (index,type) in [NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].enumerated() {
            expect(host.window.standardWindowButton(type) === nativeButtons[index],"Appearance changes retain the real existing AppKit control")
        }
        let savedLight=ThemePreferences(allowedIDs:Set(ids),read:{ ["version":1,"mode":"light","appearance":"steel"] },write:{ _ in fatalError("Initial presentation must not write") })
        let lightHost=WindowHost(session:session,themePreferences:savedLight,frameAutosaveName:"")
        expect(lightHost.window.appearance?.name == .aqua && lightHost.window.backgroundColor == lightRoom,"Saved light mode applies during hidden initial construction")
        let lightWeb=lightHost.window.contentView!.subviews.compactMap { $0 as? WKWebView }.first!
        expect(lightWeb.url == nil && lightWeb.underPageBackgroundColor == lightRoom && !lightHost.window.isVisible,"Saved light startup is cohesive before any document load or window show")
        var geometry:[[String:Any]]=[]
        for size in [NSSize(width:1440,height:920),NSSize(width:1240,height:920),NSSize(width:1080,height:720)] {
            host.window.setContentSize(size); root.layoutSubtreeIfNeeded()
            var centers:[Double]=[]
            for type:NSWindow.ButtonType in [.closeButton,.miniaturizeButton,.zoomButton] {
                let button=host.window.standardWindowButton(type)!
                let point=button.convert(NSPoint(x:button.bounds.midX,y:button.bounds.midY),to:root)
                let fromTop=root.bounds.maxY-point.y;centers.append(Double(fromTop))
                expect(abs(fromTop-30)<1,"Traffic lights align with the shared 60px header after resize")
                let hit=root.superview!.hitTest(root.convert(point,to:root.superview))
                expect(hit === button,"A native traffic-light hit reaches its actual AppKit control")
            }
            for x in [size.width * 0.35, size.width * 0.5, size.width * 0.65] {
                for fromTop: CGFloat in [16, 30, 46] {
                    let point = NSPoint(x:x,y:root.bounds.maxY-fromTop)
                    expect(root.superview!.hitTest(root.convert(point,to:root.superview)) is ChromeDragView,"Blank header lane reaches native drag at every width")
                }
            }
            // Native overlays must not intercept either side's web header controls.
            for fromTop:CGFloat in [16,30,46] {
                for x in [size.width * 0.2, size.width * 0.8] {
                    let point=NSPoint(x:x,y:root.bounds.maxY-fromTop)
                    let hit=root.superview!.hitTest(root.convert(point,to:root.superview))
                    expect(hit === web || hit?.isDescendant(of:web) == true,"Web header hit area stays unobscured on both sides")
                }
            }
            geometry.append(["width":size.width,"height":size.height,"webTop":web.frame.maxY,"rootTop":root.bounds.maxY,"trafficTopCenters":centers,"windowVisible":host.window.isVisible])
        }
        if CommandLine.arguments.count>1 { try JSONSerialization.data(withJSONObject:geometry,options:.prettyPrinted).write(to:URL(fileURLWithPath:CommandLine.arguments[1])) }
        func labels(_ view:NSView)->[String] { (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap { labels($0) } }
        host.webView(web,didFailProvisionalNavigation:nil,withError:NSError(domain:"fixture",code:1))
        host.updateStatus()
        expect(labels(root).contains { $0.hasPrefix("ZER0 UI unavailable") },"Late service status must not erase the UI-load failure reason")
        host.webViewWebContentProcessDidTerminate(web)
        host.updateStatus()
        expect(labels(root).contains { $0.hasPrefix("Web presentation ended") },"Service status must not erase lost-document guidance")
        host.webView(web,didFinish:nil)
        expect(root.subviews.contains { $0.isHidden },"Successful UI load hides body-only fallback")
        print("Hidden native chrome component: \(checks) assertions PASS; no window shown or service/audio action invoked.")
    }
}
