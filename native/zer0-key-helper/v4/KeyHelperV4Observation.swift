import Darwin
import Foundation
import Security

enum KHV4Native {
    /// Read static signing fields and the kernel's dynamic status from the same running code.
    private static func information(_ code: SecCode) -> NSDictionary? {
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSDynamicInformation | kSecCSSigningInformation)
        guard SecCodeCopySigningInformation(unsafeBitCast(code, to: SecStaticCode.self), flags, &info) == errSecSuccess else { return nil }
        return info as NSDictionary?
    }

    private static func requirement(_ code: SecCode) -> (String) -> Bool {
        { text in
            var requirement: SecRequirement?
            guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
                  let requirement else { return false }
            return SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess
        }
    }

    static func helper() -> KHV4Observed<KHV4HelperObservation>? {
        var me: SecCode?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me, let info = information(me),
              let identifier = info[kSecCodeInfoIdentifier] as? String,
              let team = info[kSecCodeInfoTeamIdentifier] as? String,
              let status = info[kSecCodeInfoStatus] as? NSNumber,
              let hash = info[kSecCodeInfoUnique] as? Data else { return nil }
        return KHV4Observed(value: KHV4HelperObservation(identifier: identifier, teamID: team,
                                  status: status.uint32Value, cdhash: hash), satisfies: requirement(me))
    }

    static func peer(_ fd: Int32) -> KHV4Observed<KHV4PeerObservation>? {
        var token = audit_token_t()
        var length = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0,
              Int(length) == MemoryLayout<audit_token_t>.size else { return nil }
        let attributes = [kSecGuestAttributeAudit as String: Data(bytes: &token, count: Int(length))] as CFDictionary
        var live: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &live) == errSecSuccess, let live,
              let info = information(live), let identifier = info[kSecCodeInfoIdentifier] as? String,
              let team = info[kSecCodeInfoTeamIdentifier] as? String, let status = info[kSecCodeInfoStatus] as? NSNumber,
              let plist = info[kSecCodeInfoPList] as? NSDictionary, let build = plist["CFBundleVersion"] as? String else { return nil }
        let peer = KHV4PeerObservation(identifier: identifier, teamID: team, status: status.uint32Value,
                sealedBuild: build, realUID: token.val.3, effectiveUID: token.val.1,
                pid: Int32(bitPattern: token.val.5), pidVersion: Int32(bitPattern: token.val.7))
        return KHV4Observed(value: peer, satisfies: requirement(live))
    }
}
