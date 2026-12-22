import Darwin
import Foundation

#if ZEROOS_PREVIEW || !ZEROOS_KEY_HELPER_V4
#error("The official v4 process requires the dedicated official helper target.")
#endif

private let channel: Int32 = 3

private func localStream() -> Bool {
    var address = sockaddr_storage()
    var length = socklen_t(MemoryLayout<sockaddr_storage>.size)
    var type: Int32 = 0
    var typeLength = socklen_t(MemoryLayout<Int32>.size)
    guard getsockopt(channel, SOL_SOCKET, SO_TYPE, &type, &typeLength) == 0,
          type == SOCK_STREAM else { return false }
    let result = withUnsafeMutablePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getpeername(channel, $0, &length) }
    }
    return result == 0 && address.ss_family == sa_family_t(AF_UNIX)
}

private func readBytes(_ count: Int) -> Data? {
    var bytes = [UInt8](repeating: 0, count: count), offset = 0
    while offset < count {
        let n = bytes.withUnsafeMutableBytes { read(channel, $0.baseAddress! + offset, count - offset) }
        if n < 0 && errno == EINTR { continue }
        guard n > 0 else { return nil }
        offset += n
    }
    return Data(bytes)
}

private func receive() -> KHV4Process.Receive {
    guard let header = readBytes(4) else { return .eof }
    guard let length = KHFrame.length(header, max: KHConstants.maxFrame),
          let frame = readBytes(length) else { return .malformed }
    return .frame(frame)
}

private func send(_ payload: Data) -> Bool {
    let bytes = KHFrame.encode(payload)
    var offset = 0
    while offset < bytes.count {
        let n = bytes.withUnsafeBytes { write(channel, $0.baseAddress! + offset, bytes.count - offset) }
        if n < 0 && errno == EINTR { continue }
        guard n > 0 else { return false }
        offset += n
    }
    return true
}

signal(SIGPIPE, SIG_IGN)
umask(0o077)
guard CommandLine.arguments.count == 1, getuid() == geteuid(),
      localStream(), fcntl(channel, F_SETFD, FD_CLOEXEC) == 0, let account = getpwuid(getuid()),
      setenv("HOME", account.pointee.pw_dir, 1) == 0,
      KHV4ReleaseConfiguration.helperGeneration == 4,
      KHV4ReleaseConfiguration.helperIdentifier == KHV4BuildPolicy.helperIdentifier,
      let policy = KHV4BuildPolicy(teamID: KHV4ReleaseConfiguration.teamID,
                                  peerIdentifier: KHV4ReleaseConfiguration.peerIdentifier,
                                  minimumPeerBuild: KHV4ReleaseConfiguration.minimumPeerBuild),
      let helper = KHV4Native.helper(), KHKeychainBackend.disableInteraction() else { exit(77) }
exit(KHV4Process.serve(policy: policy, ownerUID: getuid(), parentPID: getppid, helper: helper,
                      observePeer: { KHV4Native.peer(channel) },
                      openBackend: { _, _ in KHKeychainBackend(officialV4: ()) }, receive: receive, send: send))
