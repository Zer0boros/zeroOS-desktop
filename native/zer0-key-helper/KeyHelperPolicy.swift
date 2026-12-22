import CryptoKit
import Foundation

/// Pure policy for the fixed ZER0 key helper. No keychain, code-signing, socket or process calls live
/// here, so this file is the unit-tested core. Everything below is frozen into the signed helper:
/// changing any constant means a new helper cdhash and therefore a re-pair (docs/zer0-key-helper.md).
enum KHConstants {
    #if ZEROOS_PREVIEW
    static let helperIdentifier = "local.zeroos.zer0.keyhelper.preview20261031rb3"
    #else
    static let helperIdentifier = "local.zeroos.zer0.keyhelper"
    #endif
    static let certificateSHA1 = "b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77"
    /// Helper generation. Bumping it is a helper change: new item name, new pairing (docs/zer0-key-helper.md).
    /// 2 (t90 phase 3): fresh key on every prepare and no any-application ACL entry for item data (S1). The v1
    /// item was created with the default "any application may Encrypt" entry and is never written by v2.
    /// 3 (t90 phase 4, W1): key material is only ever written as a NEW item (delete, then SecItemAdd of the
    /// narrowed helper-only access, then a check of the STORED item's access and partition list); there is no
    /// update path into an existing item. v2 updated an existing item in place, so a same-user process that
    /// pre-created a permissive item at the v2 name would have received the key. v1/v2 items are never touched.
    static let helperVersion = 3
    /// New item name, derived from the generation; the pre-helper item "local.zeroos.zer0.pairing.v1" is
    /// never read or modified, and a later helper generation never addresses this one.
    #if ZEROOS_PREVIEW
    static let service = "local.zeroos.zer0.pairing.preview20261031rb3.v3"
    #else
    static let service = "local.zeroos.zer0.pairing.helper.v\(helperVersion)"
    #endif
    /// Lowest ZER0 CFBundleVersion this helper serves (numeric compare in the requirement). Builds older
    /// than the hardened bridge, and any build that predates this helper, are refused (review T3).
    /// It orders build NUMBERS only, not code: a weaker source rebuilt with a higher number passes (R4).
    static let minimumPeerBuild = "69110"
    /// Item label and ACL description, derived from the generation (S4; v2 still said "helper v1").
    static let label = "ZER0 pairing key (helper v\(helperVersion))"
    static let apiPrefix = "http://127.0.0.1:8787/"
    static let maxFrame = 20_000          // request frame cap (bytes)
    static let maxMessage = 16_384        // sign message cap (UTF-8 bytes), same as the bridge
    static let maxURL = 4_096
    static let maxContentType = 256
    static let maxFilename = 1_024
    static let skewMs: Int64 = 30_000     // IDENTITY_PROOF_WINDOW_MS
    static let prepareTTL: Double = 120   // prepare -> register-v1 sign
    static let bindTTL: Double = 900      // register-v1 sign -> bind (covers Owner approval)
    static let methods: Set<String> = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]
    static let signPerSecond = 20
    static let opsPerSecond = 50
    /// Peer = ZER0 signed by the pinned local certificate. The matched identifier selects the account,
    /// so the qualification/production split is decided by the kernel-verified signature, never by input.
    /// `hardened`: the peer must run with hardened runtime. Both accounts require it (re-review R2): local
    /// signing always seals ZER0 with `--options runtime`, so a hand-signed non-hardened p2qualification build
    /// (injectable) must not reach the qualification account either. This is stricter than Owner decision 5
    /// allowed (non-hardened accepted for qualification); see docs/zer0-key-helper.md.
    #if ZEROOS_PREVIEW
    static let peers: [(identifier: String, account: String, hardened: Bool)] = [("local.zeroos.zer0.preview20261031rb3", "zer0-preview20261031rb3-v1", true)]
    #else
    static let peers: [(identifier: String, account: String, hardened: Bool)] = [
        ("local.zeroos.zer0.p2qualification", "zer0-qualification-v1", true),
        ("local.zeroos.zer0.development", "zer0-production-v1", true),
    ]
    #endif
    /// Exact identifier AND pinned certificate leaf AND build floor (Owner decision 1; identifier alone is insufficient).
    static func peerRequirement(_ identifier: String) -> String {
        #if ZEROOS_PREVIEW
        return "identifier \"\(identifier)\" and certificate leaf = H\"\(certificateSHA1)\" and info [CFBundleVersion] = \"6911703\" and info [ZeroOSPreviewIdentity] = \"preview20261031rb3\""
        #else
        return "identifier \"\(identifier)\" and certificate leaf = H\"\(certificateSHA1)\" and info [CFBundleVersion] >= \"\(minimumPeerBuild)\""
        #endif
    }
    static let hello: [String: Any] = ["hello": helperIdentifier, "v": 1, "helperVersion": helperVersion]
    /// Identity the stored record must carry: "<helperVersion>:<own cdhash hex>" (Owner decision 3).
    static func identity(cdhash: Data) -> String? {
        guard cdhash.count == 20 else { return nil }
        return "\(helperVersion):" + cdhash.map { String(format: "%02x", $0) }.joined()
    }
    /// The one partition the helper's item may carry: "cdhash:<own cdhash hex>" (no Team ID, so the
    /// keychain's partition for this unprovisioned helper is its cdhash). nil unless `identity` is ours.
    static func partition(identity: String) -> String? {
        let parts = identity.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, parts[0] == "\(helperVersion)", KHText.matches(parts[1], "^[0-9a-f]{40}$") else { return nil }
        return "cdhash:" + parts[1]
    }
}

/// Kernel code-signing status bits (xnu cs_blobs.h) read from the peer's dynamic signing information.
enum KHCodeStatus {
    static let valid: UInt32 = 0x1, getTaskAllow: UInt32 = 0x4, hard: UInt32 = 0x100, kill: UInt32 = 0x200
    static let runtime: UInt32 = 0x10000, debugged: UInt32 = 0x10000000
}

/// Pure peer decision after the requirement check. The identifier that matched the pinned requirement
/// selects the account; the live kernel status must be valid and never debugged / get-task-allow, and
/// every account needs hardened runtime (R2). No account ever implies Admin authority: the server
/// decides the pairing ceiling from the request Origin (content for ZER0) and Owner approval.
enum KHPeerPolicy {
    static func account(matched identifier: String?, status: UInt32) -> String? {
        guard let identifier, let peer = KHConstants.peers.first(where: { $0.identifier == identifier }),
              status & KHCodeStatus.valid != 0, status & KHCodeStatus.debugged == 0, status & KHCodeStatus.getTaskAllow == 0 else { return nil }
        if peer.hardened && status & KHCodeStatus.runtime == 0 { return nil }
        return peer.account
    }
    /// The same live process for the whole connection: pid must be our parent and pidversion must not change.
    static func samePeer(pid: Int32, pidVersion: Int32, parent: Int32, pinned: (pid: Int32, pidVersion: Int32)?) -> Bool {
        guard pid > 1, pid == parent else { return false }
        if let pinned { return pinned.pid == pid && pinned.pidVersion == pidVersion }
        return true
    }
}

/// `paired`: prepare refused while a session binding exists; only the native Clear can start over.
enum KHFailure: Error, Equatable { case refused, repair, unavailable, busy, paired }

/// Storage seam: KHVerifiedStore over the keychain item in production, memory in tests. There is no
/// update operation (t90 W1): key material is written only by `replace`.
protocol KHStore: AnyObject {
    #if ZEROOS_PREVIEW
    func create(_ data: Data) throws
    #endif
    /// Stored record bytes. Stored data is never trusted as authority (docs/zer0-key-helper.md, "Stored data").
    func read() throws -> Data?
    /// Delete the fixed item (absent is fine; any other outcome = unavailable, nothing written), add a NEW
    /// item with the helper-only access, then require the STORED item's access and partitions to be exactly
    /// this helper's; otherwise delete it again and throw unavailable.
    func replace(_ data: Data) throws
    /// The stored item's access and partitions are exactly this helper's (bind precondition). Writes nothing.
    func verifyStored() throws
    func remove() throws
}

/// One keychain primitive's outcome, mapped from OSStatus in KeyHelperKeychain.swift (no OSStatus leaves, A3).
enum KHItemStatus: Equatable { case ok, notFound, duplicate, denied, failed }

/// The access of the item as stored: its ACL entries and the decoded partition list of its PartitionID entry
/// (nil when absent, duplicated or undecodable).
struct KHStoredAccess: Equatable {
    var entries: [KHACLEntry]
    var partitions: [String]?
}

/// Keychain primitives on the helper's ONE fixed item (service + verified-peer account). No update primitive.
protocol KHItemBackend: AnyObject {
    func copyData() -> (KHItemStatus, Data?)
    func delete() -> KHItemStatus
    /// SecItemAdd of a NEW item carrying the narrowed helper-only access; never writes into an existing item
    /// (an existing one yields .duplicate).
    func add(_ data: Data) -> KHItemStatus
    /// SecKeychainItemCopyAccess of the stored item (reference only, never its data); nil on any error.
    func storedAccess() -> KHStoredAccess?
}

/// W1: the only production KHStore. Key material reaches the keychain only through delete + add + verify.
/// A pre-existing item of any access is deleted, never written into; if it cannot be deleted, or the add
/// collides with an item re-created in between (.duplicate), nothing is written and the result is
/// unavailable. A stored item whose access or partitions are not exactly the helper's is deleted.
final class KHVerifiedStore: KHStore {
    private let backend: KHItemBackend
    private let selfPartition: String
    init(backend: KHItemBackend, selfPartition: String) { self.backend = backend; self.selfPartition = selfPartition }

    func read() throws -> Data? {
        let (status, data) = backend.copyData()
        switch status {
        case .ok: guard let data else { throw KHFailure.unavailable }; return data
        case .notFound: return nil
        case .denied: throw KHFailure.repair
        case .duplicate, .failed: throw KHFailure.unavailable
        }
    }
    #if ZEROOS_PREVIEW
    func create(_ data:Data) throws {
        // Never delete an item that appeared after the absence observation.
        guard backend.add(data) == .ok, storedIsOwn() else {throw KHFailure.unavailable}
    }
    #endif
    func replace(_ data: Data) throws {
        let deleted = backend.delete()
        guard deleted == .ok || deleted == .notFound else { throw KHFailure.unavailable }
        guard backend.add(data) == .ok else { throw KHFailure.unavailable }
        guard storedIsOwn() else { _ = backend.delete(); throw KHFailure.unavailable }
    }
    func verifyStored() throws { guard storedIsOwn() else { throw KHFailure.unavailable } }
    func remove() throws {
        switch backend.delete() {
        case .ok, .notFound: return
        case .denied: throw KHFailure.repair
        case .duplicate, .failed: throw KHFailure.unavailable
        }
    }
    private func storedIsOwn() -> Bool {
        guard let access = backend.storedAccess() else { return false }
        return KHAccessPolicy.storedViolations(access, selfPartition: selfPartition).isEmpty
    }
}

/// One legacy keychain ACL entry of the helper's item, as read back from its SecAccess (S1 fix ii).
/// `apps == nil` is "any application"; otherwise one flag per listed application, true when it is this
/// helper itself. `prompt` is the raw SecKeychainPromptSelector. Built by KeyHelperKeychain.swift.
struct KHACLEntry: Equatable {
    var authorizations: [String]
    var apps: [Bool]?
    var prompt: UInt16
}

/// Pure access-list policy for a NEW helper item (checked before SecItemAdd; trial inspect prints it).
/// Every entry must name only this helper (or nobody) with no prompt-selector flags. The only "any
/// application" entries allowed are the system-managed Integrity and PartitionID entries, which grant no
/// access to the item data. The helper must keep Decrypt (read) and Encrypt (update its own data).
enum KHAccessPolicy {
    static let systemOnly: Set<String> = ["ACLAuthorizationIntegrity", "ACLAuthorizationPartitionID"]
    #if ZEROOS_KEY_HELPER_V4 || ZEROOS_PREVIEW
    static func systemMetadataCanBeKept(_ e: KHACLEntry) -> Bool {
        guard !Set(e.authorizations).isDisjoint(with: systemOnly) else { return true }
        return !needsRestriction(e)
    }
    #endif
    /// The legacy SecAccessCreate default adds {any application: Encrypt}; such entries are narrowed to [helper].
    static func needsRestriction(_ e: KHACLEntry) -> Bool {
        let system = !e.authorizations.isEmpty && Set(e.authorizations).isSubset(of: systemOnly)
        #if ZEROOS_KEY_HELPER_V4 || ZEROOS_PREVIEW
        return e.prompt != 0 || (e.apps?.contains(false) ?? !system)
        #else
        return !system && (e.apps == nil || e.apps!.contains(false) || e.prompt != 0)
        #endif
    }
    /// Empty result = acceptable. Messages name authorizations only (no paths, no data).
    static func violations(_ entries: [KHACLEntry]) -> [String] {
        var out: [String] = []
        if entries.isEmpty { out.append("no ACL entries") }
        for e in entries where needsRestriction(e) {
            let auths = e.authorizations.sorted().joined(separator: ",")
            if e.apps == nil { out.append("any-application entry: \(auths)") }
            else if e.apps!.contains(false) { out.append("foreign application in entry: \(auths)") }
            else { out.append("prompt selector \(e.prompt) in entry: \(auths)") }
        }
        for needed in ["ACLAuthorizationDecrypt", "ACLAuthorizationEncrypt"]
        where !entries.contains(where: { $0.authorizations.contains(needed) && $0.apps == [true] }) {
            out.append("helper lacks \(needed)")
        }
        return out
    }
    /// W1: the STORED item must pass `violations` and carry exactly one partition, this helper's cdhash
    /// (a pre-created or swapped item carries its creator's partition and fails here).
    static func storedViolations(_ a: KHStoredAccess, selfPartition: String) -> [String] {
        var out = violations(a.entries)
        if a.partitions != [selfPartition] { out.append("partition list is not exactly this helper") }
        return out
    }
    /// PartitionID entry description: hex-encoded property list {"Partitions": [String]}. nil if malformed.
    static func partitions(fromHex hex: String) -> [String]? {
        guard !hex.isEmpty, hex.utf8.count % 2 == 0, hex.utf8.count <= 8_192 else { return nil }
        var bytes = Data(); var i = hex.startIndex
        while i < hex.endIndex {
            let j = hex.index(i, offsetBy: 2)
            guard let b = UInt8(hex[i..<j], radix: 16) else { return nil }
            bytes.append(b); i = j
        }
        guard let plist = (try? PropertyListSerialization.propertyList(from: bytes, format: nil)) as? [String: Any],
              let list = plist["Partitions"] as? [String] else { return nil }
        return list
    }
}

enum KHText {
    static func matches(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }
    static func validSession(_ s: String) -> Bool { matches(s, "^s_[A-Za-z0-9_-]{12}$") }
    static func base64url(_ d: Data) -> String { d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    /// Byte-for-byte JSON.stringify string encoding (ECMAScript QuoteJSONString) for well-formed Unicode.
    static func jsonString(_ s: String) -> String {
        var out = "\""
        for scalar in s.unicodeScalars {
            switch scalar.value {
            case 0x22: out += "\\\""
            case 0x5C: out += "\\\\"
            case 0x08: out += "\\b"
            case 0x0C: out += "\\f"
            case 0x0A: out += "\\n"
            case 0x0D: out += "\\r"
            case 0x09: out += "\\t"
            case 0..<0x20: out += String(format: "\\u%04x", scalar.value)
            default: out.unicodeScalars.append(scalar)
            }
        }
        return out + "\""
    }
}

struct KHRecord: Equatable {
    var privateKey: Data          // P-256 raw scalar (32 bytes); never leaves the helper
    var sessionId: String?
    /// Helper identity that created the record ("<helperVersion>:<cdhash>"). A record made by any other
    /// helper is never used, even if the keychain lets this helper read it (no silent partition change).
    var helper: String
    func encoded() -> Data {
        var row: [String: String] = ["v": "2", "key": privateKey.base64EncodedString(), "helper": helper]
        if let sessionId { row["session"] = sessionId }
        return (try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])) ?? Data()
    }
    static func decode(_ data: Data) -> KHRecord? {
        guard data.count <= 1024, let row = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              Set(row.keys).isSubset(of: ["v", "key", "session", "helper"]), row["v"] == "2",
              let helper = row["helper"], KHText.matches(helper, "^[0-9]{1,6}:[0-9a-f]{40}$"),
              let text = row["key"], var key = Data(base64Encoded: text), key.count == 32,
              (try? P256.Signing.PrivateKey(rawRepresentation: key)) != nil else { return nil }
        if let s = row["session"], !KHText.validSession(s) { key.wipe(); return nil }
        return KHRecord(privateKey: key, sessionId: row["session"], helper: helper)
    }
    /// Best-effort zeroisation of this copy (CryptoKit and Foundation may hold others; in-process only).
    mutating func wipe() { privateKey.wipe() }
}

extension Data { mutating func wipe() { if !isEmpty { resetBytes(in: 0..<count) } } }

/// Closed request schema: exact key sets, size caps, five operations only (checklist C5/C6).
enum KHRequest: Equatable {
    case state, prepare, clear, sign(String), bind(String)
    static func parse(_ data: Data) -> KHRequest? {
        guard !data.isEmpty, data.count <= KHConstants.maxFrame,
              let row = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let op = row["op"] as? String else { return nil }
        let keys = Set(row.keys)
        switch op {
        case "state": return keys == ["op"] ? .state : nil
        case "prepare": return keys == ["op"] ? .prepare : nil
        case "clear": return keys == ["op"] ? .clear : nil
        case "sign":
            guard keys == ["op", "message"], let m = row["message"] as? String, !m.isEmpty, m.utf8.count <= KHConstants.maxMessage else { return nil }
            return .sign(m)
        case "bind":
            guard keys == ["op", "sessionId"], let s = row["sessionId"] as? String, KHText.validSession(s) else { return nil }
            return .bind(s)
        default: return nil
        }
    }
}

/// The only two signable shapes (shared/contracts/identityProof.ts). Anything else is refused.
enum KHMessage: Equatable {
    case request(sessionId: String, method: String, url: String, at: Int64, nonce: String, contentType: String, filename: String, body: String)
    case register(reservation: String, publicKey: String)

    /// Canonical bytes = exactly what JSON.stringify produces for the tuple.
    var canonical: String {
        let j = KHText.jsonString
        switch self {
        case let .request(s, m, u, at, n, c, f, b):
            return "[" + [j("zeroos-request-v1"), j(s), j(m), j(u), String(at), j(n), j(c), j(f), j(b)].joined(separator: ",") + "]"
        case let .register(r, p):
            return "[" + [j("zeroos-register-v1"), j(r), j(p)].joined(separator: ",") + "]"
        }
    }

    /// Parse, check field shapes, then require the input to equal the canonical re-serialisation
    /// byte for byte, so no extra keys, whitespace, escapes or number spellings get signed (B4).
    static func parse(_ text: String) -> KHMessage? {
        guard !text.isEmpty, text.utf8.count <= KHConstants.maxMessage,
              let row = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [Any],
              let tag = row.first as? String else { return nil }
        let parsed: KHMessage
        switch tag {
        case "zeroos-request-v1":
            guard row.count == 9, let s = row[1] as? String, let m = row[2] as? String, let u = row[3] as? String,
                  let number = row[4] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                  let n = row[5] as? String, let c = row[6] as? String, let f = row[7] as? String, let b = row[8] as? String
            else { return nil }
            parsed = .request(sessionId: s, method: m, url: u, at: number.int64Value, nonce: n, contentType: c, filename: f, body: b)
        case "zeroos-register-v1":
            guard row.count == 3, let r = row[1] as? String, let p = row[2] as? String else { return nil }
            parsed = .register(reservation: r, publicKey: p)
        default: return nil
        }
        guard parsed.shapeValid, Data(parsed.canonical.utf8) == Data(text.utf8) else { return nil }
        return parsed
    }

    var shapeValid: Bool {
        switch self {
        case let .request(s, m, u, _, n, c, f, b):
            return KHText.validSession(s) && KHConstants.methods.contains(m) && KHMessage.validURL(u) &&
                KHText.matches(n, "^[A-Za-z0-9_-]{22}$") && KHText.matches(b, "^[0-9a-f]{64}$") &&
                c.utf8.count <= KHConstants.maxContentType && f.utf8.count <= KHConstants.maxFilename
        case let .register(r, p):
            return KHText.matches(r, "^[A-Za-z0-9_-]{43}$") && KHText.matches(p, "^[A-Za-z0-9_-]{87}$")
        }
    }

    /// Exact API origin http://127.0.0.1:8787, absolute path, no userinfo or fragment.
    static func validURL(_ u: String) -> Bool {
        guard u.utf8.count <= KHConstants.maxURL, u.hasPrefix(KHConstants.apiPrefix),
              let c = URLComponents(string: u), c.scheme == "http", c.host == "127.0.0.1", c.port == 8787,
              c.user == nil, c.password == nil, c.fragment == nil, c.path.hasPrefix("/") else { return false }
        return true
    }
}

/// Sliding one-second windows; a refusal never queues (B5).
struct KHRateLimit {
    private var signs: [Double] = [], ops: [Double] = []
    mutating func allow(now: Double, sign: Bool) -> Bool {
        ops.removeAll { now - $0 >= 1 || $0 > now }; signs.removeAll { now - $0 >= 1 || $0 > now }
        guard ops.count < KHConstants.opsPerSecond, !sign || signs.count < KHConstants.signPerSecond else { return false }
        ops.append(now); if sign { signs.append(now) }
        return true
    }
}

/// Helper state machine for one authenticated connection. Pending prepare/registration state, INCLUDING the
/// fresh private key, is memory-only, so a helper restart simply requires a new pairing attempt. Paths that
/// never trust stored data (review 4): prepare (never reuses or updates; replace = delete + add + verify),
/// register-sign (signs with the in-memory pending key; storage not consulted), bind (verifies the stored
/// item's access first, requires the stored key to be the registered one, rewrites via replace). Request-sign
/// and state use stored data as DoS-only: a planted record can break the pairing, never authorise it.
final class KHEngine {
    private let store: KHStore
    private let helperIdentity: String
    private let wallMs: () -> Int64
    private let monotonic: () -> Double
    private var pendingPrepare: (key: P256.Signing.PrivateKey, pub: String, at: Double)?
    private var registered: (key: P256.Signing.PrivateKey, pub: String, at: Double)?
    private var limit = KHRateLimit()

    init(store: KHStore, helperIdentity: String, wallMs: @escaping () -> Int64 = { Int64((Date().timeIntervalSince1970 * 1000).rounded(.down)) },
         monotonic: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
        self.store = store; self.helperIdentity = helperIdentity; self.wallMs = wallMs; self.monotonic = monotonic
    }

    /// One request frame in, one reply frame out. Errors are generic codes only (A3).
    func handle(_ frame: Data) -> Data {
        let row: [String: Any]
        if let request = KHRequest.parse(frame) {
            do { row = try perform(request) }
            catch let failure as KHFailure { row = ["ok": false, "error": KHEngine.code(failure)] }
            catch { row = ["ok": false, "error": "unavailable"] }
        } else { row = ["ok": false, "error": "refused"] }
        return (try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])) ?? Data("{\"error\":\"unavailable\",\"ok\":false}".utf8)
    }

    static func code(_ f: KHFailure) -> String {
        switch f { case .refused: return "refused"; case .repair: return "repair"; case .unavailable: return "unavailable"; case .busy: return "busy"; case .paired: return "paired" }
    }

    /// A record that is corrupt, of another format, or created by another helper identity means re-pair.
    private func load() throws -> KHRecord? {
        guard var data = try store.read() else { return nil }
        defer { data.wipe() }
        guard var record = KHRecord.decode(data) else { throw KHFailure.repair }
        guard record.helper == helperIdentity else { record.wipe(); throw KHFailure.repair }
        return record
    }
    /// prepare's only use of stored data (t90 W1). nil = replace the item. A decodable BOUND record is never
    /// dropped by prepare: this helper's = paired (page script cannot drop a binding, review 5), another
    /// helper's = repair (unchanged). An item that is the helper's own by stored access but cannot be read now
    /// (for example a locked keychain) = unavailable, never deleted. Everything else (absent, unreadable item
    /// that is not provably ours, e.g. pre-created by another process; corrupt or foreign-format data; an
    /// unbound record of any helper) is replaced: whoever could plant it can already destroy the pairing, and
    /// replace never writes into it. Non-denial store errors propagate.
    private func prepareBlock() throws -> KHFailure? {
        #if ZEROOS_PREVIEW
        guard var bytes = try store.read() else { return nil }
        defer { bytes.wipe() }
        guard var record = KHRecord.decode(bytes) else { return .repair }
        defer { record.wipe() }
        return record.helper == helperIdentity && record.sessionId != nil ? .paired : .repair
        #else
        let data: Data?
        do { data = try store.read() } catch KHFailure.repair {
            return (try? store.verifyStored()) != nil ? .unavailable : nil
        }
        guard var bytes = data else { return nil }
        defer { bytes.wipe() }
        guard var record = KHRecord.decode(bytes) else { return nil }
        defer { record.wipe() }
        guard record.sessionId != nil else { return nil }
        return record.helper == helperIdentity ? .paired : .repair
        #endif
    }
    private static func publicKey(_ r: KHRecord) throws -> String {
        guard let key = try? P256.Signing.PrivateKey(rawRepresentation: r.privateKey) else { throw KHFailure.repair }
        return KHText.base64url(key.publicKey.x963Representation)
    }
    private static func sign(_ key: P256.Signing.PrivateKey, _ message: KHMessage) throws -> String {
        guard let signature = try? key.signature(for: Data(message.canonical.utf8)) else { throw KHFailure.unavailable }
        return KHText.base64url(signature.rawRepresentation)
    }

    func perform(_ request: KHRequest) throws -> [String: Any] {
        let now = monotonic()
        var isSign = false
        if case .sign = request { isSign = true }
        guard limit.allow(now: now, sign: isSign) else { throw KHFailure.busy }
        switch request {
        case .state:
            // Display only (DoS-only): what a planted record shows is never used as authority.
            guard var r = try load() else { return ["ok": true] }
            defer { r.wipe() }
            var row: [String: Any] = ["ok": true, "publicKey": try KHEngine.publicKey(r)]
            if let s = r.sessionId { row["sessionId"] = s }
            return row
        case .prepare:
            // Always a FRESH key (S1 fix i), written only through replace (W1: delete, add a NEW helper-only
            // item, verify the stored access and partition), never into an existing item. See prepareBlock for
            // the only stored states that stop it.
            if let block = try prepareBlock() { throw block }
            pendingPrepare = nil; registered = nil
            let key = P256.Signing.PrivateKey()
            var r = KHRecord(privateKey: key.rawRepresentation, sessionId: nil, helper: helperIdentity)
            defer { r.wipe() }
            var encoded = r.encoded()
            defer { encoded.wipe() }
            #if ZEROOS_PREVIEW
            try store.create(encoded)
            #else
            try store.replace(encoded)
            #endif
            let pub = KHText.base64url(key.publicKey.x963Representation)
            pendingPrepare = (key, pub, now)
            return ["ok": true, "publicKey": pub]
        case .sign(let text):
            guard let message = KHMessage.parse(text) else { throw KHFailure.refused }
            switch message {
            case let .register(_, publicKey):
                // Signed with the IN-MEMORY key of this connection's prepare; storage is not consulted, so a
                // record swapped in after prepare can never be registered (review 4, path 2).
                guard let pending = pendingPrepare, now >= pending.at, now - pending.at <= KHConstants.prepareTTL,
                      publicKey == pending.pub else { throw KHFailure.refused }
                pendingPrepare = nil
                let signature = try KHEngine.sign(pending.key, message)
                registered = (pending.key, pending.pub, now)
                return ["ok": true, "signature": signature]
            case let .request(sessionId, _, _, at, _, _, _, _):
                // DoS-only (review 4, path 4): a planted record (own identity forged by a writer) signs with a key
                // the server never registered for this session, so the result is a server-side refusal.
                guard var r = try load() else { throw KHFailure.refused }
                defer { r.wipe() }
                guard let bound = r.sessionId, bound == sessionId, abs(at - wallMs()) <= KHConstants.skewMs else { throw KHFailure.refused }
                guard let key = try? P256.Signing.PrivateKey(rawRepresentation: r.privateKey) else { throw KHFailure.repair }
                return ["ok": true, "signature": try KHEngine.sign(key, message)]
            }
        case .bind(let sessionId):
            // Review 4, path 3: verify the STORED item is still exactly the helper's (access + partition) before
            // anything is written (fail closed: unavailable), require the stored record to be the registered key
            // and unbound, then write the bound record through replace (delete + add + verify), never an update.
            guard let reg = registered, now >= reg.at, now - reg.at <= KHConstants.bindTTL, KHText.validSession(sessionId) else { throw KHFailure.refused }
            try store.verifyStored()
            guard var r = try load() else { throw KHFailure.refused }
            defer { r.wipe() }
            guard try KHEngine.publicKey(r) == reg.pub, r.sessionId == nil else { throw KHFailure.refused }
            registered = nil
            var bound = KHRecord(privateKey: reg.key.rawRepresentation, sessionId: sessionId, helper: helperIdentity)
            defer { bound.wipe() }
            var encoded = bound.encoded()
            defer { encoded.wipe() }
            try store.replace(encoded)
            return ["ok": true]
        case .clear:
            #if ZEROOS_PREVIEW
            throw KHFailure.refused
            #else
            pendingPrepare = nil; registered = nil
            try store.remove()
            return ["ok": true]
            #endif
        }
    }
}

/// Length-prefixed framing: 4-byte big-endian length, then UTF-8 JSON.
enum KHFrame {
    static func encode(_ payload: Data) -> Data {
        var n = UInt32(payload.count).bigEndian
        return Data(bytes: &n, count: 4) + payload
    }
    static func length(_ header: Data, max: Int) -> Int? {
        guard header.count == 4 else { return nil }
        let n = Int(header.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) })
        return n > 0 && n <= max ? n : nil
    }
}

/// Connection composition after kernel peer verification; rejects unknown slots before backend construction.
enum KHConnectionAdmission {
    static func engine(account:String?,identity:String?,backend:(String)->KHItemBackend)->KHEngine? {
        guard let account,KHConstants.peers.contains(where:{$0.account==account}),let identity,
              let partition=KHConstants.partition(identity:identity) else{return nil}
        return KHEngine(store:KHVerifiedStore(backend:backend(account),selfPartition:partition),helperIdentity:identity)
    }
}
