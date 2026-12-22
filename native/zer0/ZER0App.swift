import AppKit

@main @MainActor final class ZER0App: NSObject, NSApplicationDelegate {
    private let windows=WindowHostCollection()
    private let codingDeveloperTools = CodingDeveloperTools()
    private var resourceFailure:String?
    private var session: SessionHost!
    private var frontend: FrontendHost?
    private var menus: ApplicationMenus!
    private var dock:DockPresentation?
    private var motionObserver:NSObjectProtocol?
    private let keepAwake=DockKeepAwake()
    private let notifications=DockNotifications()
    static func main() {
        QualificationGuard.requireAccount()
        let app = NSApplication.shared
        let delegate = ZER0App()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let tile=NSApp.dockTile
        if let baseURL=Bundle.main.url(forResource:"ZER0-dock-base",withExtension:"png"),
           let rimURL=Bundle.main.url(forResource:"ZER0-dock-rim",withExtension:"png"),
           let base=NSImage(contentsOf:baseURL),let rim=NSImage(contentsOf:rimURL) {
            // Same read-only preference authority as every window: the persisted, validated ZER0 theme.
            let presentation=DockPresentation(icon:base,rim:rim,appearance:ThemePreferences().current.appearance,reducedMotion:{NSWorkspace.shared.accessibilityDisplayShouldReduceMotion},display:{tile.display()})
            dock=presentation;tile.contentView=presentation.view;tile.display()
        }
        motionObserver=NSWorkspace.shared.notificationCenter.addObserver(forName:NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,object:nil,queue:.main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.dock?.motionPreferenceChanged() }
        }
        session = SessionHost()
        do {
            guard let resources=Bundle.main.resourceURL else {throw ViewerReleaseError.invalidManifest}
            frontend=try ReleaseLocation(resources:resources).frontend()
        } catch {resourceFailure="Compatible zeroOS interface configuration is missing or invalid. No services were changed."}
        let host=makeHost()
        _ = windows.retain(host)
        installMenus()
        host.show()
    }
    func applicationDidHide(_ notification: Notification) {for host in windows.hosts {host.applicationVisibilityChanged(false)}}
    func applicationDidUnhide(_ notification: Notification) {for host in windows.hosts {host.applicationVisibilityChanged(true)}}
    func applicationWillTerminate(_ notification: Notification) {
        keepAwake.update(working:false);dock?.stop()
        if let motionObserver {NSWorkspace.shared.notificationCenter.removeObserver(motionObserver)}
        for host in windows.hosts {host.dispose()};session.dispose()
    }
    private var focusedHost:WindowHost? {windows.focusedHost(keyWindow:NSApp.keyWindow)}
    private func makeHost(conversation:ConversationOpenRequest? = nil)->WindowHost {
        let host=WindowHost(session:session,frontend:frontend,resourceFailure:resourceFailure,
            frameAutosaveName:windows.hosts.isEmpty ? "ZER0DevelopmentWindow" : "",conversationOpen:conversation, codingDeveloperTools: codingDeveloperTools)
        host.onBecameKey={ [weak self,weak host] in
            guard let self,let host else{return};self.windows.becameKey(host);self.menus?.refreshChecks()
        }
        host.onDockActivityChange={ [weak self] in self?.syncDockProjection() }
        // Every accepted preference is persisted to the one key; the Dock follows the last one accepted.
        host.onMenuThemeChange={ [weak self,weak host] in
            self?.menus?.refreshChecks();if let host {self?.dock?.apply(appearance:host.currentMenuPreference.appearance)}
        }
        host.conversationViewsBridge.open={ [weak self] request in
            guard let self else {return "Conversation windows are unavailable."};return self.openWindow(request)
        }
        return host
    }
    private func openWindow(_ request:ConversationOpenRequest)->String? {
        guard windows.hosts.count<WindowHostCollection.limit else {return "ZER0 retains up to four conversation windows. Reopen an existing window to keep its unsent message."}
        let host=makeHost(conversation:request)
        guard windows.retain(host) else {host.dispose();return "Conversation window limit reached."}
        host.show();return nil
    }
    private func syncDockProjection() {
        let working=windows.hosts.contains{$0.dockWorking}
        dock?.update(working:working)
        keepAwake.update(working:working)
        let badge=windows.hosts.map(\.dockBadge).max() ?? 0
        NSApp.dockTile.badgeLabel = badge>0 ? String(badge) : nil
        NSApp.dockTile.display()
        for host in windows.hosts {
            if let notify=host.takeDockNotify() {notifications.deliver(notify)}
        }
    }
    private func installMenus() {
        let appearances = Bundle.main.object(forInfoDictionaryKey: "ZER0Appearances") as? [[String: String]] ?? []
        menus = ApplicationMenus(appearances: appearances, preference: { [weak self] in self?.focusedHost?.currentMenuPreference ?? .initial },
            available: { [weak self] command in self?.focusedHost?.menuAvailable(command) ?? false },
            send: { [weak self] command, value in
                guard let host=self?.focusedHost else { return }
                host.sendMenu(command,value:value)
            }, aboutTarget: self, aboutAction: #selector(about))
        NSApp.mainMenu = menus.bar; NSApp.windowsMenu = menus.windows; NSApp.helpMenu = menus.help
    }
    @objc private func about() {
        NSApp.orderFrontStandardAboutPanel(options: [.applicationName: "ZER0", .credits: NSAttributedString(string: "Local zeroOS interface. Close hides the window; tasks continue. Shared services remain owned by their existing launcher.")])
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {windows.reopenHost?.show();return true}
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let flags=windows.quitFlags
        // L247: the zeroOS installer's quit request skips this confirmation (its own confirm named ZER0); the quit
        // path below is unchanged and nothing is forced.
        if flags.any && !InstallerQuitRequest.current(requirement:PreviewProfile.installerQuitRequirement) {
            let alert=NSAlert();alert.messageText="Quit ZER0?";alert.informativeText=QuitState.warning(flags)
            alert.addButton(withTitle:"Keep ZER0 Open");alert.addButton(withTitle:"Quit ZER0")
            guard alert.runModal() == .alertSecondButtonReturn else {return .terminateCancel}
        }
        for host in windows.hosts {host.dispose()}
        return .terminateNow
    }
}
