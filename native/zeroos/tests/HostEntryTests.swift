import Foundation
@main struct HostEntryTests {
 @MainActor static func main() async throws {
  var clock=1_800_000_000_000.0
  let row:[String:Any]=["id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"kind":"identity.review-hold","target":"studio","revision":1,"epoch":2,"expiresAt":clock+120_000]
  precondition(HostConfirmation(row,now:clock) != nil)
  var person=row;person["target"]="person_"+String(repeating:"a",count:32)
  guard let personEffect=HostConfirmation(person,now:clock) else {preconditionFailure("registered person hold must parse")}
  precondition(personEffect.actionTitle=="Release person recovery hold")
  precondition(personEffect.reason.contains(person["target"] as! String) && !personEffect.sessionCovered)
  precondition(HostConfirmation(row,now:clock)!.actionTitle=="Release Admin recovery hold")
  for target in ["person_", "person_"+String(repeating:"A",count:32), "person_"+String(repeating:"a",count:31), "person_"+String(repeating:"a",count:33), "person_"+String(repeating:"a",count:32)+"\n", "../studio"] {
   var malformed=person;malformed["target"]=target;precondition(HostConfirmation(malformed,now:clock)==nil)
  }
  var changed=row;changed["kind"]="backup.restore";precondition(HostConfirmation(changed,now:clock)==nil)
  changed=row;changed["target"]="foreign";precondition(HostConfirmation(changed,now:clock)==nil)
  changed=row;changed["unexpected"]=true;precondition(HostConfirmation(changed,now:clock)==nil)
  precondition(HostConfirmation(row,now:clock+120_000)==nil)
  var calls:[URLRequest]=[]
  var decision="cancel"
  var expire=false
  var requestNumber=0
  let client=HostEntryClient(exchange:{request in
    calls.append(request)
    if request.httpMethod=="GET" {
      var effect=requestNumber<=3 ? row:person;effect["id"]=String(repeating:String(requestNumber),count:43)
      return (try JSONSerialization.data(withJSONObject:["confirmation":effect]),200)
    }
    if request.url!.path.hasSuffix("/entry") {return (try JSONSerialization.data(withJSONObject:["entry":String(repeating:"e",count:43)]),200)}
    return (Data("{\"ok\":true}".utf8),200)
  },authenticate:{reason,expiresAt in
    let target=requestNumber<=3 ? "studio":person["target"] as! String
    precondition(reason.contains("Release the Identity hold on \(target), revision 1, epoch 2."),"actual authentication reason must identify exact hold target/revision/epoch")
    precondition(reason.contains(row["digest"] as! String) && reason.contains("does not change lifecycle or permissions"))
    precondition(expiresAt==row["expiresAt"] as! Double)
    if expire {clock+=120_001};return decision
  },now:{clock},consequenceIsCurrent:{true})
  client.setConsequenceEnvironment(.foreground)
  let handshake=try JSONSerialization.jsonObject(with:client.handshake()) as! [String:Any]
  precondition(Set(handshake.keys)==["v","key"] && (handshake["key"] as! String).count==43)
  let url=try await client.entryURL();precondition(url.fragment=="entry="+String(repeating:"e",count:43))
  let startURL=try await client.entryURL(start:true);precondition(startURL.fragment!.hasSuffix("&start=1"))
  precondition(calls[0].value(forHTTPHeaderField:"X-Zeroos-Host-Key")==handshake["key"] as? String)
  precondition(calls[0].value(forHTTPHeaderField:"Cookie")==nil && calls[0].value(forHTTPHeaderField:"Origin")==nil && !calls[0].httpShouldHandleCookies)
  for value in ["deny","cancel","approve","deny","cancel","approve"] {
    requestNumber+=1
    decision=value
    let polling=Task{await client.pollOnce()}
    // Owner t519u: the local decision itself submits; there is no separate Apply step.
    await polling.value
    let response=try JSONSerialization.jsonObject(with:calls.last!.httpBody!) as! [String:String]
    precondition(response==["id":String(repeating:String(requestNumber),count:43),"digest":row["digest"] as! String,"decision":value=="approve" ? "approve-fresh":value])
  }
  // The approve above unlocked the session; lock it so the late-decision case exercises a real prompt.
  // RB3 H1: a recovery hold is not on the session allow-list; it is always a fresh decision and never unlocks.
  precondition(!client.sessionUnlocked,"a review hold never unlocks the admin session");client.lockSession()
  requestNumber+=1;expire=true;let before=calls.count;await client.pollOnce();precondition(calls.count==before+1,"late decision must not post")
  client.close();do {_ = try await client.entryURL();preconditionFailure("closed mint")}catch{}
  var resume:CheckedContinuation<String,Never>?
  var posts=0
  let lost=HostEntryClient(exchange:{request in
    if request.httpMethod=="POST" {posts+=1;return(Data("{}".utf8),200)}
    var fresh=person;fresh["expiresAt"]=clock+120_000
    return(try JSONSerialization.data(withJSONObject:["confirmation":fresh]),200)
  },authenticate:{_,_ in await withCheckedContinuation{resume=$0}},now:{clock},consequenceIsCurrent:{true})
  lost.setConsequenceEnvironment(.foreground)
  let poll=Task{await lost.pollOnce()};while resume==nil {await Task.yield()};lost.close();resume?.resume(returning:"approve");await poll.value;precondition(posts==0,"controller loss fences callback")
  // Other effects retain their existing native reason policy; no high-level confirm callback bypasses selection.
  for (kind,target,expected) in [("backup.restore","synthetic backup",HostEntryClient.freshReason),
      ("identity.remote","new person: invite",HostEntryClient.unlockReason),
      ("identity.remote","person_"+String(repeating:"a",count:32)+": grant super",HostEntryClient.superReason),
      ("identity.remote","person_"+String(repeating:"a",count:32)+": grant power",HostEntryClient.powerReason),
      ("identity.remote","person_"+String(repeating:"a",count:32)+": allow invite",HostEntryClient.inviteReason)] {
   var effect=row;effect["kind"]=kind;effect["target"]=target;effect["details"]="Synthetic exact effect";effect["fingerprint"]=String(repeating:"f",count:64);effect["expiresAt"]=clock+120_000
   var prompts=0,posted=false
   let policy=HostEntryClient(exchange:{request in
    if request.httpMethod=="GET" {return(try JSONSerialization.data(withJSONObject:["confirmation":effect]),200)}
    let reply=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String];precondition(reply["decision"]=="cancel");posted=true
    return(Data("{\"ok\":true}".utf8),200)
   },authenticate:{reason,_ in precondition(reason==expected);prompts+=1;return "cancel"},now:{clock},consequenceIsCurrent:{true})
   policy.setConsequenceEnvironment(.foreground);await policy.pollOnce();precondition(prompts==1 && posted);policy.close()
  }
  let legacyEntry=String(repeating:"l",count:43)
  let off=HostEntryClient(exchange:{_ in (try JSONSerialization.data(withJSONObject:["legacyEntry":legacyEntry]),200)})
  let legacy=try await off.entryURL(start:true)
  precondition(legacy.fragment=="entry="+legacyEntry+"&mode=legacy");off.close()
  for body in [["legacyEntry":"invalid"],["legacyEntry":legacyEntry,"entry":legacyEntry]] {
   let refused=HostEntryClient(exchange:{_ in (try JSONSerialization.data(withJSONObject:body),200)})
   do {_ = try await refused.entryURL();preconditionFailure("unexpected legacy entry")}catch{}
   refused.close()
  }
  for state in ["uninitialized","unreadable","closed"] {
   let recovery=HostEntryClient(exchange:{_ in (try JSONSerialization.data(withJSONObject:["status":"unavailable","state":state]),200)})
   let url=try await recovery.entryURL(start:true);precondition(url.absoluteString=="http://127.0.0.1:8080/","unavailable Open reaches recovery without credentials or Start");recovery.close()
  }
  let transient:[(Int,HostEntryRetryableFailure?)]=[(403,.forbidden),(409,.conflict),(500,nil)]
  for (status,expected) in transient {
   let waiting=HostEntryClient(exchange:{request in
    precondition(request.url!.path=="/identity/host/entry" && request.timeoutInterval==0.5)
    return (Data("{}".utf8),status)
   })
   do {
    _ = try await waiting.entryURL(timeout:0.5)
    preconditionFailure("A non-successful entry response must not mint an entry")
   } catch {
    precondition(HostEntryRetryableFailure.classify(error)==expected)
   }
   waiting.close()
  }
  for value:[String:Any] in [["target":NSNull()],["target":["requestId":"chat","sessionId":"session"]],["status":"unavailable","state":"disabled"]] {
   let observer=HostEntryClient(exchange:{request in
    precondition(request.url!.path=="/identity/host/chat-shutdown" && request.httpMethod=="GET")
    precondition(request.value(forHTTPHeaderField:"Cookie")==nil && request.value(forHTTPHeaderField:"Origin")==nil)
    return (try JSONSerialization.data(withJSONObject:value),200)
   })
   let observed=try await observer.chatShutdownObservation()
   precondition(observed.disabled==(value["state"] as? String=="disabled"))
   precondition(observed.target==(value["target"] is [String:String] ? ControllerChatShutdown(requestId:"chat",sessionId:"session"):nil));observer.close()
  }
  for value:[String:Any] in [[:],["target":["requestId":"chat"]],["target":NSNull(),"extra":true],["status":"unavailable","state":"unreadable"],["target":["requestId":"bad id","sessionId":"session"]]] {
   let observer=HostEntryClient(exchange:{_ in (try JSONSerialization.data(withJSONObject:value),200)})
   do {_ = try await observer.chatShutdownObservation();preconditionFailure("unknown observation accepted")}catch{};observer.close()
  }
  var releaseObservation:CheckedContinuation<(Data,Int),Never>?
  let observer=HostEntryClient(exchange:{_ in await withCheckedContinuation{releaseObservation=$0}})
  let observing=Task{try await observer.chatShutdownObservation()};while releaseObservation==nil {await Task.yield()}
  observer.cancelPairing();releaseObservation?.resume(returning:(Data("{\"target\":null}".utf8),200))
  do {_ = try await observing.value;preconditionFailure("late observation accepted")}catch{};observer.close()
  // Pathless handoff has no selected URL, filesystem effect or fresh-auth claim.
  for scenario in ["valid","expired","malformed","refused","loss","locked","unavailable"] {
   var shown=0,acks=0,auths=0
   var pickerClient:HostEntryClient!
   let pickerID=String(repeating:"p",count:43)
   pickerClient=HostEntryClient(exchange:{request in
    if request.url!.path.hasSuffix("/confirmation") {return(Data("{\"confirmation\":null}".utf8),200)}
    precondition(request.url!.path=="/identity/host/backup-folder-picker")
    if request.httpMethod=="GET" {
     var item:[String:Any]=["id":pickerID,"expiresAt":clock+(scenario=="expired" ? -1:30_000)]
     if scenario=="malformed" {item["path"]="/never/from/browser"}
     return(try JSONSerialization.data(withJSONObject:["picker":item]),200)
    }
    let body=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String]
    precondition(body==["id":pickerID]);acks+=1
    if scenario=="loss" {pickerClient.setConsequenceEnvironment(.unavailable);pickerClient.setConsequenceEnvironment(.foreground)}
    return(Data("{\"ok\":true}".utf8),scenario=="refused" ? 409:200)
   },authenticate:{_,_ in auths+=1;return "approve"},now:{clock})
   pickerClient.canPresentBackupFolderPicker={scenario != "unavailable"}
   pickerClient.onBackupFolderPicker={shown+=1}
   pickerClient.setConsequenceEnvironment(scenario=="locked" ? .unavailable:.foreground)
   await pickerClient.pollOnce()
   precondition(shown==(scenario=="valid" ? 1:0),scenario)
   precondition(auths==0,"handoff cannot fabricate native authentication")
   if scenario=="valid" {await pickerClient.pollOnce();precondition(shown==1 && acks==1,"duplicate cannot reopen")}
   pickerClient.close()
  }
  print("Host entry/Studio and registered person/closed effect/cancel/deny/approve/expiry/late loss tests PASS; injected HTTP and confirmation, no LocalAuthentication UI.")
 }
}
