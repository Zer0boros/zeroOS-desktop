import Foundation
@main struct AttachOnlyTests {
 static func dictWith(_ value:[String:Any],_ key:String,_ member:Any)->[String:Any] {var copy=value;copy[key]=member;return copy}
 @MainActor static func main() async throws {
  func expect(_ value:Bool,_ message:String){guard value else{fatalError(message)}}
  let active:[String:Any]=["version":1,"taskActive":true,"taskAwaitingAccess":false,"taskStatusUnknown":false,"sendUnconfirmed":false,"actionUnconfirmed":false,"unsentDraft":false]
  // This closed projection must be the sole native Quit policy; it performs no network work.
  let state=QuitState();expect(!state.requiresConfirmation,"cold waiting idle")
  state.accept(try QuitProjection(active));expect(state.warning=="Your task will continue in zeroOS, but ZER0 will stop displaying its live progress. Quit ZER0?","Owner sentence")
  state.invalidate(contentLost:true);expect(state.flags.taskStatusUnknown && !state.flags.taskActive,"lost document preserves uncertainty")
  var idle=active;idle["taskActive"]=false;state.accept(try QuitProjection(idle));expect(state.flags.taskStatusUnknown,"new empty document cannot resolve lost execution")
  for flag in ["taskAwaitingAccess","taskStatusUnknown","sendUnconfirmed","actionUnconfirmed","unsentDraft"] {var body=idle;body[flag]=true;state.accept(try QuitProjection(body));expect(state.requiresConfirmation,"per flag warning");expect(!state.warning.isEmpty,"truthful copy")}
  var bad=idle;bad["unsentDraft"]=1;do{_ = try QuitProjection(bad);fatalError("numeric flag accepted")}catch{}
  let retained=QuitState();var local=idle;local["unsentDraft"]=true;local["sendUnconfirmed"]=true
  retained.accept(try QuitProjection(local));retained.invalidate(contentLost:false)
  expect(retained.flags.unsentDraft && retained.flags.sendUnconfirmed,"provisional failure retains actual local-loss risks")
  retained.invalidate(contentLost:true);expect(!retained.flags.unsentDraft && !retained.flags.sendUnconfirmed,"actual document loss clears already-lost local input")
  for invalid in [dictWith(idle,"version",true),dictWith(idle,"version",2),dictWith(idle,"extra","command"),dictWith(idle,"taskActive","true")] {
   do{_ = try QuitProjection(invalid);fatalError("untrusted projection accepted")}catch{}
  }
  var lateRelease:CheckedContinuation<FrontendObservation,Never>?;var lateCallbacks=0
  let late=FrontendWaitingObserver(frontend:FrontendHost(probe:{await withCheckedContinuation{lateRelease=$0}}),intervalNanoseconds:1_000_000)
  late.onObservation={_ in lateCallbacks+=1};late.setVisible(true)
  while lateRelease==nil {await Task.yield()};late.setVisible(false);lateRelease?.resume(returning:.compatible)
  try await Task.sleep(nanoseconds:5_000_000);expect(lateCallbacks==0,"hidden late identity cannot load a document");late.dispose()
  var calls=0;var release:CheckedContinuation<FrontendObservation,Never>?
  let frontend=FrontendHost(probe:{calls+=1;return await withCheckedContinuation{release=$0}})
  async let first=frontend.ensure();async let second=frontend.ensure()
  while release==nil {await Task.yield()};expect(calls==1,"single flight")
  release?.resume(returning:.compatible);let results=await(first,second);expect(results.0 && results.1,"coalesced compatible reads")
  var observation=FrontendObservation.unavailable;var reads=0;var attaches=0
  let waiting=FrontendWaitingObserver(frontend:FrontendHost(probe:{reads+=1;return observation}),intervalNanoseconds:1_000_000)
  waiting.onObservation={ if $0 == .compatible {attaches+=1;waiting.documentLoaded()} }
  waiting.setVisible(true)
  while reads<2 {try await Task.sleep(nanoseconds:1_000_000)}
  waiting.setVisible(false);let hidden=reads;try await Task.sleep(nanoseconds:5_000_000);expect(reads==hidden,"hidden pause")
  observation = .compatible;waiting.setVisible(true)
  while attaches==0 {await Task.yield()}
  let loaded=reads;try await Task.sleep(nanoseconds:5_000_000);expect(reads==loaded && attaches==1,"stop at document handoff")
  observation = .incompatible;waiting.documentLost();while reads==loaded {await Task.yield()};expect(attaches==1,"incompatible never loads")
  waiting.dispose();let ended=reads;try await Task.sleep(nanoseconds:5_000_000);expect(reads==ended,"termination disposal")
  print("Attach-only waiting/quit policy PASS; synthetic observations only, no services or GUI.")
 }
}
