import Foundation

@MainActor private final class ConsequenceFixture {
 static let adminTag=String(repeating:"1",count:64),otherTag=String(repeating:"2",count:64)
 var clock=1_800_000_000_000.0,active=true
 var effect:[String:Any]=[:],posts:[[String:String]]=[],prompts=0,gets=0
 var activations=0
 var callback:CheckedContinuation<String,Never>?
 var client:HostEntryClient!
 init() {
  // RB3: the default request is an allow-listed people action from one bindable admin session.
  effect=["id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"kind":"identity.remote","target":"person_"+String(repeating:"0",count:32)+": decline","details":"Decline a synthetic person","fingerprint":String(repeating:"c",count:64),"session":ConsequenceFixture.adminTag,"revision":1,"epoch":2,"expiresAt":clock+120_000]
  let root=URL(fileURLWithPath:ProcessInfo.processInfo.environment["TMPDIR"]!).appendingPathComponent("consequence-"+UUID().uuidString)
  client=HostEntryClient(exchange:{[unowned self] request in
   if request.httpMethod=="GET" {gets+=1;return(try JSONSerialization.data(withJSONObject:["confirmation":effect]),200)}
   let body=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String]
   precondition(body["id"]==effect["id"] as? String && body["digest"]==effect["digest"] as? String)
   precondition(request.value(forHTTPHeaderField:"Cookie")==nil && request.value(forHTTPHeaderField:"Origin")==nil)
   posts.append(body);return(Data("{\"ok\":true}".utf8),200)
  },confirm:{[unowned self] _ in prompts+=1;return await withCheckedContinuation{callback=$0}},remembered:RememberedKeys(directory:root),now:{[unowned self] in clock},bringHoldForward:{[unowned self] in activations+=1},consequenceIsCurrent:{[unowned self] in active})
  client.setConsequenceEnvironment(.foreground)
 }
 var id:String {effect["id"] as! String}
 func environment(active:Bool=true,visible:Bool=true,minimized:Bool=false,hidden:Bool=false,session:Bool=true) {
  self.active=active
  client.setConsequenceEnvironment(ConsequenceEnvironment(visible:visible,minimized:minimized,hidden:hidden,active:active,sessionAvailable:session))
 }
 func reply(_ decision:String) {let saved=callback;callback=nil;saved!.resume(returning:decision)}
 func begin() async -> Task<Void,Never> {
  let task=Task{await client.pollOnce()}
  await until{self.callback != nil};return task
 }
 func until(_ condition:()->Bool) async {
  let deadline=Date().addingTimeInterval(2)
  while !condition() {precondition(Date()<deadline,"bounded consequence test wait");try? await Task.sleep(nanoseconds:1_000_000)}
 }
 func hard(_ event:String) {
  switch event {
  case "Cancel","close":client.cancelConsequence()
  case "hide":environment(hidden:true)
  case "minimize":environment(minimized:true)
  case "dispose":client.setConsequenceEnvironment(.unavailable)
  case "session-resign","willSleep","screensDidSleep":environment(session:false)
  case "Stop":client.cancelPairing()
  case "launcher-loss":client.close()
  case "expiry":clock+=120_001;environment()
  default:preconditionFailure("unknown test event")
  }
 }
}

@main struct ConsequenceTests {
 // Owner t519u (2026-10-30): one local authentication unlocks this admin session; it ends at Stop,
 // lock or sleep. No separate Apply step. Granting Super always asks again.
 @MainActor static func main() async throws {
  // RB3 H1: only invite, decline, block, unblock, disconnect and recovery are covered by the unlock.
  let covered:[(String,String)]=[("lifecycle.recover","/synthetic/exact target"),("identity.revoke-session","/synthetic/exact target"),
   ("identity.remote","new person: invite"),("identity.remote","all phones and browsers: disconnect"),
   ("identity.remote","person_"+String(repeating:"a",count:32)+": decline"),("identity.remote","person_"+String(repeating:"a",count:32)+": unblock"),("identity.remote","person_"+String(repeating:"a",count:32)+": revoke super"),("identity.remote","person_"+String(repeating:"a",count:32)+": revoke power"),("identity.remote","person_"+String(repeating:"a",count:32)+": disallow invite"),("identity.remote","person_"+String(repeating:"a",count:32)+": feature chat off"),("identity.remote","person_"+String(repeating:"a",count:32)+": feature biovault off"),("identity.remote","person_"+String(repeating:"a",count:32)+": feature chat on"),("identity.remote","person_"+String(repeating:"a",count:32)+": feature biovault on")]
  let fresh:[(String,String)]=[("identity.remote","person_"+String(repeating:"a",count:32)+": approve"),("identity.remote","approve credential"),("backup.restore","/synthetic/exact target"),("data-root.select","/synthetic/exact target"),("data-root.create","/synthetic/exact target"),("data-root.adopt","/synthetic/exact target"),
   ("data-root.repair","/synthetic/exact target"),("data-root.move","/synthetic/exact target"),("purge-clock.confirm","/synthetic/exact target"),("coding.expiry","/synthetic/exact target"),
   ("coding.expiry-retry","/synthetic/exact target"),("storage.eject","/synthetic/exact target"),("identity.remote","/synthetic/exact target"),
   ("identity.remote","person_"+String(repeating:"a",count:32)+": grant super"),("identity.remote","person_"+String(repeating:"a",count:32)+": grant power"),("identity.remote","person_"+String(repeating:"a",count:32)+": allow invite"),("identity.remote","x: person_"+String(repeating:"a",count:32)+": approve"),
   // a6dd0fc (RB3 r5 A4): turning a known feature ON is session-covered, like OFF; unknown keys never match.
   ("identity.remote","person_"+String(repeating:"a",count:32)+": feature unknown off"),("identity.remote","person_"+String(repeating:"a",count:32)+": revoke power2")]
  for (kind,target) in covered+fresh {
   let f=ConsequenceFixture()
   f.effect["kind"]=kind;f.effect["target"]=target
   f.effect["details"]="Exact synthetic consequence";f.effect["fingerprint"]=String(repeating:"c",count:64)
   guard let decoded=HostConfirmation(f.effect,now:f.clock) else {fatalError("system request rejected: \(kind)")}
   precondition(decoded.reason.contains(target) && decoded.reason.contains("Exact synthetic consequence"))
   let isCovered=covered.contains{$0==(kind,target)}
   precondition(decoded.sessionCovered==isCovered,"allow-list: \(kind) \(target)")
   precondition(!f.client.sessionUnlocked)
   let task=await f.begin();precondition(f.posts.isEmpty,"nothing is submitted before the local decision")
   f.reply("approve");await task.value
   precondition(f.posts.count==1 && f.posts[0]["decision"]=="approve-fresh" && f.client.consequenceStatus==nil,"a local authentication is reported fresh")
   precondition(f.client.sessionUnlocked==isCovered,"only an allow-listed approval unlocks: \(kind) \(target)")
   if !isCovered {
    // Even inside an unlocked session the fresh-only request asks again.
    let g=ConsequenceFixture();let u=await g.begin();g.reply("approve");await u.value;precondition(g.client.sessionUnlocked)
    g.effect=f.effect;g.effect["id"]=String(repeating:"q",count:43)
    let n=await g.begin();g.reply("approve");await n.value
    precondition(g.prompts==2 && g.posts.last?["decision"]=="approve-fresh","\(kind) \(target) is never covered by the unlock");g.client.close()
   }
   f.client.close();precondition(!f.client.sessionUnlocked,"closing the lane ends the session unlock")
  }
  print("PASS H1 allow-list: covered actions unlock; data location, purge, restore, eject, Coding expiry, Super, power and unknown actions always ask")
  // Recovery holds and requests without a session tag never open or use the unlock.
  for variant in ["review-hold","no-session","empty-session"] {
   let f=ConsequenceFixture()
   if variant=="review-hold" {f.effect=["id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"kind":"identity.review-hold","target":"studio","revision":1,"epoch":2,"expiresAt":f.clock+120_000]}
   else if variant=="no-session" {f.effect.removeValue(forKey:"session")} else {f.effect["session"]=""}
   for character in ["c","d"] {f.effect["id"]=String(repeating:character,count:43);let t=await f.begin();f.reply("approve");await t.value}
   precondition(f.prompts==2 && !f.client.sessionUnlocked && f.posts.allSatisfy{$0["decision"]=="approve-fresh"},"\(variant) always asks");f.client.close()
  }
  do {let f=ConsequenceFixture();f.effect["session"]="NOT-HEX";precondition(HostConfirmation(f.effect,now:f.clock)==nil);f.effect["session"]=1;precondition(HostConfirmation(f.effect,now:f.clock)==nil);f.client.close()}
  print("PASS review holds and unbound requests never use the session unlock")
  // After one unlock, ordinary requests need no prompt.
  do {
   let f=ConsequenceFixture()
   for character in ["c","d","e"] {
    f.effect["id"]=String(repeating:character,count:43)
    if character=="c" {let t=await f.begin();f.reply("approve");await t.value} else {await f.client.pollOnce()}
   }
   precondition(f.prompts==1 && f.posts.map{$0["decision"]!}==["approve-fresh","approve","approve"]);f.client.close()
  }
  print("PASS session unlock covers later ordinary requests")
  // RB3 M2: the unlock is bound to one admin session and epoch; another session or epoch asks again.
  for (field,value) in [("session",ConsequenceFixture.otherTag as Any),("epoch",3 as Any)] {
   let f=ConsequenceFixture();let t=await f.begin();f.reply("approve");await t.value;precondition(f.client.sessionUnlocked)
   f.effect["id"]=String(repeating:"r",count:43);f.effect[field]=value
   let n=await f.begin();f.reply("deny");await n.value
   precondition(f.prompts==2 && f.posts.last?["decision"]=="deny" && f.client.sessionUnlocked,"\(field) mismatch is not covered");f.client.close()
  }
  print("PASS M2 unlock is bound to one admin session")
  // Super grant: always a fresh prompt, never unlocks, never covered by the unlock.
  do {
   let f=ConsequenceFixture()
   let t=await f.begin();f.reply("approve");await t.value;precondition(f.client.sessionUnlocked)
   f.effect["kind"]="identity.remote";f.effect["target"]="person_"+String(repeating:"a",count:32)+": grant super"
   f.effect["details"]="Super device";f.effect["fingerprint"]=String(repeating:"c",count:64)
   for character in ["s","t"] {
    f.effect["id"]=String(repeating:character,count:43)
    let s=await f.begin();f.reply("approve");await s.value
   }
   precondition(f.prompts==3 && f.posts.count==3 && f.posts.suffix(2).allSatisfy{$0["decision"]=="approve-fresh"},"each Super grant asks again even while unlocked")
   f.effect["id"]=String(repeating:"u",count:43)
   let d=await f.begin();f.reply("deny");await d.value
   precondition(f.prompts==4 && f.posts.last?["decision"]=="deny" && f.client.sessionUnlocked);f.client.close()
   let g=ConsequenceFixture();g.effect=f.effect;g.effect["id"]=String(repeating:"v",count:43)
   let s=await g.begin();g.reply("approve");await s.value
   precondition(g.posts.last?["decision"]=="approve-fresh" && !g.client.sessionUnlocked,"a Super approval does not unlock the session");g.client.close()
  }
  print("PASS Super grant always asks for a fresh local authentication")
  for decision in ["deny","cancel"] {
   let f=ConsequenceFixture(),task=await f.begin();f.reply(decision);await task.value
   precondition(f.posts.map{$0["decision"]!}==[decision] && !f.client.sessionUnlocked);f.client.close()
  }
  // Lock, sleep and Stop end the unlock; the next request asks again.
  for event in ["session-resign","willSleep","screensDidSleep","Stop","dispose"] {
   let f=ConsequenceFixture(),t=await f.begin();f.reply("approve");await t.value;precondition(f.client.sessionUnlocked)
   f.hard(event);precondition(!f.client.sessionUnlocked,"\(event) ends the unlock");f.environment()
   if event=="Stop" {f.client.close();continue}
   f.effect["id"]=String(repeating:"z",count:43)
   let n=await f.begin();precondition(f.prompts==2);f.reply("approve");await n.value
   precondition(f.posts.last?["decision"]=="approve-fresh");f.client.close()
  }
  print("PASS lock/sleep/Stop end the session unlock")
  // Hard cancellation while authenticating: a late success never submits approval.
  for event in ["Cancel","Stop","close","dispose","launcher-loss","session-resign","willSleep","screensDidSleep","expiry"] {
   let f=ConsequenceFixture(),task=await f.begin()
   f.hard(event);f.environment();f.reply("approve")
   await task.value;await f.client.pollOnce()
   precondition(f.client.consequencePresentation==nil && !f.posts.contains{$0["decision"]!.hasPrefix("approve")},"\(event) must be terminal")
   precondition(f.prompts==1 && !f.client.sessionUnlocked,"late success after \(event) never unlocks");f.client.close();print("PASS hard cancellation \(event)")
  }
  // While the Mac session is unavailable nothing is prompted or posted.
  do {
   let f=ConsequenceFixture();f.environment(session:false);await f.client.pollOnce()
   precondition(f.prompts==0 && f.posts.isEmpty);f.client.close()
  }
  // A browser may be in front when review begins. Activate once and re-check the live request.
  for foreground in [true,false] {
   let f=ConsequenceFixture()
   f.effect=["id":f.id,"digest":String(repeating:"b",count:64),"kind":"identity.review-hold","target":"studio","revision":1,"epoch":2,"expiresAt":f.clock+120_000]
   f.environment(session:false);await f.client.pollOnce()
   precondition(f.activations==0 && f.prompts==0 && f.posts.isEmpty)
   f.environment(active:false);await f.client.pollOnce()
   precondition(f.activations==1 && f.prompts==0 && f.posts.isEmpty)
   if foreground {f.environment();let t=await f.begin();f.reply("approve");await t.value}
   else {await f.client.pollOnce()}
   await f.client.pollOnce()
   precondition(f.activations==1 && f.prompts==(foreground ? 1:0) && f.posts.count==1)
   precondition(f.posts[0]["decision"]==(foreground ? "approve-fresh":"cancel"))
   f.client.close()
  }
  do {
   let f=ConsequenceFixture();f.environment(active:false)
   let task=await f.begin();f.reply("approve");await task.value
   precondition(f.activations==0 && f.client.sessionUnlocked && f.posts.first?["decision"]=="approve-fresh")
   f.client.close()
  }
  print("PASS hold activation, refusal and ordinary session behavior")
  for field in ["kind","target"] {
   // A recovery hold has a closed kind/target vocabulary; anything else is refused without a prompt.
   let f=ConsequenceFixture();f.effect=["id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"kind":"identity.review-hold","target":"studio","revision":1,"epoch":2,"expiresAt":f.clock+120_000]
   f.effect[field]="foreign";await f.client.pollOnce()
   precondition(f.prompts==0 && f.posts.isEmpty);f.client.close()
  }
  // R40-1: Stop must cancel before slow chat observation or a declined alert.
  var stopFailures=0
  func checkStop(_ value:Bool,_ label:String) {
   print("\(value ? "PASS":"FAIL") R40-1 \(label)")
   if !value {stopFailures+=1}
  }
  for outcome in ["complete","decline-chat","decline-unknown"] {
   let f=ConsequenceFixture(),launcher=ConsequenceLauncher(f.client,suspendPreparation:true)
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},makeLauncher:{launcher},sleep:{launcher.isRunning=false;launcher.exitCode=0},forgetLocalKeys:{preconditionFailure("no cleanup")})
   host.setConsequenceEnvironment(.foreground);await host.start()
   let pending=await f.begin()
   let label="authenticating/\(outcome)"
   var alerts=0
   let stop=Task{await host.shutdown(confirmChat:{_ in
    alerts+=1;checkStop(host.consequencePresentation==nil,label+" hidden during Chat alert");return false
   },confirmUnknown:{
    alerts+=1;checkStop(host.consequencePresentation==nil,label+" hidden during unknown alert");return false
   })}
   await f.until{launcher.preparation != nil}
   checkStop(launcher.cancellations==1,label+" cancelled before suspended observation")
   checkStop(host.consequencePresentation==nil,label+" hidden during suspended observation")
   f.reply("approve") // A late success after Stop must not revive this request.
   var joined=false
   let secondStop=Task{joined=true;return await host.shutdown()}
   await f.until{joined}
   checkStop(launcher.cancellations==2,label+" repeated Stop cancels before joining flight")
   let preparation=launcher.preparation!;launcher.preparation=nil
   if outcome=="decline-unknown" {preparation.resume(throwing:ControllerIntentError.unconfirmed)}
   else {preparation.resume(returning:outcome=="decline-chat" ? ControllerChatShutdown(requestId:"chat",sessionId:"session"):nil)}
   let stopped=await stop.value,joinedResult=await secondStop.value
   checkStop(stopped==(outcome=="complete") && joinedResult==stopped,label+" shared shutdown result")
   if outcome != "complete" {
    checkStop(alerts==1 && launcher.stops==0 && launcher.isRunning,label+" declined alert preserves Chat/launcher")
    checkStop(host.consequencePresentation==nil,label+" declined alert cannot restore presentation")
   } else {checkStop(launcher.stops==1,label+" one independent Stop signal")}
   await pending.value
   checkStop(!f.posts.contains{$0["decision"]!.hasPrefix("approve")} && !f.client.sessionUnlocked,label+" no approving POST, no unlock")
   f.environment();await f.client.pollOnce()
   checkStop(f.prompts==1 && host.consequencePresentation==nil,label+" refresh/re-poll cannot revive")
   if outcome != "complete" {
    f.effect["id"]=String(repeating:"e",count:43)
    let fresh=await f.begin();f.reply("approve");await fresh.value
    precondition(f.posts.last?["id"]==f.id && f.posts.last?["decision"]=="approve-fresh" && f.prompts==2)
   }
   f.client.close()
  }
  print("R40-1 Stop-window failures: \(stopFailures)")
  if stopFailures>0 {exit(1)}
  print("PASS session unlock, Super fresh authentication, hard cancellation and immediate host Stop; injected platform only")
 }
}
@MainActor final class ConsequenceLauncher:ControllerLauncher {
 let entry:HostEntryClient;var isRunning=true;var exitCode:Int32?;var stops=0
 let suspendPreparation:Bool
 var preparation:CheckedContinuation<ControllerChatShutdown?,Error>?,cancellations=0
 init(_ entry:HostEntryClient,suspendPreparation:Bool=false){self.entry=entry;self.suspendPreparation=suspendPreparation}
 func setConsequenceEnvironment(_ environment:ConsequenceEnvironment){entry.setConsequenceEnvironment(environment)}
 var consequencePresentation:ConsequencePresentation? {entry.consequencePresentation}
 var consequenceStatus:String? {entry.consequenceStatus}
 func applyConsequence(_ id:String)->Bool {entry.applyConsequence(id)}
 func cancelConsequence(_ id:String?){cancellations+=1;entry.cancelConsequence(id)}
 func requestGracefulStop(){stops+=1;entry.cancelPairing()}
 func prepareChatShutdown() async throws -> ControllerChatShutdown? {
  guard suspendPreparation else{return nil}
  return try await withCheckedThrowingContinuation{preparation=$0}
 }
 func requestConfirmedStop(_ target:ControllerChatShutdown?) async throws {requestGracefulStop()}
}
