import Foundation
import CryptoKit
import Darwin
// Pure fault seam: shadow only this module's fsync; normal calls reach Darwin.
nonisolated(unsafe) var failSyncNumber=0
nonisolated(unsafe) var syncNumber=0
nonisolated(unsafe) var failAllSync=false
nonisolated(unsafe) var failRemoval=false
func unlinkat(_ fd:Int32,_ name:UnsafePointer<CChar>,_ flags:Int32)->Int32 {if failRemoval && String(cString:name)=="controller-paired-keys.json" {errno=EIO;return -1};return Darwin.unlinkat(fd,name,flags)}
func fsync(_ fd:Int32)->Int32 {syncNumber+=1;if failAllSync || syncNumber==failSyncNumber {errno=EIO;return -1};return Darwin.fsync(fd)}
@MainActor final class RecoveryEntryLauncher:ControllerLauncher {
 let entry:HostEntryClient;var isRunning=true;var exitCode:Int32?
 init(_ entry:HostEntryClient){self.entry=entry}
 var pairingStatus:String? {entry.pairingStatus}
 func forgetPairedKeys() async throws {try await entry.forget()}
 func beginContentPairing() async throws {try await entry.beginContentPairing()}
 func requestGracefulStop(){}
}
@main struct PairingRecoveryTests {
 @MainActor static func main() async throws {
  var checks=0
  func check(_ ok:Bool,_ message:String){precondition(ok,message);checks+=1;print("PASS: \(message)")}
  let fm=FileManager.default,root=URL(fileURLWithPath:"/private/tmp").appendingPathComponent("run26-recovery-"+UUID().uuidString).resolvingSymlinksInPath()
  try fm.createDirectory(at:root,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  func directory(_ name:String)throws->URL {let p=root.appendingPathComponent(name);try fm.createDirectory(at:p,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700]);return p}
  func key()->String {P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")}
  var clock=1_800_000_000_000.0
  let entry=String(repeating:"e",count:43),entryHash=SHA256.hash(data:Data(String(repeating:"e",count:43).utf8)).map{String(format:"%02x",$0)}.joined(),storeId=UUID().uuidString.lowercased(),nonce=String(repeating:"n",count:43)
  var nextEntry=entry
  var row:[String:Any]=[:],prompts=0,revokes=0,approvals=0,denials=0,status=200,offline=false,timeout=false,decision="approve"
  var lastPairDecision:String?
  var onAdminSubmit:(()->Void)?
  var onRevoke:(()->Void)?,onConfirm:(()->Void)?
  let exchange:HostEntryClient.Exchange={req in
   check(req.value(forHTTPHeaderField:"X-Zeroos-Host-Key")?.count==43 && req.value(forHTTPHeaderField:"Cookie")==nil,"private K lane only")
   if req.url!.path.hasSuffix("/forget") {revokes+=1;onRevoke?();if offline {throw URLError(.cannotConnectToHost)};if timeout {throw URLError(.timedOut)};return(Data("{\"ok\":true}".utf8),status)}
   if req.url!.path.hasSuffix("/pair-content") {return(try JSONSerialization.data(withJSONObject:["nonce":nonce,"expiresAt":clock+60_000]),200)}
   if req.url!.path.hasSuffix("/entry") {return(try JSONSerialization.data(withJSONObject:["entry":nextEntry]),200)}
   if req.httpMethod=="GET" {return(try JSONSerialization.data(withJSONObject:["confirmation":row]),200)}
   let fields=try JSONSerialization.jsonObject(with:req.httpBody!) as! [String:Any]
    let body=fields.compactMapValues{$0 as? String}
    let wait=fields["awaitAdminIssuance"] as? Bool==true
    if wait {
     onAdminSubmit?()
     precondition(Set(fields.keys)==["id","digest","decision","awaitAdminIssuance"])
     precondition(row["ceiling"] as? String=="admin" && body["id"]==row["id"] as? String && body["digest"]==row["digest"] as? String)
     precondition(["approve-known","approve-fresh"].contains(body["decision"] ?? ""))
    } else {precondition(body.count==fields.count)}
    let acceptedAdmin:[String:Any]=["ok":true,"id":body["id"]!,"digest":body["digest"]!,"decision":body["decision"]!,"ceiling":"admin","issued":true]
   check(body["id"]==row["id"] as? String && body["digest"]==row["digest"] as? String,"exact response binding")
   lastPairDecision=body["decision"]
   if body["decision"]!.hasPrefix("approve") {approvals+=1} else {denials+=1}
   if wait {return(try JSONSerialization.data(withJSONObject:acceptedAdmin),200)}
    return(Data("{\"ok\":true}".utf8),200)
  }
  func setRow(_ ceiling:String="content",intent:Any=NSNull()) {row=["kind":"identity.pair","id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"publicKey":key(),"ceiling":ceiling,"entryHash":ceiling=="admin" ? entryHash : NSNull(),"intent":intent,"storeId":storeId,"epoch":1,"generation":0,"expiresAt":clock+60_000]}
  // RB3 N1: pairing is only processed while the Mac session is available (the controller always reports it).
  func client(_ store:RememberedKeys)->HostEntryClient {let made=HostEntryClient(exchange:exchange,remembered:store,confirmPair:{_ in prompts+=1;onConfirm?();return decision},now:{clock});made.setConsequenceEnvironment(.foreground);return made}
  // Reuse only the remembered key. A new browser entry has its own reservation and request.
  func freshAdminReentry(_ host:HostEntryClient) async throws {
   nextEntry=String(repeating:"z",count:43)
   defer {nextEntry=entry}
   _ = try await host.entryURL()
   row["entryHash"]=SHA256.hash(data:Data(nextEntry.utf8)).map{String(format:"%02x",$0)}.joined()
   row["id"]=String(repeating:"k",count:43)
   row["digest"]=String(repeating:"1",count:64)
   await host.pollOnce()
  }
  let good=RememberedKeys(directory:try directory("good")),c=client(good)
  setRow();await c.pollOnce();check(prompts==0 && approvals==0 && denials==1,"unsolicited unknown content cannot prompt or approve");check(c.pairingStatus==nil,"unsolicited content cannot drive recovery advice")
  try await c.beginContentPairing();setRow(intent:nonce);await c.pollOnce();check(prompts==1 && approvals==1 && (try? good.read())?.count==1,"deliberate Pair ZER0 permits exact-code ceremony and remembrance")
  check(lastPairDecision=="approve-fresh","first pairing uses fresh local approval")
  // Replaying the consumed intent must fail even for the newly remembered key.
  await c.pollOnce()
  check(lastPairDecision=="deny" && denials==2 && prompts==1 && approvals==1,"a saved key cannot replay its consumed pairing intent")
  // The next bound resume has its own request and no fresh pairing intent.
  row["id"]=String(repeating:"c",count:43);row["digest"]=String(repeating:"d",count:64);row["intent"]=NSNull()
  await c.pollOnce()
  check(lastPairDecision=="approve-known" && prompts==1 && approvals==2,"remembered reentry without a new consent window")
  setRow(intent:nonce);await c.pollOnce();check(lastPairDecision=="deny" && denials==3 && prompts==1 && approvals==2,"intent consumed before first prompt; attacker cannot repeat prompt")
  try await c.beginContentPairing();setRow(intent:nonce);clock+=60_001;row["expiresAt"]=clock+60_000;await c.pollOnce();check(prompts==1,"expired consent cannot prompt");check(c.pairingStatus==nil,"expired pairing status disappears")
  try await c.beginContentPairing();setRow(intent:nonce);c.cancelPairing();await c.pollOnce();check(prompts==1,"Stop invalidates consent")
  c.close()
  let capacityStore=RememberedKeys(directory:try directory("capacity")),capacityClient=client(capacityStore)
  for _ in 0..<4 {try capacityStore.remember(RememberedKey(publicKey:key(),ceiling:"content",storeId:storeId,epoch:1,pairedAt:clock))}
  setRow("admin");_ = try await capacityClient.entryURL();await capacityClient.pollOnce();let adminRow=row,capacityApprovals=approvals
  setRow();await capacityClient.pollOnce();check(capacityClient.pairingStatus==nil,"untrusted full-list request has no recovery advice");row=adminRow;await capacityClient.pollOnce()
  check(approvals==capacityApprovals && lastPairDecision=="cancel","consumed Admin request must not be approved twice")
  let capacityPrompts=prompts
  try await freshAdminReentry(capacityClient)
  check(approvals==capacityApprovals+1 && lastPairDecision=="approve-known" && prompts==capacityPrompts,"unsolicited fifth content key cannot latch remembered Admin reentry")
  capacityClient.close()
  check(HostEntryClient.pairingPausedText=="Pairing paused. Report this message." && !HostEntryClient.pairingPausedText.contains("Disconnect all") && !HostEntryClient.pairingPausedText.contains("Forget"),"latched Pair fallback text names no slot-burning action")
  for event in ["lock","sleep"] {
   for stage in ["before","pending"] {
    let name="admin-\(event)-\(stage)"
    let store=RememberedKeys(directory:try directory(name)),host=client(store)
    var sent=false,cancelled=false
    func interrupt() {
     if event=="lock" {host.lockSession()}
     else {host.setConsequenceEnvironment(.unavailable);host.setConsequenceEnvironment(.foreground)}
    }
    setRow("admin")
    _ = try await host.entryURL()
    if stage=="before" {onConfirm=interrupt}
    onAdminSubmit={
     sent=true
     if stage=="pending" {interrupt();cancelled=Task.isCancelled}
    }
    await host.pollOnce()
    onAdminSubmit=nil;onConfirm=nil
    check(sent==(stage=="pending") && cancelled==sent,"\(name) stops the exact submission")
    check(!host.sessionUnlocked && (try? store.read())?.isEmpty==true && host.pairingStatus==nil,"\(name) ignores late success and stays locked")
    let before=prompts
    try await freshAdminReentry(host)
    check(prompts==before+1 && lastPairDecision=="approve-fresh" && host.sessionUnlocked && (try? store.read())?.count==1,"\(name) allows a fresh request")
    host.close()
   }
  }
  for shape in ["corrupt","mode","symlink","hardlink","full","unsafe-parent","unwritable-parent"] {
   let dir=try directory(shape),store=RememberedKeys(directory:dir),file=dir.appendingPathComponent("controller-paired-keys.json"),outside=root.appendingPathComponent(shape+"-outside")
   try Data("sentinel".utf8).write(to:outside)
   try store.forget()
   switch shape {
   case "corrupt":try Data("bad".utf8).write(to:file);chmod(file.path,0o600)
   case "mode":chmod(file.path,0o644)
   case "symlink":try fm.removeItem(at:file);try fm.createSymbolicLink(at:file,withDestinationURL:outside)
   case "hardlink":try fm.removeItem(at:file);guard link(outside.path,file.path)==0 else{fatalError("link fixture")}
   case "full":for _ in 0..<4 {try store.remember(RememberedKey(publicKey:key(),ceiling:"admin",storeId:storeId,epoch:1,pairedAt:clock))}
   case "unsafe-parent":chmod(dir.path,0o722)
   default:chmod(dir.path,0o500)
   }
   let x=client(store);setRow("admin");_ = try await x.entryURL();let before=prompts;await x.pollOnce()
   // An unwritable but readable empty record reaches a decision, then latches writeUncertain.
   if shape=="full" {
    let status=x.pairingStatus ?? ""
    check(status.contains("Saved pairings are full") && status.contains("Disconnect all browsers on this computer") && status.contains("Open zeroOS"),
          "full Mac browser slots identify the existing recovery action")
   } else {
    check(x.pairingStatus?.contains("New pairing is paused")==true && x.pairingStatus?.contains("Choose")==false,"\(shape) visible recovery advice without a slot-burning action")
   }
   if shape != "unwritable-parent" {check(prompts==before,"\(shape) does not prompt or approve unknown key")}
   let oldRevokes=revokes
   do {try await x.forget()}catch{}
   check(revokes==oldRevokes+1,"\(shape) revocation attempted regardless of file health")
   check((try? String(contentsOf:outside,encoding:.utf8))=="sentinel","\(shape) outside target/alias bytes unchanged")
   if shape.hasSuffix("parent") {check(x.pairingStatus?.contains("Local key removal NOT confirmed")==true,"unsafe cleanup distinguished from confirmed revocation");chmod(dir.path,0o700);try await x.forget()}
   check((try? store.read())?.isEmpty==true,"\(shape) recovered empty durable record")
   let attrs=try fm.attributesOfItem(atPath:file.path);check((attrs[.posixPermissions] as! NSNumber).intValue==0o600,"recovery preserves 0600")
   setRow("admin");_ = try await x.entryURL();await x.pollOnce();let after=prompts,savedApprovals=approvals
   check(lastPairDecision=="approve-fresh" && x.sessionUnlocked,"\(shape) new Admin approval succeeded")
   await x.pollOnce()
   check(prompts==after && approvals==savedApprovals && lastPairDecision=="cancel","\(shape) consumed request rejected")
   try await freshAdminReentry(x)
   check(prompts==after && approvals==savedApprovals+1 && lastPairDecision=="approve-known" && (try? store.read())?.count==1,"\(shape) successful new pair and remembered reentry")
   x.close()
  }
  for shape in ["symlink","hardlink"] {
   let dir=try directory("fallback-"+shape),store=RememberedKeys(directory:dir),file=dir.appendingPathComponent("controller-paired-keys.json"),outside=root.appendingPathComponent("fallback-"+shape+"-target")
   try Data("sentinel".utf8).write(to:outside)
   if shape=="symlink" {try fm.createSymbolicLink(at:file,withDestinationURL:outside)} else {check(link(outside.path,file.path)==0,"fallback hardlink fixture")}
   syncNumber=0;failSyncNumber=1;try store.forget();failSyncNumber=0
   check((try? String(contentsOf:outside,encoding:.utf8))=="sentinel" && (try? store.read())?.isEmpty==true,"unlink fallback preserves \(shape) target/alias")
  }
  let store=RememberedKeys(directory:try directory("unconfirmed")),x=client(store)
  setRow("admin");_ = try await x.entryURL();await x.pollOnce();let savedKey=row["publicKey"] as! String
  for failure in ["offline","denied","timeout"] {
   offline=failure=="offline";timeout=failure=="timeout";status=failure=="denied" ? 403:200
   do {try await x.forget();preconditionFailure("unconfirmed revoke accepted")}catch{}
   check(x.pairingStatus?.contains("NOT confirmed")==true,"\(failure) does not claim revoked")
   clock+=61_000;row["expiresAt"]=clock+60_000
   let incomplete=x.pairingStatus
   do {try await x.beginContentPairing();preconditionFailure("latched Pair accepted")}catch{}
   check(x.pairingStatus==incomplete,"deliberate Pair preserves the separate incomplete Forget outcomes")
   check(x.pairingStatus?.contains("Forget incomplete")==true && x.pairingStatus?.contains("Retry Forget")==true,"incomplete Forget remains actionable beyond 60 seconds")
   check((try? store.read())?.isEmpty==true,"unconfirmed server still attempts durable local cleanup")
   _ = try await x.entryURL();let count=approvals;await x.pollOnce();check(approvals==count,"\(failure) prevents stale auto-approval")
  }
  offline=false;timeout=false;status=200;try await x.forget()
  for failAt in [1,2] {
   syncNumber=0;failSyncNumber=failAt
   try await x.forget();failSyncNumber=0
   check(x.pairingStatus?.contains("Forget completed")==true,"fsync \(failAt) replacement failure recovered by durable fallback")
   check((try? store.read())?.isEmpty==true,"fallback leaves no remembered key")
  }
  // Owner Option A: all cleanup fails, latch now; old trust may survive a new controller.
  try store.remember(RememberedKey(publicKey:savedKey,ceiling:"content",storeId:storeId,epoch:1,pairedAt:clock))
  let beforeFailedCleanup=try Data(contentsOf:store.directory.appendingPathComponent("controller-paired-keys.json"))
  failAllSync=true;failRemoval=true
  do {try await x.forget();preconditionFailure("server-only Forget accepted as complete")}catch{}
  check(x.pairingStatus?.contains("zeroOS saved the sign-out")==true && x.pairingStatus?.contains("may survive")==false,"server-only Forget shows durable server revocation and incomplete local cleanup")
  offline=true
  do {try await x.forget();preconditionFailure("all-failed Forget accepted")}catch{}
  failAllSync=false;failRemoval=false;offline=false
  check(x.pairingStatus?.contains("Forget incomplete")==true && x.pairingStatus?.contains("may survive controller restart")==true,"accepted restart limitation disclosed with both unconfirmed outcomes")
  check((try? Data(contentsOf:store.directory.appendingPathComponent("controller-paired-keys.json")))==beforeFailedCleanup,"all failed cleanup preserves original bytes")
  setRow();row["publicKey"]=savedKey;let countBefore=approvals;await x.pollOnce();check(approvals==countBefore,"same-controller uncertainty latch refuses remembered approval")
  let restarted=client(store);await restarted.pollOnce();check(approvals==countBefore+1,"Option A accepted restart can reapprove surviving remembered key")
  try await x.forget();await restarted.pollOnce();check(approvals==countBefore+1,"successful retry removes trust for other controller too");restarted.close()
  // Unlink succeeds but directory sync fails: absence is not confirmed durability.
  failAllSync=true
  do {try await x.forget();preconditionFailure("directory ambiguity accepted")}catch{}
  failAllSync=false;check(x.pairingStatus?.contains("Local key removal NOT confirmed")==true,"directory-sync failure is incomplete even if entry is absent")
  try await x.forget()
  setRow("admin");_ = try await x.entryURL();syncNumber=0;failSyncNumber=1;await x.pollOnce();failSyncNumber=0
  check(x.pairingStatus?.contains("writeUncertain")==true,"failed remembrance explicitly reports writeUncertain after accepted one-entry decision")
  let approvalsAfterWrite=approvals;await x.pollOnce();check(approvals==approvalsAfterWrite,"rememberingFailed latch prevents further approval");try await x.forget()
  setRow("admin");_ = try await x.entryURL();onConfirm={x.cancelPairing()};let before=approvals;await x.pollOnce();check(approvals==before,"late Owner callback after Stop cannot approve");onConfirm=nil
  onRevoke={x.cancelPairing()};do {try await x.forget();preconditionFailure("late revoke receipt accepted")}catch{};check(x.pairingStatus?.contains("NOT confirmed")==true,"late revocation callback cannot clear latch");onRevoke=nil
  try await x.forget();x.close()
  let disabled=HostEntryClient(exchange:{request in
   if request.url?.path.hasSuffix("/entry")==true {
    return (try JSONSerialization.data(withJSONObject:["legacyEntry":entry]),200)
   }
   return (Data("{\"status\":\"unavailable\",\"state\":\"disabled\"}".utf8),200)
  },remembered:store)
  check(!disabled.canPairContent,"unknown Identity cannot offer Pair")
  let disabledURL=try await disabled.entryURL();check(disabledURL.absoluteString=="http://127.0.0.1:8080/#entry="+entry+"&mode=legacy" && !disabled.canPairContent,"disabled keeps normal Open and hides Pair")
  try await disabled.beginContentPairing();try await disabled.forget();check(disabled.pairingStatus?.contains("Identity is OFF")==true && disabled.pairingStatus?.contains("Server revoked")==false,"disabled local Forget never claims session revocation");disabled.close()
  // R33-1: the controller retains outcome facts, never an ended launcher's pause.
  for failure in ["all","server","local"] {
   let retainedStore=RememberedKeys(directory:try directory("relaunch-"+failure))
   let rememberedAdmin=key(),rememberedContent=key()
   for (publicKey,ceiling) in [(rememberedAdmin,"admin"),(rememberedContent,"content")] {
    try retainedStore.remember(RememberedKey(publicKey:publicKey,ceiling:ceiling,storeId:storeId,epoch:1,pairedAt:clock))
   }
   var launchers:[RecoveryEntryLauncher]=[]
   let host=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},
    makeLauncher:{let l=RecoveryEntryLauncher(client(retainedStore));launchers.append(l);return l},
    forgetLocalKeys:{preconditionFailure("running launcher must own Forget")})
   host.setConsequenceEnvironment(.foreground);await host.start();let a=launchers[0]
   offline=failure != "local";failAllSync=failure != "server";failRemoval=failAllSync
   await host.forgetPairedKeys()
   offline=false;failAllSync=false;failRemoval=false
   let original=a.pairingStatus!
   let serverFact=failure=="local" ? "zeroOS saved the sign-out for paired browsers and ZER0." : "Server revocation NOT confirmed."
   let localFact=failure=="server" ? "Local keys removed durably." : "Local key removal NOT confirmed"
   check(original.contains(serverFact) && original.contains(localFact),"\(failure): recorded server/local outcome facts")
   clock+=61_000;await host.refresh();await host.beginContentPairing()
   check(host.pairingStatus==original && original.contains("paused"),"\(failure): live A text persists exactly after 61s, refresh and latched Pair")
   let beforeA=approvals,beforePrompts=prompts
   setRow("admin");row["publicKey"]=rememberedAdmin;_ = try await a.entry.entryURL();await a.entry.pollOnce()
   check(approvals==beforeA && prompts==beforePrompts,"\(failure): live A still refuses remembered key without prompt")
   a.isRunning=false;a.exitCode=0;a.entry.close();clock+=61_000;await host.refresh()
   func checkEnded(_ stage:String) {
    let text=host.pairingStatus ?? ""
    check(!text.contains("paused") && text.contains("pause ended") && text.contains("new Start does not keep"),"\(failure) \(stage): ended pause is not claimed as current")
    check(text.contains("Remembered browsers and ZER0 may be approved again") == (failure=="all") && text.contains("Retry Forget"),"\(failure) \(stage): reapproval limitation and retry remain explicit")
    check(text.contains(serverFact) && text.contains(localFact),"\(failure) \(stage): exact recorded facts retained without upgrade")
   }
   checkEnded("after A exit")
   await host.start();let b=launchers[1];checkEnded("under B")
   check(host.message != host.pairingStatus && host.message.contains("Launcher created"),"\(failure): primary lifecycle message remains separate")
   if failure != "server" {
    // Both browser Admin and ZER0 Content reentry remain unchanged by display scoping.
    for (publicKey,ceiling) in [(rememberedAdmin,"admin"),(rememberedContent,"content")] {
     setRow(ceiling);row["publicKey"]=publicKey;_ = try await b.entry.entryURL()
     let count=approvals,promptCount=prompts;await b.entry.pollOnce()
     check(approvals==count+1 && prompts==promptCount+(ceiling=="admin" ? 1:0),"\(failure): B approves surviving \(ceiling) key; no propagated latch (fix 9: admin asks one Touch ID per controller run)")
    }
   }
   let retained=host.pairingStatus
   await host.beginContentPairing()
   check(b.pairingStatus==nil && host.pairingStatus==retained,"\(failure): Owner t519u automatic Pair ZER0 is silent; retained guidance stays")
   clock+=61_000;await host.refresh()
   check(host.pairingStatus==retained,"\(failure): Pair expiry restores only truthful retained guidance");checkEnded("after Pair expiry")
   await host.forgetPairedKeys()
   check(b.pairingStatus?.contains("Forget completed")==true,"\(failure): successful retry remains complete")
   clock+=61_000;await host.refresh()
   check(host.pairingStatus==nil && host.message.contains("Waiting for"),"\(failure): retry clears retained guidance, lifecycle stays separate")
   b.entry.close()
  }
  let localStore=RememberedKeys(directory:try directory("no-launcher-relaunch"))
  var localLaunchers:[RecoveryEntryLauncher]=[]
  let localHost=ControllerHost(observe:{ControllerObservation(backend:.unavailable,frontend:.unavailable)},
   makeLauncher:{let l=RecoveryEntryLauncher(client(localStore));localLaunchers.append(l);return l},
   forgetLocalKeys:{try localStore.forget()})
  await localHost.forgetPairedKeys()
  check(localHost.pairingStatus?.contains("No owned running launcher")==true,"no-launcher outcome accurately describes its current context")
  await localHost.start()
  let localText=localHost.pairingStatus ?? ""
  check(!localText.contains("No owned running launcher") && localText.contains("earlier") && localText.contains("Local keys removed durably."),"running launcher gets historical local-cleanup wording")
  check(localText.contains("server revocation NOT confirmed") && localText.contains("at that time") && localText.contains("Retry Forget now"),"running launcher keeps historical unconfirmed server outcome and current retry")
  await localHost.beginContentPairing();clock+=61_000;await localHost.refresh()
  check(localHost.pairingStatus==localText,"no-launcher outcome remains scoped after later Pair expiry")
  await localHost.forgetPairedKeys();clock+=61_000;await localHost.refresh()
  check(localHost.pairingStatus==nil,"running retry clears earlier no-launcher guidance");localLaunchers[0].entry.close()
  // RB3 M3: Mac lock or sleep while a pairing prompt is open cancels it; the late approval never posts or unlocks.
  do {
   let m3=client(RememberedKeys(directory:try directory("rb3-m3")))
   setRow("admin");_ = try await m3.entryURL();let before=approvals,beforePrompts=prompts
   onConfirm={m3.setConsequenceEnvironment(.unavailable)};await m3.pollOnce();onConfirm=nil
   check(prompts==beforePrompts+1 && approvals==before && !m3.sessionUnlocked,"M3 lock during a pairing prompt cancels it; no late approve or unlock")
   m3.close()
  }
  // RB3 N1: while the Mac is locked nothing pairs: no prompt and no silent re-pair of a remembered key.
  do {
   let store=RememberedKeys(directory:try directory("rb3-n1")),n1=client(store)
   setRow("admin");_ = try await n1.entryURL();await n1.pollOnce();check((try? store.read())?.count==1,"N1 setup: new admin browser paired")
   let before=approvals,beforePrompts=prompts
   n1.setConsequenceEnvironment(.unavailable);await n1.pollOnce()
   check(approvals==before && prompts==beforePrompts,"N1 remembered browser does not re-pair while the Mac is locked")
   setRow("admin");await n1.pollOnce();check(approvals==before && prompts==beforePrompts,"N1 new browser cannot even prompt while the Mac is locked")
   n1.setConsequenceEnvironment(.foreground);n1.close()
  }
  // RB3 M2: an unlocked session never pairs a new key silently; each new key asks.
  do {
   let m2=client(RememberedKeys(directory:try directory("rb3-m2")))
   setRow("admin");_ = try await m2.entryURL();let beforePrompts=prompts;await m2.pollOnce()
   check(m2.sessionUnlocked && prompts==beforePrompts+1,"M2 new admin browser approval unlocks the session")
   setRow("admin");_ = try await m2.entryURL();await m2.pollOnce()
   check(prompts==beforePrompts+2,"M2 another new browser still asks while unlocked")
   m2.close()
  }

  // MAE-217 r4 (Security Auditor LOW-2 ruling): a missing controller-paired-keys.json is an empty successful read, so a
  // remembered ZER0 resume (content, no intent) whose key is not found is answered deny-unknown. An unreadable, corrupt
  // or paused store is never a confirmed mismatch and stays a plain deny. Designed, not executed.
  do {
   let missingDir=try directory("mae217-missing"),missing=RememberedKeys(directory:missingDir)
   check(!fm.fileExists(atPath:missingDir.appendingPathComponent("controller-paired-keys.json").path),"MAE-217 r4 fixture: controller-paired-keys.json is absent")
   check((try? missing.read())?.isEmpty==true,"MAE-217 r4 (a): a missing controller-paired-keys.json reads as an empty successful read")
   let m=client(missing),beforePrompts=prompts
   setRow("content");await m.pollOnce()
   check(lastPairDecision=="deny-unknown" && prompts==beforePrompts,"MAE-217 r4 (a): missing file, remembered resume with no intent and key not found gives deny-unknown without a prompt")
   m.close()
   for shape in ["corrupt","mode","symlink"] {
    let dir=try directory("mae217-"+shape),store=RememberedKeys(directory:dir),file=dir.appendingPathComponent("controller-paired-keys.json"),outside=root.appendingPathComponent("mae217-"+shape+"-outside")
    try Data("sentinel".utf8).write(to:outside)
    switch shape {
    case "corrupt":try Data("bad".utf8).write(to:file);chmod(file.path,0o600)
    case "mode":try store.forget();chmod(file.path,0o000)
    default:try fm.createSymbolicLink(at:file,withDestinationURL:outside)
    }
    check((try? store.read())==nil,"MAE-217 r4 (b) fixture: \(shape) store is not readable")
    let x=client(store),p=prompts;setRow("content");await x.pollOnce()
    check(lastPairDecision=="deny" && prompts==p,"MAE-217 r4 (b): \(shape) store gives a plain deny for a remembered resume, never deny-unknown")
    x.close();chmod(file.path,0o600)
   }
   do {
    let dir=try directory("mae217-paused"),store=RememberedKeys(directory:dir)
    try store.remember(RememberedKey(publicKey:key(),ceiling:"content",storeId:storeId,epoch:1,pairedAt:clock))
    failAllSync=true;let latch=client(store);try await latch.beginContentPairing();setRow("content",intent:nonce);await latch.pollOnce();failAllSync=false
    try fm.removeItem(at:dir.appendingPathComponent("controller-paired-keys.json"))
    let p=prompts;setRow("content");await latch.pollOnce()
    check(lastPairDecision=="deny" && prompts==p,"MAE-217 r4 (b): paused pairing (earlier save not confirmed) gives a plain deny for a remembered resume, even when the file is now missing")
    latch.close()
   }
  }
  print("Run29 pure native recovery: \(checks) assertions PASS. HTTP/LA decisions injected; no GUI or Owner config access.")
 }
}
