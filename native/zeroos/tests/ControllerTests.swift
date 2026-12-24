import Foundation
@MainActor final class FixtureLauncher:ControllerLauncher {
 var isRunning=true;var exitCode:Int32?;var interrupts=0
 func requestGracefulStop(){interrupts+=1}
}
@main struct ControllerTests {
 @MainActor static func main() async throws {
  var checks=0
  func expect(_ ok:Bool,_ message:String){checks+=1;precondition(ok,message)}
  var backend=BackendObservation.unavailable,frontend=FrontendObservation.unavailable,reads=0,spawns=0
  let owned=FixtureLauncher()
  let host=ControllerHost(observe:{reads+=1;return ControllerObservation(backend:backend,frontend:frontend)},makeLauncher:{spawns+=1;return owned},sleep:{owned.isRunning=false;owned.exitCode=0})
  expect(reads==0 && spawns==0,"opening constructs nothing")
  await host.refresh();expect(spawns==0 && host.canStart,"public read never starts")
  backend = .available(lifecycle:"ready");frontend = .compatible
  await host.start();expect(spawns==0 && !host.canShutdown,"external availability never adopts")
  expect(host.canOpenBrowser,"full interface remains in normal browser")
  backend = .unrecognized;frontend = .unavailable
  await host.start();expect(spawns==0,"unknown service refused")
  backend = .unavailable;frontend = .compatible
  await host.start();expect(spawns==0,"partial service refused")
  frontend = .incompatible;await host.start();expect(spawns==0,"wrong frontend refused")
  frontend = .unavailable;await host.start();expect(spawns==1 && host.hasRunningLauncher,"explicit Start alone owns launcher")
  await host.start();expect(spawns==1,"duplicate Start does not create launcher")
  backend = .available(lifecycle:"off");frontend = .compatible;await host.refresh();expect(!host.takeAutomaticOpen(),"Start prepares services only; Open zeroOS is explicit")
  expect(!host.isOperational,"process creation is not readiness")
  backend = .available(lifecycle:"starting");frontend = .compatible
  await host.refresh();expect(!host.isOperational && host.lifecycle=="starting","Supervisor STARTING is observed")
  expect(host.pending,"observed owned STARTING retains elapsed waiting")
  backend = .available(lifecycle:"ready");await host.refresh();expect(host.isOperational,"actual READY")
  backend = .available(lifecycle:"active");await host.refresh();expect(host.isOperational,"actual ACTIVE")
  backend = .available(lifecycle:"recovery");await host.refresh();expect(!host.isOperational,"recovery never Ready")
  expect(host.quitNeedsShutdown,"owned Quit requires warning")
  // Cancelling the AppKit choice does not call shutdown; close/reopen uses refresh only.
  await host.refresh();expect(owned.interrupts==0 && spawns==1,"ordinary observation does not signal or replay Start")
  expect(await host.shutdown(),"actual retained launcher settlement")
  expect(owned.interrupts==1 && !host.hasRunningLauncher,"only retained handle signalled")
  expect(!host.quitNeedsShutdown,"settled owner permits normal Quit")
  let failed=FixtureLauncher();let failure=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{failed},sleep:{failed.isRunning=false;failed.exitCode=1})
  await failure.start();expect(!(await failure.shutdown()),"nonzero cleanup remains uncertain")
  expect(failure.phase == .uncertain && !failure.isOperational,"exit is not verified OFF or Ready")
  failed.exitCode=21
  await failure.refresh()
  expect(failure.phase == .uncertain && !failure.canMaintain && ControllerPresentation(host:failure).guidance == "Please reinstall zeroOS.","damaged helpers explain reinstall without granting maintenance")
  failed.exitCode=23
  await failure.refresh()
  expect(failure.phase == .startupFailedClean && !failure.canMaintain && ControllerPresentation(host:failure).title == "Installation check needed","changed Applications folder needs explicit guidance without granting maintenance")
  enum Missing:Error {case release}
  let cleanFailure=FixtureLauncher()
  var cleanObservation=ControllerObservation(backend:.unavailable,frontend:.unavailable)
  let cleanHost=ControllerHost(observe:{cleanObservation},makeLauncher:{cleanFailure},sleep:{cleanFailure.isRunning=false;cleanFailure.exitCode=20})
  await cleanHost.start()
  expect(await cleanHost.shutdown(),"positive failed-start cleanup settles waiter")
  expect(cleanHost.phase == .startupFailedClean && !cleanHost.isOperational,"failed start is never READY or normal shutdown success")
  await cleanHost.refresh()
  expect(cleanHost.phase == .startupFailedClean && cleanHost.canStart && !cleanHost.canMaintain,"refresh retains failed attempt; maintenance authority unchanged")
  expect(await cleanHost.shutdown(),"already settled failed attempt requires no extra signal")
  expect(cleanFailure.interrupts==1,"no repeated stop or restart")
  let cleanCopy=ControllerPresentation(host:cleanHost)
  expect(cleanCopy.title=="Startup failed" && !cleanCopy.moving,"truthful terminal presentation")
  cleanObservation=ControllerObservation(backend:.available(lifecycle:"ready"),frontend:.compatible)
  await cleanHost.refresh()
  expect(!cleanHost.canStart && !cleanHost.canShutdown && cleanHost.phase == .startupFailedClean,"replacement service is observed, not owned or declared off")
  expect(!ControllerPresentation(host:cleanHost).guidance.contains("Start"),"attempt history does not offer a disabled retry")
  // Real retained Process boundary; synthetic peer, no service or GUI.
  let fixtureRoot=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent("launcher-result-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:fixtureRoot,withIntermediateDirectories:true)
  defer{try? FileManager.default.removeItem(at:fixtureRoot)}
  let exitCases:[(String,Int32?)]=[("sys.exit(20)",20),("sys.exit(1)",1),("os.kill(os.getpid(),signal.SIGTERM)",nil)]
  let pinKey="ZEROOS_RELEASE_HELPER_INVENTORY_SHA256"
  let originalPin=ProcessInfo.processInfo.environment[pinKey]
  setenv(pinKey,"inherited",1)
  defer {if let originalPin {setenv(pinKey,originalPin,1)} else {unsetenv(pinKey)}}
  for (action,expected) in exitCases {
   let pin=expected==20 ? String(repeating:"a",count:64) : nil
   let pythonPin=pin.map {"'"+$0+"'"} ?? "None"
   let script=fixtureRoot.appendingPathComponent("peer.py")
   try "import sys,os,signal\nsys.stdin.readline()\nassert os.environ.get('\(pinKey)') == \(pythonPin) or sys.exit(72)\n\(action)\n".write(to:script,atomically:true,encoding:.utf8)
   let entry=HostEntryClient(exchange:{_ in throw Missing.release})
   let peer=try OwnedControllerLauncher(release:ControllerRelease.Backend(root:fixtureRoot,python:URL(fileURLWithPath:ProcessInfo.processInfo.environment["ZEROOS_TEST_PYTHON"] ?? "/usr/bin/python3"),launcher:script,helperInventorySHA256:pin),entryClient:entry)
   let until=ProcessInfo.processInfo.systemUptime+5
   while peer.isRunning && ProcessInfo.processInfo.systemUptime<until {try await Task.sleep(nanoseconds:10_000_000)}
   expect(!peer.isRunning && peer.exitCode==expected,"normal exit only; a signal is never a result certificate")
   entry.close()
  }
  let missing=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{throw Missing.release})
  await missing.start();let failureMessage=missing.message
  await missing.refresh();expect(missing.phase == .uncertain && missing.message==failureMessage,"missing qualified release failure survives refresh")
  var clock=0.0;let slow=FixtureLauncher()
  // The fixture starts absent, then observes STARTING while its owned handle remains unsettled.
  var timedBackend=BackendObservation.unavailable
  let timed=ControllerHost(observe:{ControllerObservation(backend:timedBackend,frontend:timedBackend == .unavailable ? .unavailable : .compatible)},makeLauncher:{slow},now:{clock},shutdownTimeout:1,sleep:{clock+=2})
  await timed.start();timedBackend = .available(lifecycle:"starting")
  expect(!(await timed.shutdown()),"unsettled launcher times out without force-kill")
  let uncertainMessage=timed.message;await timed.refresh()
  expect(timed.phase == .uncertain && timed.message==uncertainMessage && slow.interrupts==1,"timeout uncertainty survives refresh")
  var release:CheckedContinuation<ControllerObservation,Never>?;var lateSpawns=0
  let cancelled=ControllerHost(observe:{await withCheckedContinuation{release=$0}},makeLauncher:{lateSpawns+=1;return FixtureLauncher()},sleep:{})
  let start=Task{await cancelled.start()}
  while release==nil {await Task.yield()}
  let quit=Task{await cancelled.shutdown()};await Task.yield()
  release?.resume(returning:ControllerObservation(backend:.unavailable,frontend:.unavailable))
  await start.value;expect(await quit.value,"pending Start can cancel before launch")
  expect(lateSpawns==0,"Quit during preflight never strands a new owner")
  print("Controller ownership/status: \(checks) assertions PASS; injected reads/handles, no service/GUI.")
 }
}
