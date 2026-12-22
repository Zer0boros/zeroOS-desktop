import Foundation

/// Inspect a real copied bundle using native runtime parsers without starting any host or listener.
@main struct ReleaseBundleTests {
    static func main() throws {
        func expect(_ value: Bool, _ message: String) { if !value { fatalError(message) } }
        let app = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL.resolvingSymlinksInPath()
        let resources = app.appendingPathComponent("Contents/Resources")
        let release = try ReleaseLocation(resources: resources)
        let files = try FrontendResources(manifest: URL(fileURLWithPath:CommandLine.arguments[2]).appendingPathComponent("manifest.json"), expectedDigest: release.frontendDigest)
        let server = FrontendServer(resources: files)
        let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath:CommandLine.arguments[2]).appendingPathComponent("manifest.json"))) as! [String:Any]
        let inventory = manifest["files"] as! [String:[String:Any]]
        for (path,item) in inventory {
            let port:UInt16 = path=="zer0.html" ? 8090 : 8080
            let response = server.response(to: Data("GET /\(path) HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8),port:port)
            expect(response.status == 200, "actual production resource refused: \(path)")
            expect(FrontendResources.hash(response.body) == item["sha256"] as! String, "resource bytes changed")
            let head = server.response(to: Data("HEAD /\(path) HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\n\r\n".utf8),port:port)
            expect(head.status == 200 && head.body.isEmpty, "actual HEAD resource refused")
        }
        expect(inventory["index.html"] != nil && inventory["zer0.html"] != nil, "both accepted entries required")
        expect(inventory.keys.contains(where: {$0.hasSuffix(".mjs")}), "PDF worker production closure required")
        expect(!FileManager.default.fileExists(atPath:resources.appendingPathComponent("frontend").path),"viewer contains no serving resources")
        expect(!FileManager.default.fileExists(atPath:resources.appendingPathComponent("zeroos-frontend").path),"viewer contains no helper")
        print("Native separate paired frontend and viewer manifest PASS; \(inventory.count) immutable resources, no service/app launch.")
    }
}
