import Foundation
@MainActor final class HeldLauncher:ControllerLauncher {
 var isRunning=true;var exitCode:Int32?;var interrupts=0
 func requestGracefulStop(){interrupts+=1}
}
@main struct ShutdownWaitersTests {
 @MainActor static func main() async {
  var checks=0
  func expect(_ value:Bool,_ message:String){checks+=1;precondition(value,message)}
  for scenario in ["success","cleanFailedStart","nonzero","timeout"] {
   let owner=HeldLauncher();var clock=0.0,sleeps=0;var gate:CheckedContinuation<Void,Never>?
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{owner},now:{clock},shutdownTimeout:120,sleep:{sleeps+=1;await withCheckedContinuation{gate=$0}})
   await host.start()
   expect(owner.interrupts==0,"Quit Cancel has no shutdown call or signal")
   let windowShutdown=Task{await host.shutdown()}
   while gate==nil {await Task.yield()}
   expect(owner.interrupts==1 && host.quitNeedsShutdown,"first operation owns one signal and pending Quit")
   // This is the identical host call awaited by confirmed AppKit Quit; the visible modal is not invoked.
   clock=60 // Joining halfway through must not reset the original deadline.
   var quitEntered=false,quitReturned=false
   let confirmedQuit=Task{quitEntered=true;let settled=await host.shutdown();quitReturned=true;return settled}
   while !quitEntered {await Task.yield()}
   for _ in 0..<8 {await Task.yield()}
   expect(!quitReturned,"N1: confirmed Quit must await window Shutdown, not immediately return false")
   expect(owner.interrupts==1 && sleeps==1,"second waiter cannot duplicate signal or settlement loop")
   if scenario=="timeout" {clock=120} else {owner.isRunning=false;owner.exitCode=scenario=="success" ? 0 : scenario=="cleanFailedStart" ? 20 : 1}
   gate?.resume();gate=nil
   let first=await windowShutdown.value,second=await confirmedQuit.value
   let expected=scenario=="success" || scenario=="cleanFailedStart"
   expect(first==expected && second==expected,"both waiters share the original settlement outcome")
   expect(owner.interrupts==1 && sleeps==1,"exactly one interrupt and unchanged original deadline")
   expect(expected ? host.phase == (scenario=="cleanFailedStart" ? .startupFailedClean : .shutdownComplete) : host.phase == .uncertain,"only clean settlement permits confirmed Quit; uncertainty stays open")
   await host.refresh()
   expect(!expected ? host.phase == .uncertain : !host.quitNeedsShutdown,"refresh cannot fabricate clean completion")
   if expected {expect(await host.shutdown(),"later settled waiter returns same clean outcome without signalling")}
   expect(owner.interrupts==1,"no replay of a settled operation")
  }
  print("N1 shutdown/confirmed-Quit waiters: \(checks) assertions PASS; real host, injected handle/clock; no modal/service/GUI.")
 }
}
