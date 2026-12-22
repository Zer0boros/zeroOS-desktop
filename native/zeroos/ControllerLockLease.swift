import Darwin
import Foundation
import Security

enum ControllerLockLeaseError: Error { case refused, installerMismatch, invalidLock }

/// The controller keeps the installer's existing open file descriptions.
/// The issuer pin and lock paths come from the verified launch composition.
/// This type cannot select a release or open a service.
final class ControllerLockLease {
    // Match the installed issuer's one-descriptor-per-message bound.
    static let maximumCount = 64

    struct Lock {
        let path: String
        let descriptor: Int32
        var allowsLegacyMode = false
    }
    private let descriptors: [Int32]

    /// Consumes the offered lock descriptors on entry, including on refusal.
    /// The control channel and standard descriptors remain with their owners.
    init(adopting locks: [Lock], channel: Int32, installerPID: pid_t, installerCDHash: Data) throws {
        let offered = Set(locks.map(\.descriptor)).filter { $0 >= 3 && $0 != channel }
        var retained = false
        defer {
            if !retained { offered.forEach { _ = Darwin.close($0) } }
        }
        guard (3...Self.maximumCount).contains(locks.count), installerCDHash.count == 20,
              installerPID > 1, installerPID != getpid(),
              offered.count == locks.count else {
            throw ControllerLockLeaseError.refused
        }
        guard let issuer = Self.verifyIssuer(channel, pid: installerPID, pin: installerCDHash) else {
            throw ControllerLockLeaseError.installerMismatch
        }
        var identities = Set<FileIdentity>()
        for lock in locks {
            let identity: FileIdentity
            do { identity = try Self.check(lock) }
            catch { throw ControllerLockLeaseError.invalidLock }
            guard identities.insert(identity).inserted,
                  fcntl(lock.descriptor, F_SETFD, FD_CLOEXEC) == 0 else {
                throw ControllerLockLeaseError.refused
            }
        }
        guard Self.verifyIssuer(channel, pid: installerPID, pin: installerCDHash) == issuer else {
            throw ControllerLockLeaseError.installerMismatch
        }
        descriptors = locks.map(\.descriptor)
        retained = true
    }

    deinit { descriptors.forEach { _ = Darwin.close($0) } }

    /// Each offset is reflected back to the issuer on the same kernel file
    /// description. An independently opened lookalike cannot produce that ACK.
    func acknowledgeOffsets(_ offsets: [Int64]) throws {
        guard offsets.count == descriptors.count else { throw ControllerLockLeaseError.refused }
        for (fd, offset) in zip(descriptors, offsets) {
            guard offset >= (1 << 20), offset < (1 << 30),
                  lseek(fd, offset, SEEK_SET) == offset else { throw ControllerLockLeaseError.refused }
        }
    }

    private struct FileIdentity: Hashable {
        let device: dev_t
        let inode: ino_t
        init(_ info: stat) { device = info.st_dev; inode = info.st_ino }
    }

    private static func check(_ lock: Lock) throws -> FileIdentity {
        var held = stat(), named = stat(), independent = stat(), parentInfo = stat()
        let parent = (lock.path as NSString).deletingLastPathComponent
        guard isCanonicalPath(lock.path),
              lstat(parent, &parentInfo) == 0,
              fstat(lock.descriptor, &held) == 0, lstat(lock.path, &named) == 0 else {
            throw ControllerLockLeaseError.refused
        }
        let mode = held.st_mode & 0o7777
        let legacy = mode == 0o644 && lock.allowsLegacyMode
        guard mode == 0o600 || (legacy && privateDirectory(parentInfo)),
              sameLockFile(held, named, mode: mode) else { throw ControllerLockLeaseError.refused }
        let parentIdentity = FileIdentity(parentInfo)
        let probe = open(lock.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard probe >= 0 else { throw ControllerLockLeaseError.refused }
        defer { _ = Darwin.close(probe) }
        guard fstat(probe, &independent) == 0, sameLockFile(held, independent, mode: mode),
              exclusiveAgainst(probe), flock(lock.descriptor, LOCK_EX | LOCK_NB) == 0,
              exclusiveAgainst(probe), isCanonicalPath(lock.path),
              lstat(parent, &parentInfo) == 0, parentIdentity == FileIdentity(parentInfo),
              !legacy || privateDirectory(parentInfo),
              lstat(lock.path, &named) == 0,
              sameLockFile(held, named, mode: mode) else { throw ControllerLockLeaseError.refused }
        return FileIdentity(held)
    }

    static func isCanonicalPath(_ path: String) -> Bool {
        guard path.hasPrefix("/"), !path.utf8.contains(0), let resolved = realpath(path, nil) else { return false }
        defer { free(resolved) }
        return String(cString: resolved) == path
    }

    private static func privateDirectory(_ info: stat) -> Bool {
        let mask = mode_t(S_IFMT) | 0o7777
        return info.st_uid == getuid() && info.st_mode & mask == mode_t(S_IFDIR) | 0o700
    }

    private static func sameLockFile(_ a: stat, _ b: stat, mode: mode_t) -> Bool {
        let mask = mode_t(S_IFMT) | 0o7777
        let expected = mode_t(S_IFREG) | mode
        return FileIdentity(a) == FileIdentity(b) && [a, b].allSatisfy { info in
            info.st_uid == getuid() && info.st_nlink == 1 && info.st_mode & mask == expected
        }
    }

    private static func exclusiveAgainst(_ fd: Int32) -> Bool {
        flock(fd, LOCK_SH | LOCK_NB) == -1 && errno == EWOULDBLOCK
    }

    static func verifyIssuer(_ socket: Int32, pid: pid_t, pin: Data) -> UInt32? {
        var peer: pid_t = 0, peerSize = socklen_t(MemoryLayout<pid_t>.size)
        var token = audit_token_t(), auditSize = socklen_t(MemoryLayout<audit_token_t>.size)
        var uid: uid_t = 0, gid: gid_t = 0
        var kind: Int32 = 0, kindSize = socklen_t(MemoryLayout<Int32>.size)
        var address = sockaddr_storage(), addressSize = socklen_t(MemoryLayout<sockaddr_storage>.size)
        let connected = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getpeername(socket, $0, &addressSize) }
        }
        guard socket >= 3, connected == 0, address.ss_family == AF_UNIX,
              getsockopt(socket, SOL_SOCKET, SO_TYPE, &kind, &kindSize) == 0, kind == SOCK_STREAM,
              getpeereid(socket, &uid, &gid) == 0, uid == getuid(),
              getsockopt(socket, SOL_LOCAL, LOCAL_PEERPID, &peer, &peerSize) == 0, peer == pid,
              getsockopt(socket, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &auditSize) == 0,
              Int(auditSize) == MemoryLayout<audit_token_t>.size,
              token.val.1 == uid, token.val.3 == uid, token.val.5 == UInt32(pid), token.val.7 != 0 else { return nil }
        let attributes = [kSecGuestAttributeAudit as String: Data(bytes: &token, count: Int(auditSize))] as CFDictionary
        var code: SecCode?, info: CFDictionary?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess, let code,
              SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              SecCodeCopySigningInformation(unsafeBitCast(code, to: SecStaticCode.self),
                                            SecCSFlags(rawValue: kSecCSDynamicInformation), &info) == errSecSuccess,
              (info as NSDictionary?)?[kSecCodeInfoUnique as String] as? Data == pin else { return nil }
        return token.val.7
    }
}
