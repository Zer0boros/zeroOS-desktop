import Foundation
import Darwin

/// Fixture-owned ephemeral loopback sockets only. Never call production run() or known service ports.
@main struct FrontendSocketTests {
    static func expect(_ value: Bool, _ message: String) { if !value { fatalError(message) } }
    static func address(_ fd: Int32) throws -> sockaddr_in {
        var address = sockaddr_in(), length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let result = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.getsockname(fd, $0, &length) } }
        guard result == 0 else { throw FrontendError.socketFailure }; return address
    }
    static func activeClose(_ listener: Int32) throws {
        var target = try address(listener)
        let client = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard client >= 0 else { throw FrontendError.socketFailure }
        defer { Darwin.close(client) }
        let connected = withUnsafePointer(to: &target) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(client, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard connected == 0 else { throw FrontendError.socketFailure }
        let accepted = Darwin.accept(listener, nil, nil)
        guard accepted >= 0 else { throw FrontendError.socketFailure }
        // Server closes first, as the production Connection: close response does.
        Darwin.close(accepted)
        var byte: UInt8 = 0
        expect(Darwin.recv(client, &byte, 1, 0) == 0, "server FIN observed before client close")
    }
    static func emptyPreconnect() throws {
        var fds: [Int32] = [-1, -1]
        guard Darwin.socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { throw FrontendError.socketFailure }
        let server = fds[0], client = fds[1]
        defer { Darwin.close(client) }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        DispatchQueue.global().async {
            FrontendServer.serve(server) { _ in Data("HTTP/1.1 400 Bad Request\r\n\r\n".utf8) }
            Darwin.close(server)
        }
        var bytes = [UInt8](repeating: 0, count: 128)
        let count = Darwin.recv(client, &bytes, bytes.count, 0)
        if count != 0 { print("FAIL: idle preconnect received \(count) bytes instead of silent EOF"); exit(1) }
        print("Idle preconnect silently closed before any HTTP response PASS")
    }
    static func ordinaryRequest() throws {
        var fds: [Int32] = [-1, -1]
        guard Darwin.socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { throw FrontendError.socketFailure }
        let server=fds[0], client=fds[1]
        defer { Darwin.close(client) }
        let request=Data("GET / HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n".utf8)
        DispatchQueue.global().async {
            FrontendServer.serve(server) { input in
                guard input == request else { return Data("wrong request".utf8) }
                return Data("HTTP/1.1 200 OK\r\n\r\nfixture".utf8)
            }
            Darwin.close(server)
        }
        request.withUnsafeBytes { p in _ = Darwin.send(client,p.baseAddress,p.count,0) }
        var bytes=[UInt8](repeating:0,count:256)
        let n=Darwin.recv(client,&bytes,bytes.count,0)
        expect(n>0 && String(decoding:bytes.prefix(max(0,n)),as:UTF8.self)=="HTTP/1.1 200 OK\r\n\r\nfixture","ordinary complete request still receives response")
        print("Ordinary request response PASS")
    }
    static func main() throws {
        try emptyPreconnect()
        try ordinaryRequest()
        let first: Int32
        do { first = try FrontendServer.bindLoopback(port: 0) }
        catch { fatalError("initial ephemeral loopback bind failed errno=\(errno): \(error)") }
        let port = UInt16(bigEndian: try address(first).sin_port)
        expect(port != 8080 && port != 8787, "fixture uses only kernel-selected ephemeral port")
        try activeClose(first)
        Darwin.close(first)
        // TIME_WAIT is the only remaining server-side state; no old listener is alive.
        let second: Int32
        do { second = try FrontendServer.bindLoopback(port: port) }
        catch { fatalError("normal helper restart failed after active-close TIME_WAIT: \(error)") }
        defer { Darwin.close(second) }
        do {
            let incompatible = try FrontendServer.bindLoopback(port: port)
            Darwin.close(incompatible); fatalError("active listener was replaced or shared")
        } catch {}
        print("Ephemeral loopback TIME_WAIT restart and active-listener refusal PASS; no 8080/8787 probe/bind.")
    }
}
