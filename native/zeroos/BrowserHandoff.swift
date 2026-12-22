import AppKit
import CoreGraphics
import os

struct BrowserLaunchObservation {
    var terminated:Bool
    var finished:Bool
    var windows:[Int]
}

/// Serializes one user Open intent. Prepare the default browser before minting
/// the short-lived entry; deliver it once, with LaunchServices acknowledgement.
@MainActor final class BrowserHandoff {
    private let prepare:() async throws -> URL
    private let deliver:(URL,URL) async throws -> Void
    private let canDeliver:()->Bool
    private static let eventLog=Logger(subsystem:"arpa.home.zeroos.controller",category:"open")
    private(set) var opening=false
    private(set) var error:String?
    var onChange:(()->Void)?
    init(prepare:@escaping () async throws -> URL,canDeliver:@escaping ()->Bool={true},deliver:@escaping (URL,URL) async throws -> Void) {
        self.prepare=prepare;self.canDeliver=canDeliver;self.deliver=deliver
    }
    func open(entry:() async -> URL?) async {
        guard !opening else{return}
        opening=true;error=nil;onChange?()
        defer{opening=false;onChange?()}
        do {
            let browser=try await prepare()
            try Task.checkCancellation()
            Self.eventLog.notice("Browser prepared")
            let entryURL=await entry()
            try Task.checkCancellation()
            guard let url=entryURL else {
                self.error="zeroOS isn't ready to open yet. Try Open zeroOS again in a moment."
                return
            }
            guard canDeliver() else{throw Failure.unavailable}
            try await deliver(url,browser)
            Self.eventLog.notice("Entry delivered")
        } catch {
            // OS errors may embed the private entry URL. Never display/log them.
            guard !Task.isCancelled else{return}
            self.error="The browser could not confirm opening zeroOS. Try Open zeroOS again."
        }
    }
    static func waitForColdLaunch(observe:()->BrowserLaunchObservation,
                                  now:()->TimeInterval={ProcessInfo.processInfo.systemUptime},
                                  pause:() async throws -> Void={try await Task.sleep(nanoseconds:100_000_000)}) async throws {
        let deadline=now()+12
        var previous:[Int]=[],stableSince:TimeInterval?
        while true {
            try Task.checkCancellation()
            let state=observe(),time=now()
            guard !state.terminated else{throw Failure.unavailable}
            if state.finished && !state.windows.isEmpty {
                if state.windows != previous || stableSince == nil {previous=state.windows;stableSince=time}
                if let stableSince,time-stableSince>=1 {return}
            } else {previous=[];stableSince=nil}
            // Window metadata cannot prove browser restoration complete. A browser
            // with no observable windows retains the original once-only delivery.
            if time>=deadline {return}
            try await pause()
        }
    }
    static func system()->BrowserHandoff {
        #if ZEROOS_PREVIEW
        return previewSystem()
        #else
        var preparedApp:NSRunningApplication?
        return BrowserHandoff(prepare:{
            preparedApp=nil
            let workspace=NSWorkspace.shared
            guard let browser=workspace.urlForApplication(toOpen:URL(string:"http://127.0.0.1:8080/")!) else{throw Failure.unavailable}
            let warmPID=workspace.runningApplications.first {
                !$0.isTerminated && $0.isFinishedLaunching && $0.bundleURL?.standardizedFileURL == browser.standardizedFileURL
            }?.processIdentifier
            let options=NSWorkspace.OpenConfiguration();options.activates=false;options.createsNewApplicationInstance=false
            let app=try await workspace.openApplication(at:browser,configuration:options)
            if warmPID != app.processIdentifier {
                try await waitForColdLaunch(observe:{
                    BrowserLaunchObservation(terminated:app.isTerminated,finished:app.isFinishedLaunching,windows:normalWindows(for:app.processIdentifier))
                })
            }
            try Task.checkCancellation()
            guard !app.isTerminated else{throw Failure.unavailable}
            preparedApp=app
            return browser
        },canDeliver:{preparedApp?.isTerminated == false},deliver:{url,browser in
            let options=NSWorkspace.OpenConfiguration();options.activates=true;options.createsNewApplicationInstance=false
            _ = try await NSWorkspace.shared.open([url],withApplicationAt:browser,configuration:options)
        })
        #endif
    }
    #if ZEROOS_PREVIEW
    private static func previewSystem()->BrowserHandoff {
        var directory:URL?
        return BrowserHandoff(prepare:{
            guard PreviewProfile.packagePermitted(),QualificationGuard.permitted(),
                  let browser=NSWorkspace.shared.urlForApplication(withBundleIdentifier:"com.google.Chrome") else{throw Failure.unavailable}
            directory=try PreviewBrowserProfile.prepare(in:QualificationGuard.configurationDirectory.deletingLastPathComponent())
            return browser
        },deliver:{url,browser in
            guard PreviewProfile.packagePermitted(),let directory,
                  try PreviewBrowserProfile.prepare(in:directory.deletingLastPathComponent())==directory else{throw Failure.unavailable}
            let options=NSWorkspace.OpenConfiguration();options.activates=true;options.createsNewApplicationInstance=true
            options.arguments=["--user-data-dir="+directory.path,"--no-first-run","--no-default-browser-check",url.absoluteString]
            _ = try await NSWorkspace.shared.openApplication(at:browser,configuration:options)
        })
    }
    #endif
    private static func normalWindows(for pid:pid_t)->[Int] {
        // Read IDs and geometry only: no window titles/images or permission prompt.
        guard let rows=CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] else{return []}
        return rows.compactMap { row -> Int? in
            guard row[kCGWindowOwnerPID as String] as? Int32 == pid,
                  row[kCGWindowLayer as String] as? Int == 0,
                  let id=row[kCGWindowNumber as String] as? Int,
                  let bounds=row[kCGWindowBounds as String] as? [String:Any],
                  let width=bounds["Width"] as? Double,let height=bounds["Height"] as? Double,
                  width>100,height>100 else{return nil}
            return id
        }.sorted()
    }
    private enum Failure:Error {case unavailable}
}
