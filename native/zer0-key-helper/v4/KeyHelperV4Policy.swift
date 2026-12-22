import Foundation

#if !ZEROOS_KEY_HELPER_V4
#error("The v4 helper requires its v4 access policy.")
#endif

/// The native adapter binds each observation and its requirement check to the same running code.
struct KHV4HelperObservation {
    let identifier: String
    let teamID: String
    let status: UInt32
    let cdhash: Data
}

struct KHV4PeerObservation {
    let identifier: String
    let teamID: String
    let status: UInt32
    let sealedBuild: String
    let realUID: UInt32
    let effectiveUID: UInt32
    let pid: Int32
    let pidVersion: Int32
}

/// Fixed v4 namespace with independently supplied signing and peer-build
/// inputs. Both the native event loop and the memory fixtures use this policy.
struct KHV4BuildPolicy {
    static let helperIdentifier = "local.zeroos.zer0.keyhelper"
    static let service = "local.zeroos.zer0.pairing.helper.v4"
    static let account = "zer0-production-v1"

    let teamID: String
    let peerIdentifier: String
    let minimumPeerBuild: Int

    init?(teamID: String, peerIdentifier: String, minimumPeerBuild: String) {
        guard teamID.utf8.count == 10,
              teamID.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) }),
              peerIdentifier == "local.zeroos.zer0.development",
              let floor = Self.buildNumber(minimumPeerBuild) else { return nil }
        self.teamID = teamID
        self.peerIdentifier = peerIdentifier
        self.minimumPeerBuild = floor
    }

    private static func buildNumber(_ value: String) -> Int? {
        let digits = value.utf8
        guard (1...9).contains(digits.count),
              let first = digits.first, (49...57).contains(first),
              digits.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return Int(value)
    }

    private func requirement(identifier: String) -> String {
        "identifier \"\(identifier)\" and anchor apple generic" +
            " and certificate 1[field.1.2.840.113635.100.6.2.6]" +
            " and certificate leaf[field.1.2.840.113635.100.6.1.13]" +
            " and certificate leaf[subject.OU] = \"\(teamID)\""
    }

    var helperRequirement: String { requirement(identifier: Self.helperIdentifier) }

    func peerRequirement(sealedBuild: String) -> String? {
        guard let build = Self.buildNumber(sealedBuild), build >= minimumPeerBuild else { return nil }
        return "(" + requirement(identifier: peerIdentifier) + ") and info[CFBundleVersion] = \"\(sealedBuild)\""
    }

    func helperIdentity(cdhash: Data) -> String? {
        guard cdhash.count == 20 else { return nil }
        return "4:" + cdhash.map { String(format: "%02x", $0) }.joined()
    }

    private static func trustedStatus(_ status: UInt32) -> Bool {
        let required = KHCodeStatus.valid | KHCodeStatus.runtime
        let forbidden = KHCodeStatus.debugged | KHCodeStatus.getTaskAllow
        return status & required == required && status & forbidden == 0
    }

    fileprivate func admits(_ peer: KHV4PeerObservation, ownerUID: UInt32, parentPID: Int32,
                            pinned: KHV4PeerObservation?, verifyPeer: (String) -> Bool) -> Bool {
        guard peer.identifier == peerIdentifier, peer.teamID == teamID,
              peer.realUID == ownerUID, peer.effectiveUID == ownerUID, Self.trustedStatus(peer.status),
              pinned == nil || pinned?.sealedBuild == peer.sealedBuild,
              KHPeerPolicy.samePeer(pid: peer.pid, pidVersion: peer.pidVersion, parent: parentPID,
                                    pinned: pinned.map { ($0.pid, $0.pidVersion) }),
              let requirement = peerRequirement(sealedBuild: peer.sealedBuild) else { return false }
        return verifyPeer(requirement)
    }

    func admitConnection(ownerUID: UInt32, parentPID: Int32, helper: KHV4HelperObservation,
                 peer: KHV4PeerObservation, verifyHelper: (String) -> Bool, verifyPeer: (String) -> Bool,
                 openBackend: (String, String) -> KHItemBackend) -> KHV4Connection? {
        guard helper.identifier == Self.helperIdentifier, helper.teamID == teamID,
              Self.trustedStatus(helper.status), let identity = helperIdentity(cdhash: helper.cdhash),
              verifyHelper(helperRequirement),
              admits(peer, ownerUID: ownerUID, parentPID: parentPID, pinned: nil, verifyPeer: verifyPeer) else { return nil }
        let backend = openBackend(Self.service, Self.account)
        let store = KHVerifiedStore(backend: backend, selfPartition: "teamid:" + teamID)
        return KHV4Connection(policy: self, ownerUID: ownerUID, pinned: peer,
                              engine: KHEngine(store: store, helperIdentity: identity))
    }
}

/// Recheck the live peer for every frame before asking the existing pairing
/// engine to read or mutate its one store. A nil response closes the channel.
final class KHV4Connection {
    private let policy: KHV4BuildPolicy
    private let ownerUID: UInt32
    private let pinned: KHV4PeerObservation
    private let engine: KHEngine

    fileprivate init(policy: KHV4BuildPolicy, ownerUID: UInt32, pinned: KHV4PeerObservation, engine: KHEngine) {
        self.policy = policy
        self.ownerUID = ownerUID
        self.pinned = pinned
        self.engine = engine
    }

    func handle(_ frame: Data, peer: KHV4PeerObservation, parentPID: Int32, verifyPeer: (String) -> Bool) -> Data? {
        guard policy.admits(peer, ownerUID: ownerUID, parentPID: parentPID, pinned: pinned,
                            verifyPeer: verifyPeer) else { return nil }
        return engine.handle(frame)
    }
}
