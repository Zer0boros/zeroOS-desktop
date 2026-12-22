import Foundation
// Owner t1945u/t1946u (build 69169): after Shutdown the controller briefly showed
// "Starting…" / "Getting zeroOS ready." (or "Ready to open" / "Backend API available")
// before "zeroOS is off". A stop that is under way or finished must read as shutting
// down or off, never as getting ready. Startup projections must stay unchanged.
@MainActor final class StopFixtureLauncher:ControllerLauncher {
    var isRunning=true;var exitCode:Int32?;var interrupts=0
    func requestGracefulStop(){interrupts+=1}
}
@main @MainActor struct ShutdownPresentationTests {
    static func main() async {
        var checks=0
        func expect(_ ok:Bool,_ message:String){checks+=1;precondition(ok,message)}
        func notGettingReady(_ p:ControllerPresentation,_ step:String) {
            expect(p.title != "Starting…" && p.title != "Ready to open" && p.title != "Backend API available" && p.title != "zeroOS Ready","\(step): title '\(p.title)' claims startup/readiness during shutdown")
            expect(p.guidance != "Getting zeroOS ready.","\(step): guidance '\(p.guidance)' says getting ready during shutdown")
        }
        // 1. Shutdown requested from the zeroOS page while this controller owns the launcher.
        var backend=BackendObservation.unavailable,frontend=FrontendObservation.unavailable
        var launched:[StopFixtureLauncher]=[]
        let host=ControllerHost(observe:{ControllerObservation(backend:backend,frontend:frontend)},
                                makeLauncher:{let l=StopFixtureLauncher();launched.append(l);return l},
                                sleep:{launched.last?.isRunning=false;launched.last?.exitCode=0})
        await host.start();expect(host.hasRunningLauncher,"explicit Start owns a launcher")
        // Startup projections are unchanged by the fix.
        await host.refresh();expect(ControllerPresentation(host:host).title=="Starting…","launcher running, services not up yet: Starting")
        backend = .available(lifecycle:"off");frontend = .compatible
        await host.refresh();expect(ControllerPresentation(host:host).title=="Ready to open","initial OFF before Start delivery keeps its startup copy")
        backend = .available(lifecycle:"starting")
        await host.refresh();expect(ControllerPresentation(host:host).title=="Starting…","STARTING stays Starting")
        backend = .available(lifecycle:"ready")
        await host.refresh();expect(ControllerPresentation(host:host).title=="zeroOS Ready","READY")
        // The page's Shutdown: Supervisor STOPPING, then OFF, then API gone while the launcher cleans up.
        let stopSteps:[(String,BackendObservation,FrontendObservation)]=[("stopping",.available(lifecycle:"stopping"),.compatible),
                           ("stopping-no-interface",.available(lifecycle:"stopping"),.unavailable),
                           ("off-after-ready",.available(lifecycle:"off"),.compatible),
                           ("api-gone",.unavailable,.compatible),
                           ("all-gone",.unavailable,.unavailable)]
        for (step,b,f) in stopSteps {
            backend=b;frontend=f;await host.refresh()
            let p=ControllerPresentation(host:host)
            notGettingReady(p,step)
            expect(p.title=="Shutting down…","\(step): owned launcher still cleaning up after a stop shows Shutting down, got '\(p.title)'")
        }
        launched[0].isRunning=false;launched[0].exitCode=0
        await host.refresh();expect(ControllerPresentation(host:host).title=="zeroOS is off","clean launcher exit settles OFF")

        // 2. A new Start after that stop gets the normal startup copy again (no carried-over stop memory).
        backend = .unavailable;frontend = .unavailable
        await host.start();expect(launched.count==2 && host.hasRunningLauncher,"second Start owns a new launcher")
        await host.refresh();expect(ControllerPresentation(host:host).title=="Starting…","fresh launcher: Starting, not Shutting down")
        backend = .available(lifecycle:"off");frontend = .compatible
        await host.refresh();expect(ControllerPresentation(host:host).title=="Ready to open","fresh launcher initial OFF keeps startup copy")
        backend = .available(lifecycle:"ready")
        await host.refresh();expect(ControllerPresentation(host:host).title=="zeroOS Ready","fresh launcher READY")

        // 3. Controller Shutdown button: the Supervisor may report STOPPING before the stop reply lands.
        backend = .available(lifecycle:"stopping")
        await host.refresh();notGettingReady(ControllerPresentation(host:host),"native-pre-reply")
        expect(ControllerPresentation(host:host).title=="Shutting down…","STOPPING observed before the shutdown phase shows Shutting down")
        backend = .available(lifecycle:"ready")
        let settled=await host.shutdown();await host.refresh()
        expect(settled && ControllerPresentation(host:host).title=="zeroOS is off","native Shutdown settles OFF")

        // 4. External (not owned) services keep their existing copy; STOPPING is still not 'getting ready'.
        let external=ControllerHost(observe:{ControllerObservation(backend:backend,frontend:frontend)},makeLauncher:{fatalError("must not launch")})
        backend = .available(lifecycle:"stopping");frontend = .compatible
        await external.refresh();notGettingReady(ControllerPresentation(host:external),"external-stopping")
        expect(ControllerPresentation(host:external).title=="Shutting down…","external STOPPING reads Shutting down")
        backend = .available(lifecycle:"off")
        await external.refresh();expect(ControllerPresentation(host:external).title=="Ready to open","external OFF unchanged")
        print("ShutdownPresentationTests PASS (\(checks) checks)")
    }
}
