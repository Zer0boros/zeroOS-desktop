import AppKit
@MainActor final class WindowFixtureLauncher:ControllerLauncher {
 var isRunning=true
 var exitCode:Int32?
 var sample:ControllerStartupSnapshot?
 var onStartupChange:(()->Void)?
 var requestedStarts:[Bool]=[]
 var mint:(TimeInterval) async throws -> URL={_ in fatalError("Unexpected entry request")}
 func requestGracefulStop(){}
 func watchStartup(_ changed:@escaping ()->Void){onStartupChange=changed}
 func startupSnapshot(at now:Double)->ControllerStartupSnapshot? {sample}
 func trustedEntryURL(start:Bool,timeout:TimeInterval) async throws -> URL {requestedStarts.append(start);return try await mint(timeout)}
}
@main struct ControllerWindowTests {
 @MainActor static func waitFor(_ condition:()->Bool) async {
  let deadline=ProcessInfo.processInfo.systemUptime+2
  while !condition() && ProcessInfo.processInfo.systemUptime<deadline {await Task.yield()}
  precondition(condition(),"Controller Open did not reach its expected state")
 }
 @MainActor static func startupWaitIsBounded() async {
  var backend=BackendObservation.unavailable,frontend=FrontendObservation.unavailable
  var clock=0.0
  let launcher=WindowFixtureLauncher()
  let host=ControllerHost(observe:{ControllerObservation(backend:backend,frontend:frontend)},makeLauncher:{launcher},now:{clock})
  let view=ControllerWindow(host:host,openBrowser:{_ in fatalError("Unexpected browser delivery")})
  defer {view.dispose()}
  await host.start()
  frontend = .compatible;clock=59.999;await host.refresh()
  precondition(view.statusLabel.stringValue=="Starting…" && ControllerPresentation(host:host).moving,"A slow start should keep its working status before the wait expires")
  clock=60;await host.refresh()
  let presentation=ControllerPresentation(host:host)
  precondition(view.statusLabel.stringValue=="Services aren't responding." && view.detailLabel.stringValue=="Shut down, then Start again.","An owned launcher without ready services should show recovery guidance after a bounded wait")
  precondition(presentation.tone == .caution && !presentation.moving && presentation.elapsed == nil,"The expired status should stop animating")
  precondition(!view.openButton.isEnabled && !view.startButton.isEnabled && view.shutdownButton.isEnabled,"The warning must not change endpoint or ownership checks")
  backend = .available(lifecycle:"ready");clock=61;await host.refresh()
  precondition(view.statusLabel.stringValue=="zeroOS Ready" && view.openButton.isEnabled,"Verified readiness should clear the warning")
 }
 @MainActor static func openRequestsStartupOnlyForOwnedOff() async {
  var backend=BackendObservation.unavailable,frontend=FrontendObservation.unavailable
  let launcher=WindowFixtureLauncher()
  let entry=URL(string:"http://127.0.0.1:8080/#synthetic-launcher-entry")!
  launcher.mint={_ in entry}
  let host=ControllerHost(observe:{ControllerObservation(backend:backend,frontend:frontend)},makeLauncher:{launcher})
  var opened=0
  let view=ControllerWindow(host:host,openBrowser:{_ in opened+=1})
  defer {view.dispose()}
  await host.start()
  precondition(opened==0 && launcher.requestedStarts.isEmpty,"Start must wait for an explicit Open")
  frontend = .compatible
  for (index,state) in ["off","starting","recovery","startup_failed","active","stopping","off"].enumerated() {
   backend = .available(lifecycle:state)
   await host.refresh()
   let expectedStart=index==0
   view.openZeroOS()
   await waitFor {opened==index+1 && view.openButton.isEnabled}
   precondition(launcher.requestedStarts.last==expectedStart,"Only an explicit Open in owned OFF before shutdown may request Start: \(state)")
   if expectedStart {
    precondition(view.detailLabel.stringValue=="Open zeroOS and sign in. It starts by itself.")
   }
  }
 }
 @MainActor static func openWithoutStartingUsesTrustedOffEntry() async {
  var backend=BackendObservation.unavailable,frontend=FrontendObservation.unavailable
  let launcher=WindowFixtureLauncher()
  let entry=URL(string:"http://127.0.0.1:8080/#synthetic-launcher-entry")!
  launcher.mint={_ in entry}
  let host=ControllerHost(observe:{ControllerObservation(backend:backend,frontend:frontend)},makeLauncher:{launcher})
  var opened:[URL]=[]
  let view=ControllerWindow(host:host,openBrowser:{opened.append($0)})
  defer {view.dispose()}
  view.openWithoutStarting()
  precondition(opened.isEmpty && launcher.requestedStarts.isEmpty)
  await host.start()
  backend = .available(lifecycle:"off");frontend = .compatible;await host.refresh()
  view.openWithoutStarting()
  await waitFor {opened.count == 1 && view.openButton.isEnabled}
  precondition(opened == [entry] && launcher.requestedStarts == [false],"Network setup can open with AI OFF")
  view.openZeroOS()
  await waitFor {opened.count == 2}
  precondition(launcher.requestedStarts == [false,true],"Ordinary Open retains its Start intent")
  backend = .available(lifecycle:"ready");await host.refresh()
  view.openWithoutStarting()
  await Task.yield()
  precondition(launcher.requestedStarts == [false,true],"OFF-only menu cannot mint a new entry while READY")
 }
 @MainActor static func main() async {
  _=NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  await startupWaitIsBounded()
  await openRequestsStartupOnlyForOwnedOff()
  await openWithoutStartingUsesTrustedOffEntry()
  var launches=0,opens:[URL]=[]
  let host=ControllerHost(observe:{ControllerObservation(backend:.available(lifecycle:"off"),frontend:.compatible)},makeLauncher:{launches+=1;fatalError("unowned spawn")})
  let view=ControllerWindow(host:host,openBrowser:{opens.append($0)})
  precondition(!view.window.isVisible && launches==0,"hidden construction is inert")
  await host.refresh();precondition(host.presentationLifecycle.uppercased().contains("OFF"))
  precondition(!view.startButton.isEnabled && !view.shutdownButton.isEnabled,"external owner is not adopted")
  view.openZeroOS();await Task.yield();precondition(opens==[URL(string:"http://127.0.0.1:8080/")!],"normal browser exact entry")
  precondition(!view.windowShouldClose(view.window) && launches==0,"Close only hides controller")
  view.dispose();precondition(launches==0)
  var backend=BackendObservation.unavailable,frontend=FrontendObservation.unavailable;var clock=0.0
  var reads=0,retryDelays:[Double]=[],holdRetry=false
  var pendingRetry:CheckedContinuation<Void,Never>?
  let launcher=WindowFixtureLauncher()
  let owned=ControllerHost(observe:{
   reads+=1;return ControllerObservation(backend:backend,frontend:frontend)
  },makeLauncher:{launcher},now:{clock},pauseBeforeEntryRetry:{delay in
   retryDelays.append(delay);clock+=delay
   if holdRetry {await withCheckedContinuation{pendingRetry=$0}}
   try Task.checkCancellation()
  })
  var ownedOpens:[URL]=[]
  let ownedView=ControllerWindow(host:owned,openBrowser:{ownedOpens.append($0)})
  await owned.start();frontend = .compatible;await owned.refresh()
  precondition(!owned.canOpenBrowser && !ownedView.openButton.isEnabled && ownedView.statusLabel.stringValue=="Starting…","Frontend readiness alone does not enable Open for an owned launch")
  let readsBeforeSnapshot=reads
  backend = .available(lifecycle:"starting");clock=8
  launcher.sample=ControllerStartupSnapshot(sequence:1,lifecycle:"starting",message:"",stages:[])
  launcher.onStartupChange?()
  await waitFor {ownedView.openButton.isEnabled}
  precondition(reads==readsBeforeSnapshot+1 && owned.canOpenBrowser,"A changed startup snapshot refreshes both endpoints")
  precondition(ownedView.elapsedLabel.stringValue=="Waiting · 8s elapsed","actual pending Supervisor retains elapsed")
  precondition(ownedView.statusLabel.stringValue != "zeroOS READY","spawn/STARTING never Ready")
  await Task.yield()
  precondition(ownedOpens.isEmpty,"Start must not prepare or focus a browser before explicit Open zeroOS")
  let expectedEntry=URL(string:"http://127.0.0.1:8080/#synthetic-launcher-entry")!
  var deadlines:[TimeInterval]=[]
  launcher.mint={timeout in
   deadlines.append(timeout)
   switch deadlines.count {
   case 1: throw URLError(.cannotConnectToHost)
   case 2: throw HostEntryRetryableFailure.conflict
   default: return expectedEntry
   }
  }
  ownedView.openButton.performClick(nil)
  await waitFor {ownedOpens.count==1 && ownedView.openButton.isEnabled}
  precondition(ownedOpens==[expectedEntry] && deadlines==[5,5,5] && retryDelays==[0.25,0.25],"One Open button click retries the entry but delivers exactly once")

  deadlines=[];retryDelays=[]
  let retryStarted=clock
  launcher.mint={timeout in deadlines.append(timeout);throw HostEntryRetryableFailure.forbidden}
  ownedView.openZeroOS()
  ownedView.openZeroOS()
  await waitFor {ownedView.detailLabel.stringValue=="zeroOS isn't ready to open yet. Try Open zeroOS again in a moment."}
  precondition(ownedOpens.count==1 && ownedView.openButton.isEnabled,"Timeout is visible and leaves Open available")
  precondition(clock-retryStarted==10 && deadlines.count==40 && deadlines.last==0.25 && retryDelays.allSatisfy{$0==0.25},"Retries and request time are bounded by the original intent deadline")

  clock=60;backend = .unavailable;await owned.refresh()
  precondition(ownedView.detailLabel.stringValue=="Shut down, then Start again.","A stalled start should replace stale Open retry guidance")
  clock=61;backend = .available(lifecycle:"starting");await owned.refresh()

  deadlines=[];holdRetry=true
  ownedView.openZeroOS()
  await waitFor {pendingRetry != nil}
  precondition(ownedView.detailLabel.stringValue=="Opening zeroOS in your browser…" && !ownedView.openButton.isEnabled)
  precondition(!ownedView.windowShouldClose(ownedView.window))
  pendingRetry!.resume()
  await waitFor {ownedView.openButton.isEnabled}
  precondition(deadlines.count==1 && ownedOpens.count==1,"Closing the window cancels an unfinished Open without a second mint")

  let staleOpen=owned.entryForOpen(start:false)
  launcher.isRunning=false;launcher.exitCode=1
  let staleEntry=await staleOpen()
  precondition(staleEntry==nil && deadlines.count==1,"Losing the owned launcher while the browser prepares must not open a plain external page")
  await owned.refresh()
  precondition(ownedView.statusLabel.stringValue=="Outcome unconfirmed","nonzero exit visible")
  precondition(!ownedView.windowShouldClose(ownedView.window),"owned Close only hides")
  ownedView.dispose()
  print("Hidden controller window/menu presentation PASS; no window shown/browser opened/services.")
 }
}
