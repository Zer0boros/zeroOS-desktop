import Darwin
import Foundation

/// zer0-key-helper: spawned only by ZER0 with one end of a socketpair as fd 3.
/// No arguments, no TCP, no paths, no exec. Exits on EOF, on any framing error, or when the
/// peer is not a pinned, validly signed ZER0 of this user (checked per connection and per request).
let channel: Int32 = 3

func readExactly(_ count: Int) -> Data? {
    var buffer = [UInt8](repeating: 0, count: count), offset = 0
    while offset < count {
        let n = buffer.withUnsafeMutableBytes { read(channel, $0.baseAddress! + offset, count - offset) }
        if n > 0 { offset += n } else if n < 0 && errno == EINTR { continue } else { return nil }
    }
    return Data(buffer)
}

func writeAll(_ data: Data) -> Bool {
    var offset = 0
    while offset < data.count {
        let n = data.withUnsafeBytes { write(channel, $0.baseAddress! + offset, data.count - offset) }
        if n > 0 { offset += n } else if n < 0 && errno == EINTR { continue } else { return false }
    }
    return true
}

signal(SIGPIPE, SIG_IGN)
umask(0o077)
if let account = getpwuid(getuid()) { setenv("HOME", account.pointee.pw_dir, 1) }
// The helper never spawns anything; fd 3 is still marked close-on-exec after the checks.
guard CommandLine.arguments.count == 1, KHPeer.isLocalStream(channel), KHKeychainBackend.disableInteraction(),
      let identity = KHPeer.selfIdentity(), let partition = KHConstants.partition(identity: identity),
      let peer = KHPeer.verify(channel, pin: nil) else { exit(77) }
_ = fcntl(channel, F_SETFD, FD_CLOEXEC)
// W1: every key write is delete + add + stored-access/partition check against this helper's own cdhash.
guard let engine = KHConnectionAdmission.engine(account: peer.account, identity: identity, backend: {KHKeychainBackend(account:$0)}) else {exit(77)}
guard let hello = try? JSONSerialization.data(withJSONObject: KHConstants.hello, options: [.sortedKeys]),
      writeAll(KHFrame.encode(hello)) else { exit(0) }
while let header = readExactly(4) {
    guard let length = KHFrame.length(header, max: KHConstants.maxFrame), let frame = readExactly(length) else { exit(65) }
    // Re-authenticate after every received frame: same live parent (pid + pidversion), same account.
    guard KHPeer.verify(channel, pin: peer) != nil else { exit(77) }
    guard writeAll(KHFrame.encode(engine.handle(frame))) else { exit(0) }
}
exit(0)
