import Foundation
import UserNotifications

/// Local notifications for Needs you / Ready / Failed only (F67).
/// No entitlement or Info.plist privacy-key change: macOS local alerts use
/// `UNUserNotificationCenter.requestAuthorization` only. Denied → no-op.
@MainActor final class DockNotifications {
    private let center:UNUserNotificationCenter
    private var authorized:Bool?
    private var requested=false
    /// Recent request identities (kind+id or kind+title) to avoid spam.
    private var recent:[String]=[]
    private let recentLimit=64
    /// Test hook: last delivery attempt (nil body means policy refused before post).
    private(set) var lastPostedIdentifier:String?
    private(set) var lastSkippedReason:String?
    var authorizationOverride:Bool?
    init(center:UNUserNotificationCenter=UNUserNotificationCenter.current()) {
        self.center=center
    }
    func deliver(_ request:DockNotifyRequest) {
        lastSkippedReason=nil
        let identifier=Self.identifier(for:request)
        if recent.contains(identifier) {
            lastSkippedReason="duplicate";return
        }
        remember(identifier)
        if let authorizationOverride {
            guard authorizationOverride else {lastSkippedReason="denied";return}
            post(request,identifier:identifier);return
        }
        ensureAuthorized { [weak self] ok in
            guard let self else {return}
            Task { @MainActor in
                guard ok else {self.lastSkippedReason="denied";return}
                self.post(request,identifier:identifier)
            }
        }
    }
    static func identifier(for request:DockNotifyRequest)->String {
        if let id=request.id,!id.isEmpty {return "\(request.kind.rawValue):\(id)"}
        return "\(request.kind.rawValue):\(request.kind.title)"
    }
    private func remember(_ id:String) {
        recent.append(id)
        if recent.count>recentLimit {recent.removeFirst(recent.count-recentLimit)}
    }
    private func ensureAuthorized(_ done:@escaping (Bool)->Void) {
        if let authorized {done(authorized);return}
        if requested {
            center.getNotificationSettings { settings in
                let ok=settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
                Task { @MainActor in self.authorized=ok;done(ok) }
            }
            return
        }
        requested=true
        center.requestAuthorization(options:[.alert,.sound,.badge]) { granted,_ in
            Task { @MainActor in self.authorized=granted;done(granted) }
        }
    }
    private func post(_ request:DockNotifyRequest,identifier:String) {
        lastPostedIdentifier=identifier
        // Test override records without touching the system center.
        if authorizationOverride != nil {return}
        let content=UNMutableNotificationContent()
        content.title=request.kind.title
        content.sound = .default
        let trigger=UNTimeIntervalNotificationTrigger(timeInterval:0.1,repeats:false)
        let item=UNNotificationRequest(identifier:identifier,content:content,trigger:trigger)
        center.add(item,withCompletionHandler:nil)
    }
}
