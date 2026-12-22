import AppKit
import Security

/// L247 (Owner, 7 Dec 2026: "you can also skip the quit zero OS alert"): when the zeroOS installer asks an app of the
/// installed pair to quit, the app skips its own "Quit …?" confirmation, because the installer's own confirm already
/// said the apps will close. The quit itself is unchanged: the installer sends the standard macOS quit request
/// (NSRunningApplication terminate, as Cmd-Q) and the app still runs its own quit path; nothing here forces a quit.
///
/// Only a quit Apple Event whose sender, identified by its audit token, satisfies the app's own installer requirement
/// counts: the official zeroOS installer issuer (code identifier local.zeroos.installer.entry, Developer ID, signed by
/// the app's own team). Each app supplies that requirement only in its installed release form: ZER0 compiles it in
/// with its release team (PreviewProfile), zeroOS builds it from its own signing team (InstallerQuitRequirement).
/// Any other sender, a missing or malformed sender token, or a build without a requirement (development and preview)
/// keeps the confirmation. Same-user code can already end these apps without any confirmation, so this check guards
/// the confirmation only against an unintended skip; it grants no other process anything new.
enum InstallerQuitRequest {
    static let issuerIdentifier = "local.zeroos.installer.entry"

    /// The quit being handled now was sent by the sender the requirement names.
    static func current(requirement: String?) -> Bool {
        guard let event = NSAppleEventManager.shared().currentAppleEvent else { return false }
        return isInstallerQuit(eventClass: event.eventClass, eventID: event.eventID,
                               senderToken: event.attributeDescriptor(forKeyword: AEKeyword(keySenderAuditTokenAttr))?.data,
                               requirement: requirement, sender: senderSatisfies)
    }

    /// The decision, with the code-signing check injected for tests (the sender token attribute is read-only and
    /// exists only on a received event).
    static func isInstallerQuit(eventClass: AEEventClass, eventID: AEEventID, senderToken: Data?, requirement: String?,
                                sender: (_ auditToken: Data, _ requirement: String) -> Bool) -> Bool {
        guard eventClass == AEEventClass(kCoreEventClass), eventID == AEEventID(kAEQuitApplication),
              let requirement, !requirement.isEmpty,
              let token = senderToken, token.count == MemoryLayout<audit_token_t>.size else { return false }
        return sender(token, requirement)
    }

    /// A plain Apple team identifier: ten characters, A-Z and 0-9.
    static func plainTeam(_ team: String) -> Bool {
        team.count == 10 && team.unicodeScalars.allSatisfy({ ("A"..."Z").contains($0) || ("0"..."9").contains($0) })
    }

    private static func senderSatisfies(_ token: Data, _ text: String) -> Bool {
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
              let requirement else { return false }
        var code: SecCode?
        let attributes = [kSecGuestAttributeAudit: token] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess, let code else { return false }
        return SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess
    }
}
