import Foundation
import CryptoKit
import Darwin

enum FrontendError: Error { case invalidResources, invalidInvocation, socketFailure }
/// Verified immutable bytes, loaded before binding. No request ever opens a filesystem path.
struct FrontendResources {
    let digest: String
    let files: [String: (data: Data, mime: String)]
    static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
    static func isDigest(_ value: String) -> Bool { value.count == 64 && value.allSatisfy { "0123456789abcdef".contains($0) } }
    static func ownedFile(_ url: URL, root: URL) throws -> Data {
        guard url.standardizedFileURL == url, url.resolvingSymlinksInPath() == url,
              url.path.hasPrefix(root.path + "/"),
              try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { throw FrontendError.invalidResources }
        return try Data(contentsOf: url)
    }
    init(manifest: URL, expectedDigest: String) throws {
        guard try manifest.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else { throw FrontendError.invalidResources }
        let manifest = manifest.standardizedFileURL.resolvingSymlinksInPath()
        let root = manifest.deletingLastPathComponent()
        let data = try Self.ownedFile(manifest, root: root)
        guard Self.isDigest(expectedDigest),
              let value = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(value.keys) == ["schema", "protocol", "digest", "files"],
              value["schema"] as? Int == 1, value["protocol"] as? Int == 1,
              value["digest"] as? String == expectedDigest,
              let entries = value["files"] as? [String: [String: Any]],
              entries["index.html"] != nil, entries["zer0.html"] != nil else { throw FrontendError.invalidResources }
        let mimes: Set<String> = ["text/html; charset=utf-8", "text/javascript; charset=utf-8", "text/css; charset=utf-8", "application/json", "image/svg+xml", "image/png", "image/jpeg", "image/x-icon", "font/woff", "font/woff2", "font/ttf", "image/webp", "image/gif", "text/plain; charset=utf-8"]
        var inventory = "", verified: [String: (data: Data, mime: String)] = [:]
        for path in entries.keys.sorted() {
            let parts = path.split(separator: "/", omittingEmptySubsequences: false)
            guard !parts.isEmpty, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
                  !path.contains(where: { $0.isWhitespace || "?%#\\".contains($0) }),
                  let item = entries[path], Set(item.keys) == ["sha256", "size", "mime"],
                  let sha = item["sha256"] as? String, Self.isDigest(sha),
                  let size = item["size"] as? Int, size >= 0,
                  let mime = item["mime"] as? String, mimes.contains(mime) else { throw FrontendError.invalidResources }
            let bytes = try Self.ownedFile(root.appendingPathComponent(path), root: root)
            guard bytes.count == size, Self.hash(bytes) == sha else { throw FrontendError.invalidResources }
            inventory += "\(sha) \(size) \(mime) \(path)\n"
            verified["/" + path] = (bytes, mime)
        }
        guard Self.hash(Data(inventory.utf8)) == expectedDigest else { throw FrontendError.invalidResources }
        let actual = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        var paths = Set<String>()
        while let url = actual?.nextObject() as? URL {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard values.isSymbolicLink != true else { throw FrontendError.invalidResources }
            let canonical = url.standardizedFileURL.resolvingSymlinksInPath()
            guard canonical.path.hasPrefix(root.path + "/") else { throw FrontendError.invalidResources }
            if values.isRegularFile == true && canonical != manifest { paths.insert(String(canonical.path.dropFirst(root.path.count + 1))) }
        }
        guard paths == Set(entries.keys) else { throw FrontendError.invalidResources }
        digest = expectedDigest; files = verified
    }
    var identity: Data {
        try! JSONSerialization.data(withJSONObject: ["service": "zeroos-static-frontend", "protocol": 1, "digest": digest], options: [.sortedKeys])
    }
}
struct FrontendResponse {
    let status: Int
    let mime: String
    let body: Data
    let length: Int
    var wire: Data {
        let names = [200: "OK", 400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 431: "Request Header Fields Too Large"]
        let header = "HTTP/1.1 \(status) \(names[status] ?? "Error")\r\nContent-Type: \(mime)\r\nContent-Length: \(length)\r\nCache-Control: no-cache\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: frame-ancestors 'self'\r\n\r\n"
        return Data(header.utf8) + body
    }
}
struct FrontendServer {
    let resources: FrontendResources
    private static let maintenanceHeaders = Data((
        "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n"
        + "Retry-After: 10\r\nConnection: close\r\nContent-Length: 23\r\n\r\n"
    ).utf8)
    private static let maintenanceBody = Data("{\"state\":\"maintenance\"}".utf8)
    func checkStartup() throws {
        let admin = try Self.bindLoopback(port: 0)
        defer { Darwin.close(admin) }
        let coding = try Self.bindLoopback(port: 0)
        defer { Darwin.close(coding) }
        for port: UInt16 in [8080, 8090] {
            let identity = Data("GET /__zeroos_frontend HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8)
            let entry = Data("GET / HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8)
            guard response(to: identity, port: port).body == resources.identity,
                  response(to: entry, port: port).status == 200 else { throw FrontendError.invalidInvocation }
        }
    }

    func response(to data: Data, port: UInt16 = 8080) -> FrontendResponse {
        func fail(_ status: Int) -> FrontendResponse { FrontendResponse(status: status, mime: "text/plain; charset=utf-8", body: Data(), length: 0) }
        guard port == 8080 || port == 8090 else { return fail(400) }
        guard data.count <= 16384 else { return fail(431) }
        guard let request = String(data: data, encoding: .utf8), request.hasSuffix("\r\n\r\n") else { return fail(400) }
        let lines = request.components(separatedBy: "\r\n")
        let start = lines[0].split(separator: " ")
        guard start.count == 3, start[2] == "HTTP/1.1" || start[2] == "HTTP/1.0" else { return fail(400) }
        let hosts = lines.dropFirst().filter { $0.lowercased().hasPrefix("host:") }
        guard hosts.count == 1, hosts[0].dropFirst(5).trimmingCharacters(in: .whitespaces) == "127.0.0.1:\(port)" else { return fail(400) }
        guard start[0] == "GET" || start[0] == "HEAD" else { return fail(405) }
        let target = String(start[1]).split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0]
        guard let path = String(target).removingPercentEncoding, path.hasPrefix("/"), !path.contains("\\"),
              !path.split(separator: "/", omittingEmptySubsequences: false).contains(where: { $0 == "." || $0 == ".." }) else { return fail(400) }
        let entry = port == 8080 ? "/index.html" : "/zer0.html"
        let selected = path == "/" ? entry : path
        let resource: (data: Data, mime: String)? = path == "/__zeroos_frontend" ? (resources.identity, "application/json") : resources.files[selected]
        // The listener, never a caller header, selects the sole HTML entry.
        if let resource, resource.mime.hasPrefix("text/html"), selected != entry { return fail(404) }
        guard let resource else { return fail(404) }
        return FrontendResponse(status: 200, mime: resource.mime, body: start[0] == "HEAD" ? Data() : resource.data, length: resource.data.count)
    }
    /// Internal bind seam supports disposable ephemeral qualification; production fixes the two frontend ports.
    static func bindLoopback(port: UInt16) throws -> Int32 {
        let listener = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard listener >= 0 else { throw FrontendError.socketFailure }
        var ready = false
        defer { if !ready { Darwin.close(listener) } }
        // Rebind after our closed connections leave TIME_WAIT; do not enable SO_REUSEPORT.
        // A live listener still owns this exact loopback address exclusively.
        var reuseAddress: Int32 = 1
        guard setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &reuseAddress, socklen_t(MemoryLayout<Int32>.size)) == 0 else { throw FrontendError.socketFailure }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(listener, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard bound == 0, Darwin.listen(listener, 16) == 0 else { throw FrontendError.socketFailure }
        ready = true
        return listener
    }
    /// Shared by both listeners. Only the in-process startup owner can supply a gate.
    func responseWire(to data: Data, port: UInt16, admit: () -> Bool) -> Data {
        guard admit() else {
            return data.starts(with: "HEAD ".utf8) ? Self.maintenanceHeaders : Self.maintenanceHeaders + Self.maintenanceBody
        }
        return response(to: data, port: port).wire
    }

    /// Two fixed loopback listeners; all request processing is bounded and read-only.
    func run(admit: () -> Bool = { true }, onListening: () -> Void) throws {
        let admin = try Self.bindLoopback(port: 8080)
        defer { Darwin.close(admin) }
        let content = try Self.bindLoopback(port: 8090)
        defer { Darwin.close(content) }
        var descriptors = [pollfd(fd: admin, events: Int16(POLLIN), revents: 0), pollfd(fd: content, events: Int16(POLLIN), revents: 0)]
        onListening()
        while true {
            let count = Darwin.poll(&descriptors, 2, -1)
            if count < 0 { if errno == EINTR { continue }; throw FrontendError.socketFailure }
            guard let index = descriptors.firstIndex(where: { ($0.revents & Int16(POLLIN)) != 0 }) else { throw FrontendError.socketFailure }
            let port: UInt16 = index == 0 ? 8080 : 8090
            let client = Darwin.accept(descriptors[index].fd, nil, nil)
            if client < 0 { if errno == EINTR { continue }; throw FrontendError.socketFailure }
            defer { Darwin.close(client) }
            Self.serve(client) { responseWire(to: $0, port: port, admit: admit) }
        }
    }

    /// Same bounded accepted-connection handler, also exercised with fixture-owned sockets.
    static func serve(_ client: Int32, respond: (Data) -> Data) {
        var timeout = timeval(tv_sec: 2, tv_usec: 0), noSignal: Int32 = 1
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
        var input = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        while input.count <= 16384 && ProcessInfo.processInfo.systemUptime < deadline {
            let count = Darwin.recv(client, &buffer, buffer.count, 0)
            if count <= 0 { break }
            input.append(contentsOf: buffer.prefix(count))
            if input.range(of: Data("\r\n\r\n".utf8)) != nil { break }
        }
        // A browser may preconnect without a request. Close it silently so a
        // later navigation cannot consume a fabricated error response.
        guard !input.isEmpty else { return }
        let output = respond(input)
        output.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                let written = Darwin.send(client, bytes.baseAddress!.advanced(by: offset), bytes.count - offset, 0)
                if written <= 0 { break }; offset += written
            }
        }
    }
}
