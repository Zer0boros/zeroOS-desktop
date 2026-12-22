import Foundation
import Security

/// L247, zeroOS only: the requirement a sender must meet before zeroOS skips its "Quit zeroOS?" confirmation (see
/// native/zer0/InstallerQuitRequest.swift). It is the official installer issuer signed with Developer ID by zeroOS's
/// own team, read from zeroOS's own signature; an unsigned, ad hoc or development zeroOS has no team, so no
/// requirement, and always keeps the confirmation.
extension InstallerQuitRequest {
    static func controllerRequirement() -> String? { controllerRequirement(team: ownTeam()) }

    static func controllerRequirement(team: String?) -> String? {
        guard let team, plainTeam(team) else { return nil }
        return "identifier \"\(issuerIdentifier)\" and anchor apple generic"
            + " and certificate 1[field.1.2.840.113635.100.6.2.6]"
            + " and certificate leaf[field.1.2.840.113635.100.6.1.13]"
            + " and certificate leaf[subject.OU] = \"\(team)\""
    }

    /// This app's own signing team, read from its own signature; nil when unsigned or ad hoc.
    private static func ownTeam() -> String? {
        var me: SecCode?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me else { return nil }
        var onDisk: SecStaticCode?
        guard SecCodeCopyStaticCode(me, [], &onDisk) == errSecSuccess, let onDisk else { return nil }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(onDisk, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let values = information as? [String: Any] else { return nil }
        return values[kSecCodeInfoTeamIdentifier as String] as? String
    }
}
