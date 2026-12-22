import Foundation
@MainActor final class RootFixtureLauncher:ControllerLauncher {
 var isRunning=true;var exitCode:Int32?;var stops=0
 func requestGracefulStop(){stops+=1}
}
@main struct RootRetirementTests {
 @MainActor static func main() async throws {
  enum Fixture:Error {case stopBeforeWorker}
  let foreground=ConsequenceEnvironment.foreground
  for exit:Int32 in [0,1,20] {
   let launcher=RootFixtureLauncher();var prepared=0
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{launcher},sleep:{launcher.isRunning=false;launcher.exitCode=exit})
   host.prepareSetup={prepared+=1;throw Fixture.stopBeforeWorker};host.setConsequenceEnvironment(foreground)
   await host.start();await host.beginRootChange(checkpoint:URL(fileURLWithPath:"/synthetic/checkpoint"),change:["action":"select","path":"/synthetic/target"],confirmChat:{_ in true},confirmUnknown:{true})
   precondition(prepared==(exit==0 ? 1:0),"only confirmed retirement reaches worker preparation")
   if exit != 0 {await host.beginRootChange(checkpoint:URL(fileURLWithPath:"/synthetic/checkpoint"),change:["action":"select","path":"/synthetic/target"],confirmChat:{_ in true},confirmUnknown:{true});precondition(prepared==0,"retry cannot erase a known failed retirement")}
  }
  var prepared=0
  let external=ControllerHost(observe:{ControllerObservation(backend:.available(lifecycle:"off"),frontend:.compatible)},makeLauncher:{fatalError("must not launch")})
  external.prepareSetup={prepared+=1;throw Fixture.stopBeforeWorker};external.setConsequenceEnvironment(foreground)
  await external.beginRootChange(checkpoint:URL(fileURLWithPath:"/synthetic/checkpoint"),change:["action":"select","path":"/synthetic/target"],confirmChat:{_ in true},confirmUnknown:{true})
  precondition(prepared==0,"unowned backend is never adopted for root changes")
  print("Root retirement: clean exit, failed exit, retry and external-owner checks PASS; no worker or GUI")
 }
}
