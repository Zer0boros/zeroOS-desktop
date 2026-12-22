import WebKit
@MainActor final class DictationBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    private let speech=LocalDictation()
    private var documentGeneration=0
    override init() {
        super.init()
        speech.onPartial={ [weak self] partial in
            guard let view=self?.webView, let url=view.url, HostPolicy.navigationAllowed(url,mainFrame:true) else { return }
            view.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('zer0:dictation-partial', {detail:partial}))",arguments:["partial":partial],in:nil,in:.page,completionHandler:nil)
        }
        speech.onCaptureEnded={ [weak self] id in
            guard let view=self?.webView, let url=view.url, HostPolicy.navigationAllowed(url,mainFrame:true) else { return }
            view.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('zer0:dictation-ended', {detail:{captureId:captureId}}))",arguments:["captureId":id],in:nil,in:.page,completionHandler:nil)
        }
    }
    func cancelAll() { documentGeneration += 1;speech.cancelAll() }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let frame=message.frameInfo,origin=frame.securityOrigin
        guard let webView, message.webView === webView, let current=webView.url, HostPolicy.navigationAllowed(current,mainFrame:true),
              let parsed=DictationPolicy.message(message.body,frameURL:frame.request.url,mainFrame:frame.isMainFrame,scheme:origin.protocol,host:origin.host,port:origin.port) else { replyHandler(nil,"Dictation message outside the trusted ZER0 main frame or schema.");return }
        if parsed.action == "capabilities" { replyHandler(speech.capabilities(),nil);return }
        guard let id=parsed.id else { replyHandler(nil,"Capture identity missing.");return }
        if parsed.action == "begin" && webView.window?.isKeyWindow != true { replyHandler(nil,"Focus the native ZER0 composer before capture.");return }
        let generation=documentGeneration
        Task {
            do {
                let result:[String:Any]
                switch parsed.action {
                case "begin": result=try await speech.begin(id)
                case "finish": result=try await speech.finish(id)
                case "cancel": result=try speech.cancel(id)
                default: replyHandler(nil,"Unsupported dictation action.");return
                }
                guard generation == documentGeneration || parsed.action == "cancel" else { replyHandler(nil,"Dictation frame/capture retired.");return }
                replyHandler(result,nil)
            } catch { replyHandler(nil,error.localizedDescription) }
        }
    }
}
