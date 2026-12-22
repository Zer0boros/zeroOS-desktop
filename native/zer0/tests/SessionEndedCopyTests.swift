import Foundation

// F2 v2: the native Local services panel keeps its Reconnect action and states the ended session accurately.
@main struct SessionEndedCopyTests {
    static func main() {
        var checks = 0
        func expect(_ ok: @autoclosure () -> Bool, _ message: String) { checks += 1; if !ok() { print(message); exit(1) } }
        var body: [String: Any] = ["version": 1, "attempt": 2, "status": "offline", "stage": "session", "backend": "unavailable", "session": "failed", "lifecycle": "off", "model": "unknown", "product": "unknown", "code": "AUTHORITY_DENIED", "httpStatus": 401, "elapsedSeconds": 1]
        let ended = ServicesSummary.make(startup: StartupAttempt(), connection: ConnectionProjection(body)!, now: 0)
        expect(ended.error == "The session ended or needs reconnecting. Choose Reconnect.", "ended session names the panel's Reconnect")
        expect(!(ended.error ?? "").lowercased().contains("refused") && !(ended.error ?? "").lowercased().contains("restart"), "no unproven cause")
        var available = StartupAttempt()
        available.begin("reconnect", now: 0, webAttempt: 0)
        available.finish(.apiAvailable, now: 1)
        for startup in [available, StartupAttempt()] {
            let waiting = ServicesSummary.make(startup: startup, connection: nil, now: 1, frontend: .compatible)
            expect(!waiting.detail.contains("Start zeroOS"), "a compatible page awaiting pairing is not proof that zeroOS is off")
            expect(waiting.detail.contains("pairing") && waiting.detail.contains("Reconnect"), "preserve pairing instructions")
            expect(waiting.title != "Connected to zeroOS" && !waiting.detail.contains("Clear client"), "never infer proof of access or refusal")
        }
        let offlineStart = ServicesSummary.make(startup: StartupAttempt(), connection: nil, now: 1, frontend: .unavailable)
        expect(offlineStart.detail.contains("Start zeroOS"), "no backend or frontend observation keeps the startup guidance")
        body["code"] = "OFFLINE"
        let offline = ServicesSummary.make(startup: StartupAttempt(), connection: ConnectionProjection(body)!, now: 0)
        expect(offline.error == "The connection read failed. Reconnect to verify current availability.", "transport copy unchanged")
        print("Session-ended copy: \(checks) assertions PASS")
    }
}
