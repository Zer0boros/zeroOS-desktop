import AppKit

/// Disposable visual harness. No SessionHost, WebKit, model, file picker or product data.
/// Theme uses the real ThemePreferences in this preview bundle's own defaults domain, never ZER0's.
@main @MainActor final class DockPreview:NSObject,NSApplicationDelegate {
    private var window:NSWindow!
    private var dock:DockPresentation!
    private var choice:NSSegmentedControl!
    private var reduce:NSButton!
    private var observer:NSObjectProtocol?
    private var picture:DockOrbView!
    private var status:NSTextField!
    private var theme:NSPopUpButton!
    private let preferences=ThemePreferences()
    static func main() {
        let app=NSApplication.shared,delegate=DockPreview()
        app.delegate=delegate;app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate){app.run()}
    }
    func applicationDidFinishLaunching(_ note:Notification) {
        let icon=NSImage(contentsOf:Bundle.main.url(forResource:"ZER0-dock-base",withExtension:"png")!)!
        let rim=NSImage(contentsOf:Bundle.main.url(forResource:"ZER0-dock-rim",withExtension:"png")!)!
        let tile=NSApp.dockTile
        picture=DockOrbView(icon:icon,rim:rim)
        dock=DockPresentation(icon:icon,rim:rim,appearance:preferences.current.appearance,reducedMotion:{[weak self] in self?.reduce?.state == .on || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion},display:{[weak self] in
            guard let self else {return}
            self.picture.icon=self.dock.view.icon;self.picture.rim=self.dock.view.rim
            self.picture.rimVisible=self.dock.view.rimVisible;self.picture.angle=self.dock.view.angle
            self.picture.needsDisplay=true
            tile.display()
        })
        tile.contentView=dock.view;tile.display()
        picture.icon=dock.view.icon;picture.rim=dock.view.rim
        preferences.onChange={[weak self] in self?.dock.apply(appearance:$0.appearance)}
        window=NSWindow(contentRect:NSRect(x:0,y:0,width:660,height:430),styleMask:[.titled,.closable,.miniaturizable],backing:.buffered,defer:false)
        window.title="ZER0 — themed Dock preview"
        picture.widthAnchor.constraint(equalToConstant:220).isActive=true;picture.heightAnchor.constraint(equalToConstant:220).isActive=true
        choice=NSSegmentedControl(labels:["Idle","Chat","Coding","Stale","Awaiting access"],trackingMode:.selectOne,target:self,action:#selector(change))
        choice.selectedSegment=0
        theme=NSPopUpButton(frame:.zero,pullsDown:false)
        for entry in Bundle.main.object(forInfoDictionaryKey:"ZER0Appearances") as? [[String:String]] ?? [] {
            theme.addItem(withTitle:entry["name"] ?? "");theme.lastItem?.representedObject=entry["id"]
        }
        theme.selectItem(at:max(0,theme.itemArray.firstIndex{$0.representedObject as? String == preferences.current.appearance} ?? 0))
        theme.target=self;theme.action=#selector(themeChanged)
        reduce=NSButton(checkboxWithTitle:"Preview reduced motion",target:self,action:#selector(change))
        status=NSTextField(labelWithString:"")
        let label=NSTextField(labelWithString:"Synthetic preview. Active work rotates the themed rim; the symbol stays upright.")
        label.font = .systemFont(ofSize:12)
        let stack=NSStackView(views:[picture,theme,choice,reduce,status,label]);stack.orientation = .vertical;stack.spacing=14
        stack.translatesAutoresizingMaskIntoConstraints=false;window.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo:window.contentView!.centerXAnchor),stack.centerYAnchor.constraint(equalTo:window.contentView!.centerYAnchor)])
        let menu=NSMenu(),item=NSMenuItem();menu.addItem(item);let appMenu=NSMenu();appMenu.addItem(withTitle:"Quit Preview",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q");item.submenu=appMenu;NSApp.mainMenu=menu
        observer=NSWorkspace.shared.notificationCenter.addObserver(forName:NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,object:nil,queue:.main){[weak self] _ in Task{@MainActor [weak self] in self?.change()}}
        change()
        window.center();window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true)
    }
    @objc private func themeChanged() {
        guard let id=theme.selectedItem?.representedObject as? String else {return}
        _=preferences.accept(["version":1,"mode":preferences.current.mode,"appearance":id]);change()
    }
    @objc private func change() {
        let state=choice.selectedSegment
        dock.update(working:state == 1 || state == 2)
        let name=choice.label(forSegment:state) ?? "Idle"
        let systemReduced=NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if systemReduced {status.stringValue="\(name) — static: macOS Reduce Motion is enabled."}
        else if reduce.state == .on {status.stringValue="\(name) — static: preview reduced motion is enabled."}
        else {status.stringValue="\(name) — \(dock.animating ? "rotating rim active in window + Dock" : "clean static orb (no active work)")"}
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
    func applicationWillTerminate(_ note:Notification) {dock.stop();if let observer {NSWorkspace.shared.notificationCenter.removeObserver(observer)}}
}
