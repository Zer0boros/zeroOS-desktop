import Foundation
import Security

/// Keychain primitives on the helper's ONE generic-password item. Service is fixed; account comes only from
/// the kernel-verified peer identity. No caller-controlled query attributes (A6). There is deliberately no
/// update primitive (t90 W1): key material is only ever written by SecItemAdd of a NEW item carrying the
/// narrowed helper-only access, and KHVerifiedStore (KeyHelperPolicy.swift) verifies the stored item after.
final class KHKeychainBackend: KHItemBackend {
    let account: String
    private let service: String
    private let label: String
    #if ZEROOS_KEY_HELPER_V4
    init(officialV4: Void) {
        self.account = KHV4BuildPolicy.account
        self.service = KHV4BuildPolicy.service
        self.label = "ZER0 pairing key (helper v4)"
    }
    #else
    init(account: String) {
        self.account = account
        self.service = KHConstants.service
        self.label = KHConstants.label
    }
    #endif

    /// Background helper: never show a SecurityAgent dialog. Denials fail closed (E5).
    static func disableInteraction() -> Bool { SecKeychainSetUserInteractionAllowed(false) == errSecSuccess }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    /// Generic mapping only; no OSStatus leaves the helper (A3).
    static func status(_ s: OSStatus) -> KHItemStatus {
        switch s {
        case errSecSuccess: return .ok
        case errSecItemNotFound: return .notFound
        case errSecDuplicateItem: return .duplicate
        case errSecInteractionNotAllowed, errSecAuthFailed, errSecNoAccessForItem, errSecInvalidOwnerEdit, errSecUserCanceled: return .denied
        default: return .failed
        }
    }

    func copyData() -> (KHItemStatus, Data?) {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let s = SecItemCopyMatching(q as CFDictionary, &out)
        return (KHKeychainBackend.status(s), s == errSecSuccess ? out as? Data : nil)
    }

    func delete() -> KHItemStatus { KHKeychainBackend.status(SecItemDelete(query as CFDictionary)) }

    /// SecItemAdd of a NEW item only. An existing item (for example one pre-created by another process
    /// between our delete and this add) makes SecItemAdd fail with errSecDuplicateItem: nothing is written.
    func add(_ data: Data) -> KHItemStatus {
        // Legacy access list naming only this helper by its designated requirement. Without a Team ID the
        // item's partition is this helper's cdhash (verified on the stored item by KHVerifiedStore).
        var me: SecTrustedApplication?
        guard SecTrustedApplicationCreateFromPath(nil, &me) == errSecSuccess, let me else { return .failed }
        var access: SecAccess?
        guard SecAccessCreate(label as CFString, [me] as CFArray, &access) == errSecSuccess, let access,
              KHKeychainBackend.restrict(access, to: me, label: label) else { return .failed }
        var add = query
        add[kSecValueData as String] = data; add[kSecAttrAccess as String] = access; add[kSecAttrLabel as String] = label
        return KHKeychainBackend.status(SecItemAdd(add as CFDictionary, nil))
    }

    /// The access of the item AS STORED (SecKeychainItemCopyAccess on the item found by service+account;
    /// attributes/reference only, never its data). nil on any error, which fails the check closed.
    func storedAccess() -> KHStoredAccess? {
        var q = query; q[kSecReturnRef as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var ref: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &ref) == errSecSuccess, let ref, CFGetTypeID(ref) == SecKeychainItemGetTypeID() else { return nil }
        var access: SecAccess?
        var me: SecTrustedApplication?
        guard SecKeychainItemCopyAccess(ref as! SecKeychainItem, &access) == errSecSuccess, let access,
              SecTrustedApplicationCreateFromPath(nil, &me) == errSecSuccess, let me, let own = KHKeychainBackend.path(me),
              let entries = KHKeychainBackend.aclEntries(access, selfPath: own) else { return nil }
        return KHStoredAccess(entries: entries.map { $0.1 }, partitions: KHKeychainBackend.partitions(access))
    }

    /// S1 fix ii: SecAccessCreate adds {any application: Encrypt}. Narrow every entry that is not a system
    /// Integrity/PartitionID entry and is any-application, names another application or has a prompt
    /// selector, to [this helper] with no prompt flags, then re-read and require KHAccessPolicy.violations
    /// to be empty. In-memory SecAccess edits only (supported SecACL calls); nothing is stored here.
    static func restrict(_ access: SecAccess, to me: SecTrustedApplication, label: String) -> Bool {
        guard let ownPath = path(me), let before = aclEntries(access, selfPath: ownPath) else { return false }
        #if ZEROOS_KEY_HELPER_V4 || ZEROOS_PREVIEW
        guard before.allSatisfy({ KHAccessPolicy.systemMetadataCanBeKept($0.1) }) else { return false }
        #endif
        for (acl, entry) in before where KHAccessPolicy.needsRestriction(entry) {
            var apps: CFArray?; var desc: CFString?; var prompt = SecKeychainPromptSelector()
            guard SecACLCopyContents(acl, &apps, &desc, &prompt) == errSecSuccess,
                  SecACLSetContents(acl, [me] as CFArray, desc ?? (label as CFString), SecKeychainPromptSelector()) == errSecSuccess
            else { return false }
        }
        guard let after = aclEntries(access, selfPath: ownPath) else { return false }
        return KHAccessPolicy.violations(after.map { $0.1 }).isEmpty
    }

    /// Every ACL entry of `access` as (SecACL, KHACLEntry). An application counts as this helper when its
    /// stored path equals `selfPath` (the ACL itself matches by designated requirement). nil on any error.
    static func aclEntries(_ access: SecAccess, selfPath: String) -> [(SecACL, KHACLEntry)]? {
        var list: CFArray?
        guard SecAccessCopyACLList(access, &list) == errSecSuccess, let acls = list as? [SecACL] else { return nil }
        var out: [(SecACL, KHACLEntry)] = []
        for acl in acls {
            var apps: CFArray?; var desc: CFString?; var prompt = SecKeychainPromptSelector()
            guard SecACLCopyContents(acl, &apps, &desc, &prompt) == errSecSuccess else { return nil }
            #if ZEROOS_KEY_HELPER_V4 || ZEROOS_PREVIEW
            guard let auths = SecACLCopyAuthorizations(acl) as? [String], !auths.isEmpty,
                  apps == nil || apps is [SecTrustedApplication] else { return nil }
            #else
            let auths = (SecACLCopyAuthorizations(acl) as? [String]) ?? []
            #endif
            let flags = (apps as? [SecTrustedApplication]).map { list in list.map { path($0) == selfPath } }
            out.append((acl, KHACLEntry(authorizations: auths, apps: flags, prompt: prompt.rawValue)))
        }
        return out
    }

    /// The decoded partition list of the ONE PartitionID entry (its description is a hex property list).
    /// nil when there is none, more than one, or it does not decode: the stored-item check then fails.
    static func partitions(_ access: SecAccess) -> [String]? {
        var list: CFArray?
        guard SecAccessCopyACLList(access, &list) == errSecSuccess, let acls = list as? [SecACL] else { return nil }
        var found: [String]?
        for acl in acls where ((SecACLCopyAuthorizations(acl) as? [String]) ?? []).contains("ACLAuthorizationPartitionID") {
            var apps: CFArray?; var desc: CFString?; var prompt = SecKeychainPromptSelector()
            guard found == nil, SecACLCopyContents(acl, &apps, &desc, &prompt) == errSecSuccess, let hex = desc as String?,
                  let decoded = KHAccessPolicy.partitions(fromHex: hex) else { return nil }
            found = decoded
        }
        return found
    }

    /// The path stored in a trusted-application entry (NUL-terminated data), or nil.
    static func path(_ app: SecTrustedApplication) -> String? {
        var data: CFData?
        guard SecTrustedApplicationCopyData(app, &data) == errSecSuccess, let d = data as Data? else { return nil }
        let text = String(decoding: d.prefix { $0 != 0 }, as: UTF8.self)
        return text.isEmpty ? nil : text
    }
}
