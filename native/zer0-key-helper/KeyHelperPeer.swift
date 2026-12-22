import Darwin
import Foundation
import Security

/// Kernel-sourced peer authentication on the inherited socket (checklist C2/C3).
/// The audit token comes from getsockopt(LOCAL_PEERTOKEN), never from a PID or client data.
///
/// Measured on this Mac (t90-phase1/probe-output.txt): on a socketpair, LOCAL_PEERTOKEN reports the
/// process that LAST did I/O on the other end (initially its creator, ZER0). It is therefore re-read
/// after every received frame. It is last-writer state, so the real guarantee that only ZER0 holds the
/// other end is ZER0's descriptor hygiene (both ends FD_CLOEXEC, POSIX_SPAWN_CLOEXEC_DEFAULT, no fd
/// passing); the pid/pidversion pin below makes any other writer, a pid reuse or a re-exec fail closed.
enum KHPeer {
    struct Pin { let pid: Int32; let pidVersion: Int32; let account: String }

    static func auditToken(_ fd: Int32) -> audit_token_t? {
        var token = audit_token_t()
        var length = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0,
              Int(length) == MemoryLayout<audit_token_t>.size else { return nil }
        return token
    }

    /// Strict dynamic validation of the token's process against each pinned requirement
    /// (identifier AND certificate leaf AND build floor), then the pure status/account policy.
    private static func account(for token: audit_token_t) -> String? {
        var token = token
        let attributes = [kSecGuestAttributeAudit as String: Data(bytes: &token, count: MemoryLayout<audit_token_t>.size)] as CFDictionary
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess, let code else { return nil }
        var matched: String?
        for peer in KHConstants.peers {
            var requirement: SecRequirement?
            guard SecRequirementCreateWithString(KHConstants.peerRequirement(peer.identifier) as CFString, [], &requirement) == errSecSuccess,
                  let requirement else { return nil }
            if SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess { matched = peer.identifier; break }
        }
        var info: CFDictionary?
        guard matched != nil, SecCodeCopySigningInformation(unsafeBitCast(code, to: SecStaticCode.self), SecCSFlags(rawValue: kSecCSDynamicInformation), &info) == errSecSuccess,
              let status = (info as NSDictionary?)?[kSecCodeInfoStatus as String] as? NSNumber else { return nil }
        return KHPeerPolicy.account(matched: matched, status: status.uint32Value)
    }

    /// First call (pin == nil) establishes the connection's peer; later calls must see the same live
    /// process (pid == parent, unchanged pidversion), the same uid, and still pass the full check.
    static func verify(_ fd: Int32, pin: Pin?) -> Pin? {
        // libbsm audit_token_t layout: val[1] euid, val[3] ruid, val[5] pid, val[7] pidversion (no libbsm link needed).
        guard let token = auditToken(fd), token.val.1 == getuid(), token.val.3 == getuid() else { return nil }
        let pid = Int32(bitPattern: token.val.5), version = Int32(bitPattern: token.val.7)
        guard KHPeerPolicy.samePeer(pid: pid, pidVersion: version, parent: getppid(), pinned: pin.map { ($0.pid, $0.pidVersion) }),
              let account = account(for: token), pin == nil || pin?.account == account else { return nil }
        return Pin(pid: pid, pidVersion: version, account: account)
    }

    /// This helper's own identity "<helperVersion>:<cdhash>" from its running signature.
    static func selfIdentity() -> String? {
        var me: SecCode?, info: CFDictionary?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
              SecCodeCopySigningInformation(unsafeBitCast(me, to: SecStaticCode.self), [], &info) == errSecSuccess,
              let unique = (info as NSDictionary?)?[kSecCodeInfoUnique as String] as? Data else { return nil }
        return KHConstants.identity(cdhash: unique)
    }

    /// The inherited descriptor must be a connected AF_UNIX stream socket.
    static func isLocalStream(_ fd: Int32) -> Bool {
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFSOCK else { return false }
        var type: Int32 = 0, length = socklen_t(MemoryLayout<Int32>.size)
        guard getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &length) == 0, type == SOCK_STREAM else { return false }
        var address = sockaddr_storage(), addressLength = socklen_t(MemoryLayout<sockaddr_storage>.size)
        let ok = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &addressLength) } }
        return ok == 0 && address.ss_family == sa_family_t(AF_UNIX)
    }
}
