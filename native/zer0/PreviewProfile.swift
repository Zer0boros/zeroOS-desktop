import Foundation
import Security

/// Compile-time preview identity. Neither environment nor caller data chooses a slot.
/// Installed builds compile the other branch and reject preview metadata.
enum PreviewProfile {
    static let namespace = "zeroos-p2-preview-20261031rb3"
    static let marker = "preview20261031rb3"
    static let viewer = "local.zeroos.zer0.preview20261031rb3"
    static let controller = "local.zeroos.controller.preview20261031rb3"
    static let certificate = "b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77"
    #if ZEROOS_PREVIEW
    static let enabled = true
    static let helper = "local.zeroos.zer0.keyhelper.preview20261031rb3"
    #else
    static let enabled = false
    static let helper = "local.zeroos.zer0.keyhelper"
    #endif
    #if ZEROOS_RELEASE_TEAM && !ZEROOS_PREVIEW
    // Installed release only: the Developer ID K1 helper of the team compiled in by build-release.py.
    static var helperRequirement:String { "identifier \"\(helper)\" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"\(ZER0ReleaseSigning.team)\"" }
    // L247: the official installer issuer of the same team, whose quit request skips the "Quit ZER0?" confirmation.
    static var installerQuitRequirement:String? { "identifier \"local.zeroos.installer.entry\" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"\(ZER0ReleaseSigning.team)\"" }
    #else
    static var helperRequirement:String { "identifier \"\(helper)\" and certificate leaf = H\"\(certificate)\"" }
    // L247: development and preview ZER0 never skips its "Quit ZER0?" confirmation.
    static var installerQuitRequirement:String? { nil }
    #endif
    static func metadataPermitted(_ info:[String:Any])->Bool {
        if !enabled {
            return info["ZeroOSPreviewIdentity"] == nil && (info["ZeroOSIdentity"] as? [String:Any])?["scope"] as? String != "preview"
        }
        guard let identifier=info["CFBundleIdentifier"] as? String,[viewer,controller].contains(identifier),
              info["CFBundleVersion"] as? String == "6911703",info["ZeroOSPreviewIdentity"] as? String == marker,
              let policy=info["ZeroOSIdentity"] as? [String:Any],policy["scope"] as? String == "preview",
              policy["namespace"] as? String == namespace,info["ZeroOSQualification"] == nil else{return false}
        if identifier == viewer {
            guard let hash=info["ZeroOSPreviewHelperCDHash"] as? String,hash.range(of:"^[0-9a-f]{40}$",options:.regularExpression) != nil else{return false}
        }
        return true
    }
    static func packagePermitted()->Bool {
        let info=Bundle.main.infoDictionary ?? [:]
        guard metadataPermitted(info) else{return false}
        if !enabled{return true}
        guard let identifier=info["CFBundleIdentifier"] as? String else{return false}
        let text="identifier \"\(identifier)\" and certificate leaf = H\"\(certificate)\" and info [CFBundleVersion] = \"6911703\" and info [ZeroOSPreviewIdentity] = \"\(marker)\""
        var requirement:SecRequirement?,code:SecCode?,signing:CFDictionary?
        guard SecRequirementCreateWithString(text as CFString,[],&requirement)==errSecSuccess,let requirement,
              SecCodeCopySelf([],&code)==errSecSuccess,let code,
              SecCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate),requirement)==errSecSuccess,
              SecCodeCopySigningInformation(unsafeBitCast(code,to:SecStaticCode.self),SecCSFlags(rawValue:kSecCSDynamicInformation),&signing)==errSecSuccess,
              let status=(signing as NSDictionary?)?[kSecCodeInfoStatus as String] as? NSNumber else{return false}
        let flags=status.uint32Value
        return flags & 0x10001 == 0x10001 && flags & 0x10000004 == 0
    }
}
