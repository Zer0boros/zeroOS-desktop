import Foundation
import CryptoKit

@MainActor final class RecoveryFixture {
 var authenticated:CheckedContinuation<Bool,Never>?
 var sends=[[String:Any]](),cleanups=0
 var now=1_800_000_000_000.0
 var recovery:OfflineRecovery!
 init(clear:(() throws -> Void)?=nil) {
  recovery=OfflineRecovery(authenticate:{[unowned self] _ in await withCheckedContinuation{authenticated=$0}},invalidateAuthentication:{},clearTrust:{[unowned self] in cleanups+=1;try clear?()},now:{[unowned self] in now})
  recovery.environment = .foreground
 }
 func offer() -> [String:Any] {
  ["kind":"approval","digest":String(repeating:"a",count:64),"binding":["version":1,"action":"promote","nonce":String(repeating:"b",count:43),"expiresAt":now+120000,"operation":["operationId":"11111111-1111-4111-8111-111111111111","live":["path":"/synthetic/live"],"retained":["path":"/synthetic/retained"],"backup":["path":"/synthetic/backup","manifestSha256":String(repeating:"c",count:64)],"activeApprovals":0,"activeApprovalList":[]],"reader":["releaseID":"synthetic","inventorySha256":String(repeating:"d",count:64)],"consequence":"Whole checkpoint; retain previous root."]]
 }
 func wait(_ condition:()->Bool) async {
  let deadline=Date().addingTimeInterval(3)
  while !condition(){precondition(Date()<deadline);try? await Task.sleep(nanoseconds:1_000_000)}
 }
}
@main struct OfflineRecoveryTests {
 @MainActor static func main() async throws {
  let f=RecoveryFixture()
  var portable=f.offer(),binding=portable["binding"] as! [String:Any]
  binding["action"]="portable-restore";portable["binding"]=binding
  let request:[String:Any]=["action":"portable-restore","archive":"/synthetic/backup","destination":"/synthetic/live","expectedReleaseID":"synthetic","readerInventorySha256":String(repeating:"d",count:64)]
  precondition(OfflineRecovery.matchesPortableOffer(portable,request:request))
  precondition(!OfflineRecovery.matchesPortableOffer(portable,request:request.merging(["archive":"/synthetic/other"]){_,new in new}))
  precondition(!OfflineRecovery.matchesPortableOffer(portable,request:request.merging(["destination":"/synthetic/other"]){_,new in new}))
  precondition(!OfflineRecovery.matchesPortableOffer(portable,request:request.merging(["expectedReleaseID":"other"]){_,new in new}))
  precondition(!OfflineRecovery.matchesPortableOffer(portable,request:request.merging(["readerInventorySha256":String(repeating:"f",count:64)]){_,new in new}))
  var replayRequest=request;replayRequest["action"]="portable-recover";replayRequest["operationId"]="11111111-1111-4111-8111-111111111111"
  binding["action"]="portable-recover";binding["recoveryPlan"]="rollback";portable["binding"]=binding
  precondition(OfflineRecovery.matchesPortableOffer(portable,request:replayRequest))
  replayRequest["operationId"]="11111111-1111-4111-8111-111111111112"
  precondition(!OfflineRecovery.matchesPortableOffer(portable,request:replayRequest))
  binding["action"]="portable-restore";portable["binding"]=binding
  let task=Task {await f.recovery.confirm(portable,send:{f.sends.append($0)})}
  await f.wait{f.authenticated != nil}
  precondition(!f.recovery.apply())
  f.authenticated?.resume(returning:true);f.authenticated=nil
  await f.wait{f.recovery.phase == .awaitingApply}
  precondition(f.sends.isEmpty && f.cleanups==0)
  precondition(f.recovery.apply());await task.value
  precondition(f.sends.count==1 && f.cleanups==1 && f.recovery.approvalSubmitted && !f.recovery.apply())
  for event in ["cancel","session","expiry","stop"] {
   let f=RecoveryFixture(),task=Task {await f.recovery.confirm(f.offer(),send:{f.sends.append($0)})}
   await f.wait{f.authenticated != nil}
   if event=="expiry" {f.now+=120001}
   else if event=="session" {f.recovery.environment = .unavailable}
   else {f.recovery.cancel()}
   f.authenticated?.resume(returning:true);f.authenticated=nil
   await task.value
   precondition(!f.recovery.apply() && f.sends.isEmpty && f.cleanups==0)
  }
  do {
   let f=RecoveryFixture(),task=Task {await f.recovery.confirm(f.offer(),send:{f.sends.append($0)})}
   await f.wait{f.authenticated != nil};f.authenticated?.resume(returning:false);f.authenticated=nil
   await task.value
   precondition(f.sends.isEmpty && f.cleanups==0 && !f.recovery.apply() && !f.recovery.approvalSubmitted)
   precondition(f.recovery.status?.contains("11111111-1111-4111-8111-111111111111")==true,"Denied authentication must retain operation ID")
  }
  // Generic LA focus loss remains eligible after foreground return.
  do {
   let f=RecoveryFixture(),task=Task {await f.recovery.confirm(f.offer(),send:{f.sends.append($0)})}
   await f.wait{f.authenticated != nil}
   f.recovery.environment=ConsequenceEnvironment(visible:true,minimized:false,hidden:false,active:false,sessionAvailable:true)
   f.authenticated?.resume(returning:true);f.authenticated=nil
   await f.wait{f.recovery.phase == .awaitingApply}
   precondition(!f.recovery.apply() && f.sends.isEmpty)
   f.recovery.environment = .foreground;precondition(f.recovery.apply());f.recovery.cancel();await task.value
   precondition(f.sends.isEmpty && f.cleanups==0,"Cancel after Apply before continuation fences submission")
  }
  // Use the real remembered-key owner with replayable Admin/content tuples.
  do {
   let directory=URL(fileURLWithPath:ProcessInfo.processInfo.environment["TMPDIR"]!).appendingPathComponent("recovery-keys-"+UUID().uuidString)
   let keys=RememberedKeys(directory:directory)
   for ceiling in ["admin","content"] {
    let key=P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
    try keys.remember(RememberedKey(publicKey:key,ceiling:ceiling,storeId:"11111111-1111-4111-8111-111111111111",epoch:9,pairedAt:1))
   }
   precondition((try? keys.read().count)==2)
   let f=RecoveryFixture(clear:{try keys.forget();guard try keys.read().isEmpty else{throw RememberedKeyError.writeUncertain}})
   let task=Task {await f.recovery.confirm(f.offer(),send:{row in precondition((try? keys.read().isEmpty)==true);f.sends.append(row)})}
   await f.wait{f.authenticated != nil};f.authenticated?.resume(returning:true);f.authenticated=nil
   await f.wait{f.recovery.canApply};precondition(f.recovery.apply());await task.value
   precondition(f.sends.count==1 && (try? keys.read().isEmpty)==true)
  }
  do {
   let f=RecoveryFixture(clear:{throw RememberedKeyError.writeUncertain})
   let task=Task {await f.recovery.confirm(f.offer(),send:{f.sends.append($0)})}
   await f.wait{f.authenticated != nil};f.authenticated?.resume(returning:true);f.authenticated=nil
   await f.wait{f.recovery.canApply};precondition(f.recovery.apply());await task.value
   precondition(f.cleanups==1 && f.sends.isEmpty && !f.recovery.approvalSubmitted && f.recovery.status?.contains("unconfirmed")==true)
  }
  let id="11111111-1111-4111-8111-111111111111"
  let known=OfflineRecovery.interruption("Refused",operationID:id,receipt:["operationId":id,"journalState":"staged"])
  precondition(known.contains(id) && known.contains("Last readable journal: staged") && known.contains("unconfirmed"))
  let unknown=OfflineRecovery.interruption("Lost pipe",operationID:id)
  precondition(unknown.contains(id) && unknown.contains("Journal state unconfirmed"))
  let mismatch=OfflineRecovery.interruption("Refused",operationID:id,receipt:["operationId":"22222222-2222-4222-8222-222222222222","journalState":"completed"])
  precondition(mismatch.contains("Journal state unconfirmed") && !mismatch.contains("Last readable journal"))
  precondition(!OfflineRecovery.interruption("Refused",operationID:nil,receipt:["journalState":"completed"]).contains("Last readable journal"))
  for plan in ["abandon","rollback","complete"] {
   let f=RecoveryFixture()
   var offer=f.offer(),binding=offer["binding"] as! [String:Any]
   binding["recoveryPlan"]=plan;binding["consequence"]="Exact recovery plan: "+plan;offer["binding"]=binding
   let task=Task {await f.recovery.confirm(offer,send:{f.sends.append($0)})}
   await f.wait{f.authenticated != nil}
   precondition(f.recovery.disclosure.contains("Exact recovery plan: "+plan))
   if plan != "complete" {precondition(f.recovery.disclosure.contains("not applied by this recovery"))}
   f.recovery.cancel();f.authenticated?.resume(returning:false);f.authenticated=nil;await task.value
   precondition(f.recovery.status?.contains(id)==true)
  }
  print("PASS offline native auth-alone, explicit Apply, cleanup-before-submit, replay, cancel/session/expiry/Stop late proof")
 }
}
