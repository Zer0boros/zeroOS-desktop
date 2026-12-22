import Foundation

@main struct CodingDeveloperToolsTests {
    @MainActor private static var checksRun = 0

    @MainActor static func main() async {
        let missing = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let selected = Data("/Applications/Developer Fixture.app/Contents/Developer\n".utf8)
        expect(CodingDeveloperTools.probeArguments == ["-p"], "fixed selection read")
        expect(CodingDeveloperTools.installArguments == ["--install"], "one fixed Apple request")
        expect(CodingDeveloperTools.environment == ["PATH":"/usr/bin:/bin", "LANG":"C", "LC_ALL":"C"], "closed environment")
        func classify(_ code: Int32, _ out: Data, _ error: Data, exists: Bool = false) -> CodingToolsObservation {
            CodingDeveloperTools.classify(status: code, stdout: out, stderr: error) { candidate in
                expect(candidate.hasSuffix("/usr/bin/git") && candidate != "/usr/bin/git", "exact developer Git")
                return exists
            }
        }
        expect(classify(2, Data(), missing) == .missing, "confirmed absence")
        expect(classify(1, Data(), missing) == .unavailable, "unrelated exit holds")
        expect(classify(2, Data(), Data("not readable".utf8)) == .unavailable, "unknown stderr holds")
        expect(classify(2, selected, missing) == .unavailable, "ambiguous result holds")
        expect(classify(0, selected, Data(), exists: true) == .ready, "verified path")
        expect(classify(0, selected, Data()) == .unavailable, "unusable executable holds")
        for value in ["relative/Developer\n", "/\n", "/a/../Developer\n", "/a\n/b\n"] {
            expect(classify(0, Data(value.utf8), Data(), exists: true) == .unavailable, "malformed path holds")
        }
        expect(classify(0, Data([0xff, 0x0a]), Data()) == .unavailable, "bad UTF-8 holds")
        let tooLong = Data(repeating: 0x61, count: 4097)
        expect(classify(0, tooLong, Data(), exists: true) == .unavailable, "oversized stdout holds")
        expect(classify(2, Data(), missing + tooLong) == .unavailable, "oversized diagnostic holds")
        var observed: [CodingToolsObservation] = [.missing, .ready, .missing, .unavailable, .missing, .missing]
        var launches = 0
        let control = CodingDeveloperTools(check: { observed.removeFirst() }, requestAppleInstall: { launches += 1; return true })
        expect(await control.requestFromNativeButton() == .ignored, "unoffered click ignored")
        expect(await control.onNativeCodingEntry() == .missing, "native entry observes missing tools")
        expect(await control.requestFromNativeButton() == .ready, "tools becoming ready cancels the request")
        expect(await control.onNativeCodingEntry() == .missing, "native entry probes anew")
        expect(await control.requestFromNativeButton() == .unavailable, "unknown recheck cancels the request")
        expect(await control.onNativeCodingEntry() == .missing, "native entry rechecks after uncertainty")
        expect(await control.requestFromNativeButton() == .requested, "one Apple request")
        expect(await control.requestFromNativeButton() == .ignored, "offer consumed")
        expect(launches == 1 && observed.isEmpty, "only the single explicit reverified action executed")

        var resume: CheckedContinuation<CodingToolsObservation, Never>?
        var checks = 0
        var concurrentLaunches = 0
        let concurrent = CodingDeveloperTools(check: {
            checks += 1
            if checks == 1 { return .missing }
            return await withCheckedContinuation { resume = $0 }
        }, requestAppleInstall: { concurrentLaunches += 1; return true })
        expect(await concurrent.onNativeCodingEntry() == .missing, "one native offer")
        let first = Task { await concurrent.requestFromNativeButton() }
        while resume == nil { await Task.yield() }
        expect(await concurrent.requestFromNativeButton() == .ignored, "second click cannot join or relaunch")
        expect(await concurrent.onNativeCodingEntry() == nil, "another window cannot replace in-flight action")
        resume?.resume(returning: .missing)
        expect(await first.value == .requested && concurrentLaunches == 1, "original click launches exactly once")
        let dismissible = CodingDeveloperTools(check: { .missing }, requestAppleInstall: { false })
        expect(await dismissible.onNativeCodingEntry() == .missing, "offer can be dismissed")
        dismissible.dismissNativeOffer()
        expect(await dismissible.requestFromNativeButton() == .ignored, "dismissal consumes offer")
        expect(await dismissible.onNativeCodingEntry() == .missing, "fresh native entry can re-offer")
        expect(await dismissible.requestFromNativeButton() == .unavailable, "Apple request failure never claims success")

        var late: CheckedContinuation<CodingToolsObservation, Never>?
        let closing = CodingDeveloperTools(check: { await withCheckedContinuation { late = $0 } },
                                           requestAppleInstall: { fatalError("no click authorized") })
        let original = Task { await closing.onNativeCodingEntry() }
        while late == nil { await Task.yield() }
        closing.dismissNativeOffer()
        expect(await closing.onNativeCodingEntry() == nil, "no overlapping probe after dismissal")
        late?.resume(returning: .missing)
        expect(await original.value == nil, "a dismissed surface does not receive a late offer")
        expect(await closing.requestFromNativeButton() == .ignored, "no late request authority")
        print("Native Coding developer tools policy PASS (\(checksRun) assertions)")
    }

    @MainActor static func expect(_ condition: Bool, _ message: String) {
        precondition(condition, message)
        checksRun += 1
    }
}
