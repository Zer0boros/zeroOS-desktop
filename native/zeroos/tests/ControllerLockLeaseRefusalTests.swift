import Darwin
import Foundation

@main struct ControllerLockLeaseRefusalTests {
    enum TestFailure: Error { case unexpectedResult }

    private static func offeredCopies(of fd: Int32) throws -> [Int32] {
        var copies: [Int32] = []
        for _ in 0..<3 {
            let copy = fcntl(fd, F_DUPFD_CLOEXEC, 3)
            guard copy >= 3 else {
                copies.forEach { _ = Darwin.close($0) }
                throw TestFailure.unexpectedResult
            }
            copies.append(copy)
        }
        return copies
    }

    private static func verifyClosed(_ descriptors: [Int32], channel: Int32, original: Int32) throws {
        guard descriptors.allSatisfy({ fcntl($0, F_GETFD) == -1 && errno == EBADF }),
              fcntl(channel, F_GETFD) >= 0, fcntl(original, F_GETFD) >= 0 else {
            throw TestFailure.unexpectedResult
        }
    }

    static func main() throws {
        var sockets: [Int32] = [-1, -1]
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &sockets) == 0 else { throw TestFailure.unexpectedResult }
        defer { sockets.forEach { _ = Darwin.close($0) } }
        let channel = sockets[0], original = sockets[1]
        // This socket's peer is this process and cannot authenticate as an installer.
        let issuer: pid_t = getpid() == 2 ? 3 : 2
        let pin = Data(repeating: 0, count: 20)
        let copies = try offeredCopies(of: original)
        let offer = copies.map { ControllerLockLease.Lock(path: "/unreachable-test-lock", descriptor: $0) }
        do {
            _ = try ControllerLockLease(adopting: offer, channel: channel, installerPID: issuer, installerCDHash: pin)
            throw TestFailure.unexpectedResult
        } catch ControllerLockLeaseError.installerMismatch {
            try verifyClosed(copies, channel: channel, original: original)
        }

        let duplicates = try offeredCopies(of: original)
        let malformed = (duplicates + [duplicates[0], channel]).map {
            ControllerLockLease.Lock(path: "/unreachable-test-lock", descriptor: $0)
        }
        do {
            _ = try ControllerLockLease(adopting: malformed, channel: channel, installerPID: issuer, installerCDHash: pin)
            throw TestFailure.unexpectedResult
        } catch ControllerLockLeaseError.refused {
            try verifyClosed(duplicates, channel: channel, original: original)
        }
        print("Issuer and malformed-offer refusals closed the offered descriptors in the same process.")
    }
}
