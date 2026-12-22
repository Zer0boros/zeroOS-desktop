import CryptoKit
import Darwin
import Foundation
import Security

/// Headless entry of the installed controller. The installer owns publication
/// and API preparation; this process owns the original lock descriptions and both frontend gates.
enum InstalledMaintenance {
    private enum Refusal: Error { case invalidOffer }
    private struct Binding: Decodable {
        let schema: Int
        let releaseID: String
        let inventorySHA256: String
        let frontendDigest: String
        let issuerCDHash: String
        let qualification: Bool
    }
    private struct Offer: Decodable {
        let releaseID: String
        let inventorySHA256: String
        let transaction: String
        let stampSHA256: String
    }
    private struct Layout {
        let inventory: String
        let frontend: String
        let data: String
        let doors: String
        let locks: [String]
        let legacyLaunchers: Set<String>
        let qualification: Bool
    }

    static func runIfRequested() {
        guard CommandLine.arguments.dropFirst().first == "--installer-maintenance" else { return }
        do { try run(); exit(0) }
        catch {
            FileHandle.standardError.write(Data("The controller could not verify this maintenance start.\n".utf8))
            exit(78)
        }
    }

    private static func run() throws {
        let args = Array(CommandLine.arguments.dropFirst(2))
        guard args.count == 1, let channel = Int32(args[0]), channel > 2 else { throw Refusal.invalidOffer }
        var descriptors: [Int32] = []
        var invokedLease = false
        defer {
            if !invokedLease { Set(descriptors).filter { $0 > 2 && $0 != channel }.forEach { _ = close($0) } }
            _ = close(channel)
        }
        let binding = try sealedBinding()
        let offer = try JSONDecoder().decode(Offer.self, from: packet(channel))
        guard offer.releaseID == binding.releaseID, offer.inventorySHA256 == binding.inventorySHA256,
              Self.hex(offer.transaction, bytes: 16) != nil,
              let stampPin = Self.hex(offer.stampSHA256, bytes: 32),
              let issuerPin = Self.hex(binding.issuerCDHash, bytes: 20) else { throw Refusal.invalidOffer }
        let layout = try verifiedLayout(binding)
        let issuerPID = getppid()
        guard issuerPID > 1,
              let issuerVersion = ControllerLockLease.verifyIssuer(channel, pid: issuerPID, pin: issuerPin) else {
            throw Refusal.invalidOffer
        }
        try reply(Data("peer\n".utf8), to: channel)
        let deadline = ProcessInfo.processInfo.systemUptime + 10
        for _ in layout.locks {
            descriptors.append(try receiveDescriptor(channel, deadline: deadline))
        }
        guard ControllerLockLease.verifyIssuer(channel, pid: issuerPID, pin: issuerPin) == issuerVersion else {
            throw Refusal.invalidOffer
        }
        invokedLease = true
        let lease = try ControllerLockLease(adopting: zip(layout.locks, descriptors).map { path, descriptor in
            .init(path: path, descriptor: descriptor, allowsLegacyMode: layout.legacyLaunchers.contains(path))
        }, channel: channel, installerPID: issuerPID, installerCDHash: issuerPin)
        try withExtendedLifetime(lease) {
            let offset = Int64(getpid()) + (1 << 23)
            try lease.acknowledgeOffsets(descriptors.indices.map { offset + Int64($0) })
            let resources = try FrontendResources(manifest: URL(fileURLWithPath: layout.frontend),
                                                  expectedDigest: binding.frontendDigest)
            try runFrontends(FrontendServer(resources: resources), layout: layout, binding: binding, offer: offer,
                             channel: channel, offset: offset, stampPin: stampPin)
        }
    }

    /// Each message carries one descriptor, so ancillary data is bounded to a
    /// single Darwin header and Int32. Reject truncation even if one fd arrived.
    private static func receiveDescriptor(_ channel: Int32, deadline: TimeInterval) throws -> Int32 {
        var available = pollfd(fd: channel, events: Int16(POLLIN), revents: 0)
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0, Darwin.poll(&available, 1, Int32(remaining * 1000)) == 1,
              available.revents & Int16(POLLIN) != 0 else { throw Refusal.invalidOffer }
        let word = MemoryLayout<UInt32>.size
        let header = MemoryLayout<cmsghdr>.size
        guard header == 3 * word else { throw Refusal.invalidOffer }
        var control = [UInt32](repeating: 0, count: 4)
        var marker: UInt8 = 0
        let (received, flags, size) = withUnsafeMutablePointer(to: &marker) { payload in
            var vector = iovec(iov_base: UnsafeMutableRawPointer(payload), iov_len: 1)
            return withUnsafeMutablePointer(to: &vector) { pointer in
                control.withUnsafeMutableBytes { bytes in
                    var packet = msghdr(msg_name: nil, msg_namelen: 0, msg_iov: pointer, msg_iovlen: 1,
                                        msg_control: bytes.baseAddress, msg_controllen: socklen_t(bytes.count), msg_flags: 0)
                    let received = recvmsg(channel, &packet, 0)
                    return (received, packet.msg_flags, Int(packet.msg_controllen))
                }
            }
        }
        guard received >= 0, size >= header + word, control[0] >= header + word,
              control[1] == UInt32(SOL_SOCKET), control[2] == UInt32(SCM_RIGHTS) else { throw Refusal.invalidOffer }
        let fd = Int32(bitPattern: control[3])
        guard fd > 2, fd != channel else { throw Refusal.invalidOffer }
        guard received == 1, marker == 76, flags & (MSG_CTRUNC | MSG_TRUNC) == 0,
              size == header + word, control[0] == header + word, fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else {
            _ = close(fd)
            throw Refusal.invalidOffer
        }
        return fd
    }

    private static func sealedBinding() throws -> Binding {
        let bundle = Bundle.main.bundleURL
        var app: SecStaticCode?
        guard SecStaticCodeCreateWithPath(bundle as CFURL, [], &app) == errSecSuccess, let app,
              SecStaticCodeCheckValidity(app, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              let resource = Bundle.main.resourceURL?.appendingPathComponent("zeroos-cutover.json") else {
            throw Refusal.invalidOffer
        }
        let bytes = try stableBytes(resource.path, limit: 4096)
        let binding = try JSONDecoder().decode(Binding.self, from: bytes)
        guard binding.schema == 1, Self.hex(binding.inventorySHA256, bytes: 32) != nil,
              Self.hex(binding.frontendDigest, bytes: 32) != nil,
              binding.releaseID.range(of: #"\A[A-Za-z0-9_-]{1,80}\z"#, options: .regularExpression) != nil,
              SecStaticCodeCheckValidity(app, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess else {
            throw Refusal.invalidOffer
        }
        return binding
    }

    private static func verifiedLayout(_ binding: Binding) throws -> Layout {
        let app = Bundle.main.bundleURL.path
        guard let physical = realpath(app, nil) else { throw Refusal.invalidOffer }
        defer { free(physical) }
        let canonical = String(cString: physical)
        let home: String, config: String, data: String
        if binding.qualification {
            #if ZEROOS_INSTALLED_CUTOVER_QUALIFICATION
            guard canonical.hasSuffix("/home/Applications/zeroOS.app") else { throw Refusal.invalidOffer }
            let root = String(canonical.dropLast("/home/Applications/zeroOS.app".count))
            guard let rootFD = ComponentFixtureScope.openRoot(root, parent: MaintenanceCustodyScopeRules.parent,
                                                             name: MaintenanceCustodyScopeRules.name) else {
                throw Refusal.invalidOffer
            }
            _ = close(rootFD)
            home = root + "/home"; config = root + "/config"; data = root + "/data"
            #else
            throw Refusal.invalidOffer
            #endif
        } else {
            guard QualificationGuard.permitted(), PreviewProfile.packagePermitted(),
                  (Bundle.main.infoDictionary?["ZeroOSIdentity"] as? [String: Any])?["scope"] as? String == "production" else {
                throw Refusal.invalidOffer
            }
            home = FileManager.default.homeDirectoryForCurrentUser.path
            guard canonical == "/Applications/zeroOS.app" || canonical == home + "/Applications/zeroOS.app",
                  let resource = Bundle.main.resourceURL else { throw Refusal.invalidOffer }
            let release = try ControllerRelease(resources: resource)
            guard release.installedLayout, release.releaseID == binding.releaseID,
                  release.installedPins?.inventory == binding.inventorySHA256,
                  release.frontendDigest == binding.frontendDigest else { throw Refusal.invalidOffer }
            _ = try release.backend(pairRoot: Bundle.main.bundleURL.deletingLastPathComponent())
            config = QualificationGuard.configurationDirectory.path
            let row = try JSONSerialization.jsonObject(with: stableBytes(config + "/config.json", limit: 65536)) as? [String: Any]
            guard let selected = row?["dataRoot"] as? String, ControllerLockLease.isCanonicalPath(selected) else {
                throw Refusal.invalidOffer
            }
            data = selected
        }
        let support = home + "/Library/Application Support/zeroOS"
        let releases = support + "/releases"
        let runtime = releases + "/" + binding.releaseID
        let inventory = runtime + ".inventory.json"
        guard checkInventory(inventory, binding) else { throw Refusal.invalidOffer }
        let slots = try FileManager.default.contentsOfDirectory(atPath: releases).sorted().filter { child in
            var status = stat()
            return lstat(releases + "/" + child, &status) == 0 && status.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR)
        }
        let promotion = (data as NSString).deletingLastPathComponent + "/.zeroos-promotion.lock"
        let shared = [support + "/installation.lock", config + "/identity-maintenance.lock", promotion]
        guard slots.contains(binding.releaseID), slots.count + shared.count <= ControllerLockLease.maximumCount else {
            throw Refusal.invalidOffer
        }
        let launchers = slots.map {
            releases + "/" + $0 + "/.zeroos-runtime/launcher.lock"
        }
        let legacyLaunchers = Set(launchers).subtracting([runtime + "/.zeroos-runtime/launcher.lock"])
        return Layout(inventory: inventory, frontend: runtime + "/frontend/manifest.json", data: data,
                      doors: support + "/installer-cutover/doors", locks: shared + launchers, legacyLaunchers: legacyLaunchers, qualification: binding.qualification)
    }

    private static func runFrontends(_ server: FrontendServer, layout: Layout, binding: Binding, offer: Offer,
                                     channel: Int32, offset: Int64, stampPin: Data) throws {
        let admin = try FrontendServer.bindLoopback(port: layout.qualification ? 0 : 8080)
        defer { _ = close(admin) }
        let coding = try FrontendServer.bindLoopback(port: layout.qualification ? 0 : 8090)
        defer { _ = close(coding) }
        let ports = try [boundPort(admin), boundPort(coding)]
        try reply(JSONSerialization.data(withJSONObject: ["admin": Int(ports[0]), "coding": Int(ports[1]), "offset": Int(offset)]) + Data([10]), to: channel)
        var primed = false, admitted = false
        var listeners = [channel, admin, coding].map { pollfd(fd: $0, events: Int16(POLLIN), revents: 0) }
        while Darwin.poll(&listeners, 3, -1) > 0 {
            if listeners[0].revents != 0 {
                var command: UInt8 = 0
                let count = read(channel, &command, 1)
                if count == 0 { return }
                guard count == 1, !admitted, checkInventory(layout.inventory, binding) else {
                    throw Refusal.invalidOffer
                }
                if command == 115 && !primed {
                    let bytes = try packet(channel)
                    guard let verdict = try JSONSerialization.jsonObject(with: bytes) as? [String: String],
                          Set(verdict.keys) == ["transaction", "release", "token"],
                          verdict["transaction"] == offer.transaction, verdict["release"] == binding.releaseID,
                          Data(SHA256.hash(data: bytes + Data([10]))) == stampPin else { throw Refusal.invalidOffer }
                    primed = true
                    try reply(Data("verified\n".utf8), to: channel)
                } else if command == 111 && primed {
                    guard let stamp = selectedStamp(layout, transaction: offer.transaction),
                          Data(SHA256.hash(data: try stableBytes(stamp, limit: 4096, privateFile: true))) == stampPin else {
                        throw Refusal.invalidOffer
                    }
                    admitted = true
                    try reply(Data("open\n".utf8), to: channel)
                } else { throw Refusal.invalidOffer }
            }
            for index in 1...2 where listeners[index].revents & Int16(POLLIN) != 0 {
                let client = accept(listeners[index].fd, nil, nil)
                guard client >= 0 else { throw Refusal.invalidOffer }
                FrontendServer.serve(client) { server.responseWire(to: $0, port: index == 1 ? 8080 : 8090, admit: { admitted }) }
                _ = close(client)
            }
        }
        throw Refusal.invalidOffer
    }

    /// The 205 apps-only Update keeps its forward-decision stamp in installer-owned control storage
    /// (gate 2026-12-06); legacy journals keep it in the data root. The issuer writes exactly one per
    /// transaction, so both present, or an unsafe control folder, refuses.
    private static func selectedStamp(_ layout: Layout, transaction: String) -> String? {
        let leaf = "/.zeroos-maintenance-door-" + transaction
        let control = layout.doors + leaf, data = layout.data + leaf
        func present(_ path: String) -> Bool? {
            var status = stat()
            if lstat(path, &status) == 0 { return true }
            return errno == ENOENT ? false : nil
        }
        guard let inControl = present(control), let inData = present(data), !(inControl && inData) else { return nil }
        if !inControl { return data }
        var folder = stat()
        guard lstat(layout.doors, &folder) == 0, folder.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR),
              folder.st_uid == getuid(), folder.st_mode & 0o7777 == 0o700 else { return nil }
        return control
    }

    private static func checkInventory(_ path: String, _ binding: Binding) -> Bool {
        guard let contents = try? stableBytes(path, limit: 16 * 1024 * 1024) else { return false }
        return FrontendResources.hash(contents) == binding.inventorySHA256
    }

    private static func stableBytes(_ path: String, limit: Int, privateFile: Bool = false) throws -> Data {
        let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw Refusal.invalidOffer }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        var first = stat(), second = stat(), named = stat()
        guard fstat(fd, &first) == 0, first.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              first.st_nlink == 1, first.st_uid == getuid(), first.st_mode & 0o022 == 0,
              !privateFile || first.st_mode & 0o7777 == 0o600, (1...limit).contains(Int(first.st_size)),
              let data = try file.read(upToCount: limit + 1), data.count == first.st_size,
              fstat(fd, &second) == 0, lstat(path, &named) == 0,
              [second, named].allSatisfy({ entry in
                  entry.st_dev == first.st_dev && entry.st_ino == first.st_ino && entry.st_size == first.st_size
                  && entry.st_mtimespec.tv_sec == first.st_mtimespec.tv_sec
                  && entry.st_mtimespec.tv_nsec == first.st_mtimespec.tv_nsec
              }) else { throw Refusal.invalidOffer }
        return data
    }

    private static func packet(_ fd: Int32) throws -> Data {
        var result = Data(), value: UInt8 = 0
        let deadline = ProcessInfo.processInfo.systemUptime + 10
        while result.count < 4096 {
            var ready = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            guard remaining > 0, Darwin.poll(&ready, 1, Int32(remaining * 1000)) == 1,
                  read(fd, &value, 1) == 1 else { throw Refusal.invalidOffer }
            if value == 10 { return result }
            result.append(value)
        }
        throw Refusal.invalidOffer
    }

    private static func reply(_ bytes: Data, to fd: Int32) throws {
        guard bytes.withUnsafeBytes({ write(fd, $0.baseAddress, $0.count) }) == bytes.count else { throw Refusal.invalidOffer }
    }

    private static func boundPort(_ fd: Int32) throws -> UInt16 {
        var address = sockaddr_in(), length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let result = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
        }
        guard result == 0, address.sin_addr.s_addr == inet_addr("127.0.0.1") else { throw Refusal.invalidOffer }
        return UInt16(bigEndian: address.sin_port)
    }

    private static func hex(_ value: String, bytes: Int) -> Data? {
        let text = Array(value.utf8)
        guard text.count == bytes * 2, text.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        return Data(stride(from: 0, to: text.count, by: 2).compactMap {
            UInt8(String(decoding: text[$0...$0+1], as: UTF8.self), radix: 16)
        })
    }
}
