import Foundation
import CoreFoundation
import WebKit

/// Closed dock projection from the trusted main frame.
/// v1: exact `{version:1,working:bool}` (existing callers).
/// v2: `{version:2,working:bool}` plus optional closed `badge` (0…99) and/or one-shot `notify`.
struct DockActivityProjection: Equatable {
    let working:Bool
    /// Present only when the payload included `badge`; 0 clears the Dock badge.
    let badge:Int?
    let notify:DockNotifyRequest?
}

struct DockNotifyRequest: Equatable {
    let kind:DockNotifyKind
    /// Optional stable identity for request-id dedup; closed charset, max 64.
    let id:String?
}

enum DockNotifyKind: String, Equatable {
    case needsYou="needs_you"
    case ready="ready"
    case failed="failed"
    /// Exact ZER0 Coding task-state wording (`TASK_STATE_COPY`); short titles only.
    var title:String {
        switch self {
        case .needsYou: return "Needs you"
        case .ready: return "Ready to review"
        case .failed: return "Failed"
        }
    }
    static let allowed=Set(["needs_you","ready","failed"])
}

enum DockActivityPolicy {
    static let badgeMax=99
    static let notifyIDMax=64
    private static let v2Exact:Set<Set<String>>=[
        ["version","working"],
        ["version","working","badge"],
        ["version","working","notify"],
        ["version","working","badge","notify"]
    ]
    static func decode(_ body:Any)->DockActivityProjection? {
        guard let v=body as? [String:Any],
              let version=ConnectionProjection.integer(v["version"],min:1,max:2),
              let workingNumber=v["working"] as? NSNumber,CFGetTypeID(workingNumber)==CFBooleanGetTypeID() else {return nil}
        let working=workingNumber.boolValue
        if version==1 {
            guard Set(v.keys)==["version","working"] else {return nil}
            return DockActivityProjection(working:working,badge:nil,notify:nil)
        }
        guard v2Exact.contains(Set(v.keys)) else {return nil}
        var badge:Int?=nil
        if v.keys.contains("badge") {
            guard let value=ConnectionProjection.integer(v["badge"],min:0,max:badgeMax) else {return nil}
            badge=value
        }
        var notify:DockNotifyRequest?=nil
        if v.keys.contains("notify") {
            guard let request=decodeNotify(v["notify"]) else {return nil}
            notify=request
        }
        return DockActivityProjection(working:working,badge:badge,notify:notify)
    }
    private static func decodeNotify(_ body:Any?)->DockNotifyRequest? {
        guard let value=body as? [String:Any] else {return nil}
        let keys=Set(value.keys)
        guard keys==["kind"] || keys==["kind","id"],
              let kindRaw=value["kind"] as? String,let kind=DockNotifyKind(rawValue:kindRaw) else {return nil}
        if keys==["kind"] {return DockNotifyRequest(kind:kind,id:nil)}
        guard let id=value["id"] as? String,validNotifyID(id) else {return nil}
        return DockNotifyRequest(kind:kind,id:id)
    }
    /// Stable identity only: short, printable, no paths/commands/content.
    static func validNotifyID(_ id:String)->Bool {
        guard !id.isEmpty,id.count<=notifyIDMax,id.utf8.count<=notifyIDMax else {return false}
        return id.unicodeScalars.allSatisfy { scalar in
            (scalar.value>=0x30 && scalar.value<=0x39) ||
            (scalar.value>=0x41 && scalar.value<=0x5A) ||
            (scalar.value>=0x61 && scalar.value<=0x7A) ||
            scalar=="_" || scalar=="-" || scalar=="."
        }
    }
}

/// Ephemeral display projection, with the existing exact trusted-main-frame boundary.
/// It cannot call the backend, grant access, write preferences or control execution.
@MainActor final class DockActivityBridge:NSObject,WKScriptMessageHandler {
    weak var webView:WKWebView?
    var documentReady=false
    private var visible=false
    private(set) var working=false
    /// Last accepted badge count (0 clears). Defaults to 0 so a missing field leaves the tile alone until set.
    private(set) var badge=0
    private var badgeKnown=false
    private var pendingNotify:DockNotifyRequest?
    var onChange:(()->Void)?
    func setVisible(_ value:Bool) {visible=value;if !value {setWorking(false)}}
    func invalidate() {
        documentReady=false
        pendingNotify=nil
        setWorking(false)
        if badgeKnown {badge=0;badgeKnown=false;onChange?()}
    }
    /// Drain one-shot notify for the app host; nil when none pending.
    func takeNotify()->DockNotifyRequest? {
        let value=pendingNotify;pendingNotify=nil;return value
    }
    private func setWorking(_ value:Bool) {
        guard value != working else{return};working=value;onChange?()
    }
    private func apply(_ projection:DockActivityProjection) {
        var changed=false
        if projection.working != working {working=projection.working;changed=true}
        if let badge=projection.badge, !badgeKnown || badge != self.badge {
            self.badge=badge;badgeKnown=true;changed=true
        }
        if let notify=projection.notify {
            pendingNotify=notify;changed=true
        }
        if changed {onChange?()}
    }
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage) {
        let frame=message.frameInfo,origin=frame.securityOrigin
        guard documentReady,visible,let webView,
              MenuPolicy.trusted(currentURL:webView.url,frameURL:frame.request.url,mainFrame:frame.isMainFrame,
                scheme:origin.protocol,host:origin.host,port:origin.port,sameWebView:message.webView === webView),
              let projection=DockActivityPolicy.decode(message.body) else{return}
        apply(projection)
    }
}
