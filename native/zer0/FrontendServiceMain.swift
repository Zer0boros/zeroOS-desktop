import Foundation
import Darwin

/// The existing launcher private progress capability. Uptime never impersonates Node hrtime.
private struct FrontendProgress {
    let fd: Int32?, attempt: String?, binding: String?
    init() {
        let env = ProcessInfo.processInfo.environment
        fd = env["ZEROOS_STARTUP_PROGRESS_ROLE"] == "ui" ? env["ZEROOS_STARTUP_PROGRESS_FD"].flatMap(Int32.init) : nil
        attempt = env["ZEROOS_STARTUP_PROGRESS_ATTEMPT"]; binding = env["ZEROOS_STARTUP_PROGRESS_BINDING"]
    }
    func emit(_ event: String, sequence: Int) {
        guard let fd, let attempt, let binding else { return }
        let pid = getpid()
        let record: [String: Any] = ["v": 1, "attempt": attempt, "binding": binding, "role": "ui", "pid": pid, "parent_pid": getppid(), "sequence": sequence, "event": event, "clock_domain": "swift.uptime:\(pid)", "monotonic_ns": String(DispatchTime.now().uptimeNanoseconds)]
        guard var bytes = try? JSONSerialization.data(withJSONObject: record), bytes.count < 512 else { return }
        bytes.append(10)
        _ = bytes.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
    }
}
@main struct FrontendServiceMain {
    static func main() {
        do {
            let args = CommandLine.arguments
            let checkStartup = args.count == 6 && args.last == "--check-startup"
            guard (args.count == 5 || checkStartup), args[1] == "--manifest", args[3] == "--digest" else { throw FrontendError.invalidInvocation }
            let progress = FrontendProgress(); progress.emit("native_entry", sequence: 0)
            let resources = try FrontendResources(manifest: URL(fileURLWithPath: args[2]), expectedDigest: args[4])
            progress.emit("resources_verified", sequence: 1)
            let server = FrontendServer(resources: resources)
            if checkStartup {
                try server.checkStartup()
                print(args[4])
            } else {
                try server.run { progress.emit("static_listening", sequence: 2) }
            }
        } catch {
            FileHandle.standardError.write(Data("Frontend unavailable: \(error). No existing service changed.\n".utf8))
            exit(1)
        }
    }
}
