import Foundation
@main struct FrontendTests {
    @MainActor static func main() async throws {
        func expect(_ value: Bool, _ message: String) { if !value { fatalError(message) } }
        let temp=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).standardizedFileURL.resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories:true)
        defer { try? FileManager.default.removeItem(at:temp) }
        let html=Data("<html>Offline fixture</html>".utf8),sha=FrontendResources.hash(html)
        var inventory=""
        var files:[String:Any]=[:]
        for path in ["index.html","zer0.html"] {
            try html.write(to:temp.appendingPathComponent(path))
            files[path] = ["sha256":sha,"size":html.count,"mime":"text/html; charset=utf-8"]
            inventory += "\(sha) \(html.count) text/html; charset=utf-8 \(path)\n"
        }
        let digest=FrontendResources.hash(Data(inventory.utf8))
        let manifest=temp.appendingPathComponent("manifest.json")
        try JSONSerialization.data(withJSONObject:["schema":1,"protocol":1,"digest":digest,"files":files]).write(to:manifest)
        let resources=try FrontendResources(manifest:manifest,expectedDigest:digest)
        let server=FrontendServer(resources:resources)
        for port: UInt16 in [8080,8090] {
            var admitted=false
            let raw = Data("GET / HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8)
            let closed = server.responseWire(to:raw,port:port,admit:{ admitted })
            let text = String(decoding:closed,as:UTF8.self)
            expect(text.hasPrefix("HTTP/1.1 503 Service Unavailable\r\n"),"both frontend surfaces remain closed")
            expect(text.hasSuffix("\r\n\r\n{\"state\":\"maintenance\"}"),"fixed maintenance answer")
            let head = Data("HEAD / HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8)
            let headWire = String(decoding:server.responseWire(to:head,port:port,admit:{ admitted }),as:UTF8.self)
            expect(headWire == String(text.dropLast(23)),"closed HEAD has the same headers and no body")
            for method in ["OPTIONS","POST","CONNECT"] {
                let request=Data("\(method) / HTTP/1.1\r\nHost: unknown\r\nConnection: upgrade\r\n\r\n".utf8)
                expect(server.responseWire(to:request,port:port,admit:{ admitted }) == closed,"closed before routing")
            }
            admitted=true
            expect(server.responseWire(to:raw,port:port,admit:{ admitted }) == server.response(to:raw,port:port).wire,
                   "the same frontend service returns its ordinary verified entry after opening")
        }
        let response=server.response(to:Data("GET /zer0.html HTTP/1.1\r\nHost: 127.0.0.1:8090\r\n\r\n".utf8),port:8090)
        expect(response.status==200 && response.body==html,"offline immutable document")
        expect(String(data:response.wire,encoding:.utf8)!.contains("Content-Security-Policy: frame-ancestors 'self'\r\n"),"same-origin frame policy in HTTP response; native main document remains available")
        expect(server.response(to:Data("HEAD / HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n".utf8)).body.isEmpty,"HEAD has no body")
        for path in ["/../manifest.json","/%2e%2e/secret","/health","/session","/api/x"] {
            expect(server.response(to:Data("GET \(path) HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n".utf8)).status != 200,"no arbitrary files/proxy")
        }
        expect(server.response(to:Data("POST /zer0.html HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n".utf8)).status==405,"closed methods")
        expect(server.response(to:Data("GET /zer0.html HTTP/1.1\r\nHost: localhost:8080\r\n\r\n".utf8)).status==400,"fixed host")
        for (port,path) in [(UInt16(8080),"/zer0.html"),(8080,"/%7aer0.html"),(8090,"/index.html"),(8090,"/%69ndex.html")] {
            expect(server.response(to:Data("GET \(path) HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8),port:port).status==404,"cross-surface entry refused")
        }
        let identity=server.response(to:Data("GET /__zeroos_frontend HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n".utf8))
        expect(FrontendHost.identity(identity.body,expectedDigest:digest ) == .compatible,"exact helper identity")
        expect(FrontendHost.identity(identity.body,expectedDigest:String(repeating:"0",count:64) ) == .incompatible,"mismatched resource identity")
        try Data("modified".utf8).write(to:temp.appendingPathComponent("zer0.html"))
        expect(server.response(to:Data("GET /zer0.html HTTP/1.1\r\nHost: 127.0.0.1:8090\r\n\r\n".utf8),port:8090).body==html,"serve verified snapshot")
        do { _ = try FrontendResources(manifest:manifest,expectedDigest:digest);fatalError("modified bytes accepted") } catch {}
        let appResources=temp.appendingPathComponent("viewer-resources")
        try FileManager.default.createDirectory(at:appResources,withIntermediateDirectories:true)
        try JSONSerialization.data(withJSONObject:["schema":2,"releaseID":"fixture-release","frontendDigest":digest]).write(to:appResources.appendingPathComponent("zer0-release.json"))
        let release=try ReleaseLocation(resources:appResources);expect(release.frontendDigest==digest,"viewer expected identity")
        print("Shared pure frontend resource plus viewer identity PASS; no listener or process.")
    }
}
