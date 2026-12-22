import Foundation
import CryptoKit
@main struct PairingTests {
 @MainActor static func main() async throws {
  var clock=1_800_000_000_000.0
  let root=URL(fileURLWithPath:String(cString:realpath(FileManager.default.temporaryDirectory.path,nil)!)).appendingPathComponent("pair-native-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  let store=RememberedKeys(directory:root),key=P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
  let entry=String(repeating:"e",count:43),hash=SHA256.hash(data:Data(String(repeating:"e",count:43).utf8)).map{String(format:"%02x",$0)}.joined()
  var row:[String:Any]=["kind":"identity.pair","id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"publicKey":key,"ceiling":"admin","entryHash":hash,"intent":NSNull(),"storeId":UUID().uuidString.lowercased(),"epoch":1,"generation":0,"expiresAt":clock+60_000]
  let parsed=HostPairing(row,now:clock)!;precondition(parsed.code.count==9 && parsed.binding.ceiling=="admin" && !parsed.reauthorize)
  var invalid=row;invalid["ceiling"]="root";precondition(HostPairing(invalid,now:clock)==nil)
  invalid=row;invalid["expiresAt"]=clock;precondition(HostPairing(invalid,now:clock)==nil)
  var prompts=0,posts=0,accepted=true,decision="approve",sent=""
  let exchange:HostEntryClient.Exchange={request in
    if request.url!.path.hasSuffix("/entry"){return(try JSONSerialization.data(withJSONObject:["entry":entry]),200)}
    if request.httpMethod=="GET"{return(try JSONSerialization.data(withJSONObject:["confirmation":row]),200)}
    posts+=1;let fields=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:Any]
    let body=fields.compactMapValues{$0 as? String}
    let wait=fields["awaitAdminIssuance"] as? Bool==true
    if wait {
     precondition(Set(fields.keys)==["id","digest","decision","awaitAdminIssuance"])
     precondition(row["ceiling"] as? String=="admin" && body["id"]==row["id"] as? String && body["digest"]==row["digest"] as? String)
     precondition(["approve-known","approve-fresh"].contains(body["decision"] ?? ""))
    } else {precondition(body.count==fields.count)}
    let acceptedAdmin:[String:Any]=["ok":true,"id":body["id"]!,"digest":body["digest"]!,"decision":body["decision"]!,"ceiling":"admin","issued":true];sent=body["decision"]!;precondition(body["id"]==row["id"] as? String && body["digest"]==row["digest"] as? String)
    if wait && accepted {return(try JSONSerialization.data(withJSONObject:acceptedAdmin),200)}
    return(Data((accepted ? "{\"ok\":true}" : "{\"ok\":false}").utf8),accepted ? 200:409)
  }
  func client()->HostEntryClient {let c=HostEntryClient(exchange:exchange,remembered:store,confirmPair:{p in prompts+=1;precondition(p.code==parsed.code);return decision},now:{clock});c.setConsequenceEnvironment(.foreground);return c}
  let first=client();await first.pollOnce();precondition(prompts==0 && posts==0,"unminted Admin entry is not eligible")
  _ = try await first.entryURL();await first.pollOnce();precondition(prompts==1 && posts==1 && sent=="approve-fresh","a new key is sent as approve-fresh");first.close()
  precondition((try? store.read())?.count==1)
  let restarted=client();_ = try await restarted.entryURL();await restarted.pollOnce();precondition(prompts==2 && posts==2 && sent=="approve-known" && restarted.sessionUnlocked,"fix 9 (the lead's call 09:07): a remembered key re-enters as approve-known after one Touch ID per controller run, which unlocks")
  row["epoch"]=2;decision="deny";_ = try await restarted.entryURL();await restarted.pollOnce();precondition(prompts==3 && posts==3,"epoch change needs Owner approval")
  precondition(restarted.pairingStatus==HostEntryClient.deniedUnlockText && restarted.pairingStatus?.contains("Open zeroOS")==true,"an administrator denial points back to Open zeroOS")
  try store.forget();decision="approve";accepted=false;_ = try await restarted.entryURL();await restarted.pollOnce();precondition(prompts==4 && (try? store.read())?.isEmpty==true,"cancelled server pairing is never remembered")
  restarted.close();clock+=60_001
  // 4a (the lead's call (AppArchitect) 10:25 CET): after a renew, a new ZER0 may carry the current or the ONE
  // immediately previous Pair ZER0 nonce, only before that intent's own server expiry; everything else is refused.
  do {
   let renewRoot=root.appendingPathComponent("renew");try FileManager.default.createDirectory(at:renewRoot,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
   var issued=0,asked=0,answer="approve",decided:[String]=[],content:[String:Any]=[:]
   func nonce(_ i:Int)->String {String(repeating:Character(UnicodeScalar(UInt8(96+i))),count:43)}
   func freshKey()->String {P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")}
   let renewExchange:HostEntryClient.Exchange={request in
    if request.url!.path.hasSuffix("/pair-content"){issued+=1;return(try JSONSerialization.data(withJSONObject:["nonce":nonce(issued),"expiresAt":clock+60_000]),200)}
    if request.httpMethod=="GET"{return(try JSONSerialization.data(withJSONObject:["confirmation":content]),200)}
    let body=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String];decided.append(body["decision"]!)
    return(Data("{\"ok\":true}".utf8),200)
   }
   let c=HostEntryClient(exchange:renewExchange,remembered:RememberedKeys(directory:renewRoot),confirmPair:{_ in asked+=1;return answer},now:{clock});c.setConsequenceEnvironment(.foreground)
   func offer(_ intent:String) async {content=["kind":"identity.pair","id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"publicKey":freshKey(),"ceiling":"content","entryHash":NSNull(),"intent":intent,"storeId":UUID().uuidString.lowercased(),"epoch":1,"generation":0,"expiresAt":clock+60_000];await c.pollOnce()}
   func renewed() async throws -> (old:String,new:String) {try await c.beginContentPairing();let old=nonce(issued);clock+=35_000;try await c.beginContentPairing();return (old,nonce(issued))}
   // (a) old nonce just after a renew is accepted (one prompt, approve-fresh).
   var pair=try await renewed();await offer(pair.old)
   precondition(asked==1 && decided.last=="approve-fresh","4a(a) previous nonce just after a renew is accepted")
   // (b) old nonce after its own expiry is refused; the renew never extended it.
   pair=try await renewed();clock+=25_001;await offer(pair.old)
   precondition(asked==1 && decided.last=="deny","4a(b) previous nonce after its expiry is refused")
   // (c) old nonce after cancel, after a deny, and after a session lock is refused.
   pair=try await renewed();c.cancelPairing();await offer(pair.old)
   precondition(asked==1 && decided.last=="deny","4a(c) previous nonce after cancel is refused")
   c.setConsequenceEnvironment(.foreground);pair=try await renewed();answer="deny";await offer(pair.old)
   precondition(asked==2 && decided.last=="deny","4a(c) deny: the prompt ran once and was denied")
   answer="approve";await offer(pair.old);await offer(pair.new)
   precondition(asked==2 && decided.suffix(2)==["deny","deny"],"4a(c) after a deny neither the previous nor the current nonce prompts again")
   pair=try await renewed();c.setConsequenceEnvironment(.unavailable);c.setConsequenceEnvironment(.foreground);await offer(pair.old)
   precondition(asked==2 && decided.last=="deny","4a(c) previous nonce after a session lock is refused")
   // (d) any other nonce is refused: an unrelated nonce, and one two renews old (only one previous slot).
   pair=try await renewed();let twoBack=pair.old;clock+=1_000;try await c.beginContentPairing()
   await offer(nonce(26));precondition(asked==2 && decided.last=="deny","4a(d) an unrelated nonce is refused")
   await offer(twoBack);precondition(asked==2 && decided.last=="deny","4a(d) a nonce two renews old is refused")
   c.close()
   print("4a previous Pair ZER0 nonce: accepted once after renew; refused after expiry/cancel/deny/lock and for any other nonce PASS")
  }
  // L261 sign-out follow-up: the Supervisor removes its row, while the controller
  // still holds remembered public keys. Cover capacity with injected native approvals.
  do {
   let capacityRoot=root.appendingPathComponent("capacity")
   try FileManager.default.createDirectory(at:capacityRoot,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
   let keys=RememberedKeys(directory:capacityRoot),scope=UUID().uuidString.lowercased()
   var offered:[String:Any]=[:],issued=0,questions=0,reply="deny",answer="approve",allowReceipt=true
   var authReason="",replacementIssued=true,replacementOffers=0
   var expectedBeforeReplacement:[RememberedKey]?
   func nextKey()->String {P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")}
   func nonce()->String {String(repeating:"n",count:40)+String(format:"%03d",issued)}
   let fake:HostEntryClient.Exchange={request in
    if request.url!.path.hasSuffix("/entry"){return (try JSONSerialization.data(withJSONObject:["entry":entry]),200)}
    if request.url!.path.hasSuffix("/pair-content"){issued+=1;return(try JSONSerialization.data(withJSONObject:["nonce":nonce(),"expiresAt":clock+60_000]),200)}
    if request.httpMethod=="GET"{return(try JSONSerialization.data(withJSONObject:["confirmation":offered]),200)}
    let fields=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:Any]
    let body=fields.compactMapValues{$0 as? String}
    let wait=fields["awaitAdminIssuance"] as? Bool==true
    if wait {
     precondition(Set(fields.keys)==["id","digest","decision","awaitAdminIssuance"])
     precondition(offered["ceiling"] as? String=="admin" && body["id"]==offered["id"] as? String && body["digest"]==offered["digest"] as? String)
     precondition(["approve-known","approve-fresh"].contains(body["decision"] ?? ""))
    } else {precondition(body.count==fields.count)}
    let acceptedAdmin:[String:Any]=["ok":true,"id":body["id"]!,"digest":body["digest"]!,"decision":body["decision"]!,"ceiling":"admin","issued":true]
    reply=body["decision"]!
    if reply=="approve-fresh-replace" {
     replacementOffers+=1
     precondition((try? keys.read())==expectedBeforeReplacement,"all saved keys survive until the issuance receipt")
     // 206 fix 6: the replace decision names the exact oldest saved ZER0 key, so zeroOS removes that one.
     let oldest=expectedBeforeReplacement.flatMap{saved in saved.filter{$0.ceiling=="content"}.min{$0.pairedAt<$1.pairedAt}}
     precondition(Set(body.keys)==["id","digest","decision","replaces"] && body["replaces"]==oldest?.publicKey,"replace names the oldest saved key")
     return(Data((replacementIssued ? "{\"ok\":true,\"issued\":true}" : "{\"ok\":true,\"issued\":false}").utf8),200)
    }
    if wait && allowReceipt {return(try JSONSerialization.data(withJSONObject:acceptedAdmin),200)}
    return(Data(allowReceipt ? "{\"ok\":true}".utf8 : "{\"ok\":false}".utf8),200)
   }
   let client=HostEntryClient(exchange:fake,authenticate:{reason,_ in questions+=1;authReason=reason;return answer},remembered:keys,now:{clock})
   client.setConsequenceEnvironment(.foreground)
   func setOffer(_ publicKey:String,ceiling:String="content",intent:String?=nil,epoch:Int=1){
    offered=["kind":"identity.pair","id":String(repeating:"a",count:43),"digest":String(repeating:"b",count:64),"publicKey":publicKey,
       "ceiling":ceiling,"entryHash":ceiling=="admin" ? hash as Any : NSNull(),"intent":intent.map{$0 as Any} ?? NSNull(),
       "storeId":scope,"epoch":epoch,"generation":0,"expiresAt":clock+60_000]
   }
   func check(_ condition:Bool,_ message:String){precondition(condition,message);print("PASS: "+message)}
   let adminKey=nextKey()
   _ = try await client.entryURL();setOffer(adminKey,ceiling:"admin");await client.pollOnce()
   precondition(client.sessionUnlocked)
   check(authReason==HostEntryClient.unlockReason && !authReason.lowercased().contains("pair") && !authReason.lowercased().contains("code"),"ordinary sign-in uses the unlock prompt without comparison")
   var content:[String]=[]
   // Initial pairing and five re-pairs, using the same automatic window as the shipped polling loop.
   for cycle in 0...5 {
    clock+=1_000
    let fresh=nextKey()
    expectedBeforeReplacement=try keys.read()
    await client.keepContentPairingOpen()
    setOffer(fresh,intent:nonce());await client.pollOnce()
    content.append(fresh)
    let stored=try keys.read()
    check(reply==(cycle>=4 ? "approve-fresh-replace":"approve-fresh") && stored.filter{$0.ceiling=="content"}.map{$0.publicKey}==Array(content.suffix(4)),"automatic-window pairing keeps exactly the newest eligible keys (cycle \(cycle))")
    check(stored.contains{$0.publicKey==adminKey},"Mac Admin key survives cycle \(cycle)")
    if cycle>=4 {check(authReason=="connect this new ZER0 and replace the oldest saved ZER0 pairing in zeroOS","native confirmation names replacement")}
   }
   let before=try keys.read(),promptsBefore=questions
   expectedBeforeReplacement=before
   await client.keepContentPairingOpen();setOffer(nextKey());await client.pollOnce()
   check(reply=="deny-unknown" && questions==promptsBefore && (try? keys.read())==before,"no matching automatic nonce means no prompt or replacement; MAE-217 answers deny-unknown, which the server treats as a plain deny on this non-resume row")
   answer="deny";setOffer(nextKey(),intent:nonce());await client.pollOnce()
   check(reply=="deny" && questions==promptsBefore+1 && (try? keys.read())==before,"denying local confirmation retains every key")
   answer="approve";replacementIssued=false
   await client.keepContentPairingOpen();setOffer(nextKey(),intent:nonce());await client.pollOnce()
   check(reply=="approve-fresh-replace" && replacementOffers==3 && (try? keys.read())==before,"an approved request without Supervisor issuance retains every key")
   check(client.pairingStatus=="The new ZER0 pairing did not finish. Follow the message in ZER0, then approve again here.","an unfinished replacement says so on the Mac and claims nothing")
   await client.keepContentPairingOpen();setOffer(nextKey(),intent:nonce(),epoch:2);await client.pollOnce()
   check(reply=="deny" && (try? keys.read())==before,"new epoch cannot replace current-epoch keys")
   check(client.pairingStatus?.contains("Disconnect all browsers on this computer")==true && client.pairingStatus?.contains("Retry")==true,"native capacity names shipped controls")
   let savedKey=content.last!,promptsBeforeRetry=questions
   setOffer(savedKey);await client.pollOnce()
   check(reply=="approve-known" && questions==promptsBeforeRetry,"a saved key with a bound resume keeps remembered entry")
   await client.keepContentPairingOpen();setOffer(savedKey,intent:nonce());await client.pollOnce()
   check(reply=="approve-fresh" && questions==promptsBeforeRetry+1 && (try? keys.read())==before,"Retry after a missed browser response reauthenticates the same saved key without replacing another")
   setOffer(savedKey,intent:nonce());await client.pollOnce()
   check(reply=="deny" && questions==promptsBeforeRetry+1,"Retry cannot reuse the consumed native pairing intent")
   client.close()
  }
  try await comparisonTests(root,key:key)
  print("Native exact pairing/code/unknown key/minted entry/remembered restart/epoch/denial/cancelled receipt PASS; injected HTTP and LA decision only")
 }
 // Headless explicit replacement. Keep the real comparison wait, confirmation reads and issuance path.
 @MainActor static func comparisonTests(_ root:URL,key:String) async throws {
  let directory=root.appendingPathComponent("comparison")
  try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  let keys=RememberedKeys(directory:directory),storeID=UUID().uuidString.lowercased()
  var clock=1_800_000_000_000.0,attempt=0,issued=0,auths=0,reads=0,shown=0,dismissed=0
  var offered:[String:Any]?,clicked:((Bool)->Void)?,posts:[[String:String]]=[]
  var pending:CheckedContinuation<String,Never>?,pause=false,failedRead=false,completed=false
  var afterRead:()->Void={}
  func token(_ prefix:String)->String {String(repeating:prefix,count:40)+String(format:"%03d",attempt)}
  func nonce()->String {String(repeating:"n",count:40)+String(format:"%03d",issued)}
  let exchange:HostEntryClient.Exchange={ request in
   if request.url!.path.hasSuffix("/pair-content"){
    issued+=1
    return (try JSONSerialization.data(withJSONObject:["nonce":nonce(),"expiresAt":clock+50_000]),200)
   }
   precondition(request.url!.path.hasSuffix("/confirmation"))
   if request.httpMethod=="GET" {
    reads+=1
    if failedRead {throw URLError(.timedOut)}
    let value:Any=offered.map{$0 as Any} ?? NSNull()
    afterRead()
    return (try JSONSerialization.data(withJSONObject:["confirmation":value]),200)
   }
   posts.append(try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String])
   return (try JSONSerialization.data(withJSONObject:["ok":true,"issued":true]),200)
  }
  let client=HostEntryClient(exchange:exchange,confirm:{_ in "deny"},authenticate:{reason,deadline in
   precondition(reason==HostEntryClient.pairReason && deadline>clock && clicked==nil)
   auths+=1
   if pause {return await withCheckedContinuation{pending=$0}}
   return "approve"
  },remembered:keys,now:{clock},comparisonPresenter:{answer in
   precondition(clicked==nil)
   shown+=1;clicked=answer
   return {dismissed+=1;clicked=nil}
  },consequenceIsCurrent:{true})
  client.setConsequenceEnvironment(.foreground)
  func open(requestLifetime:Double=60_000) async throws -> Task<Void,Never> {
   attempt+=1;reads=0;posts=[];afterRead={}
   try await client.beginContentPairing()
   offered=["kind":"identity.pair","id":token("a"),"digest":String(repeating:"b",count:64),"publicKey":key,
            "ceiling":"content","entryHash":NSNull(),"intent":nonce(),"reauthorize":true,"storeId":storeID,
            "epoch":1,"generation":0,"expiresAt":clock+requestLifetime]
   let task=Task {await client.pollOnce()}
   for _ in 0..<250 where clicked==nil {try await Task.sleep(nanoseconds:10_000_000)}
   precondition(clicked != nil,"comparison never opened")
   return task
  }
  func checkClosed(_ detail:String) {
   precondition(clicked==nil && dismissed==shown && auths==0 && (try? keys.read())?.isEmpty==true,detail)
   precondition(posts.allSatisfy{$0["decision"]=="deny" && $0["id"]==token("a")},detail)
   print("PASS: "+detail)
  }
  var task=try await open(requestLifetime:5_000)
  clock+=5_000
  await task.value;checkClosed("request expiry dismisses comparison without a click")
  task=try await open()
  clock+=50_000
  await task.value;checkClosed("intent expiry dismisses comparison without a click")
  task=try await open()
  clicked?(false)
  await task.value;checkClosed("Cancel never asks for authentication")
  precondition(posts.count==1,"Cancel must refuse the original request exactly once")
  task=try await open()
  let oldButton=clicked!
  offered=nil
  await task.value;checkClosed("withdrawing the request closes the sheet without a click")
  task=try await open()
  offered=nil
  clicked?(true)
  await task.value;checkClosed("withdrawal just before Continue never prompts")
  task=try await open()
  offered?["id"]=String(repeating:"z",count:43)
  await task.value;checkClosed("a different request cannot inherit a comparison or receive its answer")
  task=try await open()
  offered?["digest"]=String(repeating:"c",count:64)
  clicked?(true)
  await task.value;checkClosed("Continue rechecks a changed digest before authentication")
  task=try await open()
  afterRead={clock+=50_000}
  clicked?(true)
  await task.value;checkClosed("expiry during the final read prevents a late prompt")
  task=try await open()
  client.setConsequenceEnvironment(.unavailable);client.setConsequenceEnvironment(.foreground)
  await task.value;checkClosed("a lock cancels the comparison even after immediate unlock")
  // The server reports only its queue head. A consequence can preempt a still-pending pair.
  func priorityItem()->[String:Any] {
   ["kind":"identity.review-hold","id":token("q"),"digest":String(repeating:"e",count:64),
    "target":"studio","revision":1,"epoch":1,"expiresAt":clock+60_000]
  }
  // Keep a deferred native decision pending through a real polling interval.
  // The test double can answer late even after its evaluation has been cancelled.
  pause=true
  for mode in ["withdrawn","transport","instant","changed","priority","deny","cancel","expired"] {
   completed=false
   let waiting=try await open()
   let finished=Task {await waiting.value;completed=true}
   clicked?(true)
   for _ in 0..<200 where pending==nil {try await Task.sleep(nanoseconds:10_000_000)}
   guard let response=pending else{fatalError("missing injected local approval")}
   let original=offered!
   switch mode {
   case "withdrawn","instant": offered=nil
   case "transport": failedRead=true
   case "changed": offered?["digest"]=String(repeating:"c",count:64)
   case "priority","deny","cancel": offered=priorityItem()
   default: afterRead={clock+=50_000}
   }
   if ["withdrawn","transport","priority"].contains(mode) {
    for _ in 0..<200 where !completed {try await Task.sleep(nanoseconds:10_000_000)}
   }
   let closedWhilePending=completed
   let refusal=mode=="deny" || mode=="cancel"
   response.resume(returning:refusal ? mode:"approve")
   pending=nil
   await finished.value;failedRead=false
   try await Task.sleep(nanoseconds:20_000_000)
   if ["withdrawn","transport","priority"].contains(mode) {
    precondition(closedWhilePending,"a withdrawn or interrupted request kept authentication open: "+mode)
   }
   if refusal {
    precondition(posts.count==1 && posts[0]["id"]==token("a") && posts[0]["decision"]==mode,"do not replace an explicit refusal")
   } else {
    precondition(posts.isEmpty,"approval attempted after losing the original request: "+mode)
   }
   precondition((try? keys.read())?.isEmpty==true)
   if mode=="priority" {
    await client.pollOnce()
    precondition(posts.count==1 && posts[0]["id"]==token("q"),"priority item was not handled independently")
    posts=[];offered=original
    let resumed=Task {await client.pollOnce()}
    for _ in 0..<200 where clicked==nil {try await Task.sleep(nanoseconds:10_000_000)}
    precondition(clicked != nil && pending==nil && posts.isEmpty,"preemption must require a fresh comparison")
    clicked?(false);await resumed.value
   }
   print("PASS: explicit replacement after Continue: "+mode)
  }
  pause=false;auths=0
  task=try await open()
  offered=priorityItem()
  afterRead={clicked?(false)}
  await task.value;checkClosed("Cancel wins when a priority observation is already in flight")
  precondition(posts.count==1,"cancellation was misclassified as an interruption")
  for interruption in ["lock","expiry","withdrawal","changed digest"] {
   task=try await open()
   let original=offered!
   offered=priorityItem()
   clicked?(true)
   await task.value
   precondition(posts.isEmpty && auths==0 && clicked==nil,"Continue may neither approve nor deny a preempted request")
   if interruption=="lock" {client.setConsequenceEnvironment(.unavailable);client.setConsequenceEnvironment(.foreground)}
   if interruption=="expiry" {clock+=50_000}
   if interruption=="withdrawal" {offered=nil;await client.pollOnce()}
   if interruption=="changed digest" {offered=original;offered?["digest"]=String(repeating:"f",count:64);await client.pollOnce()}
   offered=original
   await client.pollOnce()
   checkClosed("a preempted comparison cannot return after "+interruption)
  }
  task=try await open()
  let original=offered!,oldContinue=clicked!
  offered=priorityItem()
  await task.value
  precondition(posts.isEmpty && auths==0 && clicked==nil,"a priority item did not withdraw the original request")
  await client.pollOnce()
  precondition(posts.count==1 && posts[0]["id"]==token("q"),"the higher priority item must be processed normally")
  posts=[];offered=original
  try await client.beginContentPairing()
  task=Task {await client.pollOnce()}
  for _ in 0..<250 where clicked==nil {try await Task.sleep(nanoseconds:10_000_000)}
  precondition(clicked != nil,"the exact interrupted comparison must be shown again")
  oldContinue(true)
  oldButton(true)
  reads=0
  for _ in 0..<250 where reads<2 {try await Task.sleep(nanoseconds:10_000_000)}
  precondition(reads>=2 && auths==0 && clicked != nil && posts.isEmpty,"late Continue answered the next sheet")
  clicked?(true)
  await task.value
  precondition(clicked==nil && dismissed==shown && auths==1 && posts.count==1 && posts[0]["decision"]=="approve-bound")
  precondition(posts[0]["id"]==token("a") && (try? keys.read())?.count==1)
  print("PASS: only a fresh Continue after preemption prompts once, then requires bound issuance")
  offered=original;offered?["id"]=token("r");posts=[]
  await client.pollOnce()
  precondition(posts.first?["decision"]=="deny","the consumed nonce must not be restored")
  offered?["id"]=token("s");offered?["intent"]=nonce()
  task=Task {await client.pollOnce()}
  for _ in 0..<250 where clicked==nil {try await Task.sleep(nanoseconds:10_000_000)}
  precondition(clicked != nil,"resuming a comparison consumed a newer intent")
  clicked?(false);await task.value
  precondition(auths==1 && posts.last?["id"]==token("s") && posts.last?["decision"]=="deny")
  print("PASS: the resumed comparison neither reopens its old nonce nor consumes a newer one")
  client.close()
 }
}
