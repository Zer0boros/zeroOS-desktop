import AppKit
import WebKit

@main @MainActor struct FileOpenPanelTests {
    static func main() {
        var checks = 0
        func expect(_ value: @autoclosure () -> Bool, _ message: String) { checks += 1; precondition(value(), message) }
        func trusted(ready: Bool = true, current: URL? = HostPolicy.entry, frame: URL? = HostPolicy.entry,
                     main: Bool = true, scheme: String = "http", host: String = "127.0.0.1", port: Int = 8090,
                     same: Bool = true) -> Bool {
            FileOpenPanelPolicy.allowed(documentReady: ready, currentURL: current, frameURL: frame,
                                        mainFrame: main, scheme: scheme, host: host, port: port, sameWebView: same)
        }
        expect(trusted(), "current exact main document may open a picker")
        expect(!trusted(ready: false), "unloaded document refused")
        expect(!trusted(main: false), "subframe refused")
        expect(!trusted(same: false), "other web view refused")
        expect(!trusted(frame: URL(string: "about:blank")), "generated frame refused")
        expect(!trusted(current: URL(string: "https://example.org")), "changed document refused")
        expect(!trusted(scheme: "file"), "opaque/file origin refused")
        expect(!trusted(port: 8787), "other local origin refused")

        let picker = FileOpenPanelSession()
        var delivered: [[URL]?] = [], cancelled = 0, refused = 0
        let first = picker.begin(cancelPanel: { cancelled += 1 }, completion: { delivered.append($0) })
        expect(first != nil, "first panel admitted")
        expect(picker.begin(cancelPanel: { cancelled += 100 }, completion: { _ in refused += 1 }) == nil, "second panel refused")
        expect(refused == 1 && delivered.isEmpty, "busy refusal completes once without disturbing first")
        let files = [URL(fileURLWithPath: "/tmp/one.md"), URL(fileURLWithPath: "/tmp/two.md")]
        picker.complete(first!, urls: files)
        picker.complete(first!, urls: nil)
        expect(delivered.count == 1 && delivered[0] == files && cancelled == 0, "multiple selection delivered exactly once")
        let second = picker.begin(cancelPanel: { cancelled += 1 }, completion: { delivered.append($0) })!
        picker.complete(second, urls: nil)
        expect(delivered.count == 2 && delivered[1] == nil, "Owner Cancel is inert and completes once")
        for _ in 0..<3 {
            let token = picker.begin(cancelPanel: { cancelled += 1 }, completion: { delivered.append($0) })!
            picker.invalidate()
            picker.complete(token, urls: files)
            expect(delivered.last! == nil, "close/navigation/termination invalidate once")
        }
        expect(cancelled == 3 && delivered.count == 5, "all invalidations dismiss only their own panel")
        print("Native file-open policy/session: \(checks) assertions PASS; no visible GUI or services.")
    }
}
