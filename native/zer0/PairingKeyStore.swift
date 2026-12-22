import Darwin
import Foundation
import Security

/// ZER0 content-pairing key client. The P-256 key is owned by the fixed, separately signed helper
/// Contents/Helpers/zer0-key-helper (native/zer0-key-helper, docs/zer0-key-helper.md); ZER0 has no
/// keychain code for it (checklist A1). The helper alone decides what may be signed.
enum PairingStoreIdentity {
    /// WebKit website-data-store identifier only; the key itself lives in the helper's item.
    static var uuid: String { QualificationGuard.isolatedQualification ? "E7193588-5A03-46C0-A139-58AFBB9977EF" : "2787B981-58F6-46C5-B061-C8F535E0A9B0" }
}

enum PairingSession { static func valid(_ s: String) -> Bool { s.range(of: "^s_[A-Za-z0-9_-]{12}$", options: .regularExpression) != nil } }

/// `alreadyPaired`: the helper refuses a new prepare while bound (native Clear first).
/// `helperChanged`: the bundled helper differs from the one this pairing was made with (Owner decision 3).
enum PairingKeyError: Error, Equatable { case unavailable, refused, repairRequired, alreadyPaired, helperChanged }

/// Identity of the helper a pairing was made with: helper generation (from its hello), the cdhash of the
/// RUNNING helper process (kernel audit token), and the exact requirement ZER0 pinned it with.
struct PairingHelperIdentity: Codable, Equatable {
    let version: Int
    let cdhash: String
    let requirement: String
    var valid: Bool { version >= 1 && cdhash.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil && !requirement.isEmpty }
}

/// Non-secret record of which helper identity the current pairing belongs to.
protocol PairingHelperRecordStore: AnyObject {
    func load() -> PairingHelperIdentity?
    func save(_ identity: PairingHelperIdentity)
    func remove()
}

final class DefaultsHelperRecordStore: PairingHelperRecordStore {
    static let key = "ZER0PairingHelperIdentity.v1"
    private let defaults: UserDefaults
    init(defaults: UserDefaults = .standard) { self.defaults = defaults }
    func load() -> PairingHelperIdentity? {
        guard let data = defaults.data(forKey: Self.key) else { return nil }
        // An unreadable record is treated as a different helper: explicit re-pair, never silent adoption.
        return (try? JSONDecoder().decode(PairingHelperIdentity.self, from: data)) ?? PairingHelperIdentity(version: 0, cdhash: "unreadable", requirement: "unreadable")
    }
    func save(_ identity: PairingHelperIdentity) { if let data = try? JSONEncoder().encode(identity) { defaults.set(data, forKey: Self.key) } }
    func remove() { defaults.removeObject(forKey: Self.key) }
}

/// One request frame out, one reply frame in. The real transport is the helper process.
protocol PairingKeyTransport: AnyObject {
    /// Start (spawn + verify) the helper if needed, without sending a request, so its identity is known first.
    func connect() throws
    func exchange(_ request: Data) throws -> Data
    /// Identity of the helper that answered the last exchange; nil means unknown (fails closed).
    var helperIdentity: PairingHelperIdentity? { get }
}

/// Closed reply schema for the helper wire protocol; anything unexpected is "unavailable".
enum PairingHelperWire {
    static func request(_ row: [String: String]) -> Data { (try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])) ?? Data() }
    static func reply(_ data: Data, allowed: Set<String>) throws -> [String: String] {
        guard data.count <= 1024, let row = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let ok = row["ok"] as? Bool else { throw PairingKeyError.unavailable }
        if !ok {
            guard Set(row.keys) == ["ok", "error"], let code = row["error"] as? String else { throw PairingKeyError.unavailable }
            switch code {
            case "refused", "busy": throw PairingKeyError.refused
            case "repair": throw PairingKeyError.repairRequired
            case "paired": throw PairingKeyError.alreadyPaired
            default: throw PairingKeyError.unavailable
            }
        }
        var out: [String: String] = [:]
        for (key, value) in row where key != "ok" {
            guard allowed.contains(key), let text = value as? String else { throw PairingKeyError.unavailable }
            out[key] = text
        }
        if let p = out["publicKey"], p.range(of: "^[A-Za-z0-9_-]{87}$", options: .regularExpression) == nil { throw PairingKeyError.unavailable }
        if let s = out["signature"], s.range(of: "^[A-Za-z0-9_-]{86}$", options: .regularExpression) == nil { throw PairingKeyError.unavailable }
        if let s = out["sessionId"], !PairingSession.valid(s) { throw PairingKeyError.unavailable }
        return out
    }
    /// Helper hello: exactly {"hello": helper identifier, "v": 1, "helperVersion": n >= 1}.
    static func hello(_ data: Data) -> Int? {
        guard let row = try? JSONSerialization.jsonObject(with: data) as? [String: Any], Set(row.keys) == ["hello", "v", "helperVersion"],
              row["hello"] as? String == PreviewProfile.helper, let v = row["v"] as? NSNumber, CFGetTypeID(v) != CFBooleanGetTypeID(), v == 1,
              let n = row["helperVersion"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.intValue >= 1, n.intValue <= 999_999 else { return nil }
        return n.intValue
    }
}

final class PairingKeyStore {
    private let transport: PairingKeyTransport
    private let records: PairingHelperRecordStore
    init(transport: PairingKeyTransport = HelperProcessTransport(), records: PairingHelperRecordStore = DefaultsHelperRecordStore()) {
        self.transport = transport; self.records = records
    }
    /// Exchange, then require the answering helper to be the one the pairing was made with. A different
    /// helper (version, cdhash or requirement) routes to the explicit re-pair path; its reply is discarded.
    private func call(_ row: [String: String], _ allowed: Set<String>) throws -> ([String: String], PairingHelperIdentity) {
        // Checked before the request is sent (no op reaches a changed helper) and again for the answering helper.
        try transport.connect()
        try checkIdentity()
        let data = try transport.exchange(PairingHelperWire.request(row))
        return (try PairingHelperWire.reply(data, allowed: allowed), try checkIdentity())
    }
    @discardableResult private func checkIdentity() throws -> PairingHelperIdentity {
        guard let current = transport.helperIdentity, current.valid else { throw PairingKeyError.unavailable }
        if let saved = records.load(), saved != current { throw PairingKeyError.helperChanged }
        return current
    }
    /// Current key and binding, or nil when this client has never prepared a key.
    func state() throws -> (publicKey: String, sessionId: String?)? {
        let (r, identity) = try call(["op": "state"], ["publicKey", "sessionId"])
        guard let p = r["publicKey"] else { if r.isEmpty { return nil }; throw PairingKeyError.unavailable }
        if PreviewProfile.enabled && records.load() == nil { throw PairingKeyError.repairRequired }
        // A bound record is readable only by the helper identity that created it (helper-side check), so
        // recording the current identity here is not an adoption of another helper's pairing.
        if r["sessionId"] != nil && records.load() == nil { records.save(identity) }
        return (p, r["sessionId"])
    }
    func prepare() throws -> String {
        guard let p = try call(["op": "prepare"], ["publicKey"]).0["publicKey"] else { throw PairingKeyError.unavailable }
        return p
    }
    func bind(_ sessionId: String) throws {
        guard PairingSession.valid(sessionId) else { throw PairingKeyError.refused }
        let (_, identity) = try call(["op": "bind", "sessionId": sessionId], [])
        records.save(identity)
    }
    /// The helper accepts only canonical zeroos-request-v1 / zeroos-register-v1 tuples.
    func sign(_ message: String) throws -> String {
        guard let s = try call(["op": "sign", "message": message], ["signature"]).0["signature"] else { throw PairingKeyError.unavailable }
        return s
    }
    /// Native-only (Local services → Clear client pairing). Also ends a helper-change block: the record
    /// is removed only after the current helper confirmed its clear.
    func clear() throws {
        let data = try transport.exchange(PairingHelperWire.request(["op": "clear"]))
        guard transport.helperIdentity?.valid == true else { throw PairingKeyError.unavailable }
        _ = try PairingHelperWire.reply(data, allowed: [])
        records.remove()
    }
}

/// Pure checks for the spawned helper's live signature (kernel status bits from xnu cs_blobs.h).
enum HelperPeerPolicy {
    static let valid: UInt32 = 0x1, getTaskAllow: UInt32 = 0x4, runtime: UInt32 = 0x10000, debugged: UInt32 = 0x10000000
    /// The helper must run validly signed with hardened runtime, never debuggable or debugged.
    static func acceptable(status: UInt32) -> Bool {
        status & valid != 0 && status & runtime != 0 && status & getTaskAllow == 0 && status & debugged == 0
    }
    /// Peer token must be the spawned child, same uid, and the same pidversion for the whole connection.
    static func samePeer(pid: Int32, pidVersion: Int32, euid: UInt32, child: Int32, uid: UInt32, pinned: Int32?) -> Bool {
        guard child > 0, pid == child, euid == uid else { return false }
        if let pinned { return pinned == pidVersion }
        return true
    }
}

/// Respawn backoff so a helper that keeps failing (denial, refused peer, crash) cannot cause a spawn
/// storm: 1 s after the first failure, doubling to 30 s; reset by a verified exchange.
struct HelperRespawnGate {
    private(set) var failures = 0
    private(set) var notBefore: Double = 0
    func allowed(now: Double) -> Bool { now >= notBefore }
    mutating func failed(now: Double) { failures += 1; notBefore = now + min(30, pow(2, Double(min(failures, 6) - 1))) }
    mutating func succeeded() { failures = 0; notBefore = 0 }
}

/// Spawns the nested helper with one end of a private socketpair as fd 3 (no TCP, no named endpoint).
/// Before spawning, the helper file must satisfy the pinned requirement. After its hello and after each
/// reply, the kernel audit token of the socket peer must be that same spawned helper process (pid and
/// pidversion), validly signed with hardened runtime, running the same cdhash that was checked on disk
/// (closes the gap between the static check and posix_spawn) (checklist C4, review T1).
final class HelperProcessTransport: PairingKeyTransport {
    static let requirement = PreviewProfile.helperRequirement
    static let relativePath = "Contents/Helpers/zer0-key-helper"
    static let timeoutMs: Int32 = 5000
    private let lock = NSLock()
    private var fd: Int32 = -1
    private var child: pid_t = 0
    private var childVersion: Int32?
    private var staticCdhash: Data?
    private var helperVersion = 0
    private var gate = HelperRespawnGate()
    private(set) var helperIdentity: PairingHelperIdentity?
    private let bundle: URL
    init(bundle: URL = Bundle.main.bundleURL) { self.bundle = bundle }
    deinit { stop() }

    func connect() throws {
        lock.lock(); defer { lock.unlock() }
        try ensureStarted()
    }

    /// Caller holds the lock.
    private func ensureStarted() throws {
        // Validate compiled profile and signed package before any helper or credential access.
        guard PreviewProfile.packagePermitted() else { throw PairingKeyError.unavailable }
        guard fd < 0 else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard gate.allowed(now: now) else { throw PairingKeyError.unavailable }
        do { try start() } catch { stop(); gate.failed(now: now); throw PairingKeyError.unavailable }
    }

    func exchange(_ request: Data) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        guard request.count <= 20_000 else { throw PairingKeyError.refused }
        try ensureStarted()
        let now = ProcessInfo.processInfo.systemUptime
        do {
            try send(request)
            let reply = try receive(max: 1024)
            try verifyPeer()
            gate.succeeded()
            return reply
        } catch { stop(); gate.failed(now: now); throw PairingKeyError.unavailable }
    }

    private static func requirementObject() throws -> SecRequirement {
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(Self.requirement as CFString, [], &requirement) == errSecSuccess, let requirement else { throw PairingKeyError.unavailable }
        return requirement
    }

    private static func unique(_ code: SecStaticCode, flags: SecCSFlags) -> (cdhash: Data, status: UInt32?)? {
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(code, flags, &info) == errSecSuccess, let row = info as NSDictionary?,
              let unique = row[kSecCodeInfoUnique as String] as? Data, unique.count == 20 else { return nil }
        return (unique, (row[kSecCodeInfoStatus as String] as? NSNumber)?.uint32Value)
    }

    private func start() throws {
        let path = bundle.appendingPathComponent(Self.relativePath).path
        var info = stat()
        guard lstat(path, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { throw PairingKeyError.unavailable }
        var staticCode: SecStaticCode?
        guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &staticCode) == errSecSuccess, let staticCode,
              SecStaticCodeCheckValidity(staticCode, SecCSFlags(rawValue: kSecCSStrictValidate), try Self.requirementObject()) == errSecSuccess,
              let onDisk = Self.unique(staticCode, flags: []) else { throw PairingKeyError.unavailable }
        if PreviewProfile.enabled {
            guard Bundle.main.infoDictionary?["ZeroOSPreviewHelperCDHash"] as? String == onDisk.cdhash.map({String(format:"%02x",$0)}).joined() else {throw PairingKeyError.unavailable}
        }
        staticCdhash = onDisk.cdhash; childVersion = nil; helperIdentity = nil
        var pair: [Int32] = [-1, -1]
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &pair) == 0 else { throw PairingKeyError.unavailable }
        // macOS has no SOCK_CLOEXEC: mark BOTH ends immediately so no other spawn/exec in ZER0 can inherit
        // either end (the dup2 file action below still hands exactly pair[1] to the helper as fd 3).
        guard fcntl(pair[0], F_SETFD, FD_CLOEXEC) == 0, fcntl(pair[1], F_SETFD, FD_CLOEXEC) == 0 else { close(pair[0]); close(pair[1]); throw PairingKeyError.unavailable }
        var one: Int32 = 1
        _ = setsockopt(pair[0], SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var actions: posix_spawn_file_actions_t?; var attributes: posix_spawnattr_t?
        posix_spawn_file_actions_init(&actions); posix_spawnattr_init(&attributes)
        defer { posix_spawn_file_actions_destroy(&actions); posix_spawnattr_destroy(&attributes) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, pair[1], 3)
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
        let home = getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) } ?? "/"
        let argv: [UnsafeMutablePointer<CChar>?] = [strdup(path), nil]
        let envp: [UnsafeMutablePointer<CChar>?] = [strdup("HOME=" + home), strdup("PATH=/usr/bin:/bin"), nil]
        defer { argv.forEach { free($0) }; envp.forEach { free($0) } }
        var pid: pid_t = 0
        let spawned = posix_spawn(&pid, path, &actions, &attributes, argv, envp)
        close(pair[1])
        guard spawned == 0 else { close(pair[0]); throw PairingKeyError.unavailable }
        fd = pair[0]; child = pid
        let hello = try receive(max: 256)
        guard let version = PairingHelperWire.hello(hello) else { throw PairingKeyError.unavailable }
        helperVersion = version
        try verifyPeer()
    }

    /// LOCAL_PEERTOKEN on our end reports the last process that did I/O on the helper's end (measured:
    /// t90-phase1/probe-output.txt), so it is read after the helper has written. It must be the spawned
    /// child with an unchanged pidversion, running the on-disk cdhash checked before spawning.
    private func verifyPeer() throws {
        var token = audit_token_t()
        var length = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0, Int(length) == MemoryLayout<audit_token_t>.size,
              // libbsm audit_token_t layout: val[1] euid, val[5] pid, val[7] pidversion (no libbsm link needed).
              HelperPeerPolicy.samePeer(pid: Int32(bitPattern: token.val.5), pidVersion: Int32(bitPattern: token.val.7), euid: token.val.1,
                                        child: child, uid: getuid(), pinned: childVersion) else { throw PairingKeyError.unavailable }
        let attributes = [kSecGuestAttributeAudit as String: Data(bytes: &token, count: MemoryLayout<audit_token_t>.size)] as CFDictionary
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess, let code,
              SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), try Self.requirementObject()) == errSecSuccess,
              let running = Self.unique(unsafeBitCast(code, to: SecStaticCode.self), flags: SecCSFlags(rawValue: kSecCSDynamicInformation)), running.cdhash == staticCdhash,
              let status = running.status, HelperPeerPolicy.acceptable(status: status) else { throw PairingKeyError.unavailable }
        childVersion = Int32(bitPattern: token.val.7)
        helperIdentity = PairingHelperIdentity(version: helperVersion, cdhash: running.cdhash.map { String(format: "%02x", $0) }.joined(), requirement: Self.requirement)
    }

    private func send(_ payload: Data) throws {
        var n = UInt32(payload.count).bigEndian
        let frame = Data(bytes: &n, count: 4) + payload
        var offset = 0
        while offset < frame.count {
            let written = frame.withUnsafeBytes { write(fd, $0.baseAddress! + offset, frame.count - offset) }
            if written > 0 { offset += written } else if written < 0 && errno == EINTR { continue } else { throw PairingKeyError.unavailable }
        }
    }

    private func receive(max: Int) throws -> Data {
        let header = try readExactly(4)
        let n = Int(header.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) })
        guard n > 0, n <= max else { throw PairingKeyError.unavailable }
        return try readExactly(n)
    }

    private func readExactly(_ count: Int) throws -> Data {
        var buffer = [UInt8](repeating: 0, count: count), offset = 0
        let deadline = Date().addingTimeInterval(Double(Self.timeoutMs) / 1000)
        while offset < count {
            let remaining = Int32(max(0, deadline.timeIntervalSinceNow * 1000))
            var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = poll(&poller, 1, remaining)
            if ready < 0 && errno == EINTR { continue }
            guard ready > 0 else { throw PairingKeyError.unavailable }
            let n = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress! + offset, count - offset) }
            if n > 0 { offset += n } else if n < 0 && errno == EINTR { continue } else { throw PairingKeyError.unavailable }
        }
        return Data(buffer)
    }

    private func stop() {
        if fd >= 0 { close(fd); fd = -1 }
        helperIdentity = nil; childVersion = nil
        if child > 0 { let pid = child; child = 0; kill(pid, SIGTERM); DispatchQueue.global(qos: .utility).async { var status: Int32 = 0; _ = waitpid(pid, &status, 0) } }
    }
}
