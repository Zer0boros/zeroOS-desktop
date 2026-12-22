import Darwin
import Foundation

enum CodingToolsObservation: Equatable {
    case ready, missing, unavailable
}

enum CodingToolsRequest: Equatable {
    case ignored, ready, unavailable, requested
}

/// A single app-owned controller is shared by the native Coding windows.
@MainActor final class CodingDeveloperTools {
    private enum Phase {
        case idle, checking, discarding, offered, requesting
    }

    nonisolated static let executable = "/usr/bin/xcode-select"
    nonisolated static let probeArguments = ["-p"]
    nonisolated static let installArguments = ["--install"]
    nonisolated static let environment = ["PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"]
    private nonisolated static let limit = 4096
    private var phase = Phase.idle
    private let check: () async -> CodingToolsObservation
    private let requestAppleInstall: () async -> Bool

    init(check: @escaping () async -> CodingToolsObservation, requestAppleInstall: @escaping () async -> Bool) {
        self.check = check
        self.requestAppleInstall = requestAppleInstall
    }

    convenience init() {
        self.init(check: { await Task.detached { Self.probe() }.value },
                  requestAppleInstall: { await Task.detached { Self.launch() }.value })
    }

    func onNativeCodingEntry() async -> CodingToolsObservation? {
        guard phase == .idle || phase == .offered else { return nil }
        phase = .checking
        let observation = await check()
        if phase == .discarding {
            phase = .idle
            return nil
        }
        phase = observation == .missing ? .offered : .idle
        return observation
    }

    func dismissNativeOffer() {
        switch phase {
        case .checking: phase = .discarding
        case .offered: phase = .idle
        default: break
        }
    }

    func requestFromNativeButton() async -> CodingToolsRequest {
        guard phase == .offered else { return .ignored }
        phase = .requesting
        defer { phase = .idle }
        switch await check() {
        case .ready: return .ready
        case .unavailable: return .unavailable
        case .missing: return await requestAppleInstall() ? .requested : .unavailable
        }
    }

    nonisolated static func classify(status: Int32, stdout: Data, stderr: Data,
                                      hasExecutable: (String) -> Bool) -> CodingToolsObservation {
        guard stdout.count <= limit, stderr.count <= limit,
              var selection = String(data: stdout, encoding: .utf8),
              let diagnostic = String(data: stderr, encoding: .utf8) else { return .unavailable }
        if status != 0 {
            return status == 2 && selection.isEmpty &&
                diagnostic.split(separator: "\n", omittingEmptySubsequences: false).first?
                    .hasPrefix("xcode-select: error: Unable to get active developer directory.") == true ? .missing : .unavailable
        }
        if selection.hasSuffix("\n") { selection.removeLast() }
        guard selection.hasPrefix("/"), selection != "/",
              selection.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) && $0.value != 0xfffd }),
              URL(fileURLWithPath: selection).standardizedFileURL.path == selection else { return .unavailable }
        let directory = URL(fileURLWithPath: selection).resolvingSymlinksInPath()
        guard directory.path != "/" else { return .unavailable }
        return hasExecutable(directory.appendingPathComponent("usr/bin/git").path) ? .ready : .unavailable
    }

    private nonisolated static func process(arguments: [String]) -> Process {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: executable)
        task.arguments = arguments
        task.environment = environment
        task.standardInput = FileHandle.nullDevice
        return task
    }

    private nonisolated static func probe() -> CodingToolsObservation {
        let task = process(arguments: probeArguments)
        let stdout = Pipe(), stderr = Pipe()
        let input = [stdout.fileHandleForReading, stderr.fileHandleForReading]
        defer { for pipe in input { try? pipe.close() } }
        for pipe in input {
            let fd = pipe.fileDescriptor
            let flags = fcntl(fd, F_GETFL)
            guard flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 else { return .unavailable }
        }
        task.standardOutput = stdout
        task.standardError = stderr
        do { try task.run() } catch { return .unavailable }
        try? stdout.fileHandleForWriting.close()
        try? stderr.fileHandleForWriting.close()
        defer { if task.isRunning { task.terminate() } }
        let deadline = DispatchTime.now() + .seconds(5)
        var output = [Data(), Data()]
        repeat {
            // Snapshot process completion before draining so the final drain includes both streams.
            let hasExited = !task.isRunning
            for index in input.indices {
                guard drain(input[index].fileDescriptor, into: &output[index]) else { return .unavailable }
            }
            if hasExited {
                guard task.terminationReason == .exit else { return .unavailable }
                return classify(status: task.terminationStatus, stdout: output[0], stderr: output[1]) { name in
                    let url = URL(fileURLWithPath: name)
                    let attributes = try? url.resourceValues(forKeys: [.isRegularFileKey])
                    return url.resolvingSymlinksInPath().path == name && attributes?.isRegularFile == true &&
                        FileManager.default.isExecutableFile(atPath: name)
                }
            }
            Thread.sleep(forTimeInterval: 0.01)
        } while DispatchTime.now() < deadline
        return .unavailable
    }

    private nonisolated static func drain(_ descriptor: Int32, into output: inout Data) -> Bool {
        var buffer = [UInt8](repeating: 0, count: 1024)
        while output.count <= limit {
            let count = buffer.withUnsafeMutableBytes { bytes in
                Darwin.read(descriptor, bytes.baseAddress, min(bytes.count, limit - output.count + 1))
            }
            if count == 0 { return true }
            if count < 0 { return errno == EAGAIN || errno == EWOULDBLOCK }
            output.append(contentsOf: buffer.prefix(count))
        }
        return false
    }

    private nonisolated static func launch() -> Bool {
        let task = process(arguments: installArguments)
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        do { try task.run(); return true } catch { return false }
    }
}
