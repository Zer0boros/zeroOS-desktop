import CryptoKit
import Foundation
/// ZER0 bridge schema + PairingKeyStore client against the real key-helper policy engine through an
/// in-memory transport. Build with -parse-as-library: build-release.py APP_SOURCES except ZER0App.swift,
/// plus native/zer0-key-helper/KeyHelperPolicy.swift and this file.
/// No keychain, code-signing check, socket, helper process or GUI is touched.
final class MemoryStore: KHStore {
    var data: Data?
    func read() throws -> Data? { data }
    func replace(_ d: Data) throws { data = d }   // W1: the real store is delete + add + stored-access check
    func verifyStored() throws {}
    func remove() throws { data = nil }
}
let helperA = PairingHelperIdentity(version: 1, cdhash: String(repeating: "ab", count: 20), requirement: HelperProcessTransport.requirement)
let helperB = PairingHelperIdentity(version: 1, cdhash: String(repeating: "cd", count: 20), requirement: HelperProcessTransport.requirement)
final class MemoryRecords: PairingHelperRecordStore {
    var value: PairingHelperIdentity?
    func load() -> PairingHelperIdentity? { value }
    func save(_ identity: PairingHelperIdentity) { value = identity }
    func remove() { value = nil }
}
final class LoopbackTransport: PairingKeyTransport {
    let engine: KHEngine; var frames: [Data] = []; var down = false
    var helperIdentity: PairingHelperIdentity?
    init(_ engine: KHEngine, _ identity: PairingHelperIdentity? = helperA) { self.engine = engine; helperIdentity = identity }
    func connect() throws { if down { throw PairingKeyError.unavailable } }
    func exchange(_ request: Data) throws -> Data { if down { throw PairingKeyError.unavailable }; frames.append(request); return engine.handle(request) }
}
final class ScriptedTransport: PairingKeyTransport {
    var reply: Data
    var helperIdentity: PairingHelperIdentity? = helperA
    init(_ reply: String) { self.reply = Data(reply.utf8) }
    func connect() throws {}
    func exchange(_ request: Data) throws -> Data { reply }
}
@main struct PairingKeyTests {
    static func main() throws {
        var checks = 0
        func expect(_ c: @autoclosure () throws -> Bool, _ line: Int = #line) { checks += 1; if (try? c()) != true { print("FAIL line \(line)"); exit(1) } }
        func fails(_ e: PairingKeyError, _ body: () throws -> Void) -> Bool { do { try body(); return false } catch { return (error as? PairingKeyError) == e } }
        let url = HostPolicy.entry
        func parse(_ b: [String: Any], _ main: Bool = true, _ scheme: String = "http", _ host: String = "127.0.0.1", _ port: Int = 8090,
                   frame: URL? = url, current: URL? = url, same: Bool = true) -> (action: String, value: String?)? {
            PairingKeyPolicy.message(b, frameURL: frame, currentURL: current, mainFrame: main, scheme: scheme, host: host, port: port, sameWebView: same) }
        // Closed bridge schema, trusted main frame only (D1, D3: the bridge does not widen the helper's rules).
        expect(parse(["action": "state"])?.action == "state"); expect(parse(["action": "prepare"]) != nil)
        expect(parse(["action": "clear"]) == nil)                                             // page script can never clear the key (review 5)
        // Structured origin incl. port, main frame, exact entry URL for both frame and web view, same web view.
        for bad in ["http://127.0.0.1:8090/other.html", "http://127.0.0.1:8090/zer0.html?x=1", "blob:http://127.0.0.1:8090/x", "data:text/html,x", "file:///tmp/zer0.html", "about:blank", "http://127.0.0.1:8080/zer0.html"] {
            expect(parse(["action": "state"], frame: URL(string: bad)) == nil); expect(parse(["action": "state"], current: URL(string: bad)) == nil)
        }
        expect(parse(["action": "state"], frame: nil) == nil); expect(parse(["action": "state"], current: nil) == nil); expect(parse(["action": "state"], same: false) == nil)
        expect(parse(["action": "state"], true, "http", "127.0.0.1", 0) == nil); expect(parse(["action": "state"], true, "blob", "127.0.0.1", 8090) == nil)
        expect(PairingKeyPolicy.maxInFlight == 4)
        expect(parse(["action": "sign", "message": "m"])?.value == "m"); expect(parse(["action": "bind", "sessionId": "s_abcdefghijkl"])?.value == "s_abcdefghijkl")
        expect(parse(["action": "state"], false) == nil); expect(parse(["action": "state"], true, "https") == nil)
        expect(parse(["action": "state"], true, "http", "localhost") == nil); expect(parse(["action": "state"], true, "http", "127.0.0.1", 8080) == nil)
        expect(parse(["action": "export"]) == nil); expect(parse(["action": "state", "extra": 1]) == nil)
        expect(parse(["action": "sign", "message": ""]) == nil); expect(parse(["action": "sign", "message": String(repeating: "x", count: 16385)]) == nil)
        expect(parse(["action": "bind", "sessionId": "s_short"]) == nil); expect(parse(["action": "bind", "sessionId": "x_abcdefghijkl"]) == nil)
        expect(PairingKeyPolicy.failureText(PairingKeyError.repairRequired) == PairingKeyPolicy.repairText)
        for text in [PairingKeyPolicy.repairText, PairingKeyPolicy.helperChangedText, PairingKeyPolicy.pairedText] {expect(text.contains("paused") && text.contains("report this message") && !text.contains("Clear client pairing") && !text.contains("Forget paired") && !text.contains("Disconnect all"))}
        expect(PairingKeyPolicy.failureText(PairingKeyError.helperChanged) == PairingKeyPolicy.helperChangedText)
        expect(PairingKeyPolicy.failureText(PairingKeyError.alreadyPaired) == PairingKeyPolicy.pairedText)
        // R6: a server-forgotten pairing reaches the native re-pair instruction (prepare refused while bound -> Owner sheet).
        expect(PairingKeyPolicy.needsOwner(PairingKeyError.alreadyPaired)); expect(PairingKeyPolicy.pairedText.contains("no longer accepts") && PairingKeyPolicy.pairedText.contains("paused"))
        expect(PairingKeyPolicy.failureText(PairingKeyError.unavailable) == "Pairing key storage is unavailable.")
        expect(PairingKeyPolicy.needsOwner(PairingKeyError.helperChanged) && PairingKeyPolicy.needsOwner(PairingKeyError.repairRequired) && !PairingKeyPolicy.needsOwner(PairingKeyError.unavailable))
        // Installed builds must refuse either preview marker independently.
        expect(!PreviewProfile.enabled)
        expect(PreviewProfile.metadataPermitted([:]))
        expect(!PreviewProfile.metadataPermitted(["ZeroOSPreviewIdentity":PreviewProfile.marker]))
        expect(!PreviewProfile.metadataPermitted(["ZeroOSIdentity":["scope":"preview","namespace":PreviewProfile.namespace]]))
        expect(!PreviewProfile.metadataPermitted(["ZeroOSPreviewIdentity":PreviewProfile.marker,"ZeroOSIdentity":["scope":"preview","namespace":PreviewProfile.namespace]]))
        // Helper hello schema, live helper status, same spawned child, respawn backoff.
        func j(_ o: Any) -> Data { try! JSONSerialization.data(withJSONObject: o) }
        expect(PairingHelperWire.hello(j(["hello": "local.zeroos.zer0.keyhelper", "v": 1, "helperVersion": 1])) == 1)
        expect(PairingHelperWire.hello(j(KHConstants.hello)) == KHConstants.helperVersion)
        for bad: Any in [["hello": "local.zeroos.zer0.keyhelper", "v": 1], ["hello": "x", "v": 1, "helperVersion": 1], ["hello": "local.zeroos.zer0.keyhelper", "v": 2, "helperVersion": 1],
                         ["hello": "local.zeroos.zer0.keyhelper", "v": 1, "helperVersion": 0], ["hello": "local.zeroos.zer0.keyhelper", "v": 1, "helperVersion": true],
                         ["hello": "local.zeroos.zer0.keyhelper", "v": 1, "helperVersion": 1, "x": 1]] { expect(PairingHelperWire.hello(j(bad)) == nil) }
        expect(HelperPeerPolicy.acceptable(status: 0x10001)); expect(!HelperPeerPolicy.acceptable(status: 0x1)); expect(!HelperPeerPolicy.acceptable(status: 0x10000))
        expect(!HelperPeerPolicy.acceptable(status: 0x10005)); expect(!HelperPeerPolicy.acceptable(status: 0x10010001))
        expect(HelperPeerPolicy.samePeer(pid: 9, pidVersion: 3, euid: 501, child: 9, uid: 501, pinned: nil))
        expect(HelperPeerPolicy.samePeer(pid: 9, pidVersion: 3, euid: 501, child: 9, uid: 501, pinned: 3))
        expect(!HelperPeerPolicy.samePeer(pid: 9, pidVersion: 4, euid: 501, child: 9, uid: 501, pinned: 3))
        expect(!HelperPeerPolicy.samePeer(pid: 8, pidVersion: 3, euid: 501, child: 9, uid: 501, pinned: nil))   // ZER0's own token / another writer
        expect(!HelperPeerPolicy.samePeer(pid: 9, pidVersion: 3, euid: 0, child: 9, uid: 501, pinned: nil)); expect(!HelperPeerPolicy.samePeer(pid: 0, pidVersion: 3, euid: 501, child: 0, uid: 501, pinned: nil))
        var gate = HelperRespawnGate(); expect(gate.allowed(now: 0))
        gate.failed(now: 10); expect(!gate.allowed(now: 10.5) && gate.allowed(now: 11))
        gate.failed(now: 11); expect(!gate.allowed(now: 12.9) && gate.allowed(now: 13))
        for _ in 0..<10 { gate.failed(now: 100) }; expect(!gate.allowed(now: 129.9) && gate.allowed(now: 130))
        gate.succeeded(); expect(gate.allowed(now: 0))

        // Client lifecycle through the helper's own policy (G4: refusals come from the helper engine).
        var wall: Int64 = 1793000000000, mono = 50.0
        let mem = MemoryStore(), engine = KHEngine(store: mem, helperIdentity: "1:" + helperA.cdhash, wallMs: { wall }, monotonic: { mono += 0.1; return mono })
        let records = MemoryRecords()
        let transport = LoopbackTransport(engine), store = PairingKeyStore(transport: transport, records: records)
        expect(try store.state() == nil)
        expect(fails(.refused) { _ = try store.sign("x") })
        expect(fails(.refused) { try store.bind("s_abcdefghijkl") })
        let reservation = String(repeating: "R", count: 43)
        let pub = try store.prepare()
        expect(pub.count == 87); expect(pub.range(of: "^[A-Za-z0-9_-]{87}$", options: .regularExpression) != nil)
        expect(try store.state()!.publicKey == pub); expect(try store.state()!.sessionId == nil)
        expect(fails(.refused) { try store.bind("s_abcdefghijkl") })                          // bind before register
        let registration = "[\"zeroos-register-v1\",\"\(reservation)\",\"\(pub)\"]"
        let regSig = try store.sign(registration); expect(regSig.count == 86)
        func unb64(_ s: String) -> Data { var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/"); while t.count % 4 != 0 { t += "=" }; return Data(base64Encoded: t)! }
        let key = try P256.Signing.PublicKey(x963Representation: unb64(pub))
        expect(key.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(regSig)), for: Data(registration.utf8)))
        expect(records.value == nil)
        try store.bind("s_mnopqrstuvwx"); expect(try store.state()!.sessionId == "s_mnopqrstuvwx")
        expect(records.value == helperA)                                                       // pairing made with helper A
        expect(fails(.alreadyPaired) { _ = try store.prepare() }); expect(try store.state()!.sessionId == "s_mnopqrstuvwx") // page cannot drop the binding
        let proof = "[\"zeroos-request-v1\",\"s_mnopqrstuvwx\",\"GET\",\"http://127.0.0.1:8787/identity/context?scope=content\",1793000000000,\"AAAAAAAAAAAAAAAAAAAAAA\",\"\",\"\",\"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\"]"
        let proofSig = try store.sign(proof)
        expect(key.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(proofSig)), for: Data(proof.utf8)))
        expect(!key.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(proofSig)), for: Data((proof + " ").utf8)))
        // Arbitrary string / wrong session / wrong origin / register-without-prepare: refused by the helper.
        expect(fails(.refused) { _ = try store.sign("arbitrary text to sign") })
        expect(fails(.refused) { _ = try store.sign(proof.replacingOccurrences(of: "s_mnopqrstuvwx", with: "s_abcdefghijkl")) })
        expect(fails(.refused) { _ = try store.sign(proof.replacingOccurrences(of: "127.0.0.1:8787", with: "127.0.0.1:8090")) })
        expect(fails(.refused) { _ = try store.sign(registration) })
        wall += 31_000; expect(fails(.refused) { _ = try store.sign(proof) }); wall -= 31_000
        // Persistence across client instances (simulates a new ZER0 build talking to the same helper item).
        let reopened = PairingKeyStore(transport: LoopbackTransport(KHEngine(store: mem, helperIdentity: "1:" + helperA.cdhash, wallMs: { wall })), records: records)
        expect(try reopened.state()!.publicKey == pub); expect(try reopened.state()!.sessionId == "s_mnopqrstuvwx")
        // Records missing (e.g. defaults reset): the helper-verified binding records the current helper, no prompt.
        let fresh = MemoryRecords(); expect(try PairingKeyStore(transport: LoopbackTransport(KHEngine(store: mem, helperIdentity: "1:" + helperA.cdhash, wallMs: { wall })), records: fresh).state()!.sessionId == "s_mnopqrstuvwx")
        expect(fresh.value == helperA)
        // Owner decision 3: a different bundled helper (cdhash, version or requirement) routes to explicit re-pair;
        // ZER0 refuses before using any reply, and the helper itself refuses a record made by another helper.
        for changed in [helperB, PairingHelperIdentity(version: 2, cdhash: helperA.cdhash, requirement: helperA.requirement),
                        PairingHelperIdentity(version: 1, cdhash: helperA.cdhash, requirement: "identifier \"x\"")] {
            let other = PairingKeyStore(transport: LoopbackTransport(KHEngine(store: mem, helperIdentity: "1:" + helperA.cdhash, wallMs: { wall }), changed), records: records)
            expect(fails(.helperChanged) { _ = try other.state() }); expect(fails(.helperChanged) { _ = try other.sign(proof) }); expect(fails(.helperChanged) { _ = try other.prepare() })
        }
        let helperBEngine = KHEngine(store: mem, helperIdentity: "1:" + helperB.cdhash, wallMs: { wall })
        expect(fails(.repairRequired) { _ = try PairingKeyStore(transport: LoopbackTransport(helperBEngine, helperB), records: MemoryRecords()).state() })
        expect(fails(.unavailable) { _ = try PairingKeyStore(transport: LoopbackTransport(helperBEngine, nil), records: MemoryRecords()).state() }) // unknown helper identity
        expect(records.value == helperA && mem.data != nil)                                    // nothing silently migrated
        // Wire frames carry only op + the one value; replies never carry key material (A2).
        for frame in transport.frames { let row = try JSONSerialization.jsonObject(with: frame) as! [String: Any]; expect(Set(row.keys).isSubset(of: ["op", "message", "sessionId"])) }
        // Helper unavailable / refused / malformed replies fail closed without exposing details (A3, F1).
        transport.down = true; expect(fails(.unavailable) { _ = try store.state() }); transport.down = false
        for bad in ["{\"ok\":true,\"publicKey\":\"short\"}", "{\"ok\":true,\"privateKey\":\"x\"}", "{\"ok\":false,\"error\":\"refused\",\"status\":-25308}", "[]", "{\"ok\":\"yes\"}"] {
            expect(fails(.unavailable) { _ = try PairingKeyStore(transport: ScriptedTransport(bad), records: MemoryRecords()).state() })
        }
        expect(fails(.repairRequired) { _ = try PairingKeyStore(transport: ScriptedTransport("{\"error\":\"repair\",\"ok\":false}"), records: MemoryRecords()).prepare() })
        expect(fails(.alreadyPaired) { _ = try PairingKeyStore(transport: ScriptedTransport("{\"error\":\"paired\",\"ok\":false}"), records: MemoryRecords()).prepare() })
        expect(fails(.refused) { _ = try PairingKeyStore(transport: ScriptedTransport("{\"error\":\"busy\",\"ok\":false}"), records: MemoryRecords()).sign("x") })
        // Corrupt item fails closed as re-pair.
        let saved = mem.data
        mem.data = Data("{\"v\":\"1\",\"key\":\"AAAA\"}".utf8); expect(fails(.repairRequired) { _ = try reopened.state() })
        mem.data = saved
        // Explicit re-pair after a helper change: native Clear through the NEW helper, then a fresh pairing with it.
        let replaced = PairingKeyStore(transport: LoopbackTransport(KHEngine(store: mem, helperIdentity: "1:" + helperB.cdhash, wallMs: { wall }, monotonic: { mono += 0.1; return mono }), helperB), records: records)
        expect(fails(.helperChanged) { _ = try replaced.state() })
        try replaced.clear(); expect(records.value == nil); expect(mem.data == nil); expect(try replaced.state() == nil)
        let pubB = try replaced.prepare(); _ = try replaced.sign("[\"zeroos-register-v1\",\"\(reservation)\",\"\(pubB)\"]"); try replaced.bind("s_abcdefghijkl")
        expect(records.value == helperB && pubB != pub)
        try replaced.clear(); expect(try replaced.state() == nil); expect(mem.data == nil); expect(records.value == nil)
        // Production transport pins the helper's requirement and nested path.
        expect(HelperProcessTransport.requirement == "identifier \"local.zeroos.zer0.keyhelper\" and certificate leaf = H\"b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77\"")
        expect(HelperProcessTransport.relativePath == "Contents/Helpers/zer0-key-helper")
        expect(HelperProcessTransport.requirement == "identifier \"\(KHConstants.helperIdentifier)\" and certificate leaf = H\"\(KHConstants.certificateSHA1)\"")
        // Optional: regenerate server vectors (server/fixtures/native-pairing-vectors.json).
        if CommandLine.arguments.count > 1 {
            let m2 = MemoryStore(), s2 = PairingKeyStore(transport: LoopbackTransport(KHEngine(store: m2, helperIdentity: "1:" + helperA.cdhash, wallMs: { 1793000000000 })), records: MemoryRecords())
            let p2 = try s2.prepare(); let reg2 = "[\"zeroos-register-v1\",\"\(reservation)\",\"\(p2)\"]"; let sig2 = try s2.sign(reg2); try s2.bind("s_mnopqrstuvwx")
            let out: [String: Any] = ["generator": "native/zer0/tests/PairingKeyTests.swift (key helper policy, CryptoKit P256, rawRepresentation)", "publicKey": p2,
                "vectors": [["message": reg2, "signature": sig2], ["message": proof, "signature": try s2.sign(proof)]]]
            try JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys]).write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
        }
        print("Native pairing key client: \(checks) assertions PASS; in-memory helper engine only, no keychain, signing check, process or GUI touched.")
    }
}
