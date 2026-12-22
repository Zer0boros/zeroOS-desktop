import CryptoKit
import Foundation

/// Pure-logic tests for the key helper policy. Compiled only with KeyHelperPolicy.swift:
/// no keychain, code-signing, socket or process code is linked or run.
final class KHMemoryStore: KHStore {
    var data: Data?; var failure: KHFailure?; var verifyFailure: KHFailure?
    func read() throws -> Data? { if let failure { throw failure }; return data }
    func replace(_ d: Data) throws { if let failure { throw failure }; data = d }
    func verifyStored() throws { if let verifyFailure { throw verifyFailure } }
    func remove() throws { if let failure { throw failure }; data = nil }
}

/// Model of the helper's ONE keychain slot for the W1 tests (pure: no keychain). Like SecItemAdd, `add` never
/// writes into an occupied slot (.duplicate). Hooks model a racing or swapping same-user process.
final class KHModelBackend: KHItemBackend {
    struct Item: Equatable { var data: Data; var access: KHStoredAccess }
    var item: Item?
    var own: KHStoredAccess                  // access the helper's own add produces
    var deleteStatus: KHItemStatus?          // forced delete outcome; the item is kept
    var readDenied = false
    var afterDelete: (() -> Void)?           // runs once after a successful delete, before the add
    var afterAdd: (() -> Void)?              // runs once after a successful add, before the stored check
    var log: [String] = []
    init(own: KHStoredAccess) { self.own = own }
    func copyData() -> (KHItemStatus, Data?) {
        log.append("read")
        guard let item else { return (.notFound, nil) }
        return readDenied ? (.denied, nil) : (.ok, item.data)
    }
    func delete() -> KHItemStatus {
        log.append("delete")
        if let deleteStatus { return deleteStatus }
        guard item != nil else { return .notFound }
        item = nil; readDenied = false
        let hook = afterDelete; afterDelete = nil; hook?()
        return .ok
    }
    func add(_ d: Data) -> KHItemStatus {
        log.append("add")
        if item != nil { return .duplicate }
        item = Item(data: d, access: own)
        let hook = afterAdd; afterAdd = nil; hook?()
        return .ok
    }
    func storedAccess() -> KHStoredAccess? { log.append("access"); return item?.access }
}

@main struct KeyHelperPolicyTests {
    static func main() throws {
        var checks = 0
        func expect(_ c: @autoclosure () throws -> Bool, _ line: Int = #line) { checks += 1; if (try? c()) != true { print("FAIL line \(line)"); exit(1) } }
        func unb64(_ s: String) -> Data { var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/"); while t.count % 4 != 0 { t += "=" }; return Data(base64Encoded: t)! }
        func json(_ o: Any) -> Data { try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) }
        func reply(_ d: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: d) as? [String: Any]) ?? [:] }

        // Canonical encoding is byte-identical to node's JSON.stringify (vector generated with node v24).
        let nodeVector = String(data: Data(base64Encoded: "WyJ6ZXJvb3MtcmVxdWVzdC12MSIsInNfYWJjZGVmZ2hpamtsIiwiUE9TVCIsImh0dHA6Ly8xMjcuMC4wLjE6ODc4Ny9hcGkveD95PTEmej0lMjAiLDE3OTMwMDAwMDAwMDAsIkFBQUFBQUFBQUFBQUFBQUFBQUFBQUEiLCJ0ZXh0L3BsYWluOyBjaGFyc2V0PXV0Zi04IiwiYVwiYlxcYy9kXHRlXHUwMDAxZlx1MDAxZn/DqfCfmIDigKg8PibDvyIsImUzYjBjNDQyOThmYzFjMTQ5YWZiZjRjODk5NmZiOTI0MjdhZTQxZTQ2NDliOTM0Y2E0OTU5OTFiNzg1MmI4NTUiXQ==")!, encoding: .utf8)!
        let filename = "a\"b\\c/d\te\u{1}f\u{1f}\u{7f}\u{e9}\u{1F600}\u{2028}<>&\u{ff}"
        let body = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        let vectorMessage = KHMessage.request(sessionId: "s_abcdefghijkl", method: "POST", url: "http://127.0.0.1:8787/api/x?y=1&z=%20", at: 1793000000000, nonce: String(repeating: "A", count: 22), contentType: "text/plain; charset=utf-8", filename: filename, body: body)
        expect(vectorMessage.canonical == nodeVector)
        expect(KHMessage.parse(nodeVector) == vectorMessage)

        // Non-canonical spellings of the same tuple are refused (B4).
        let reg = "[\"zeroos-register-v1\",\"\(String(repeating: "R", count: 43))\",\"\(String(repeating: "P", count: 87))\"]"
        expect(KHMessage.parse(reg) != nil)
        for bad in [reg.replacingOccurrences(of: ",", with: ", "), " " + reg, reg + "\n", reg.replacingOccurrences(of: "zeroos-register-v1", with: "zeroos-register-v\\u0031"),
                    nodeVector.replacingOccurrences(of: "1793000000000", with: "1793000000000.0"), nodeVector.replacingOccurrences(of: "1793000000000", with: "1.793e12"),
                    nodeVector.replacingOccurrences(of: "c/d", with: "c\\/d"), nodeVector.replacingOccurrences(of: "1793000000000", with: "true"),
                    nodeVector.replacingOccurrences(of: "1793000000000", with: "\"1793000000000\"")] {
            expect(KHMessage.parse(bad) == nil)
        }
        // Only the two shapes; arbitrary strings, other tags, wrong arity refused (B1).
        for bad in ["hello", "{}", "[]", "[\"zeroos-request-v2\"]", "[\"zeroos-register-v1\",\"x\"]", "{\"0\":\"zeroos-register-v1\"}",
                    "[\"zeroos-register-v1\",\"\(String(repeating: "R", count: 43))\",\"\(String(repeating: "P", count: 87))\",\"extra\"]",
                    "[\"zeroos-register-v1\",\"\(String(repeating: "R", count: 42))\",\"\(String(repeating: "P", count: 87))\"]"] {
            expect(KHMessage.parse(bad) == nil)
        }
        // request-v1 field rules (B2).
        func request(session: String = "s_abcdefghijkl", method: String = "GET", url: String = "http://127.0.0.1:8787/identity/context?scope=content", at: Int64 = 1793000000000,
                     nonce: String = String(repeating: "N", count: 22), contentType: String = "", filename: String = "", body: String = body) -> String {
            KHMessage.request(sessionId: session, method: method, url: url, at: at, nonce: nonce, contentType: contentType, filename: filename, body: body).canonical
        }
        expect(KHMessage.parse(request()) != nil)
        for m in ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] { expect(KHMessage.parse(request(method: m)) != nil) }
        for m in ["get", "OPTIONS", "CONNECT", "TRACE", ""] { expect(KHMessage.parse(request(method: m)) == nil) }
        for u in ["http://127.0.0.1:8788/x", "https://127.0.0.1:8787/x", "http://localhost:8787/x", "http://127.0.0.1:8787", "http://user@127.0.0.1:8787/x",
                  "http://127.0.0.1:8787/x#frag", "http://127.0.0.1:8787@evil.example/x", "http://127.0.0.1:8090/zer0.html", "http://127.0.0.1:8787/" + String(repeating: "a", count: 4096)] {
            expect(KHMessage.parse(request(url: u)) == nil)
        }
        expect(KHMessage.parse(request(session: "s_short")) == nil); expect(KHMessage.parse(request(nonce: "short")) == nil)
        expect(KHMessage.parse(request(body: body.uppercased())) == nil); expect(KHMessage.parse(request(body: "00")) == nil)
        expect(KHMessage.parse(request(contentType: String(repeating: "c", count: 257))) == nil); expect(KHMessage.parse(request(filename: String(repeating: "f", count: 1025))) == nil)
        expect(KHMessage.parse(String(repeating: "x", count: 16385)) == nil)

        // Closed wire schema (C5/C6).
        expect(KHRequest.parse(json(["op": "state"])) == .state); expect(KHRequest.parse(json(["op": "prepare"])) == .prepare); expect(KHRequest.parse(json(["op": "clear"])) == .clear)
        expect(KHRequest.parse(json(["op": "sign", "message": "m"])) == .sign("m")); expect(KHRequest.parse(json(["op": "bind", "sessionId": "s_abcdefghijkl"])) == .bind("s_abcdefghijkl"))
        for bad: Any in [["op": "export"], ["op": "state", "x": 1], ["op": "sign"], ["op": "sign", "message": ""], ["op": "sign", "message": 5], ["op": "bind", "sessionId": "x"],
                         ["op": "sign", "message": String(repeating: "x", count: 16385)], ["action": "state"], ["op": "exec", "path": "/bin/sh"], ["op": "read", "service": "x"], ["state"]] {
            expect(KHRequest.parse(json(bad)) == nil)
        }
        expect(KHRequest.parse(Data()) == nil); expect(KHRequest.parse(Data(repeating: 0x20, count: 20001)) == nil); expect(KHRequest.parse(Data("not json".utf8)) == nil)

        // Framing.
        expect(KHFrame.encode(Data("abc".utf8)) == Data([0, 0, 0, 3, 0x61, 0x62, 0x63]))
        expect(KHFrame.length(Data([0, 0, 0, 3]), max: 10) == 3); expect(KHFrame.length(Data([0, 0, 0, 0]), max: 10) == nil); expect(KHFrame.length(Data([0, 0, 0, 11]), max: 10) == nil)
        expect(KHFrame.length(Data([0xff, 0xff, 0xff, 0xff]), max: 20000) == nil); expect(KHFrame.length(Data([0, 0, 3]), max: 10) == nil)

        // Record storage.
        let key = P256.Signing.PrivateKey().rawRepresentation
        let me = KHConstants.identity(cdhash: Data(repeating: 0xab, count: 20))!, other = KHConstants.identity(cdhash: Data(repeating: 0xcd, count: 20))!
        expect(me == "3:" + String(repeating: "ab", count: 20)); expect(KHConstants.identity(cdhash: Data(repeating: 1, count: 32)) == nil)
        expect(KHRecord.decode(KHRecord(privateKey: key, sessionId: "s_abcdefghijkl", helper: me).encoded()) == KHRecord(privateKey: key, sessionId: "s_abcdefghijkl", helper: me))
        expect(KHRecord.decode(Data("{\"v\":\"1\",\"key\":\"AAAA\"}".utf8)) == nil); expect(KHRecord.decode(Data("{\"v\":\"2\"}".utf8)) == nil)
        expect(KHRecord.decode(Data("{\"v\":\"1\",\"key\":\"\(key.base64EncodedString())\"}".utf8)) == nil)          // 0dba48a format: no helper identity
        expect(KHRecord.decode(Data("{\"v\":\"2\",\"key\":\"\(key.base64EncodedString())\"}".utf8)) == nil)          // helper identity required
        expect(KHRecord.decode(Data("{\"v\":\"2\",\"key\":\"\(key.base64EncodedString())\",\"helper\":\"1:xyz\"}".utf8)) == nil)
        expect(KHRecord.decode(Data("{\"v\":\"2\",\"key\":\"\(key.base64EncodedString())\",\"helper\":\"\(me)\",\"extra\":\"x\"}".utf8)) == nil)
        expect(KHRecord.decode(Data("{\"v\":\"2\",\"key\":\"\(key.base64EncodedString())\",\"helper\":\"\(me)\",\"session\":\"bad\"}".utf8)) == nil)
        var wiped = KHRecord(privateKey: key, sessionId: nil, helper: me); wiped.wipe(); expect(wiped.privateKey == Data(count: 32)); expect(key != Data(count: 32))

        // Engine lifecycle and state machine (B3, B6) with injected clocks.
        var wall: Int64 = 1793000000000, mono = 1000.0
        let store = KHMemoryStore(), engine = KHEngine(store: store, helperIdentity: me, wallMs: { wall }, monotonic: { mono })
        func call(_ o: [String: Any]) -> [String: Any] { mono += 0.1; return reply(engine.handle(json(o))) }
        func refused(_ r: [String: Any], _ code: String = "refused") -> Bool { r["ok"] as? Bool == false && r["error"] as? String == code && r.count == 2 }
        expect(call(["op": "state"]).count == 1)
        expect(refused(call(["op": "sign", "message": reg])))                                  // no key
        expect(refused(call(["op": "bind", "sessionId": "s_abcdefghijkl"])))                  // bind without register
        let pub = call(["op": "prepare"])["publicKey"] as! String
        expect(pub.count == 87); expect(store.data != nil)
        expect(refused(call(["op": "bind", "sessionId": "s_abcdefghijkl"])))                  // bind needs register first
        let res = String(repeating: "R", count: 43)
        func register(_ p: String) -> String { KHMessage.register(reservation: res, publicKey: p).canonical }
        expect(refused(call(["op": "sign", "message": register(String(repeating: "P", count: 87))]))) // foreign key refused
        let regReply = call(["op": "sign", "message": register(pub)])
        let regSig = regReply["signature"] as! String
        expect(regSig.count == 86 && regReply.count == 2)
        let publicKey = try P256.Signing.PublicKey(x963Representation: unb64(pub))
        expect(publicKey.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(regSig)), for: Data(register(pub).utf8)))
        expect(refused(call(["op": "sign", "message": register(pub)])))                       // prepare consumed by one register
        expect(refused(call(["op": "sign", "message": request()])))                           // request-v1 refused while unbound
        expect(call(["op": "bind", "sessionId": "s_abcdefghijkl"])["ok"] as? Bool == true)
        expect(refused(call(["op": "bind", "sessionId": "s_mnopqrstuvwx"])))                  // no arbitrary rebind
        let state = call(["op": "state"]); expect(state["publicKey"] as? String == pub && state["sessionId"] as? String == "s_abcdefghijkl")
        let sig = call(["op": "sign", "message": request()])["signature"] as! String
        expect(publicKey.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(sig)), for: Data(request().utf8)))
        expect(refused(call(["op": "sign", "message": request(session: "s_mnopqrstuvwx")])))  // wrong session
        expect(refused(call(["op": "sign", "message": request(url: "http://127.0.0.1:8090/zer0.html")]))) // wrong origin
        expect(refused(call(["op": "sign", "message": request(at: wall - 30_001)]))); expect(refused(call(["op": "sign", "message": request(at: wall + 30_001)])))
        expect(call(["op": "sign", "message": request(at: wall - 30_000)])["signature"] != nil)
        expect(refused(call(["op": "sign", "message": "arbitrary string"])))
        // While bound, prepare is refused and the binding stays (page script cannot drop it; review 5).
        expect(refused(call(["op": "prepare"]), "paired")); expect(call(["op": "state"])["sessionId"] as? String == "s_abcdefghijkl")
        // Native clear starts over with a new key; EVERY unbound prepare makes a fresh key (t90 S1 fix i);
        // the replaced key can no longer register; register window expires.
        expect(call(["op": "clear"])["ok"] as? Bool == true)
        let pub2 = call(["op": "prepare"])["publicKey"] as! String; expect(pub2 != pub)
        let pub3 = call(["op": "prepare"])["publicKey"] as! String; expect(pub3 != pub2 && pub3 != pub)
        expect(refused(call(["op": "sign", "message": register(pub2)])))                      // replaced key
        expect(call(["op": "state"])["publicKey"] as? String == pub3)
        mono += KHConstants.prepareTTL + 1
        expect(refused(call(["op": "sign", "message": register(pub3)])))
        let pub4 = call(["op": "prepare"])["publicKey"] as! String; expect(pub4 != pub3)
        expect(call(["op": "sign", "message": register(pub4)])["signature"] != nil)
        mono += KHConstants.bindTTL + 1
        expect(refused(call(["op": "bind", "sessionId": "s_abcdefghijkl"])))                  // bind window expired
        // Rate limit: generic busy refusal, no queue (B5).
        let pub5 = call(["op": "prepare"])["publicKey"] as! String
        _ = call(["op": "sign", "message": register(pub5)]); _ = call(["op": "bind", "sessionId": "s_abcdefghijkl"])
        mono += 2; wall += 2000
        var signed = 0, busy = 0
        for _ in 0..<30 { let r = reply(engine.handle(json(["op": "sign", "message": request(at: wall)]))); if r["signature"] != nil { signed += 1 } else if refused(r, "busy") { busy += 1 } }
        expect(signed == KHConstants.signPerSecond && busy == 30 - KHConstants.signPerSecond)
        mono += 1.01; expect(call(["op": "sign", "message": request(at: wall)])["signature"] != nil)
        // Storage failures map to generic codes; corrupt item means re-pair.
        store.failure = .repair; expect(refused(call(["op": "state"]), "repair")); store.failure = nil
        let saved = store.data; store.data = Data("{\"v\":\"2\"}".utf8); expect(refused(call(["op": "state"]), "repair")); store.data = saved
        expect(refused(call(["op": "export"])))
        // Owner decision 3: a record made by another helper identity is never used, even when readable
        // (e.g. a keychain prompt was answered): state/prepare/sign all say "repair"; the record is untouched.
        let foreign = KHEngine(store: store, helperIdentity: other, wallMs: { wall }, monotonic: { mono })
        let before = store.data
        for op: [String: Any] in [["op": "state"], ["op": "prepare"], ["op": "sign", "message": request(at: wall)]] {
            let r = reply(foreign.handle(json(op))); expect(refused(r, "repair") || (op["op"] as? String == "sign" && refused(r)))
        }
        expect(store.data == before)
        // Clear removes the item and pending state.
        expect(call(["op": "clear"])["ok"] as? Bool == true); expect(store.data == nil); expect(call(["op": "state"]).count == 1)
        // Replies never carry key material (A2): only ok/publicKey/sessionId/signature/error keys were observed above.
        expect(!String(data: engine.handle(json(["op": "prepare"])), encoding: .utf8)!.contains(KHRecord.decode(store.data!)!.privateKey.base64EncodedString()))
        // S1 fix i (key planting): an unbound record written by another process with an attacker-known key and
        // the correct helper identity is replaced, never registered. A planted BOUND record is only a DoS.
        let planted = P256.Signing.PrivateKey(), plantStore = KHMemoryStore()
        plantStore.data = KHRecord(privateKey: planted.rawRepresentation, sessionId: nil, helper: me).encoded()
        let plantEngine = KHEngine(store: plantStore, helperIdentity: me, wallMs: { wall }, monotonic: { mono })
        let plantedPub = KHText.base64url(planted.publicKey.x963Representation)
        let freshPub = reply(plantEngine.handle(json(["op": "prepare"])))["publicKey"] as? String
        expect(freshPub != nil && freshPub != plantedPub)
        expect(KHRecord.decode(plantStore.data!)!.privateKey != planted.rawRepresentation)
        expect(KHRecord.decode(plantStore.data!)!.helper == me && KHRecord.decode(plantStore.data!)!.sessionId == nil)
        expect(refused(reply(plantEngine.handle(json(["op": "sign", "message": register(plantedPub)])))))
        expect(reply(plantEngine.handle(json(["op": "sign", "message": register(freshPub!)])))["signature"] != nil)
        plantStore.data = KHRecord(privateKey: planted.rawRepresentation, sessionId: "s_abcdefghijkl", helper: me).encoded()
        expect(refused(reply(plantEngine.handle(json(["op": "prepare"]))), "paired"))
        // S1 fix ii: access-list policy for a new item (pure; the keychain code narrows, then checks this).
        // Phase-2 observed list from SecAccessCreate(label, [helper]) (t90-phase2/A.5.txt):
        func acl(_ a: [String], _ apps: [Bool]?, _ p: UInt16 = 0) -> KHACLEntry { KHACLEntry(authorizations: a.map { "ACLAuthorization" + $0 }, apps: apps, prompt: p) }
        let observed = [acl(["Encrypt"], nil), acl(["Decrypt", "Derive", "ExportClear", "ExportWrapped", "MAC", "Sign"], [true]),
                        acl(["Integrity"], nil), acl(["PartitionID"], nil), acl(["ChangeACL"], [])]
        expect(KHAccessPolicy.violations(observed) == ["any-application entry: ACLAuthorizationEncrypt", "helper lacks ACLAuthorizationEncrypt"])
        expect(observed.map(KHAccessPolicy.needsRestriction) == [true, false, false, false, false])
        var narrowed = observed; narrowed[0].apps = [true]
        expect(KHAccessPolicy.violations(narrowed).isEmpty)
        expect(!narrowed.contains { $0.apps == nil && !Set($0.authorizations).isSubset(of: KHAccessPolicy.systemOnly) })
        for bad in [acl(["Decrypt"], nil), acl(["Any"], nil), acl(["ChangeACL"], nil), acl(["Encrypt", "Integrity"], nil), acl([], nil),
                    acl(["Decrypt"], [true, false]), acl(["Encrypt"], [false]), acl(["Sign"], [true], 0x10), acl(["ChangeACL"], [], 0x20)] {
            expect(KHAccessPolicy.needsRestriction(bad)); expect(!KHAccessPolicy.violations(narrowed + [bad]).isEmpty)
        }
        expect(KHAccessPolicy.violations([]).contains("no ACL entries"))
        expect(KHAccessPolicy.violations([narrowed[0]]) == ["helper lacks ACLAuthorizationDecrypt"])
        expect(KHAccessPolicy.violations([narrowed[1]]) == ["helper lacks ACLAuthorizationEncrypt"])
        expect(KHAccessPolicy.violations([acl(["Decrypt"], []), acl(["Encrypt"], [true])]) == ["helper lacks ACLAuthorizationDecrypt"])

        // ---- t90 W1: no update path; delete + add of a NEW item + check of the STORED item's access/partitions.
        let selfPart = KHConstants.partition(identity: me)!
        expect(selfPart == "cdhash:" + String(repeating: "ab", count: 20))
        expect(KHConstants.partition(identity: "2:" + String(repeating: "ab", count: 20)) == nil)
        expect(KHConstants.partition(identity: "3:abc") == nil); expect(KHConstants.partition(identity: "3:" + String(repeating: "AB", count: 20)) == nil)
        expect(KHConstants.partition(identity: me + ":x") == nil)
        let otherPart = "cdhash:" + String(repeating: "ee", count: 20)
        let ownAccess = KHStoredAccess(entries: narrowed, partitions: [selfPart])
        let permissive = KHStoredAccess(entries: [acl(["Decrypt"], nil), acl(["Encrypt"], nil), acl(["Integrity"], nil), acl(["PartitionID"], nil), acl(["ChangeACL"], [])], partitions: [otherPart])
        expect(KHAccessPolicy.storedViolations(ownAccess, selfPartition: selfPart).isEmpty)
        expect(!KHAccessPolicy.storedViolations(permissive, selfPartition: selfPart).isEmpty)
        for parts: [String]? in [nil, [], [otherPart], [selfPart, otherPart], [otherPart, selfPart], [selfPart, selfPart], ["teamid:ABCDE12345"], ["apple:"]] {
            expect(KHAccessPolicy.storedViolations(KHStoredAccess(entries: narrowed, partitions: parts), selfPartition: selfPart) == ["partition list is not exactly this helper"])
        }
        expect(!KHAccessPolicy.storedViolations(KHStoredAccess(entries: observed, partitions: [selfPart]), selfPartition: selfPart).isEmpty)
        // PartitionID description = hex of a property list {"Partitions": [...]} (trial3 inspect format).
        func hexPlist(_ o: Any) -> String { (try! PropertyListSerialization.data(fromPropertyList: o, format: .xml, options: 0)).map { String(format: "%02x", $0) }.joined() }
        expect(KHAccessPolicy.partitions(fromHex: hexPlist(["Partitions": [selfPart]])) == [selfPart])
        expect(KHAccessPolicy.partitions(fromHex: hexPlist(["Partitions": [selfPart, "teamid:X"]])) == [selfPart, "teamid:X"])
        for bad in ["", "0", "zz", hexPlist(["Other": [selfPart]]), hexPlist(["Partitions": "x"]), hexPlist([selfPart]), String(repeating: "00", count: 5000)] {
            expect(KHAccessPolicy.partitions(fromHex: bad) == nil)
        }
        func wcall(_ e: KHEngine, _ o: [String: Any]) -> [String: Any] { mono += 0.1; return reply(e.handle(json(o))) }
        func model(_ item: KHModelBackend.Item?, own: KHStoredAccess = ownAccess) -> (KHModelBackend, KHEngine) {
            let b = KHModelBackend(own: own); b.item = item
            return (b, KHEngine(store: KHVerifiedStore(backend: b, selfPartition: selfPart), helperIdentity: me, wallMs: { wall }, monotonic: { mono }))
        }
        let dummy = Data("trial-precreate dummy, not key material".utf8)
        let planted2 = P256.Signing.PrivateKey(), planted2Pub = KHText.base64url(planted2.publicKey.x963Representation)
        // (1) Pre-existing PERMISSIVE item (pre-created by another process): prepare deletes it, adds its own, verifies.
        //     The fresh key is only ever in the helper's own new item, never written into the permissive one.
        for denied in [false, true] {
            let (b, e) = model(.init(data: dummy, access: permissive)); b.readDenied = denied
            let p1 = wcall(e, ["op": "prepare"])["publicKey"] as? String
            expect(p1 != nil); expect(b.item?.access == ownAccess)
            expect(KHRecord.decode(b.item!.data)?.helper == me && KHRecord.decode(b.item!.data)?.sessionId == nil)
            expect(b.log == (denied ? ["read", "access", "delete", "add", "access"] : ["read", "delete", "add", "access"]))
            // Full pairing on the replaced item: register signs with the in-memory key, bind re-verifies then replaces.
            let r1 = wcall(e, ["op": "sign", "message": register(p1!)])["signature"] as? String
            expect(r1 != nil)
            expect(try P256.Signing.PublicKey(x963Representation: unb64(p1!)).isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(r1!)), for: Data(register(p1!).utf8)))
            b.log = []
            expect(wcall(e, ["op": "bind", "sessionId": "s_abcdefghijkl"])["ok"] as? Bool == true)
            expect(b.log == ["access", "read", "delete", "add", "access"])
            expect(KHRecord.decode(b.item!.data)?.sessionId == "s_abcdefghijkl" && b.item?.access == ownAccess)
            expect(wcall(e, ["op": "state"])["publicKey"] as? String == p1)
            expect(refused(wcall(e, ["op": "prepare"]), "paired"))
        }
        // (2) Stored item fails the access check before bind -> unavailable; NO key material is written into it.
        for bad in [permissive, KHStoredAccess(entries: narrowed, partitions: [otherPart]), KHStoredAccess(entries: observed, partitions: [selfPart])] {
            let (b, e) = model(nil)
            let p2 = wcall(e, ["op": "prepare"])["publicKey"] as! String
            _ = wcall(e, ["op": "sign", "message": register(p2)])
            b.item!.access = bad; let before = b.item; b.log = []
            expect(refused(wcall(e, ["op": "bind", "sessionId": "s_abcdefghijkl"]), "unavailable"))
            expect(b.item == before && b.log == ["access"])
            expect(refused(wcall(e, ["op": "bind", "sessionId": "s_abcdefghijkl"]), "unavailable")); expect(b.item == before)   // fails closed every time
        }
        // (3) Delete denied (or failed) on a pre-existing item -> unavailable, nothing added, item untouched.
        for st in [KHItemStatus.denied, .failed, .duplicate] {
            let (b, e) = model(.init(data: dummy, access: permissive)); b.deleteStatus = st
            expect(refused(wcall(e, ["op": "prepare"]), "unavailable"))
            expect(b.item == .init(data: dummy, access: permissive) && !b.log.contains("add"))
            expect(refused(wcall(e, ["op": "sign", "message": register(planted2Pub)])))
        }
        // (4) Race: another process re-creates a permissive item between delete and add -> SecItemAdd duplicate
        //     -> unavailable; the racer's item is untouched (the key never lands in it).
        do {
            let (b, e) = model(.init(data: dummy, access: permissive))
            b.afterDelete = { b.item = .init(data: dummy, access: permissive) }
            expect(refused(wcall(e, ["op": "prepare"]), "unavailable"))
            expect(b.item == .init(data: dummy, access: permissive))
            expect(refused(wcall(e, ["op": "sign", "message": register(planted2Pub)])))
        }
        // (5) Stored item after add is not exactly the helper's (swapped, or wrong partition/ACL) -> deleted, unavailable.
        for own in [KHStoredAccess(entries: narrowed, partitions: [otherPart]), KHStoredAccess(entries: narrowed, partitions: nil), KHStoredAccess(entries: observed, partitions: [selfPart])] {
            let (b, e) = model(nil, own: own)
            expect(refused(wcall(e, ["op": "prepare"]), "unavailable")); expect(b.item == nil)
            expect(b.log == ["read", "delete", "add", "access", "delete"])
        }
        do {
            let (b, e) = model(nil)
            b.afterAdd = { b.item!.access = permissive }
            expect(refused(wcall(e, ["op": "prepare"]), "unavailable")); expect(b.item == nil)
            b.log = []
            expect(wcall(e, ["op": "prepare"])["publicKey"] != nil && b.item?.access == ownAccess)  // clean retry works
        }
        // (6) Register-sign uses the IN-MEMORY pending key: a record overwritten after prepare (same-user data
        //     write, P.2) changes nothing for register; bind then refuses (stored key != registered), writes nothing.
        do {
            let (b, e) = model(nil)
            let p6 = wcall(e, ["op": "prepare"])["publicKey"] as! String
            b.item!.data = KHRecord(privateKey: planted2.rawRepresentation, sessionId: nil, helper: me).encoded()
            expect(refused(wcall(e, ["op": "sign", "message": register(planted2Pub)])))
            let s6 = wcall(e, ["op": "sign", "message": register(p6)])["signature"] as? String
            expect(s6 != nil)
            expect(try P256.Signing.PublicKey(x963Representation: unb64(p6)).isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(s6!)), for: Data(register(p6).utf8)))
            let before = b.item; b.log = []
            expect(refused(wcall(e, ["op": "bind", "sessionId": "s_abcdefghijkl"])))
            expect(b.item == before && !b.log.contains("add") && !b.log.contains("delete"))
            // Dummy (undecodable) data written into the own item after prepare: bind fails closed too.
            b.item!.data = dummy
            expect(refused(wcall(e, ["op": "bind", "sessionId": "s_abcdefghijkl"]), "repair"))
            expect(b.item!.data == dummy)
        }
        // (7) Request-sign/state are DoS-only: a planted BOUND own-identity record signs with the planted key,
        //     never with the registered one (server refuses), and prepare will not drop it (paired).
        do {
            let (b, e) = model(.init(data: KHRecord(privateKey: planted2.rawRepresentation, sessionId: "s_abcdefghijkl", helper: me).encoded(), access: ownAccess))
            expect(wcall(e, ["op": "state"])["publicKey"] as? String == planted2Pub)
            let s7 = wcall(e, ["op": "sign", "message": request(at: wall)])["signature"] as? String
            expect(s7 != nil); expect(planted2.publicKey.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: unb64(s7!)), for: Data(request(at: wall).utf8)))
            b.log = []; expect(refused(wcall(e, ["op": "prepare"]), "paired")); expect(b.log == ["read"])
            // Undecodable data in the item: state/sign say repair (DoS), prepare replaces it.
            b.item!.data = dummy
            expect(refused(wcall(e, ["op": "state"]), "repair")); expect(refused(wcall(e, ["op": "sign", "message": request(at: wall)]), "repair"))
            expect(wcall(e, ["op": "prepare"])["publicKey"] != nil && b.item?.access == ownAccess && b.item?.data != dummy)
        }
        // (8) prepare never drops a binding: another helper's bound record = repair, nothing deleted; an item that is
        //     ours by stored access but unreadable now (e.g. locked keychain) = unavailable, nothing deleted; another
        //     helper's UNBOUND record is replaced (DoS-only change vs v2, which said repair).
        do {
            let otherBound = KHRecord(privateKey: planted2.rawRepresentation, sessionId: "s_abcdefghijkl", helper: other).encoded()
            let (b, e) = model(.init(data: otherBound, access: ownAccess))
            expect(refused(wcall(e, ["op": "prepare"]), "repair")); expect(b.log == ["read"] && b.item?.data == otherBound)
            let (b2, e2) = model(.init(data: otherBound, access: ownAccess)); b2.readDenied = true
            expect(refused(wcall(e2, ["op": "prepare"]), "unavailable")); expect(b2.log == ["read", "access"] && b2.item?.data == otherBound)
            let otherUnbound = KHRecord(privateKey: planted2.rawRepresentation, sessionId: nil, helper: other).encoded()
            let (b3, e3) = model(.init(data: otherUnbound, access: ownAccess))
            expect(wcall(e3, ["op": "prepare"])["publicKey"] != nil && KHRecord.decode(b3.item!.data)?.helper == me)
        }
        // (9) Store status mapping: read failed -> unavailable; clear: delete denied -> repair, failed -> unavailable.
        do {
            let (b, e) = model(.init(data: dummy, access: ownAccess))
            b.deleteStatus = .denied; expect(refused(wcall(e, ["op": "clear"]), "repair"))
            b.deleteStatus = .failed; expect(refused(wcall(e, ["op": "clear"]), "unavailable"))
            b.deleteStatus = nil; expect(wcall(e, ["op": "clear"])["ok"] as? Bool == true && b.item == nil)
            expect(wcall(e, ["op": "clear"])["ok"] as? Bool == true)                               // absent is fine
        }
        // Pinned peer requirements (frozen into the helper).
        expect(KHConstants.peerRequirement("local.zeroos.zer0.p2qualification") == "identifier \"local.zeroos.zer0.p2qualification\" and certificate leaf = H\"b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77\" and info [CFBundleVersion] >= \"69110\"")
        expect(KHConstants.peerRequirement("local.zeroos.zer0.development").hasPrefix("identifier \"local.zeroos.zer0.development\" and certificate leaf = H\"b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77\" and info [CFBundleVersion] >= "))
        expect(KHConstants.helperVersion == 3); expect(KHConstants.service == "local.zeroos.zer0.pairing.helper.v3")
        for old in ["local.zeroos.zer0.pairing.v1", "local.zeroos.zer0.pairing.helper.v1", "local.zeroos.zer0.pairing.helper.v2"] { expect(KHConstants.service != old) }
        // S4: label (and ACL description) derived from the generation.
        expect(KHConstants.label == "ZER0 pairing key (helper v3)")
        expect(KHConstants.hello["helperVersion"] as? Int == KHConstants.helperVersion && KHConstants.hello.count == 3)
        // Peer status policy: valid, never debugged/get-task-allow, and hardened runtime for EVERY account (R2):
        // a non-hardened p2qualification ZER0 is refused, not only a non-hardened production one.
        let ok = KHCodeStatus.valid, rt = KHCodeStatus.valid | KHCodeStatus.runtime
        expect(KHConstants.peers.allSatisfy { $0.hardened })
        expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.p2qualification", status: ok) == nil)
        expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.p2qualification", status: rt) == "zer0-qualification-v1")
        expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.development", status: ok) == nil)
        expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.development", status: rt) == "zer0-production-v1")
        for bad: UInt32 in [0, KHCodeStatus.runtime, rt | KHCodeStatus.debugged, rt | KHCodeStatus.getTaskAllow] {
            expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.p2qualification", status: bad) == nil)
            expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.development", status: bad) == nil)
        }
        expect(KHPeerPolicy.account(matched: nil, status: rt) == nil); expect(KHPeerPolicy.account(matched: "local.zeroos.zer0.admin", status: rt) == nil)
        expect(!KHConstants.peers.contains { $0.account.contains("admin") || $0.identifier.contains("controller") })
        // Same live parent for the whole connection (pid reuse / re-exec / another writer fail closed).
        expect(KHPeerPolicy.samePeer(pid: 500, pidVersion: 7, parent: 500, pinned: nil))
        expect(KHPeerPolicy.samePeer(pid: 500, pidVersion: 7, parent: 500, pinned: (500, 7)))
        expect(!KHPeerPolicy.samePeer(pid: 500, pidVersion: 8, parent: 500, pinned: (500, 7)))
        expect(!KHPeerPolicy.samePeer(pid: 501, pidVersion: 7, parent: 500, pinned: nil))
        expect(!KHPeerPolicy.samePeer(pid: 1, pidVersion: 7, parent: 1, pinned: nil))
        expect(Set(KHConstants.peers.map { $0.account }).count == KHConstants.peers.count)
        print("Key helper policy: \(checks) assertions PASS; pure logic only, no keychain, signing, socket or process touched.")
    }
}
