import CryptoKit
import Foundation

// Only the pure policy and these in-memory fixtures are linked into this executable.
private final class V4MemoryBackend: KHItemBackend {
    struct Item: Equatable {
        var bytes: Data
        var access: KHStoredAccess
    }

    var item: Item?
    var addAccess: KHStoredAccess
    var operations: [String] = []

    init(addAccess: KHStoredAccess) {
        self.addAccess = addAccess
    }

    func copyData() -> (KHItemStatus, Data?) {
        operations.append("read")
        guard let item else { return (.notFound, nil) }
        return (.ok, item.bytes)
    }

    func delete() -> KHItemStatus {
        operations.append("delete")
        guard item != nil else { return .notFound }
        item = nil
        return .ok
    }

    func add(_ data: Data) -> KHItemStatus {
        operations.append("add")
        guard item == nil else { return .duplicate }
        item = Item(bytes: data, access: addAccess)
        return .ok
    }

    func storedAccess() -> KHStoredAccess? {
        operations.append("access")
        return item?.access
    }
}

@main struct KeyHelperV4MemoryTests {
    static func main() throws {
        var checks = 0
        func expect(_ result: @autoclosure () throws -> Bool, line: Int = #line) {
            checks += 1
            guard (try? result()) == true else {
                print("KeyHelperV4MemoryTests failed at line \(line)")
                exit(1)
            }
        }

        func json(_ row: [String: String]) throws -> Data {
            try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
        }

        func urlBytes(_ string: String) throws -> Data {
            let padded = string.replacingOccurrences(of: "-", with: "+")
                .replacingOccurrences(of: "_", with: "/")
                + String(repeating: "=", count: (4 - string.utf8.count % 4) % 4)
            guard let bytes = Data(base64Encoded: padded) else { throw KHFailure.refused }
            return bytes
        }

        let team = "FIXTUREABC"
        let otherTeam = "OTHERTEAMX"
        let product = "local.zeroos.zer0.development"
        let helperID = KHV4BuildPolicy.helperIdentifier
        let service = KHV4BuildPolicy.service
        let account = KHV4BuildPolicy.account
        let uid: UInt32 = 501
        let pid: Int32 = 413
        let liveStatus = KHCodeStatus.valid | KHCodeStatus.runtime
        let hash = Data(repeating: 0xab, count: 20)
        let identity = "4:" + String(repeating: "ab", count: 20)

        let policy = KHV4BuildPolicy(teamID: team, peerIdentifier: product, minimumPeerBuild: "9")!
        let laterFloor = KHV4BuildPolicy(teamID: team, peerIdentifier: product, minimumPeerBuild: "10")!
        expect(helperID == "local.zeroos.zer0.keyhelper")
        expect(service == "local.zeroos.zer0.pairing.helper.v4")
        expect(account == "zer0-production-v1")
        expect(KHConstants.helperVersion == 3 && KHConstants.service != service)
        expect(policy.helperIdentity(cdhash: hash) == identity)
        expect(policy.helperIdentity(cdhash: Data(count: 19)) == nil)
        expect(policy.helperIdentity(cdhash: Data(count: 21)) == nil)
        expect(policy.helperRequirement.contains("identifier \"\(helperID)\""))
        expect(policy.helperRequirement.contains("anchor apple generic"))
        expect(policy.helperRequirement.contains("certificate 1[field.1.2.840.113635.100.6.2.6]"))
        expect(policy.helperRequirement.contains("certificate leaf[field.1.2.840.113635.100.6.1.13]"))
        expect(policy.helperRequirement.contains("certificate leaf[subject.OU] = \"\(team)\""))
        expect(policy.peerRequirement(sealedBuild: "9") != nil)
        expect(policy.peerRequirement(sealedBuild: "8") == nil)
        expect(policy.peerRequirement(sealedBuild: "10") != nil)  // Numerically above 9, lexically below it.
        expect(laterFloor.peerRequirement(sealedBuild: "9") == nil) // Numerically below 10, lexically above it.
        let checkedPeerRequirement = policy.peerRequirement(sealedBuild: "10")!
        expect(checkedPeerRequirement.contains("identifier \"\(product)\""))
        expect(checkedPeerRequirement.contains("anchor apple generic"))
        expect(checkedPeerRequirement.contains("certificate 1[field.1.2.840.113635.100.6.2.6]"))
        expect(checkedPeerRequirement.contains("certificate leaf[field.1.2.840.113635.100.6.1.13]"))
        expect(checkedPeerRequirement.contains("certificate leaf[subject.OU] = \"\(team)\""))
        expect(checkedPeerRequirement.replacingOccurrences(of: " ", with: "").contains("info[CFBundleVersion]=\"10\""))

        for invalid in ["", "fixTUREABC", "FIXTUREAB", "FIXTUREABCD", "FIXTUREA\nC", "FIXTUREABÉ"] {
            expect(KHV4BuildPolicy(teamID: invalid, peerIdentifier: product, minimumPeerBuild: "9") == nil)
        }
        for invalid in ["", "0", "09", "+9", "-9", "9 ", "9\n", "9.0", "9e0", "1000000000", "９", "9999999999999999999999"] {
            expect(KHV4BuildPolicy(teamID: team, peerIdentifier: product, minimumPeerBuild: invalid) == nil)
            expect(policy.peerRequirement(sealedBuild: invalid) == nil)
        }
        expect(KHV4BuildPolicy(teamID: team, peerIdentifier: product + "\" or true", minimumPeerBuild: "9") == nil)

        func makeHelper(identifier: String = helperID, teamID: String = team, status: UInt32 = liveStatus,
                        cdhash: Data = hash) -> KHV4HelperObservation {
            KHV4HelperObservation(identifier: identifier, teamID: teamID, status: status, cdhash: cdhash)
        }

        func makePeer(identifier: String = product, teamID: String = team, status: UInt32 = liveStatus,
                      build: String = "10", realUID: UInt32 = uid, effectiveUID: UInt32 = uid,
                      processID: Int32 = pid, version: Int32 = 7) -> KHV4PeerObservation {
            KHV4PeerObservation(identifier: identifier, teamID: teamID, status: status, sealedBuild: build,
                                realUID: realUID, effectiveUID: effectiveUID, pid: processID, pidVersion: version)
        }

        let validEntries = [
            KHACLEntry(authorizations: ["ACLAuthorizationDecrypt"], apps: [true], prompt: 0),
            KHACLEntry(authorizations: ["ACLAuthorizationEncrypt"], apps: [true], prompt: 0),
            KHACLEntry(authorizations: ["ACLAuthorizationIntegrity"], apps: nil, prompt: 0),
            KHACLEntry(authorizations: ["ACLAuthorizationPartitionID"], apps: nil, prompt: 0),
        ]
        let validAccess = KHStoredAccess(entries: validEntries, partitions: ["teamid:\(team)"])
        let legacyAccess = KHStoredAccess(entries: validEntries, partitions: ["cdhash:" + String(repeating: "ab", count: 20)])
        let memory = V4MemoryBackend(addAccess: validAccess)
        let legacy = V4MemoryBackend(addAccess: legacyAccess)
        let legacyRecord = KHRecord(privateKey: P256.Signing.PrivateKey().rawRepresentation,
                                    sessionId: "s_abcdefghijkl", helper: KHConstants.identity(cdhash: hash)!)
        let legacyItem = V4MemoryBackend.Item(bytes: legacyRecord.encoded(), access: legacyAccess)
        legacy.item = legacyItem

        var opened: [(String, String)] = []
        func openMemory(_ observedService: String, _ observedAccount: String) -> KHItemBackend {
            opened.append((observedService, observedAccount))
            return observedService == service && observedAccount == account ? memory : legacy
        }
        let no = { (_: String) -> Bool in false }
        let yes = { (_: String) -> Bool in true }

        let invalidStatuses: [UInt32] = [
            KHCodeStatus.runtime, KHCodeStatus.valid, liveStatus | KHCodeStatus.debugged,
            liveStatus | KHCodeStatus.getTaskAllow,
        ]
        var badHelpers = [makeHelper(identifier: product), makeHelper(teamID: otherTeam), makeHelper(cdhash: Data(count: 19))]
        badHelpers += invalidStatuses.map { makeHelper(status: $0) }
        for invalid in badHelpers {
            expect(policy.admitConnection(ownerUID: uid, parentPID: pid, helper: invalid, peer: makePeer(),
                                  verifyHelper: yes, verifyPeer: yes, openBackend: openMemory) == nil)
        }

        var badPeers = [
            makePeer(identifier: helperID), makePeer(identifier: "local.zeroos.zer0.p2qualification"),
            makePeer(teamID: otherTeam), makePeer(build: "8"), makePeer(build: "010"),
            makePeer(realUID: 502), makePeer(effectiveUID: 502), makePeer(effectiveUID: 0),
            makePeer(processID: 1), makePeer(processID: pid + 1),
        ]
        badPeers += invalidStatuses.map { makePeer(status: $0) }
        for invalid in badPeers {
            expect(policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: invalid,
                                  verifyHelper: yes, verifyPeer: yes, openBackend: openMemory) == nil)
        }
        expect(policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                              verifyHelper: no, verifyPeer: yes, openBackend: openMemory) == nil)
        expect(policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                              verifyHelper: yes, verifyPeer: no, openBackend: openMemory) == nil)
        expect(opened.isEmpty && memory.operations.isEmpty && legacy.operations.isEmpty)

        let connection = policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                                        verifyHelper: { $0 == policy.helperRequirement },
                                        verifyPeer: { $0 == checkedPeerRequirement }, openBackend: openMemory)!
        expect(opened.count == 1 && opened[0].0 == service && opened[0].1 == account)
        expect(memory.operations.isEmpty)
        var frameChecks = 0
        func call(_ row: [String: String], connection admitted: KHV4Connection? = nil) throws -> [String: Any] {
            let frame = try json(row)
            guard let bytes = (admitted ?? connection).handle(frame, peer: makePeer(), parentPID: pid, verifyPeer: {
                frameChecks += 1
                return $0 == checkedPeerRequirement
            }), let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else {
                throw KHFailure.refused
            }
            return result
        }
        func registration(_ pub: String) -> KHMessage {
            .register(reservation: String(repeating: "R", count: 43), publicKey: pub)
        }
        let session = "s_abcdefghijkl"
        expect(try call(["op": "state"]).count == 1)
        let prepared = try call(["op": "prepare"])
        let pub = prepared["publicKey"] as! String
        expect(Set(prepared.keys) == ["ok", "publicKey"] && pub.count == 87)
        expect(memory.operations == ["read", "read", "delete", "add", "access"])
        expect(memory.item.flatMap { KHRecord.decode($0.bytes) }?.helper == identity)
        let pubKey = try P256.Signing.PublicKey(x963Representation: urlBytes(pub))
        let register = registration(pub).canonical
        let signature = try call(["op": "sign", "message": register])["signature"] as! String
        expect(pubKey.isValidSignature(try .init(rawRepresentation: urlBytes(signature)), for: Data(register.utf8)))
        expect(try call(["op": "bind", "sessionId": session])["ok"] as? Bool == true)
        expect(memory.item.flatMap { KHRecord.decode($0.bytes) }?.sessionId == session)
        let state = try call(["op": "state"])
        expect(state["publicKey"] as? String == pub && state["sessionId"] as? String == session)
        // 205 X32: an Update that ships the frozen helper (the same cdhash) loads the bound record and keeps the
        // pairing; a rebuilt helper (another cdhash) is refused with re-pair and leaves the stored item unchanged.
        let pairedItem = memory.item
        func frame(_ row: [String: String], _ admitted: KHV4Connection) throws -> [String: Any] {
            guard let bytes = admitted.handle(try json(row), peer: makePeer(), parentPID: pid,
                                              verifyPeer: { $0 == checkedPeerRequirement }),
                  let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw KHFailure.refused }
            return result
        }
        let frozenCheck = KHMessage.request(sessionId: session, method: "GET", url: "http://127.0.0.1:8787/frozen",
                                            at: Int64(Date().timeIntervalSince1970 * 1000), nonce: String(repeating: "F", count: 22),
                                            contentType: "", filename: "", body: String(repeating: "0", count: 64)).canonical
        let frozenHelper = policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                                                  verifyHelper: yes, verifyPeer: yes, openBackend: openMemory)!
        let kept = try frame(["op": "state"], frozenHelper)
        expect(kept["publicKey"] as? String == pub && kept["sessionId"] as? String == session)
        let frozenSignature = try frame(["op": "sign", "message": frozenCheck], frozenHelper)["signature"] as? String
        expect(try frozenSignature.map { pubKey.isValidSignature(try .init(rawRepresentation: urlBytes($0)),
                                                                 for: Data(frozenCheck.utf8)) } == true)
        let rebuiltHelper = policy.admitConnection(ownerUID: uid, parentPID: pid,
                                                   helper: makeHelper(cdhash: Data(repeating: 0xcd, count: 20)), peer: makePeer(),
                                                   verifyHelper: yes, verifyPeer: yes, openBackend: openMemory)!
        for row in [["op": "state"], ["op": "sign", "message": frozenCheck], ["op": "prepare"]] {
            let refused = try frame(row, rebuiltHelper)
            expect(refused["ok"] as? Bool == false && refused["error"] as? String == "repair")
        }
        expect(memory.item == pairedItem)
        let request = KHMessage.request(sessionId: session, method: "GET", url: "http://127.0.0.1:8787/check",
                                        at: Int64(Date().timeIntervalSince1970 * 1000), nonce: String(repeating: "N", count: 22),
                                        contentType: "", filename: "", body: String(repeating: "0", count: 64)).canonical
        let requestSignature = try call(["op": "sign", "message": request])["signature"] as! String
        expect(pubKey.isValidSignature(try .init(rawRepresentation: urlBytes(requestSignature)), for: Data(request.utf8)))
        expect(try call(["op": "clear"])["ok"] as? Bool == true)
        expect(memory.item == nil && memory.operations.last == "delete")
        expect(frameChecks == 7)
        expect(legacy.item == legacyItem && legacy.operations.isEmpty)

        let clear = try json(["op": "clear"])
        let frameCases = badPeers + [makePeer(version: 8), makePeer(build: "11")]
        for invalid in frameCases {
            let admitted = policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                                         verifyHelper: yes, verifyPeer: yes, openBackend: openMemory)!
            _ = try call(["op": "prepare"], connection: admitted)
            let view = memory.item
            let before = memory.operations
            expect(admitted.handle(clear, peer: invalid, parentPID: pid, verifyPeer: yes) == nil)
            expect(memory.item == view && memory.operations == before)
            memory.item = nil
        }
        for (parent, proof) in [(pid + 1, yes), (pid, no)] {
            let admitted = policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                                         verifyHelper: yes, verifyPeer: yes, openBackend: openMemory)!
            _ = try call(["op": "prepare"], connection: admitted)
            let view = memory.item
            let before = memory.operations
            expect(admitted.handle(clear, peer: makePeer(), parentPID: parent, verifyPeer: proof) == nil)
            expect(memory.item == view && memory.operations == before)
            memory.item = nil
        }
        expect(legacy.item == legacyItem && legacy.operations.isEmpty)

        // A system-managed entry can omit its app list. Explicit lists still
        // follow helper-only custody, and every entry needs a zero prompt selector.
        for tag in ["ACLAuthorizationIntegrity", "ACLAuthorizationPartitionID"] {
            for apps: [Bool]? in [nil, [], [true], [false], [true, false]] {
                for prompt: UInt16 in [0, 1] {
                    let metadata = KHACLEntry(authorizations: [tag], apps: apps, prompt: prompt)
                    let mayKeep = prompt == 0 && !(apps?.contains(false) ?? false)
                    expect(KHAccessPolicy.systemMetadataCanBeKept(metadata) == mayKeep)
                    expect(KHAccessPolicy.needsRestriction(metadata) == !mayKeep)
                    let access = KHStoredAccess(entries: validEntries + [metadata], partitions: validAccess.partitions)
                    expect(KHAccessPolicy.storedViolations(access, selfPartition: "teamid:" + team).isEmpty == mayKeep)
                }
            }
        }

        let unsafeEntries = [
            KHACLEntry(authorizations: ["ACLAuthorizationDecrypt"], apps: nil, prompt: 0),
            KHACLEntry(authorizations: ["ACLAuthorizationDecrypt"], apps: [true, false], prompt: 0),
            KHACLEntry(authorizations: ["ACLAuthorizationDecrypt"], apps: [true], prompt: 1),
        ]
        var invalidAccess = [
            legacyAccess,
            KHStoredAccess(entries: validEntries, partitions: ["teamid:\(otherTeam)"]),
            KHStoredAccess(entries: validEntries, partitions: ["teamid:\(team)", legacyAccess.partitions![0]]),
            KHStoredAccess(entries: validEntries, partitions: nil),
        ]
        invalidAccess += unsafeEntries.map {
            KHStoredAccess(entries: [$0] + Array(validEntries.dropFirst()), partitions: validAccess.partitions)
        }
        for entry in [KHACLEntry(authorizations: ["ACLAuthorizationIntegrity"], apps: [false], prompt: 0),
                      KHACLEntry(authorizations: ["ACLAuthorizationPartitionID"], apps: nil, prompt: 1)] {
            invalidAccess.append(KHStoredAccess(entries: validEntries + [entry], partitions: validAccess.partitions))
        }
        for tag in ["ACLAuthorizationDecrypt", "ACLAuthorizationExportClear", "ACLAuthorizationEncrypt"] {
            let additional = KHACLEntry(authorizations: [tag], apps: nil, prompt: 0)
            let access = KHStoredAccess(entries: validEntries + [additional], partitions: validAccess.partitions)
            expect(KHAccessPolicy.needsRestriction(additional))
            expect(!KHAccessPolicy.storedViolations(access, selfPartition: "teamid:" + team).isEmpty)
            invalidAccess.append(access)
        }
        for access in invalidAccess {
            let slot = V4MemoryBackend(addAccess: access)
            let admitted = policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                                         verifyHelper: yes, verifyPeer: yes, openBackend: { _, _ in slot })!
            let failed = try call(["op": "prepare"], connection: admitted)
            expect(failed["ok"] as? Bool == false && failed["error"] as? String == "unavailable")
            expect(slot.item == nil && slot.operations == ["read", "delete", "add", "access", "delete"])
        }

        let swapped = V4MemoryBackend(addAccess: validAccess)
        let admitted = policy.admitConnection(ownerUID: uid, parentPID: pid, helper: makeHelper(), peer: makePeer(),
                                     verifyHelper: yes, verifyPeer: yes, openBackend: { _, _ in swapped })!
        let swappedPublic = try call(["op": "prepare"], connection: admitted)["publicKey"] as! String
        expect(try call(["op": "sign", "message": registration(swappedPublic).canonical],
                        connection: admitted)["signature"] != nil)
        swapped.item!.access = legacyAccess
        let beforeBind = swapped.item
        swapped.operations = []
        expect(try call(["op": "bind", "sessionId": session], connection: admitted)["error"] as? String == "unavailable")
        expect(swapped.item == beforeBind && swapped.operations == ["access"])

        expect(legacy.item == legacyItem && legacy.operations.isEmpty)
        print("KeyHelperV4MemoryTests: \(checks) checks passed")
    }
}
