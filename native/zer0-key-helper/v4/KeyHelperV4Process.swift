import Foundation

/// A snapshot and its strict requirement check share the same retained live code reference.
struct KHV4Observed<Value> {
    let value: Value
    let satisfies: (String) -> Bool
}

enum KHV4Process {
    enum Receive {
        case frame(Data), eof, malformed
    }

    static func serve(policy: KHV4BuildPolicy, ownerUID: UInt32, parentPID: () -> Int32,
                      helper: KHV4Observed<KHV4HelperObservation>, observePeer: () -> KHV4Observed<KHV4PeerObservation>?,
                      openBackend: (String, String) -> KHItemBackend,
                      receive: () -> Receive, send: (Data) -> Bool) -> Int32 {
        guard let first = observePeer(),
              let connection = policy.admitConnection(ownerUID: ownerUID, parentPID: parentPID(),
                    helper: helper.value, peer: first.value, verifyHelper: helper.satisfies,
                    verifyPeer: first.satisfies, openBackend: openBackend) else { return 77 }
        let hello: [String: Any] = ["hello": KHV4BuildPolicy.helperIdentifier, "helperVersion": 4, "v": 1]
        guard let greeting = try? JSONSerialization.data(withJSONObject: hello, options: [.sortedKeys]),
              send(greeting) else { return 0 }
        while true {
            switch receive() {
            case .eof: return 0
            case .malformed: return 65
            case .frame(let frame):
                guard let peer = observePeer(),
                      let reply = connection.handle(frame, peer: peer.value, parentPID: parentPID(),
                                                    verifyPeer: peer.satisfies) else { return 77 }
                guard send(reply) else { return 0 }
            }
        }
    }
}
