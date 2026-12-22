import Foundation
import CoreFoundation
import WebKit

struct QuitFlags: Equatable {
    var taskActive=false, taskAwaitingAccess=false, taskStatusUnknown=false
    var sendUnconfirmed=false, actionUnconfirmed=false, unsentDraft=false
    static func aggregate(_ values:[QuitFlags])->QuitFlags {
        var result=QuitFlags()
        for flags in values {
            result.taskActive = result.taskActive || flags.taskActive
            result.taskAwaitingAccess = result.taskAwaitingAccess || flags.taskAwaitingAccess
            result.taskStatusUnknown = result.taskStatusUnknown || flags.taskStatusUnknown
            result.sendUnconfirmed = result.sendUnconfirmed || flags.sendUnconfirmed
            result.actionUnconfirmed = result.actionUnconfirmed || flags.actionUnconfirmed
            result.unsentDraft = result.unsentDraft || flags.unsentDraft
        }
        return result
    }
    var any:Bool {taskActive || taskAwaitingAccess || taskStatusUnknown || sendUnconfirmed || actionUnconfirmed || unsentDraft}
}
struct QuitProjection {
    let flags:QuitFlags
    init(_ body:Any) throws {
        guard let v=body as? [String:Any],Set(v.keys)==["version","taskActive","taskAwaitingAccess","taskStatusUnknown","sendUnconfirmed","actionUnconfirmed","unsentDraft"],
              ConnectionProjection.integer(v["version"],min:1,max:1)==1 else {throw ViewerReleaseError.invalidManifest}
        func flag(_ key:String)throws->Bool {
            guard let n=v[key] as? NSNumber,CFGetTypeID(n)==CFBooleanGetTypeID() else {throw ViewerReleaseError.invalidManifest};return n.boolValue
        }
        flags=try QuitFlags(taskActive:flag("taskActive"),taskAwaitingAccess:flag("taskAwaitingAccess"),taskStatusUnknown:flag("taskStatusUnknown"),sendUnconfirmed:flag("sendUnconfirmed"),actionUnconfirmed:flag("actionUnconfirmed"),unsentDraft:flag("unsentDraft"))
    }
}
@MainActor final class QuitState {
    private(set) var flags=QuitFlags()
    private var lostTaskUncertainty=false
    var requiresConfirmation:Bool {flags.any}
    func accept(_ projection:QuitProjection) {flags=projection.flags;flags.taskStatusUnknown = flags.taskStatusUnknown || lostTaskUncertainty}
    func invalidate(contentLost:Bool) {
        flags.taskStatusUnknown = flags.taskStatusUnknown || flags.taskActive || flags.taskAwaitingAccess
        flags.taskActive=false;flags.taskAwaitingAccess=false
        if contentLost {lostTaskUncertainty = flags.taskStatusUnknown;flags.sendUnconfirmed=false;flags.actionUnconfirmed=false;flags.unsentDraft=false}
    }
    var warning:String {Self.warning(flags)}
    static func warning(_ flags:QuitFlags)->String {
        let active="Your task will continue in zeroOS, but ZER0 will stop displaying its live progress."
        if flags == QuitFlags(taskActive:true) {return active+" Quit ZER0?"}
        var lines:[String]=[]
        if flags.taskActive {lines.append(active)}
        if flags.taskAwaitingAccess {lines.append("A task is waiting for your access decision. It stays paused in zeroOS until you review it.")}
        if flags.taskStatusUnknown {lines.append("ZER0 can't confirm whether your task is still running. Quitting does not stop it.")}
        if flags.sendUnconfirmed {lines.append("Your request may already be running in zeroOS. ZER0 will lose its confirmation for this request.")}
        if flags.actionUnconfirmed {lines.append("A Stop/permission/recovery action is not yet confirmed. Quitting does not cancel it; reopen ZER0 to check its result.")}
        if flags.unsentDraft {lines.append("Your unsent message will be lost.")}
        return lines.joined(separator:"\n\n")
    }
}
/// Fixed flags from the current exact trusted document; never a callable task/lifecycle command.
@MainActor final class QuitStatusBridge:NSObject,WKScriptMessageHandler {
    weak var webView:WKWebView?
    let state=QuitState()
    var documentReady=false
    func invalidate(contentLost:Bool) {documentReady=false;state.invalidate(contentLost:contentLost)}
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage) {
        let f=message.frameInfo,o=f.securityOrigin
        guard documentReady,let webView,MenuPolicy.trusted(currentURL:webView.url,frameURL:f.request.url,mainFrame:f.isMainFrame,scheme:o.protocol,host:o.host,port:o.port,sameWebView:message.webView === webView),let p=try? QuitProjection(message.body) else{return}
        state.accept(p)
    }
}
