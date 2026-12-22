import AppKit
import WebKit

/// Closed view identity only; canonical eligibility is checked by the authenticated frontend.
struct ConversationOpenRequest: Equatable {
    let access:String
    let conversationId:String
    init?(_ body:Any) {
        guard let value=body as? [String:Any],Set(value.keys)==["version","action","access","conversationId"],
              ConnectionProjection.integer(value["version"],min:1,max:1)==1,
              value["action"] as? String == "new-window",let access=value["access"] as? String,
              ["user","advanced","admin"].contains(access),let id=value["conversationId"] as? String,
              !id.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,id.utf16.count<=200,
              !id.contains("\0") else {return nil}
        self.access=access;conversationId=id
    }
    var value:[String:Any] {["version":1,"access":access,"conversationId":conversationId]}
    var bootstrap:String {
        let data=try! JSONSerialization.data(withJSONObject:value,options:.sortedKeys)
        return "window.__ZER0_CONVERSATION_OPEN__="+String(decoding:data,as:UTF8.self)+";"
    }
}
enum ConversationOpenPolicy {
    static let bootstrap="window.__ZER0_NATIVE_CONVERSATION_VIEWS__=true;"
    static func allowed(documentReady:Bool,currentURL:URL?,frameURL:URL?,mainFrame:Bool,scheme:String,host:String,port:Int,sameWebView:Bool)->Bool {
        documentReady && MenuPolicy.trusted(currentURL:currentURL,frameURL:frameURL,mainFrame:mainFrame,scheme:scheme,host:host,port:port,sameWebView:sameWebView)
    }
}
@MainActor final class ConversationViewsBridge:NSObject,WKScriptMessageHandlerWithReply {
    weak var webView:WKWebView?
    var documentReady=false
    var open:((ConversationOpenRequest)->String?)?
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage,replyHandler:@escaping (Any?,String?)->Void) {
        let frame=message.frameInfo,origin=frame.securityOrigin
        guard let webView,ConversationOpenPolicy.allowed(documentReady:documentReady,currentURL:webView.url,frameURL:frame.request.url,mainFrame:frame.isMainFrame,scheme:origin.protocol,host:origin.host,port:origin.port,sameWebView:message.webView === webView),let request=ConversationOpenRequest(message.body) else {
            replyHandler(["ok":false,"message":"This conversation window request is unavailable."],nil);return
        }
        guard let open else {replyHandler(["ok":false,"message":"Conversation windows are unavailable."],nil);return}
        if let message=open(request) {replyHandler(["ok":false,"message":message],nil)}
        else {replyHandler(["ok":true],nil)}
    }
}
/// Hidden hosts remain retained; capacity counts both visible and hidden views.
@MainActor final class WindowHostCollection {
    static let limit=4
    private(set) var hosts:[WindowHost]=[]
    private weak var lastKey:WindowHost?
    func retain(_ host:WindowHost)->Bool {
        guard hosts.count<Self.limit,!hosts.contains(where:{$0 === host}) else {return false}
        hosts.append(host);return true
    }
    func becameKey(_ host:WindowHost) {if hosts.contains(where:{$0 === host}) {lastKey=host}}
    func focusedHost(keyWindow:NSWindow?)->WindowHost? {hosts.first(where:{$0.window === keyWindow})}
    var reopenHost:WindowHost? {lastKey ?? hosts.first}
    var quitFlags:QuitFlags {QuitFlags.aggregate(hosts.map{$0.quitBridge.state.flags})}
}

/// The file input is available only to the exact loaded ZER0 document.
enum FileOpenPanelPolicy {
    static func allowed(documentReady: Bool, currentURL: URL?, frameURL: URL?, mainFrame: Bool,
                        scheme: String, host: String, port: Int, sameWebView: Bool) -> Bool {
        documentReady && MenuPolicy.trusted(currentURL: currentURL, frameURL: frameURL,
            mainFrame: mainFrame, scheme: scheme, host: host, port: port, sameWebView: sameWebView)
    }
}

/// One pending WebKit completion. Late NSOpenPanel callbacks cannot complete a newer request.
@MainActor final class FileOpenPanelSession {
    private struct Pending {
        let id: UUID
        let cancelPanel: () -> Void
        let completion: ([URL]?) -> Void
    }
    private var pending: Pending?
    func begin(cancelPanel: @escaping () -> Void, completion: @escaping ([URL]?) -> Void) -> UUID? {
        guard pending == nil else { completion(nil); return nil }
        let id = UUID()
        pending = Pending(id: id, cancelPanel: cancelPanel, completion: completion)
        return id
    }
    func complete(_ id: UUID, urls: [URL]?) {
        guard let current = pending, current.id == id else { return }
        pending = nil
        current.completion(urls)
    }
    func invalidate() {
        guard let current = pending else { return }
        pending = nil
        current.cancelPanel()
        current.completion(nil)
    }
}

@MainActor final class WindowHost: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let menuBridge: MenuBridge
    let conversationViewsBridge=ConversationViewsBridge()
    var onBecameKey:(()->Void)?
    private var statusSubscription:UUID?
    var currentMenuPreference: ThemePreference { theme.preferences.current }
    var onMenuThemeChange: (() -> Void)?
    let window: NSWindow
    private let webView: WKWebView
    private let fileOpenPanel = FileOpenPanelSession()
    private let dictation=DictationBridge()
    private let pairingKey=PairingKeyBridge()
    private let status = NSTextField(wrappingLabelWithString: "")
    private let statusDetail=NSTextField(wrappingLabelWithString: "")
    private let stageIndicator=NSProgressIndicator()
    private let stageRow=NSStackView()
    private let reduceMotion:()->Bool
    private let stageStatus=NSTextField(wrappingLabelWithString: "")
    private let durationStatus=NSTextField(wrappingLabelWithString: "")
    private let diagnosticStatus=NSTextField(wrappingLabelWithString: "")
    private let writeDiagnosticText:(String)->Void
    private let diagnosticDetails=NSStackView()
    private let detailsButton=NSButton(title:"Details",target:nil,action:nil)
    private let servicesButton=NSButton()
    private var statusClock:Timer?
    private let connectionBridge=ConnectionStatusBridge()
    let quitBridge=QuitStatusBridge()
    let dockBridge=DockActivityBridge()
    var onDockActivityChange:(()->Void)?
    var dockWorking:Bool {dockBridge.working}
    var dockBadge:Int {dockBridge.badge}
    func takeDockNotify()->DockNotifyRequest? {dockBridge.takeNotify()}
    private var waiting:FrontendWaitingObserver?
    private let session: SessionHost
    private let frontend: FrontendHost?
    private let resourceFailure: String?
    private let theme: ThemePresentation
    private var themeBootstrap: WKUserScript
    private var chrome: ChromePresentation!
    private let servicesPanel=ServicesPanelView()
    private let servicesStack=NSStackView()
    private let servicesScroll=NSScrollView()
    private let codingDeveloperTools: CodingDeveloperTools?
    private let developerToolsNotice = NSTextField(wrappingLabelWithString: "")
    private let installDeveloperToolsButton = NSButton(title: "Install Apple developer tools", target: nil, action: nil)
    private var developerToolsEntry: UUID?
    private let clearPairingButton=NSButton(title:"Clear client pairing",target:nil,action:nil)
    private let reconnectButton=NSButton(title:"Reconnect",target:nil,action:nil)
    private var headingWidth:NSLayoutConstraint!
    private var scrollWidth:NSLayoutConstraint!
    private var scrollHeight:NSLayoutConstraint!
    private var localEvents:Any?
    private weak var previousResponder:NSResponder?

    private let fallback = NSStackView()
    private let fallbackContainer = NSView()
    private let fallbackReconnectButton=NSButton(title:"Reconnect",target:nil,action:nil)
    private let fallbackStatus = NSTextField(wrappingLabelWithString: "")
    private var documentReady = false
    private var fileInputReady = false
    private var loadingDocument = false
    private var presentationFailure: String?
    init(session: SessionHost, frontend: FrontendHost? = nil, resourceFailure: String? = nil, themePreferences: ThemePreferences? = nil, frameAutosaveName: String = "ZER0DevelopmentWindow",reduceMotion:@escaping ()->Bool = {NSWorkspace.shared.accessibilityDisplayShouldReduceMotion},conversationOpen:ConversationOpenRequest? = nil,writeDiagnosticText:@escaping (String)->Void = {text in let board=NSPasteboard.general;board.clearContents();board.setString(text,forType:.string)}, codingDeveloperTools: CodingDeveloperTools? = nil) {
        self.codingDeveloperTools = codingDeveloperTools
        self.writeDiagnosticText=writeDiagnosticText
        self.session = session;self.reduceMotion=reduceMotion
        self.frontend = frontend; self.resourceFailure = resourceFailure
        theme = ThemePresentation(preferences: themePreferences ?? ThemePreferences())
        menuBridge = MenuBridge(allowedIDs: theme.preferences.allowedIDs)
        themeBootstrap = WKUserScript(source: ThemePresentation.initialScript(theme.preferences.current), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        let configuration = WKWebViewConfiguration()
        if #available(macOS 14.0, *) {configuration.websiteDataStore = QualificationGuard.previewNamespace == nil ? WKWebsiteDataStore(forIdentifier:UUID(uuidString:PairingStoreIdentity.uuid)!) : .nonPersistent()
            // Pairing key is held by the fixed signed key helper (Contents/Helpers), not WebCrypto storage.
            // .page because the trusted caller is the page's own bundle (browserProof.ts); script running in
            // the trusted main frame is therefore trusted for bounded signing. Mitigated by the production
            // zer0.html CSP (no inline/foreign script, no frames), the helper's tuple/session policy, and
            // the native-only Clear. Moving the caller into a dedicated WKContentWorld is a later redesign.
            configuration.userContentController.addScriptMessageHandler(pairingKey,contentWorld:.page,name:"zer0PairingKey")}
        else {configuration.websiteDataStore = .nonPersistent()} // Older macOS has no remembered native credential qualification.
        // API/content replies are no-store; presentation/drafts remain memory-only.
        configuration.websiteDataStore.removeData(ofTypes:[WKWebsiteDataTypeDiskCache,WKWebsiteDataTypeMemoryCache],modifiedSince:.distantPast,completionHandler:{})
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        // Closed, main-frame-bound dictation only. No backend/tool/file/process capability.
        configuration.userContentController.addScriptMessageHandler(dictation,contentWorld:.page,name:"zer0Dictation")
        // Three-field presentation preference only, bound to the existing exact trusted main frame.
        configuration.userContentController.addScriptMessageHandler(theme, contentWorld: .page, name: "zer0Theme")
        configuration.userContentController.add(menuBridge, contentWorld: .page, name: "zer0Menu")
        configuration.userContentController.add(connectionBridge,contentWorld:.page,name:"zer0ConnectionStatus")
        configuration.userContentController.addScriptMessageHandler(conversationViewsBridge,contentWorld:.page,name:"zer0ConversationViews")
        configuration.userContentController.add(quitBridge,contentWorld:.page,name:"zer0QuitStatus")
        configuration.userContentController.add(dockBridge,contentWorld:.page,name:"zer0DockActivity")
        configuration.userContentController.addUserScript(WKUserScript(source: MenuPolicy.bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.userContentController.addUserScript(WKUserScript(source:ConversationOpenPolicy.bootstrap,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        if let conversationOpen {configuration.userContentController.addUserScript(WKUserScript(source:conversationOpen.bootstrap,injectionTime:.atDocumentStart,forMainFrameOnly:true))}
        configuration.userContentController.addUserScript(themeBootstrap)
        webView = WKWebView(frame: .zero, configuration: configuration)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 920),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        super.init()
        servicesPanel.onClose={ [weak self] in self?.closeServices() }
        dictation.webView=webView
        pairingKey.webView=webView
        pairingKey.onOwnerAction={ [weak self] text in self?.presentPairingNotice(text) }
        theme.webView=webView
        menuBridge.webView=webView
        menuBridge.onSetUpNewPairing = { [weak self] in
            guard let self, self.window.isKeyWindow, self.window.attachedSheet == nil else { return }
            self.setUpNewPairing()
        }
        menuBridge.onShowLocalServices = { [weak self] in
            guard let self, self.window.isKeyWindow, self.window.attachedSheet == nil else { return }
            self.showServices()
        }
        connectionBridge.webView=webView
        quitBridge.webView=webView
        dockBridge.webView=webView
        dockBridge.onChange={ [weak self] in self?.onDockActivityChange?() }
        conversationViewsBridge.webView=webView
        if let frontend {
            waiting=FrontendWaitingObserver(frontend:frontend)
            waiting?.onObservation={ [weak self] value in self?.handleFrontend(value) }
        }
        connectionBridge.onProjection = { [weak session] value in session?.presentConnection(value) }
        window.title = "ZER0"
        window.minSize = NSSize(width: 1080, height: 720)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName(frameAutosaveName)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        status.font = .systemFont(ofSize: 15,weight:.semibold)
        statusDetail.font = .systemFont(ofSize:12);statusDetail.textColor = .secondaryLabelColor
        stageStatus.font = .systemFont(ofSize:12,weight:.medium)
        durationStatus.font = .systemFont(ofSize:12);durationStatus.textColor = .secondaryLabelColor
        diagnosticStatus.font = .systemFont(ofSize:11);diagnosticStatus.textColor = .secondaryLabelColor
        let reconnect=reconnectButton;reconnect.target=self;reconnect.action=#selector(reconnectClicked)
        detailsButton.target=self;detailsButton.action=#selector(toggleDiagnostics)
        let close=NSButton(title:"Close",target:self,action:#selector(closeServices))
        close.title="";close.image=NSImage(systemSymbolName:"xmark",accessibilityDescription:"Close Local services");close.isBordered=false
        close.setAccessibilityLabel("Close Local services");close.toolTip="Close Local services"
        let spacer=NSView();spacer.setContentHuggingPriority(.defaultLow,for:.horizontal)
        let heading=NSStackView(views:[status,spacer,close]);heading.spacing=8
        headingWidth=heading.widthAnchor.constraint(equalToConstant:352);headingWidth.isActive=true
        clearPairingButton.target=self;clearPairingButton.action=#selector(clearClientPairing)
        let actions=NSStackView(views:[reconnect,detailsButton,clearPairingButton]);actions.spacing=8;actions.detachesHiddenViews=true
        for button in [reconnect,detailsButton] {button.controlSize = .small;button.font = .systemFont(ofSize:12)}
        let copy=NSButton(title:"Copy Sanitized Diagnostics",target:self,action:#selector(copyDiagnostics))
        let scroll=servicesScroll;scroll.hasVerticalScroller=true;scroll.drawsBackground=false
        let document=NSView();scroll.documentView=document
        diagnosticStatus.translatesAutoresizingMaskIntoConstraints=false;document.addSubview(diagnosticStatus)
        document.translatesAutoresizingMaskIntoConstraints=false
        scrollHeight=scroll.heightAnchor.constraint(equalToConstant:220);scrollHeight.isActive=true
        NSLayoutConstraint.activate([document.widthAnchor.constraint(equalTo:scroll.contentView.widthAnchor),diagnosticStatus.topAnchor.constraint(equalTo:document.topAnchor),diagnosticStatus.leadingAnchor.constraint(equalTo:document.leadingAnchor,constant:4),diagnosticStatus.trailingAnchor.constraint(equalTo:document.trailingAnchor,constant:-4),diagnosticStatus.bottomAnchor.constraint(equalTo:document.bottomAnchor)])
        diagnosticDetails.orientation = .vertical;diagnosticDetails.alignment = .leading;diagnosticDetails.spacing=10
        diagnosticDetails.addArrangedSubview(scroll);diagnosticDetails.addArrangedSubview(copy)
        diagnosticDetails.isHidden=true
        stageIndicator.style = .spinning;stageIndicator.isIndeterminate=true;stageIndicator.isDisplayedWhenStopped=true
        NSLayoutConstraint.activate([stageIndicator.widthAnchor.constraint(equalToConstant:14),stageIndicator.heightAnchor.constraint(equalToConstant:14)])
        stageRow.orientation = .horizontal;stageRow.spacing=6;stageRow.detachesHiddenViews=true
        stageRow.addArrangedSubview(stageIndicator);stageRow.addArrangedSubview(stageStatus)
        let details=servicesStack
        developerToolsNotice.isHidden = true
        installDeveloperToolsButton.isHidden = true
        installDeveloperToolsButton.target = self
        installDeveloperToolsButton.action = #selector(installDeveloperToolsClicked)
        for view in [heading,statusDetail,stageRow,durationStatus,developerToolsNotice,installDeveloperToolsButton,actions,diagnosticDetails] {
            details.addArrangedSubview(view)
        }
        details.orientation = .vertical;details.alignment = .leading;details.spacing=8;details.detachesHiddenViews=true
        details.edgeInsets=NSEdgeInsets(top:12,left:14,bottom:12,right:14)
        details.translatesAutoresizingMaskIntoConstraints=false
        servicesPanel.material = .popover;servicesPanel.blendingMode = .withinWindow;servicesPanel.state = .active
        servicesPanel.wantsLayer=true;servicesPanel.layer?.cornerRadius=12;servicesPanel.layer?.masksToBounds=true;servicesPanel.layer?.borderWidth=1
        servicesPanel.autoresizingMask=[.minXMargin,.minYMargin];servicesPanel.isHidden=true
        servicesPanel.setAccessibilityLabel("Local services");servicesPanel.setAccessibilityRole(.group)
        servicesPanel.addSubview(details)
        scrollWidth=scroll.widthAnchor.constraint(equalToConstant:352);scrollWidth.isActive=true
        NSLayoutConstraint.activate([details.leadingAnchor.constraint(equalTo:servicesPanel.leadingAnchor),details.trailingAnchor.constraint(equalTo:servicesPanel.trailingAnchor),details.topAnchor.constraint(equalTo:servicesPanel.topAnchor)])
        let services=servicesButton
        services.image=NSImage(systemSymbolName:"ellipsis.circle",accessibilityDescription:"Local services and connection")
        services.target=self;services.action=#selector(servicesClicked)
        services.isBordered = false
        services.contentTintColor = .secondaryLabelColor
        services.toolTip = "Local services · native connection details, Reconnect and read-only diagnostics"
        services.setAccessibilityLabel("Local services and connection")
        let root = NSView()
        window.contentView = root
        webView.translatesAutoresizingMaskIntoConstraints = false; root.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: root.topAnchor), webView.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: root.trailingAnchor), webView.bottomAnchor.constraint(equalTo: root.bottomAnchor)
        ])
        // Body-only failure presentation, never a second normal header/services strip.
        let unavailable = NSTextField(labelWithString: "ZER0")
        unavailable.font = .systemFont(ofSize: 22, weight: .semibold)
        fallbackStatus.font = .systemFont(ofSize: 13)
        fallbackStatus.textColor = .secondaryLabelColor
        fallback.orientation = .vertical; fallback.alignment = .leading; fallback.spacing = 16
        fallback.wantsLayer = true; fallback.layer?.backgroundColor = window.backgroundColor.cgColor
        fallbackReconnectButton.target=self;fallbackReconnectButton.action=#selector(reconnectClicked)
        for view in [unavailable, fallbackStatus, fallbackReconnectButton ] { fallback.addArrangedSubview(view) }
        fallbackContainer.wantsLayer = true
        fallbackContainer.translatesAutoresizingMaskIntoConstraints = false; root.addSubview(fallbackContainer)
        fallback.translatesAutoresizingMaskIntoConstraints = false; fallbackContainer.addSubview(fallback)
        NSLayoutConstraint.activate([
            fallbackContainer.topAnchor.constraint(equalTo: root.topAnchor, constant: ChromePresentation.height), fallbackContainer.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            fallbackContainer.trailingAnchor.constraint(equalTo: root.trailingAnchor), fallbackContainer.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            fallback.centerXAnchor.constraint(equalTo: fallbackContainer.centerXAnchor), fallback.centerYAnchor.constraint(equalTo: fallbackContainer.centerYAnchor), fallback.widthAnchor.constraint(equalToConstant: 480)
        ])
        chrome = ChromePresentation(window: window, root: root, services: services)
        root.addSubview(servicesPanel,positioned:.above,relativeTo:nil)
        applyTheme(theme.preferences.current)
        theme.preferences.onChange = { [weak self] preference in
            self?.applyTheme(preference)
            self?.refreshThemeBootstrap(preference)
            self?.onMenuThemeChange?()
        }
        configuration.userContentController.addUserScript(WKUserScript(source: ChromePresentation.markerScript(window: window), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        window.delegate = self
        statusSubscription=session.subscribe{ [weak self] in self?.updateStatus() }
        updateStatus()
    }
    private func refreshThemeBootstrap(_ preference: ThemePreference) {
        let controller = webView.configuration.userContentController
        let updated = WKUserScript(source: ThemePresentation.initialScript(preference), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        var scripts = controller.userScripts
        if let index = scripts.firstIndex(where: { $0 === themeBootstrap }) { scripts[index] = updated }
        else { scripts.append(updated) }
        // WebKit provides only remove-all: keep every other script object and its ordering unchanged.
        controller.removeAllUserScripts()
        for script in scripts { controller.addUserScript(script) }
        themeBootstrap = updated
    }
    private func applyTheme(_ preference: ThemePreference) {
        chrome.apply(preference)
        servicesPanel.appearance=window.appearance
        servicesPanel.layer?.borderColor=NSColor(white:preference.mode=="dark" ? 0.35 : 0.65,alpha:0.35).cgColor
        fallbackContainer.layer?.backgroundColor = window.backgroundColor.cgColor
        fallback.layer?.backgroundColor = window.backgroundColor.cgColor
        webView.underPageBackgroundColor = window.backgroundColor
    }
    func updateStatus() {
        let summary=ServicesSummary.make(startup:session.startup,connection:session.connectionPresentation,now:session.currentTime,frontend:frontend?.observation)
        status.stringValue=summary.title
        statusDetail.stringValue=summary.detail
        stageStatus.stringValue=summary.progress ?? summary.error ?? "";stageStatus.isHidden=stageStatus.stringValue.isEmpty
        stageRow.isHidden=stageStatus.isHidden
        let pending=session.startup.pending || session.connectionPresentation?.status == "loading"
        stageIndicator.isHidden = !pending
        if pending && !reduceMotion() {stageIndicator.startAnimation(nil)} else {stageIndicator.stopAnimation(nil)}
        durationStatus.stringValue=summary.completion ?? "";durationStatus.isHidden=durationStatus.stringValue.isEmpty
        diagnosticStatus.attributedStringValue=groupedDiagnostics()
        layoutServices()
        servicesButton.toolTip="Local services · read-only connection and diagnostics"
        if !fallbackContainer.isHidden {fallbackStatus.stringValue=(presentationFailure ?? summary.title)+"\n"+summary.detail+"\n"+(summary.progress ?? summary.error ?? "")+"\nUse Reconnect or Local services → Details."}
        connectionBridge.emit(session.startupValue(frontend:frontend?.observation == .incompatible ? "incompatible" : documentReady ? "ready" : "unavailable"))
        if session.startup.pending && statusClock == nil {
            let timer=Timer(timeInterval:1,repeats:true) { [weak self] _ in Task { @MainActor [weak self] in self?.updateStatus() } };statusClock=timer;RunLoop.main.add(timer,forMode:.common)
        } else if !session.startup.pending {statusClock?.invalidate();statusClock=nil}
    }
    @objc private func copyDiagnostics() {writeDiagnosticText(diagnosticStatus.attributedStringValue.string)}
    @objc private func toggleDiagnostics() {diagnosticDetails.isHidden.toggle();detailsButton.title=diagnosticDetails.isHidden ? "Details" : "Hide Details";updateStatus()}
    @objc private func closeServices() {
        if developerToolsEntry != nil { codingDeveloperTools?.dismissNativeOffer() }
        developerToolsEntry = nil
        developerToolsNotice.isHidden = true
        installDeveloperToolsButton.isHidden = true
        servicesPanel.isHidden=true;servicesButton.state = .off
        if let localEvents {NSEvent.removeMonitor(localEvents);self.localEvents=nil}
        if let previousResponder {window.makeFirstResponder(previousResponder)};previousResponder=nil
    }
    @objc private func servicesClicked(_ sender:NSButton) {if servicesPanel.isHidden {showServices()} else {closeServices()}}
    private func showServices() {
        if servicesPanel.isHidden {previousResponder=window.firstResponder}
        updateStatus();servicesPanel.isHidden=false;servicesButton.state = .on;layoutServices()
        let firstControl = installDeveloperToolsButton.isHidden ? reconnectButton : installDeveloperToolsButton
        if !window.makeFirstResponder(firstControl) {window.makeFirstResponder(servicesPanel)}
        window.recalculateKeyViewLoop()
        if localEvents==nil {localEvents=NSEvent.addLocalMonitorForEvents(matching:[.leftMouseDown,.rightMouseDown]) {[weak self] event in
            guard let self,!self.servicesPanel.isHidden else{return event}
            let point=self.servicesPanel.convert(event.locationInWindow,from:nil)
            if event.window !== self.window || (!self.servicesPanel.bounds.contains(point) && !self.servicesButton.bounds.contains(self.servicesButton.convert(event.locationInWindow,from:nil))) {self.closeServices()}
            return event
        }}
    }
    func windowDidResize(_ notification:Notification) {layoutServices()}
    private func layoutServices() {
        guard let root=window.contentView else{return}
        let width=ServicesLayout.frame(in:root.bounds,preferredHeight:0,rightAligned:window.windowTitlebarLayoutDirection != .rightToLeft).width
        servicesPanel.frame.size.width=width;headingWidth.constant=max(0,width-28);scrollWidth.constant=max(0,width-28)
        for label in [status,statusDetail,stageStatus,durationStatus,diagnosticStatus,developerToolsNotice] {label.preferredMaxLayoutWidth=max(0,width-28)}
        stageStatus.preferredMaxLayoutWidth=max(0,width-28-(stageIndicator.isHidden ? 0 : 20))
        scrollHeight.constant=0
        servicesStack.layoutSubtreeIfNeeded()
        let fixed=ceil(servicesStack.fittingSize.height)
        if !diagnosticDetails.isHidden {scrollHeight.constant=min(240,max(0,root.bounds.height-ChromePresentation.height-20-fixed))}
        servicesStack.layoutSubtreeIfNeeded()
        servicesPanel.frame=ServicesLayout.frame(in:root.bounds,preferredHeight:ceil(servicesStack.fittingSize.height),rightAligned:window.windowTitlebarLayoutDirection != .rightToLeft)
        servicesPanel.layoutSubtreeIfNeeded()
    }
    private func groupedDiagnostics()->NSAttributedString {
        let c=session.connectionPresentation,start=session.startup
        let nativeAPI:String;switch session.lastAPI {case .available(let lifecycle):nativeAPI="available · public lifecycle: \(ConnectionProjection.lifecycles.contains(lifecycle) ? lifecycle : "unknown")";case .unavailable:nativeAPI="Unknown/unavailable · no stopped-process claim";case .unrecognized:nativeAPI="Unknown service"}
        let groups:[(String,[String])]=[
            ("Connection",["Backend endpoint: http://127.0.0.1:8787","Frontend document: \(documentReady ? "ready" : "Unknown")","Verified API: \(c?.backend ?? "Unknown")","Authenticated session: \(c?.session ?? "Unknown")"]),
            ("Supervisor",["Lifecycle: \(c?.lifecycle ?? "Unknown")\(c?.status == "online" ? "" : " · Unknown/stale")","Local services does not activate Supervisor or load a model."]),
            ("Coding and model",["Project availability: \(c?.product ?? "Unknown")","Model residency: \(c?.model ?? "Unknown")","Coding qualification pending; connection is separate."]),
            ("Last connection read",["Stage: \(c?.stage ?? "Unknown") · \(c?.elapsed ?? 0)s","Safe error: \(c?.code ?? "Unknown") · HTTP \(c?.httpStatus.map(String.init) ?? "Unknown")"]),
            ("Independent native observation",["API last read: \(nativeAPI)","Attach-only client; zeroOS owns shared services.","Operation: \(start.operation)",session.startupSummary,"Verified stage: \(start.verified.rawValue)","Safe native code: \(start.code.rawValue)"]),
            ("Observed connection stages",start.stages.isEmpty ? ["No retained stage observations."] : start.stages.map{"\(ServicesSummary.stage($0.phase)) at \($0.elapsedSeconds)s"})]
        let result=NSMutableAttributedString(string:"")
        let paragraph=NSMutableParagraphStyle();paragraph.lineSpacing=3
        for (title,lines) in groups {
            result.append(NSAttributedString(string:title+"\n",attributes:[.font:NSFont.systemFont(ofSize:12,weight:.semibold),.foregroundColor:NSColor.labelColor,.paragraphStyle:paragraph]))
            result.append(NSAttributedString(string:lines.joined(separator:"\n")+"\n\n",attributes:[.font:NSFont.systemFont(ofSize:11),.foregroundColor:NSColor.secondaryLabelColor,.paragraphStyle:paragraph]))
        }
        return result
    }

    func menuAvailable(_ command:MenuCommand)->Bool {
        if !documentReady || !fallbackContainer.isHidden {return [.appearance,.mode,.diagnostics].contains(command)}
        return menuBridge.available(command)
    }
    func sendMenu(_ command:MenuCommand,value:String?) {
        if !documentReady || !fallbackContainer.isHidden {
            if command == .diagnostics {showServices();return}
            if command == .mode || command == .appearance,let value {
                let current=theme.preferences.current
                _ = theme.preferences.accept(ThemePreference(mode:command == .mode ? value : current.mode,appearance:command == .appearance ? value : current.appearance).dictionary)
            }
            return
        }
        if command == .openProject, let codingDeveloperTools {
            guard menuBridge.available(command), window.isKeyWindow, developerToolsEntry == nil else { return }
            let entry = UUID()
            developerToolsEntry = entry
            Task { [weak self] in
                guard self?.developerToolsEntry == entry else { return }
                let observation = await codingDeveloperTools.onNativeCodingEntry()
                guard let self, self.developerToolsEntry == entry else { return }
                if observation != .missing { self.developerToolsEntry = nil }
                switch observation {
                case .ready: self.menuBridge.send(command, value: value)
                case .missing: self.showDeveloperToolsNotice(installable: true)
                case .unavailable: self.showDeveloperToolsNotice(installable: false)
                case nil: break
                }
            }
            return
        }
        menuBridge.send(command,value:value)
    }

    private func showDeveloperToolsNotice(installable: Bool) {
        developerToolsNotice.stringValue = installable
            ? "Coding needs Apple’s developer tools. Connect to the internet once to install them."
            : "zeroOS couldn’t verify Apple’s developer tools. Coding is unavailable for now."
        developerToolsNotice.isHidden = false
        installDeveloperToolsButton.isHidden = !installable
        installDeveloperToolsButton.isEnabled = installable
        showServices()
    }

    @objc private func installDeveloperToolsClicked(_ sender: NSButton) {
        guard sender === installDeveloperToolsButton, sender.isEnabled, !sender.isHidden,
              !servicesPanel.isHidden, window.isKeyWindow, let entry = developerToolsEntry,
              let codingDeveloperTools else { return }
        sender.isEnabled = false
        Task { [weak self] in
            guard self?.developerToolsEntry == entry else { return }
            let request = await codingDeveloperTools.requestFromNativeButton()
            guard let self, self.developerToolsEntry == entry else { return }
            self.developerToolsEntry = nil
            switch request {
            case .requested, .ready, .ignored: self.closeServices()
            case .unavailable: self.showDeveloperToolsNotice(installable: false)
            }
        }
    }

    func show() {
        window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true)
        applicationVisibilityChanged(true)
        if documentReady {reconnect()}
    }
    private func handleFrontend(_ observation:FrontendObservation) {
        guard window.isVisible else{return}
        if let resourceFailure {presentationFailure=resourceFailure;fallbackContainer.isHidden=false;updateStatus();return}
        if observation != .compatible {
            presentationFailure=frontend?.message
            if documentReady {presentationFailure=(presentationFailure ?? "Waiting for zeroOS")+"\nYour loaded draft is retained. Reconnect checks compatibility without replacing it."}
            fallbackContainer.isHidden=false;window.makeFirstResponder(fallbackReconnectButton);updateStatus();return
        }
        presentationFailure=nil
        if documentReady {
            fallbackContainer.isHidden=true
            webView.evaluateJavaScript(HostPolicy.revalidateScript,completionHandler:nil)
            updateStatus();return
        }
        guard !loadingDocument else{return}
        loadingDocument=true
        webView.load(URLRequest(url:HostPolicy.entry,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:15))
    }
    func reconnect() {
        Task {await session.connect()}
        Task { [weak self] in
            guard let self else{return}
            if let frontend=self.frontend {self.handleFrontend(await frontend.read())}
            else {self.presentationFailure=self.resourceFailure;self.fallbackContainer.isHidden=false;self.updateStatus()}
        }
    }
    func applicationVisibilityChanged(_ visible:Bool) {
        let attached=visible && window.isVisible && !window.isMiniaturized
        dockBridge.setVisible(attached)
        waiting?.setVisible(attached)
        if !attached {fileOpenPanel.invalidate();dictation.cancelAll();closeServices()}
        guard documentReady else{return}
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('zer0:view-visibility',{detail:{visible:"+(attached ? "true" : "false")+"}}));",completionHandler:nil)
    }
    func windowShouldClose(_ sender:NSWindow)->Bool {
        fileOpenPanel.invalidate();closeServices();dictation.cancelAll();sender.orderOut(nil);applicationVisibilityChanged(false);return false
    }
    func windowDidMiniaturize(_ notification:Notification) {applicationVisibilityChanged(false)}
    func windowDidDeminiaturize(_ notification:Notification) {applicationVisibilityChanged(!NSApp.isHidden)}
    func windowDidBecomeKey(_ notification:Notification) {onBecameKey?();applicationVisibilityChanged(!NSApp.isHidden)}
    func windowDidResignKey(_ notification:Notification) {closeServices();dictation.cancelAll()}
    @objc private func clearClientPairing(){
        let alert=NSAlert();alert.messageText="Clear this ZER0 client pairing?";alert.informativeText="Clears this app's pairing key and cookies. If ZER0 is connected, zeroOS also ends this pairing, so its place is free for a new one. Conversations stay on the server."
        alert.addButton(withTitle:"Cancel");alert.addButton(withTitle:"Clear client")
        guard alert.runModal() == .alertSecondButtonReturn else{return}
        performClearClientPairing()
    }
    /// Request enrollment with the bound key. Only the trusted controller can approve it.
    func setUpNewPairing(){
        webView.evaluateJavaScript("window.dispatchEvent(new Event('zer0:authorize-pairing'));",completionHandler:nil)
    }
    private func performClearClientPairing(){
        Task { @MainActor [weak self] in
            guard let self else{return}
            // 206 fix 6: end this pairing on zeroOS first (it frees its place); that request is signed with the key cleared below.
            let ended=await self.endServerPairing()
            self.webView.stopLoading()
            self.lastPairingNotice=nil
            if let failure=self.pairingKey.clear() { // Key helper clear failure is surfaced, never silent (checklist F3).
                let notice=NSAlert();notice.messageText="The native pairing key was not cleared";notice.informativeText=failure+" Browser data and cookies are still cleared. Use Forget paired browsers and ZER0 in the trusted zeroOS controller to revoke this client on the server.";notice.runModal()
            }
            if ended=="failed" {
                let notice=NSAlert();notice.messageText="zeroOS did not confirm the end of this pairing";notice.informativeText="ZER0 was still cleared on this computer, but its place on zeroOS may still be taken. When you pair again and zeroOS asks to replace the oldest pairing, approve it.";notice.runModal()
            }
            self.webView.configuration.websiteDataStore.removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(),modifiedSince:.distantPast){[weak self] in
                Task { @MainActor in self?.webView.load(URLRequest(url:HostPolicy.entry,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:15)) }
            }
        }
    }
    /// 206 fix 6: asks the trusted ZER0 page to end this ZER0's own pairing on zeroOS (browserProof.ts endContentPairing).
    /// "ended" only when zeroOS confirmed; "not-connected" when there is nothing live to end; otherwise "failed".
    private func endServerPairing() async -> String {
        guard documentReady else{return "not-connected"}
        do {
            let value=try await webView.callAsyncJavaScript("return await (typeof window.zer0EndPairing==='function' ? window.zer0EndPairing() : 'not-connected');",arguments:[:],in:nil,contentWorld:.page)
            if let text=value as? String,["ended","not-connected","failed"].contains(text) {return text}
            return "failed"
        } catch {return "failed"}
    }
    private var lastPairingNotice:String?
    /// Native re-pair instructions for helper repair/change/already-paired refusals (review 6). Shown once
    /// per distinct notice until a native Clear succeeds; never modal over an existing sheet.
    private func presentPairingNotice(_ text:String) {
        guard text != lastPairingNotice,window.isVisible,window.attachedSheet == nil else{return}
        lastPairingNotice=text
        let alert=NSAlert();alert.messageText="ZER0 pairing needs your action";alert.informativeText=text
        alert.beginSheetModal(for:window,completionHandler:nil)
    }
    @objc private func reconnectClicked() {reconnect()}
    func dispose() {dockBridge.invalidate();if let statusSubscription {session.unsubscribe(statusSubscription);self.statusSubscription=nil};conversationViewsBridge.documentReady=false;fileOpenPanel.invalidate();waiting?.dispose();statusClock?.invalidate();statusClock=nil;dictation.cancelAll();closeServices()}
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let origin = frame.securityOrigin
        guard window.isVisible, fallbackContainer.isHidden,
              FileOpenPanelPolicy.allowed(documentReady: fileInputReady,
            currentURL: self.webView.url, frameURL: frame.request.url, mainFrame: frame.isMainFrame,
            scheme: origin.protocol, host: origin.host, port: origin.port, sameWebView: webView === self.webView) else {
            completionHandler(nil); return
        }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.message = "Choose documents for this ZER0 message"
        guard let id = fileOpenPanel.begin(cancelPanel: { panel.cancel(nil) }, completion: completionHandler) else { return }
        panel.beginSheetModal(for: window) { [fileOpenPanel] result in
            fileOpenPanel.complete(id, urls: result == .OK ? panel.urls : nil)
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, HostPolicy.navigationAllowed(url, mainFrame: action.targetFrame?.isMainFrame == true) else {
            status.stringValue = "Navigation blocked. ZER0 only displays its trusted local interface."
            decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let url = response.response.url, response.isForMainFrame, response.canShowMIMEType,
              response.response.mimeType == "text/html", HostPolicy.navigationAllowed(url, mainFrame: true) else { decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { fileInputReady=false;fileOpenPanel.invalidate();dictation.cancelAll(); menuBridge.invalidate();conversationViewsBridge.documentReady=false;connectionBridge.invalidate();quitBridge.invalidate(contentLost:false);dockBridge.invalidate();session.presentConnection(nil) }
    func webView(_ webView:WKWebView,didCommit navigation:WKNavigation!) {conversationViewsBridge.documentReady=false;fileInputReady=false;fileOpenPanel.invalidate();quitBridge.invalidate(contentLost:true);dockBridge.invalidate();documentReady=false}
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url=webView.url,HostPolicy.navigationAllowed(url,mainFrame:true) else {failedLoad();return}
        loadingDocument=false
        menuBridge.documentDidFinish();conversationViewsBridge.documentReady=true;connectionBridge.documentReady=true;quitBridge.documentReady=true;dockBridge.documentReady=true;waiting?.documentLoaded(); documentReady = true; fileInputReady=true; presentationFailure = nil; fallbackContainer.isHidden = true; updateStatus();applicationVisibilityChanged(!NSApp.isHidden);webView.evaluateJavaScript("window.dispatchEvent(new Event('zer0:connection-status-ready'));",completionHandler:nil) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failedLoad() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failedLoad() }
    private func failedLoad() { fileInputReady=false;fileOpenPanel.invalidate();loadingDocument=false;menuBridge.invalidate();conversationViewsBridge.documentReady=false;connectionBridge.invalidate();quitBridge.invalidate(contentLost:!documentReady);dockBridge.invalidate();session.presentConnection(nil);if !documentReady {waiting?.documentLost()}; fallbackContainer.isHidden = false; status.stringValue = "ZER0 UI unavailable at 127.0.0.1:8090. Reconnect can retry the trusted frontend. No request was replayed."; presentationFailure = status.stringValue; fallbackStatus.stringValue = status.stringValue }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fileInputReady=false;fileOpenPanel.invalidate();loadingDocument=false;dictation.cancelAll();menuBridge.invalidate();conversationViewsBridge.documentReady=false;connectionBridge.invalidate();quitBridge.invalidate(contentLost:true);dockBridge.invalidate();session.presentConnection(nil);waiting?.documentLost();documentReady = false; fallbackContainer.isHidden = false; status.stringValue = "Web presentation ended. Reconnect reloads history only; unsent in-memory drafts may be unavailable."; presentationFailure = status.stringValue; fallbackStatus.stringValue = status.stringValue }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
}

/// Presentation-only notification with the same exact trusted document/origin guard as menus.
/// The page republishes its projection on every render, and each accepted projection makes the host emit
/// `zer0:services` back with evaluateJavaScript, which re-renders the page: an unbounded loop. A host evaluation
/// also ends the page's transient user activation, so a click landing inside the loop loses clipboard access.
/// Forward a projection only when it differs from the last one accepted for the current document.
struct ProjectionGate {
    private var last:ConnectionProjection?
    mutating func accept(_ value:ConnectionProjection)->Bool {guard value != last else{return false};last=value;return true}
    mutating func reset() {last=nil}
}
@MainActor final class ConnectionStatusBridge: NSObject, WKScriptMessageHandler {
    weak var webView:WKWebView?
    var documentReady=false
    var onProjection:((ConnectionProjection?)->Void)?
    private var gate=ProjectionGate()
    func invalidate() {documentReady=false;gate.reset()}
    func emit(_ value:[String:Any]) {
        guard documentReady,let webView,let url=webView.url,HostPolicy.navigationAllowed(url,mainFrame:true),
              let data=try? JSONSerialization.data(withJSONObject:value,options:.sortedKeys),let json=String(data:data,encoding:.utf8) else{return}
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('zer0:services',{detail:"+json+"}));",completionHandler:nil)
    }
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage) {
        let frame=message.frameInfo,origin=frame.securityOrigin
        guard documentReady,let webView,MenuPolicy.trusted(currentURL:webView.url,frameURL:frame.request.url,mainFrame:frame.isMainFrame,scheme:origin.protocol,host:origin.host,port:origin.port,sameWebView:message.webView === webView),let value=ConnectionProjection(message.body),gate.accept(value) else{return}
        onProjection?(value)
    }
}

/// Owner-window coordinates only: no separate popup window or screen-relative placement.
@MainActor enum ServicesLayout {
    static func frame(in bounds:NSRect,preferredHeight:CGFloat,rightAligned:Bool=true)->NSRect {
        let width=min(380,max(0,bounds.width-24)),height=min(max(0,preferredHeight),max(0,bounds.height-ChromePresentation.height-20))
        return NSRect(x:rightAligned ? bounds.maxX-12-width : bounds.minX+12,y:bounds.maxY-ChromePresentation.height-8-height,width:width,height:height)
    }
}

@MainActor final class ServicesPanelView:NSVisualEffectView {
    var onClose:(()->Void)?
    override var acceptsFirstResponder:Bool {true}
    override func cancelOperation(_ sender:Any?) {onClose?()}
}
