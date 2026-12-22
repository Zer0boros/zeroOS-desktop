import AppKit

@MainActor final class ControllerWindow:NSObject,NSWindowDelegate {
    let window:NSWindow
    let statusLabel=NSTextField(labelWithString:"Services not verified")
    let detailLabel=NSTextField(wrappingLabelWithString:"")
    let elapsedLabel=NSTextField(labelWithString:"")
    let startButton=NSButton(title:"Start",target:nil,action:nil)
    let openButton=NSButton(title:"Open zeroOS",target:nil,action:nil)
    let shutdownButton=NSButton(title:"Shut down",target:nil,action:nil)
    private let host:ControllerHost
    private let browser:BrowserHandoff
    let core=CoreIdentityView(frame:.zero)
    // Never shown (Owner ruling 14); kept only because tests/NativeConsequenceProbe.swift still sets these.
    let pairButton=NSButton(title:"Pair ZER0",target:nil,action:nil)
    let forgetButton=NSButton(title:"Disconnect all browsers on this computer…",target:nil,action:nil)
    private var showingRecovery=false,showingSetup=false
    private let consequenceStack=NSStackView()
    let consequenceLabel=NSTextField(wrappingLabelWithString:"")
    let consequenceApplyButton=NSButton(title:"Apply",target:nil,action:nil)
    let consequenceCancelButton=NSButton(title:"Cancel",target:nil,action:nil)
    private var displayedConsequenceID:String?
    private let reduceMotion:()->Bool
    private var observers:[(NotificationCenter,NSObjectProtocol)]=[]
    private var clock:Timer?
    private var openFlight:Task<Void,Never>?
    private var sessionAvailable=true
    // Auditor L1: waking the Mac is not unlocking it. Availability needs an active session AND an unlocked screen.
    // X review L-3: asleep and the user session are separate facts. Waking clears only `asleep`;
    // a wake while another user owns the console must not make this session available.
    private var asleep=false
    private var sessionActive=true
    // X review L-3: seeded from the real lock state at launch (a locked launch is not available).
    private var screenLocked=ControllerWindow.systemScreenLocked()
    nonisolated static func systemScreenLocked()->Bool {
        guard let info=CGSessionCopyCurrentDictionary() as? [String:Any] else {return false}
        return (info["CGSSessionScreenIsLocked"] as? Bool) ?? ((info["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false)
    }
    private func updateSessionAvailable() { sessionAvailable = sessionActive && !asleep && !screenLocked }
    init(host:ControllerHost,openBrowser:((URL)->Void)?=nil,reduceMotion:@escaping ()->Bool={NSWorkspace.shared.accessibilityDisplayShouldReduceMotion}) {
        self.host=host;self.browser=openBrowser.map{open in BrowserHandoff(prepare:{URL(fileURLWithPath:"/synthetic/browser")},deliver:{url,_ in open(url)})} ?? BrowserHandoff.system();self.reduceMotion=reduceMotion
        window=NSWindow(contentRect:NSRect(x:0,y:0,width:540,height:370),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        super.init();updateSessionAvailable()
        browser.onChange={ [weak self] in self?.render() }
        window.title="zeroOS";window.isReleasedWhenClosed=false
        window.minSize=NSSize(width:480,height:340);window.center()
        let material=ControllerBackgroundView(frame:.zero)
        window.contentView=material
        let scroll=NSScrollView();scroll.hasVerticalScroller=true;scroll.autohidesScrollers=true;scroll.drawsBackground=false
        scroll.translatesAutoresizingMaskIntoConstraints=false;material.addSubview(scroll)
        let document=ControllerDocumentView();document.translatesAutoresizingMaskIntoConstraints=false;scroll.documentView=document
        let stack=NSStackView();stack.orientation = .vertical;stack.alignment = .centerX;stack.spacing=10;stack.detachesHiddenViews=true
        stack.translatesAutoresizingMaskIntoConstraints=false;document.addSubview(stack)
        core.translatesAutoresizingMaskIntoConstraints=false
        NSLayoutConstraint.activate([core.widthAnchor.constraint(equalToConstant:140),core.heightAnchor.constraint(equalToConstant:140)])
        statusLabel.font = .systemFont(ofSize:23,weight:.semibold);statusLabel.alignment = .center
        statusLabel.setAccessibilityLabel("zeroOS status")
        detailLabel.alignment = .center;detailLabel.maximumNumberOfLines=3
        detailLabel.textColor = .secondaryLabelColor;elapsedLabel.textColor = .secondaryLabelColor
        consequenceStack.orientation = .vertical;consequenceStack.alignment = .centerX;consequenceStack.spacing=8
        consequenceLabel.alignment = .center;consequenceLabel.maximumNumberOfLines=0
        consequenceApplyButton.target=self;consequenceApplyButton.action=#selector(applyConsequence)
        consequenceCancelButton.target=self;consequenceCancelButton.action=#selector(cancelConsequence)
        for button in [consequenceApplyButton,consequenceCancelButton] {button.bezelStyle = .rounded;button.keyEquivalent=""}
        let consequenceActions=NSStackView(views:[consequenceApplyButton,consequenceCancelButton]);consequenceActions.spacing=8
        consequenceStack.addArrangedSubview(consequenceLabel);consequenceStack.addArrangedSubview(consequenceActions)
        consequenceStack.isHidden=true
        let actions=NSStackView(views:[startButton,openButton,shutdownButton]);actions.spacing=10
        actions.translatesAutoresizingMaskIntoConstraints=false;material.addSubview(actions)
        for button in [startButton,openButton,shutdownButton] {button.bezelStyle = .rounded;button.target=self;button.setAccessibilityLabel(button.title)}
        startButton.action=#selector(startClicked);openButton.action=#selector(openZeroOS);shutdownButton.action=#selector(shutdownClicked)
        // Owner t519u: three buttons and one plain status line. Recovery lives in the app menu.
        elapsedLabel.isHidden=true
        for view in [core,statusLabel,consequenceStack,detailLabel] {stack.addArrangedSubview(view)}
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo:material.leadingAnchor),scroll.trailingAnchor.constraint(equalTo:material.trailingAnchor),scroll.topAnchor.constraint(equalTo:material.topAnchor),scroll.bottomAnchor.constraint(equalTo:actions.topAnchor,constant:-12),
            actions.centerXAnchor.constraint(equalTo:material.centerXAnchor),actions.leadingAnchor.constraint(greaterThanOrEqualTo:material.leadingAnchor,constant:20),actions.trailingAnchor.constraint(lessThanOrEqualTo:material.trailingAnchor,constant:-20),actions.bottomAnchor.constraint(equalTo:material.bottomAnchor,constant:-18),
            document.widthAnchor.constraint(equalTo:scroll.contentView.widthAnchor),stack.leadingAnchor.constraint(equalTo:document.leadingAnchor,constant:24),stack.trailingAnchor.constraint(equalTo:document.trailingAnchor,constant:-24),stack.topAnchor.constraint(equalTo:document.topAnchor,constant:12),stack.bottomAnchor.constraint(equalTo:document.bottomAnchor,constant:-12),
            detailLabel.widthAnchor.constraint(equalTo:stack.widthAnchor)
        ])
        window.delegate=self;window.initialFirstResponder=startButton
        // Record loss on the main queue before a rapid return can overwrite it.
        for name in [NSApplication.didHideNotification,NSApplication.didUnhideNotification,NSApplication.didBecomeActiveNotification,NSApplication.didResignActiveNotification] {
            observers.append((.default,NotificationCenter.default.addObserver(forName:name,object:nil,queue:.main){ [weak self] _ in MainActor.assumeIsolated {
                self?.render()
            } }))
        }
        let center=NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.sessionDidResignActiveNotification,NSWorkspace.willSleepNotification,NSWorkspace.screensDidSleepNotification,
                     NSWorkspace.sessionDidBecomeActiveNotification,NSWorkspace.didWakeNotification,NSWorkspace.screensDidWakeNotification] {
            observers.append((center,center.addObserver(forName:name,object:nil,queue:.main){ [weak self] _ in MainActor.assumeIsolated {
                guard let self else{return}
                switch name {
                case NSWorkspace.sessionDidResignActiveNotification: self.sessionActive=false
                case NSWorkspace.sessionDidBecomeActiveNotification: self.sessionActive=true
                case NSWorkspace.willSleepNotification,NSWorkspace.screensDidSleepNotification: self.asleep=true
                default: self.asleep=false
                }
                self.updateSessionAvailable()
                self.render()
            } }))
        }
        // Mac lock ends the admin unlock (memory only); unlocking the Mac does not restore it.
        let distributed=DistributedNotificationCenter.default()
        for name in ["com.apple.screenIsLocked","com.apple.screenIsUnlocked"] {
            observers.append((distributed,distributed.addObserver(forName:Notification.Name(name),object:nil,queue:.main){ [weak self] _ in MainActor.assumeIsolated {
                guard let self else{return}
                self.screenLocked = name=="com.apple.screenIsLocked"
                self.updateSessionAvailable()
                self.render()
            } }))
        }
        observers.append((center,center.addObserver(forName:NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,object:nil,queue:.main){ [weak self] _ in Task { @MainActor in self?.render() } }))
        host.backupFolderPickerAvailable={ [weak self] in self.map{!$0.offeringBackupFolder && $0.sessionAvailable} ?? false }
        host.onBackupFolderPicker={ [weak self] in guard let self else{return};self.show();self.showBackupFolder() }
        host.setup.onPortableCode={ [weak self] archive,code,retained in self?.showPortableCode(archive:archive,code:code,retained:retained) }
        host.onChange={ [weak self] in self?.render();if self?.host.takeAutomaticOpen()==true {self?.openTrusted(start:false)} };render()
        clock=Timer.scheduledTimer(withTimeInterval:3,repeats:true){ [weak self] _ in Task { @MainActor [weak self] in
            guard let self else{return}
            if (self.window.isVisible && !NSApp.isHidden) || self.host.pending || self.host.hasRunningLauncher {await self.host.refresh()}
        }}
    }
    private var offeringBackupFolder=false
    private func render() {
        reportConsequenceEnvironment()
        let confirmation=host.consequencePresentation
        displayedConsequenceID=confirmation?.request.id
        // Owner t519u: the system prompt is the only confirmation UI (once per session; Super every time).
        consequenceStack.isHidden=true
        consequenceApplyButton.isHidden=true;consequenceCancelButton.isHidden=true
        showingRecovery=confirmation==nil && (host.recovery.phase != nil || host.recovery.status != nil)
        if showingRecovery {
            let recovery=host.recovery
            consequenceStack.isHidden=false
            consequenceApplyButton.isHidden=recovery.phase==nil;consequenceCancelButton.isHidden=recovery.phase==nil
            consequenceApplyButton.isEnabled=recovery.canApply;consequenceCancelButton.isEnabled=true
            consequenceApplyButton.title="Apply exact offline recovery"
            consequenceLabel.stringValue=recovery.phase == nil ? (recovery.status ?? "") : recovery.disclosure+"\n"+(recovery.phase == .authenticating ? "Authenticate on this computer. Authentication alone does not apply recovery." : "Choose Apply to acknowledge the displayed permission and rollback consequences, or Cancel.")
        }
        showingSetup=confirmation==nil && !host.recovery.running && (host.setup.running || host.setup.status != nil)
        if showingSetup {
            showingRecovery=false;let setup=host.setup;consequenceStack.isHidden=false
            consequenceApplyButton.isHidden=setup.phase==nil;consequenceCancelButton.isHidden=setup.phase==nil
            consequenceApplyButton.isEnabled=setup.canApply;consequenceCancelButton.isEnabled=true
            consequenceApplyButton.title="Apply reviewed operation"
            consequenceLabel.stringValue=setup.disclosure+"\n"+(setup.status ?? "")
        }
        let presentation=ControllerPresentation(host:host)
        let changed=statusLabel.stringValue != presentation.title
        statusLabel.stringValue=presentation.title
        if presentation.startupWaitExpired {
            detailLabel.stringValue=presentation.guidance
        } else {
            detailLabel.stringValue=browser.error ?? (browser.opening ? "Opening zeroOS in your browser…" : host.consequenceStatus ?? host.pairingStatus ?? presentation.guidance)
        }
        elapsedLabel.stringValue=presentation.elapsed ?? "";elapsedLabel.isHidden=true
        let width=max(0,window.contentView!.bounds.width-48)
        consequenceLabel.preferredMaxLayoutWidth=width
        detailLabel.preferredMaxLayoutWidth=width
        core.present(presentation.tone,moving:presentation.moving,reduceMotion:reduceMotion(),visible:window.isVisible && !window.isMiniaturized && !NSApp.isHidden)
        if changed {NSAccessibility.post(element:statusLabel,notification:.valueChanged)}
        startButton.isEnabled=host.canStart;openButton.isEnabled=host.canOpenBrowser && !browser.opening;shutdownButton.isEnabled=host.canShutdown
    }
    func show(){window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true);render();Task{await host.refresh()}}
    private var currentEnvironment:ConsequenceEnvironment {
        ConsequenceEnvironment(visible:window.isVisible,minimized:window.isMiniaturized,
            hidden:NSApp.isHidden,active:NSApp.isActive,sessionAvailable:sessionAvailable)
    }
    var currentForHold:Bool {currentEnvironment.foreground}
    func bringHoldForward() {
        guard sessionAvailable else{return}
        if NSApp.isHidden {NSApp.unhide(nil)}
        if window.isMiniaturized {window.deminiaturize(nil)}
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        reportConsequenceEnvironment()
    }
    private func reportConsequenceEnvironment() {host.setConsequenceEnvironment(currentEnvironment)}
    @objc private func applyConsequence() {
        reportConsequenceEnvironment()
        if showingSetup {host.setup.apply();render();return}
        if showingRecovery {_ = host.recovery.apply();render();return}
        guard let id=displayedConsequenceID else{return}
        _ = host.applyConsequence(id)
        render()
    }
    @objc private func cancelConsequence() {host.cancelConsequence(displayedConsequenceID);render()}
    func windowShouldClose(_ sender:NSWindow)->Bool {openFlight?.cancel();sender.orderOut(nil);reportConsequenceEnvironment();core.stopMotion();return false}
    @objc func selectBackupFolder() {showBackupFolder()}
    private func showBackupFolder() {
        guard host.canChooseBackupFolder,!offeringBackupFolder else {
            showBackupFolderMessage("Start zeroOS before choosing a backup folder.")
            return
        }
        offeringBackupFolder=true
        Task { @MainActor in
            defer {offeringBackupFolder=false}
            do {
                let current=try await host.backupFolder()
                guard window.isKeyWindow,sessionAvailable,host.canChooseBackupFolder else{return}
                let initial=NSAlert()
                initial.messageText="Where should zeroOS save backups?"
                initial.informativeText="Choose a folder or use Desktop. You can save it as the default or use it once."
                initial.addButton(withTitle:"Choose Folder…")
                initial.addButton(withTitle:"Use Desktop")
                initial.addButton(withTitle:"Cancel")
                let selection=initial.runModal()
                guard sessionAvailable,host.canChooseBackupFolder else{return}
                let url:URL
                if selection == .alertSecondButtonReturn {
                    url=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Desktop")
                } else if selection == .alertFirstButtonReturn {
                    let panel=NSOpenPanel()
                    panel.canChooseDirectories=true;panel.canChooseFiles=false;panel.allowsMultipleSelection=false
                    panel.title="Choose a zeroOS backup folder";panel.prompt="Choose Folder"
                    if !current.path.isEmpty {panel.directoryURL=URL(fileURLWithPath:current.path,isDirectory:true)}
                    guard panel.runModal() == .OK,let selected=panel.url,sessionAvailable else{return}
                    url=selected
                } else {return}
                let choice=NSAlert()
                choice.messageText="Make this the default backup folder?"
                choice.informativeText=url.path
                choice.addButton(withTitle:"Make Default")
                choice.addButton(withTitle:"Back Up Here Once")
                choice.addButton(withTitle:"Cancel")
                let action=choice.runModal()
                guard action == .alertFirstButtonReturn || action == .alertSecondButtonReturn else{return}
                reportConsequenceEnvironment()
                try await host.chooseBackupFolder(url,makeDefault:action == .alertFirstButtonReturn)
                showBackupFolderMessage(action == .alertFirstButtonReturn ? "Default backup folder saved." : "Backup started in the selected folder.")
            } catch {
                showBackupFolderMessage((error as? BackupFolderChoiceError)?.message ?? "The backup folder was not changed.")
            }
        }
    }
    private func showBackupFolderMessage(_ message:String) {
        let alert=NSAlert();alert.messageText=message;alert.runModal()
    }
    private func showPortableCode(archive:String,code:String,retained:Bool) {
        let alert=NSAlert();alert.messageText="Save the recovery code separately"
        alert.informativeText="Your encrypted backup is saved at \(archive). Keep this code in your password manager. It is required to restore the archive and is shown once."
        if retained {alert.informativeText += "\n\nTemporary unencrypted backup data remains in a private folder on this computer."}
        let value=NSTextField(string:code);value.isEditable=false;value.isSelectable=true
        value.font = .monospacedSystemFont(ofSize:13,weight:.regular)
        value.frame=NSRect(x:0,y:0,width:420,height:24);alert.accessoryView=value
        alert.addButton(withTitle:"Done");alert.runModal()
    }
    @objc func selectPortableBackupFolder() {
        guard host.canMaintain else {showBackupFolderMessage("Shut down zeroOS before creating an encrypted portable backup.");return}
        let panel=NSOpenPanel();panel.canChooseDirectories=true;panel.canChooseFiles=false;panel.allowsMultipleSelection=false
        panel.title="Choose the encrypted portable backup folder";panel.prompt="Select folder"
        if panel.runModal() == .OK,let url=panel.url {reportConsequenceEnvironment();host.beginPortableExport(folder:url)}
    }
    @objc func selectPortableRestore() {
        guard host.canMaintain else {showBackupFolderMessage("Shut down zeroOS before restoring an encrypted portable backup.");return}
        let archivePicker=NSOpenPanel();archivePicker.canChooseDirectories=false;archivePicker.canChooseFiles=true;archivePicker.allowsMultipleSelection=false
        archivePicker.title="Choose an encrypted zeroOS backup";archivePicker.prompt="Select archive"
        guard archivePicker.runModal() == .OK,let archive=archivePicker.url,archive.pathExtension=="zeroosbackup" else{return}
        let folderPicker=NSOpenPanel();folderPicker.canChooseDirectories=true;folderPicker.canChooseFiles=false;folderPicker.canCreateDirectories=true;folderPicker.allowsMultipleSelection=false
        folderPicker.title="Choose the live data folder";folderPicker.message="Choose the current zeroOS data folder or an empty folder. Keep an external drive connected while zeroOS runs.";folderPicker.prompt="Select data folder"
        guard folderPicker.runModal() == .OK,let destination=folderPicker.url else{return}
        let alert=NSAlert();alert.messageText="Enter the separate recovery code"
        let input=NSSecureTextField(frame:NSRect(x:0,y:0,width:420,height:24));alert.accessoryView=input
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Verify backup")
        guard alert.runModal() == .alertSecondButtonReturn else{return}
        let code=input.stringValue;input.stringValue=""
        guard code.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {showBackupFolderMessage("Enter the 43-character code shown when this backup was created.");return}
        reportConsequenceEnvironment();host.beginPortableRestore(archive:archive,destination:destination,recoveryCode:code)
    }
    @objc func selectPortableRecovery() {
        guard host.canMaintain else {showBackupFolderMessage("Shut down zeroOS before recovering an interrupted portable restore.");return}
        let alert=NSAlert();alert.messageText="Recover an interrupted portable restore"
        alert.informativeText="Enter the operation ID that zeroOS showed for the interrupted portable restore."
        let input=NSTextField(frame:NSRect(x:0,y:0,width:420,height:24));alert.accessoryView=input
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Inspect operation")
        if alert.runModal() == .alertSecondButtonReturn {reportConsequenceEnvironment();host.recoverPortableRestore(operationID:input.stringValue)}
    }
    @objc func selectRecovery() {
        guard host.canStart else{return}
        let panel=NSOpenPanel();panel.canChooseDirectories=true;panel.canChooseFiles=false;panel.allowsMultipleSelection=false
        panel.title="Select a protected zeroOS checkpoint";panel.prompt="Qualify checkpoint"
        if panel.runModal() == .OK,let url=panel.url {reportConsequenceEnvironment();host.beginRecovery(backup:url)}
    }
    @objc func recoverInterrupted() {
        guard host.canStart else{return}
        let alert=NSAlert();alert.messageText="Recover an interrupted offline operation"
        alert.informativeText="Enter the exact operation ID from its retained journal. Existing durable evidence determines completion, rollback or refusal. This does not force recovery."
        let input=NSTextField(frame:NSRect(x:0,y:0,width:400,height:24));alert.accessoryView=input
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Inspect operation")
        if alert.runModal() == .alertSecondButtonReturn {reportConsequenceEnvironment();host.beginRecovery(operationID:input.stringValue)}
    }
    @objc func forgetPairedKeys(){
        let alert=NSAlert();alert.messageText="Disconnect all browsers on this computer?";alert.informativeText="Signs out every browser and ZER0 on this computer and forgets them. Phones are disconnected from Users & Access. Nothing is deleted."
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Disconnect all")
        if alert.runModal() == .alertSecondButtonReturn {Task{await host.forgetPairedKeys()}}
    }
    @objc private func startClicked() {
        #if ZEROOS_CODING_PREVIEW
        // Display routing only. The worker independently proves the blank root,
        // package-bound checkpoint and current authority before exposing Apply.
        guard PreviewProfile.packagePermitted(), QualificationGuard.permitted() else { return }
        let workspace = QualificationGuard.configurationDirectory.deletingLastPathComponent()
        let checkpoint = workspace.appendingPathComponent("first-use-checkpoint", isDirectory: true)
        var state = stat()
        if lstat(workspace.appendingPathComponent("data/identity").path, &state) != 0, errno == ENOENT {
            reportConsequenceEnvironment()
            host.beginSetup(checkpoint: checkpoint)
            return
        }
        #endif
        Task { await host.start(); await host.refresh() }
    }
    @objc func openZeroOS(){openTrusted(start:host.canStartFromOpen)}
    func openWithoutStarting() {
        guard host.canStartFromOpen else{return}
        openTrusted(start:false)
    }
    private func openTrusted(start:Bool) {
        guard host.canOpenBrowser,openFlight==nil else{return}
        let entry=host.entryForOpen(start:start)
        openFlight=Task { [weak self] in
            guard let self else{return}
            defer {self.openFlight=nil}
            await self.browser.open(entry:entry)
        }
    }
    @objc private func shutdownClicked(){Task{_ = await host.shutdown(confirmChat:Self.confirmChatShutdown,confirmUnknown:Self.confirmUnknownShutdown);await host.refresh()}}
    static func confirmChatShutdown(_ identity:ControllerChatShutdown)->Bool {
        let alert=NSAlert();alert.messageText="Stop the response and shut down zeroOS?"
        alert.informativeText="The unfinished Chat response will be cancelled. Other work must settle safely before shutdown."
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Stop response and shut down")
        return alert.runModal() == .alertSecondButtonReturn
    }
    static func confirmUnknownShutdown()->Bool {
        let alert=NSAlert();alert.messageText="Chat status cannot be verified; stop zeroOS anyway?"
        alert.informativeText="Active work may be interrupted. The owned launcher will request graceful shutdown; completion must still be verified."
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Stop zeroOS anyway")
        return alert.runModal() == .alertSecondButtonReturn
    }
    func windowDidResize(_ notification:Notification){render()}
    func windowDidMiniaturize(_ notification:Notification){reportConsequenceEnvironment();core.stopMotion()}
    func windowDidDeminiaturize(_ notification:Notification){render()}
    func dispose(){openFlight?.cancel();host.setConsequenceEnvironment(.unavailable);clock?.invalidate();clock=nil;core.stopMotion();for (center,token) in observers {center.removeObserver(token)};observers=[]}
}

// Top-aligned scrolling avoids the blank space an unflipped short document
// otherwise leaves above its identity. Disclosure content scrolls inside here.
private final class ControllerDocumentView:NSView {override var isFlipped:Bool {true}}
