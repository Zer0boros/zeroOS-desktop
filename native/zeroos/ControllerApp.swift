import AppKit

@main @MainActor final class ZeroOSControllerApp:NSObject,NSApplicationDelegate,NSMenuItemValidation {
    private var host:ControllerHost!
    private var view:ControllerWindow!
    private var quitPending=false
    static func main(){InstalledMaintenance.runIfRequested();QualificationGuard.requireAccount();let app=NSApplication.shared;let delegate=ZeroOSControllerApp();app.delegate=delegate;app.setActivationPolicy(.regular);withExtendedLifetime(delegate){app.run()}}
    func applicationDidFinishLaunching(_ notification:Notification) {
        let pair=Bundle.main.bundleURL.deletingLastPathComponent()
        let release=try? ControllerRelease(resources:Bundle.main.resourceURL!)
        host=ControllerHost(observe:{
            async let backend=SessionHost.observeBackend()
            let frontend:FrontendObservation
            if let release {frontend=await FrontendHost.observe(digest:release.frontendDigest)} else {frontend = .incompatible}
            return await ControllerObservation(backend:backend,frontend:frontend)
        },makeLauncher:{ [weak self] in
            guard let release else{throw ControllerReleaseError.invalidRelease}
            let entry=HostEntryClient(comparisonWindow:{ [weak self] in self?.view?.window },
                                      bringHoldForward:{ [weak self] in self?.view?.bringHoldForward() },
                                      consequenceIsCurrent:{ [weak self] in self?.view?.currentForHold == true })
            return try OwnedControllerLauncher(release:release.backend(pairRoot:pair),entryClient:entry)
        })
        host.prepareSetup={guard let release else{throw ControllerReleaseError.invalidRelease};return try release.setupBackend(pairRoot:pair)}
        host.preparePortable={guard let release else{throw ControllerReleaseError.invalidRelease};return try release.setupBackend(pairRoot:pair,portable:true)}
        host.prepareRecovery={guard let release else{throw ControllerReleaseError.invalidRelease};return try release.recoveryBackend(pairRoot:pair)}
        view=ControllerWindow(host:host);installMenus();view.show()
    }
    private func installMenus() {
        let bar=NSMenu(),appItem=NSMenuItem(),app=NSMenu(title:"zeroOS")
        appItem.submenu=app;bar.addItem(appItem)
        let about=NSMenuItem(title:"About zeroOS",action:#selector(about),keyEquivalent:"");about.target=self;app.addItem(about);app.addItem(.separator())
        let openWithoutStarting=NSMenuItem(title:"Open without starting",action:#selector(openWithoutStarting),keyEquivalent:"")
        openWithoutStarting.target=self;app.addItem(openWithoutStarting)
        let backupFolder=NSMenuItem(title:"Backup Folder…",action:#selector(backupFolder),keyEquivalent:"");backupFolder.target=self;app.addItem(backupFolder)
        let portable=NSMenuItem(title:"Create Encrypted Portable Backup…",action:#selector(portableBackup),keyEquivalent:"");portable.target=self;app.addItem(portable)
        // Owner t519u: recovery and disconnect live here, not in the window.
        let portableRestore=NSMenuItem(title:"Restore Encrypted Portable Backup…",action:#selector(portableRestore),keyEquivalent:"");portableRestore.target=self;app.addItem(portableRestore)
        let portableInterrupted=NSMenuItem(title:"Recover an Interrupted Portable Restore…",action:#selector(recoverPortableRestore),keyEquivalent:"");portableInterrupted.target=self;app.addItem(portableInterrupted)
        let recovery=NSMenuItem(title:"Recovery…",action:#selector(recovery),keyEquivalent:"");recovery.target=self;app.addItem(recovery)
        let interrupted=NSMenuItem(title:"Recover an interrupted operation…",action:#selector(recoverInterrupted),keyEquivalent:"");interrupted.target=self;app.addItem(interrupted)
        let disconnect=NSMenuItem(title:"Disconnect all browsers on this computer…",action:#selector(disconnectBrowsers),keyEquivalent:"");disconnect.target=self;app.addItem(disconnect);app.addItem(.separator())
        app.addItem(withTitle:"Hide zeroOS",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h");app.addItem(.separator())
        app.addItem(withTitle:"Quit zeroOS",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let windowItem=NSMenuItem(),windows=NSMenu(title:"Window");windowItem.submenu=windows;bar.addItem(windowItem)
        windows.addItem(withTitle:"Minimize",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        windows.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        let show=NSMenuItem(title:"Show zeroOS",action:#selector(showWindow),keyEquivalent:"");show.target=self;windows.addItem(show)
        NSApp.mainMenu=bar;NSApp.windowsMenu=windows
    }
    @objc private func about(){NSApp.orderFrontStandardAboutPanel(options:[.applicationName:"zeroOS",.credits:NSAttributedString(string:"Start, open and shut down zeroOS on this computer. Everything else is in your browser.")])}
    @objc private func showWindow(){view.show()}
    @objc private func openWithoutStarting(){view.openWithoutStarting()}
    func validateMenuItem(_ menuItem:NSMenuItem)->Bool {
        if menuItem.action == #selector(openWithoutStarting) {return host?.canStartFromOpen == true}
        return true
    }
    @objc private func backupFolder(){view.show();view.selectBackupFolder()}
    @objc private func portableBackup(){view.show();view.selectPortableBackupFolder()}
    @objc private func portableRestore(){view.show();view.selectPortableRestore()}
    @objc private func recoverPortableRestore(){view.show();view.selectPortableRecovery()}
    @objc private func recovery(){view.show();view.selectRecovery()}
    @objc private func recoverInterrupted(){view.show();view.recoverInterrupted()}
    @objc private func disconnectBrowsers(){view.show();view.forgetPairedKeys()}
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {false}
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows:Bool)->Bool {view.show();return true}
    func applicationWillTerminate(_ notification:Notification){view.dispose()} // No implicit service signal.
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        if quitPending {return .terminateLater}
        guard host.quitNeedsShutdown else{return .terminateNow}
        // L247: the zeroOS installer's quit request skips only this confirmation (its own confirm said zeroOS will
        // close). The same graceful shutdown below still runs, with its Chat confirmation; never a forced quit.
        if !InstallerQuitRequest.current(requirement:InstallerQuitRequest.controllerRequirement()) {
            let alert=NSAlert();alert.messageText="Quit zeroOS?";alert.informativeText="This controller owns a running or pending zeroOS session. Shut down zeroOS and wait for its launcher's graceful cleanup before quitting."
            alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Shut down zeroOS and quit")
            guard alert.runModal() == .alertSecondButtonReturn else{return .terminateCancel}
        }
        quitPending=true
        Task {let settled=await host.shutdown(confirmChat:ControllerWindow.confirmChatShutdown);quitPending=false;NSApp.reply(toApplicationShouldTerminate:settled)}
        return .terminateLater
    }
}
