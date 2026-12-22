import CryptoKit
import Darwin
import Foundation

@main struct ControllerLockLeaseQualification {
    private static func hex(_ text: String, count: Int) throws -> Data {
        let bytes = Array(text.utf8)
        guard bytes.count == count * 2, bytes.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw ControllerLockLeaseError.refused
        }
        return try Data(stride(from: 0, to: bytes.count, by: 2).map { i in
            guard let value = UInt8(String(decoding: bytes[i...i+1], as: UTF8.self), radix: 16) else {
                throw ControllerLockLeaseError.refused
            }
            return value
        })
    }

    private static func command(_ fd: Int32) -> UInt8? {
        var byte: UInt8 = 0
        return Darwin.read(fd, &byte, 1) == 1 ? byte : nil
    }

    private static func reply(_ data: Data, channel: Int32) throws {
        let count = data.withUnsafeBytes { Darwin.write(channel, $0.baseAddress, $0.count) }
        guard count == data.count else { throw ControllerLockLeaseError.refused }
    }

    private static func port(_ descriptor: Int32) throws -> UInt16 {
        var address = sockaddr_in(), length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let status = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(descriptor, $0, &length) }
        }
        let chosen = UInt16(bigEndian: address.sin_port)
        guard status == 0, address.sin_addr.s_addr == inet_addr("127.0.0.1"), chosen >= 1024,
              ![8080, 8090, 8787].contains(chosen) else { throw ControllerLockLeaseError.refused }
        return chosen
    }

    private static func durableStamp(_ path: String, pin: Data) -> Bool {
        let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { return false }
        let source = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? source.close() }
        var info = stat(), named = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_nlink == 1,
              info.st_mode & 0o177777 == 0o100600, (1...4096).contains(info.st_size),
              let data = try? source.read(upToCount: 4097), data.count == info.st_size,
              lstat(path, &named) == 0, info.st_dev == named.st_dev, info.st_ino == named.st_ino else { return false }
        return Data(SHA256.hash(data: data)) == pin
    }

    private static func proveRefusalReleasesCopies(_ locks: [ControllerLockLease.Lock], root: String,
                                                   channel: Int32, issuer: pid_t, pin: Data) throws {
        var copies: [Int32] = []
        var consumed = false
        defer {
            if !consumed { copies.forEach { _ = Darwin.close($0) } }
        }
        for lock in locks {
            let descriptor = fcntl(lock.descriptor, F_DUPFD_CLOEXEC, 3)
            guard descriptor >= 3 else { throw ControllerLockLeaseError.refused }
            copies.append(descriptor)
        }
        let badOffer = zip(locks.indices, copies).map { index, descriptor in
            ControllerLockLease.Lock(path: index == locks.count - 1 ? root + "/absent-lock" : locks[index].path,
                                     descriptor: descriptor)
        }
        consumed = true
        do {
            _ = try ControllerLockLease(adopting: badOffer, channel: channel, installerPID: issuer,
                                        installerCDHash: pin)
        } catch ControllerLockLeaseError.invalidLock {
            guard copies.allSatisfy({ fcntl($0, F_GETFD) == -1 && errno == EBADF }),
                  locks.allSatisfy({ fcntl($0.descriptor, F_GETFD) >= 0 }),
                  fcntl(channel, F_GETFD) >= 0 else { throw ControllerLockLeaseError.refused }
            return
        }
        throw ControllerLockLeaseError.refused
    }

    private static func run() throws {
        let args = CommandLine.arguments
        guard args.count == 15 else { throw ControllerLockLeaseError.refused }
        let control = Int32(args[2])
        let descriptors = args[11...14].compactMap(Int32.init)
        var unconsumed = Set(descriptors).filter { $0 >= 3 && $0 != control }
        defer { unconsumed.forEach { _ = Darwin.close($0) } }
        guard let channel = control, channel > 2, let issuer = pid_t(args[3]) else {
            throw ControllerLockLeaseError.refused
        }
        let root = args[1], prior = args[5], target = args[6], transaction = args[7]
        guard prior != target, issuer == getppid(),
              let rootDescriptor = ComponentFixtureScope.openRoot(root, parent: MaintenanceCustodyScopeRules.parent,
                                                                   name: MaintenanceCustodyScopeRules.name) else {
            throw ControllerLockLeaseError.refused
        }
        defer { _ = Darwin.close(rootDescriptor) }
        _ = try hex(prior, count: 32); _ = try hex(target, count: 32); _ = try hex(transaction, count: 16)
        guard command(channel) == 112 else { throw ControllerLockLeaseError.refused }
        let names = ["installation.lock", "config/identity-maintenance.lock"] +
            [prior, target].sorted().map { "releases/\($0)/.zeroos-runtime/launcher.lock" }
        guard descriptors.count == names.count, unconsumed.count == names.count else { throw ControllerLockLeaseError.refused }
        let locks = zip(names, descriptors).map { ControllerLockLease.Lock(path: root + "/" + $0, descriptor: $1) }
        let issuerPin = try hex(args[4], count: 20)
        try proveRefusalReleasesCopies(locks, root: root, channel: channel, issuer: issuer, pin: issuerPin)
        unconsumed.removeAll()
        let lease = try ControllerLockLease(adopting: locks, channel: channel, installerPID: issuer,
                                            installerCDHash: issuerPin)
        try withExtendedLifetime(lease) {
            let offset = Int64(getpid()) + (1 << 23)
            try lease.acknowledgeOffsets(descriptors.indices.map { offset + Int64($0) })
            let resources = try FrontendResources(manifest: URL(fileURLWithPath: root + "/frontend/manifest.json"),
                                                  expectedDigest: args[8])
            let stampPin = try hex(args[9], count: 32)
            guard args[10] == "disposable" else { throw ControllerLockLeaseError.refused }
            let admin = try FrontendServer.bindLoopback(port: 0)
            defer { _ = Darwin.close(admin) }
            let coding = try FrontendServer.bindLoopback(port: 0)
            defer { _ = Darwin.close(coding) }
            let ready = ["admin": Int(try port(admin)), "coding": Int(try port(coding)), "offset": Int(offset)]
            try reply(JSONSerialization.data(withJSONObject: ready) + Data([10]), channel: channel)
            let stamp = root + "/data/.zeroos-maintenance-door-" + transaction
            let server = FrontendServer(resources: resources)
            var opened = false
            var listeners = [channel, admin, coding].map { pollfd(fd: $0, events: Int16(POLLIN), revents: 0) }
            while Darwin.poll(&listeners, 3, -1) > 0 {
                if listeners[0].revents != 0 {
                    guard let byte = command(channel) else { return }
                    guard byte == 111, !opened, durableStamp(stamp, pin: stampPin) else {
                        throw ControllerLockLeaseError.refused
                    }
                    opened = true
                    try reply(Data("open\n".utf8), channel: channel)
                }
                for index in 1...2 where listeners[index].revents & Int16(POLLIN) != 0 {
                    let client = Darwin.accept(listeners[index].fd, nil, nil)
                    guard client >= 0 else { throw ControllerLockLeaseError.refused }
                    FrontendServer.serve(client) { server.responseWire(to: $0, port: index == 1 ? 8080 : 8090, admit: { opened }) }
                    _ = Darwin.close(client)
                }
            }
        }
    }

    static func main() {
        do { try run() }
        catch { FileHandle.standardError.write(Data("Disposable controller refused its lease (\(error)).\n".utf8)); exit(1) }
    }
}
