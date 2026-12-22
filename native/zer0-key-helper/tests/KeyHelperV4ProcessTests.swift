import Foundation

private final class EmptyV4TestBackend: KHItemBackend {
    var reads = 0
    func copyData() -> (KHItemStatus, Data?) { reads += 1; return (.notFound, nil) }
    func add(_ data: Data) -> KHItemStatus { fatalError("unexpected write") }
    func storedAccess() -> KHStoredAccess? { fatalError("unexpected access lookup") }
    func delete() -> KHItemStatus { fatalError("unexpected deletion") }
}

enum KHV4ProcessTests {
    static func run() throws {
        let config = KHV4BuildPolicy(teamID: "FIXTUREABC", peerIdentifier: "local.zeroos.zer0.development",
                                    minimumPeerBuild: "9")!
        let status = KHCodeStatus.valid | KHCodeStatus.runtime
        let helper = KHV4HelperObservation(identifier: KHV4BuildPolicy.helperIdentifier, teamID: config.teamID,
                                           status: status, cdhash: Data(repeating: 1, count: 20))
        let request = Data(#"{"op":"state"}"#.utf8)
        func scenario(builds: [String?], responses: [KHV4Process.Receive], helperApproved: Bool = true,
                      peerApproved: [Bool] = [true, true, true], parent: [Int32] = [25, 25, 25],
                      sendWorks: Bool = true) -> (Int32, [String], [Data], Int) {
            var events: [String] = [], sent: [Data] = [], reads = responses, lookups = 0, parentIdx = 0
            let backend = EmptyV4TestBackend()
            let observedHelper = KHV4Observed(value: helper) { requirement in
                precondition(requirement == config.helperRequirement)
                events.append("helper"); return helperApproved
            }
            let end = KHV4Process.serve(policy: config, ownerUID: 501, parentPID: {
                defer { parentIdx += 1 }; return parent[parentIdx]
            }, helper: observedHelper, observePeer: {
                defer { lookups += 1 }
                guard let build = builds[lookups] else { events.append("unavailable"); return nil }
                let index = lookups
                let peer = KHV4PeerObservation(identifier: config.peerIdentifier, teamID: config.teamID,
                        status: status, sealedBuild: build, realUID: 501, effectiveUID: 501, pid: 25, pidVersion: 8)
                return KHV4Observed(value: peer) { requirement in
                    precondition(requirement == config.peerRequirement(sealedBuild: build))
                    events.append("peer"); return peerApproved[index]
                }
            }, openBackend: { service, account in
                precondition(service == "local.zeroos.zer0.pairing.helper.v4" && account == "zer0-production-v1")
                events.append("backend"); return backend
            }, receive: { reads.removeFirst() }, send: { sent.append($0); return sendWorks })
            return (end, events, sent, backend.reads)
        }
        let good = scenario(builds: ["10", "10", "10"], responses: [.frame(request), .frame(request), .eof])
        precondition(good.0 == 0 && good.1 == ["helper", "peer", "backend", "peer", "peer"])
        precondition(good.2.count == 3 && good.3 == 2)
        let hello = try JSONSerialization.jsonObject(with: good.2[0]) as! NSDictionary
        precondition(hello.isEqual(to: ["hello": KHV4BuildPolicy.helperIdentifier, "helperVersion": 4, "v": 1]))
        let equal = scenario(builds: ["9"], responses: [.eof]); precondition(equal.0 == 0 && equal.2.count == 1)
        let below = scenario(builds: ["8"], responses: []); precondition(below.0 == 77 && below.1 == ["helper"])
        let selfDenied = scenario(builds: ["9"], responses: [], helperApproved: false)
        precondition(selfDenied.0 == 77 && selfDenied.1 == ["helper"] && selfDenied.2.isEmpty)
        let startDenied = scenario(builds: ["9"], responses: [], peerApproved: [false])
        precondition(startDenied.0 == 77 && startDenied.1 == ["helper", "peer"] && startDenied.2.isEmpty)
        let missing = scenario(builds: [nil], responses: []); precondition(missing.0 == 77 && missing.2.isEmpty)
        let laterDenied = scenario(builds: ["9", "9"], responses: [.frame(request)], peerApproved: [true, false])
        precondition(laterDenied.0 == 77 && laterDenied.2.count == 1 && laterDenied.3 == 0)
        let missingLater = scenario(builds: ["9", nil], responses: [.frame(request)])
        precondition(missingLater.0 == 77 && missingLater.2.count == 1 && missingLater.3 == 0)
        let changedParent = scenario(builds: ["9", "9"], responses: [.frame(request)], parent: [25, 26])
        precondition(changedParent.0 == 77 && changedParent.2.count == 1 && changedParent.3 == 0)
        let changedBuild = scenario(builds: ["9", "10"], responses: [.frame(request)])
        precondition(changedBuild.0 == 77 && changedBuild.1 == ["helper", "peer", "backend"] && changedBuild.3 == 0)
        let framing = scenario(builds: ["9"], responses: [.malformed]); precondition(framing.0 == 65 && framing.3 == 0)
        let disconnected = scenario(builds: ["9"], responses: [], sendWorks: false)
        precondition(disconnected.0 == 0 && disconnected.3 == 0)
        print("v4 process contract passed")
    }
}
