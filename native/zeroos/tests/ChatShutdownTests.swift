import Foundation
@MainActor final class ChatIntentFixture:ControllerLauncher {
 var isRunning=true;var exitCode:Int32?;var genericSignals=0,observations=0,commits=0
 var target:ControllerChatShutdown?=ControllerChatShutdown(requestId:"request",sessionId:"session")
 var statusText:String?
 var pairingStatus:String? {statusText}
 var rejected=false,unknown=false
 func requestGracefulStop(){genericSignals+=1}
 func prepareChatShutdown() async throws -> ControllerChatShutdown? {observations+=1;if unknown {throw CocoaError(.fileReadUnknown)};return target}
 func requestConfirmedStop(_ identity:ControllerChatShutdown?) async throws {
  precondition(identity==target);if rejected {throw CocoaError(.fileReadUnknown)};commits+=1
 }
}
@main struct ChatShutdownTests {
 @MainActor static func main() async {
  var checks=0
  func expect(_ ok:Bool){checks+=1;precondition(ok)}
  for choice in [false,true] {
   let owner=ChatIntentFixture();var confirmations=0
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{owner},sleep:{owner.isRunning=false;owner.exitCode=0})
   await host.start()
   let settled=await host.shutdown(confirmChat:{identity in confirmations+=1;expect(identity==owner.target);return choice})
   expect(settled==choice);expect(confirmations==1);expect(owner.commits==(choice ? 1:0));expect(owner.genericSignals==0)
  }
  let idle=ChatIntentFixture();idle.target=nil
  let normal=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{idle},sleep:{idle.isRunning=false;idle.exitCode=0})
  await normal.start();expect(await normal.shutdown(confirmChat:{_ in preconditionFailure("idle confirmation")}));expect(idle.commits==1)
  let refused=ChatIntentFixture();refused.rejected=true
  let failure=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{refused},sleep:{preconditionFailure("refusal must not await fake shutdown")})
  await failure.start();expect(!(await failure.shutdown(confirmChat:{_ in true})));expect(failure.phase == .uncertain);expect(refused.genericSignals==0 && refused.commits==0)
  for choice in [false,true] {
   let owner=ChatIntentFixture();owner.unknown=true;var choices=0
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{owner},sleep:{owner.isRunning=false;owner.exitCode=0})
   await host.start()
   let settled=await host.shutdown(confirmChat:{_ in preconditionFailure("unknown cannot fabricate an exact Chat target")},confirmUnknown:{choices+=1;return choice})
   expect(choices==1);expect(settled==choice);expect(owner.genericSignals==(choice ? 1:0));expect(owner.commits==0)
  }
  for fails in [false,true] {
   var removals=0
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{preconditionFailure("no launch")},forgetLocalKeys:{removals+=1;if fails {throw CocoaError(.fileWriteUnknown)}})
   await host.forgetPairedKeys();let guidance=host.pairingStatus
   expect(guidance?.contains("Forget incomplete")==true);expect(guidance?.contains("Retry Forget")==true)
   await host.refresh();await host.refresh()
   expect(host.pairingStatus==guidance);expect(removals==1);expect(host.message != guidance)
  }
  let ended=ChatIntentFixture();ended.statusText="Old pairing notice"
  let endedHost=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{ended},forgetLocalKeys:{})
  await endedHost.start();ended.isRunning=false;ended.exitCode=0
  await endedHost.forgetPairedKeys();await endedHost.refresh()
  expect(endedHost.pairingStatus?.contains("Forget incomplete")==true)
  print("Native exact Chat confirmation: \(checks) assertions PASS; injected private launcher, no GUI/services.")
 }
}
