// Opt-in synthetic bridge only. Real HostEntryClient/HTTP; platform decisions injected.
import Foundation
@main struct NativeConsequencePeer {
 @MainActor static func main() async throws {
  func emit(_ row:[String:Any]) throws {
   var bytes=try JSONSerialization.data(withJSONObject:row);bytes.append(10)
   FileHandle.standardOutput.write(bytes)
  }
  let config=try JSONSerialization.jsonObject(with:Data(readLine()!.utf8)) as! [String:Any]
  let origin=URL(string:config["origin"] as! String)!
  precondition(origin.host=="127.0.0.1" && origin.port != 8787,"only disposable loopback")
  let key=config["key"] as! String
  var clock=config["now"] as! Double,active=true,posts=0,decision=""
  let root=URL(fileURLWithPath:ProcessInfo.processInfo.environment["TMPDIR"]!).appendingPathComponent("consequence-peer-"+UUID().uuidString)
  let session=URLSession(configuration:.ephemeral)
  var client:HostEntryClient!
  client=HostEntryClient(exchange:{request in
   precondition(request.value(forHTTPHeaderField:"Cookie")==nil && request.value(forHTTPHeaderField:"Origin")==nil)
   var translated=request;translated.url=origin.appendingPathComponent(request.url!.path)
   translated.setValue(key,forHTTPHeaderField:"X-Zeroos-Host-Key") // Fixture-owned K, never an Owner credential.
   if request.httpMethod=="POST" {
    posts+=1
    decision=(try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String])["decision"]!
   }
   let (data,response)=try await session.data(for:translated)
   return(data,(response as! HTTPURLResponse).statusCode)
  },confirm:{effect in
   try! emit(["event":"prompt","id":effect.id,"digest":effect.digest,"target":effect.target,"revision":effect.revision,"epoch":effect.epoch,"reason":effect.reason])
   let command=readLine()!
   switch command {
   case "closed":client.close()
   case "availability-loss":client.setConsequenceEnvironment(.unavailable);client.setConsequenceEnvironment(.foreground)
   case "inactive","return","hidden","minimized","ordered-out":
    active=command != "inactive" && command != "return"
    client.setConsequenceEnvironment(ConsequenceEnvironment(visible:command != "ordered-out",minimized:command=="minimized",hidden:command=="hidden",active:active,sessionAvailable:true))
    if command=="return" {active=true;client.setConsequenceEnvironment(.foreground)}
   case "readback":active=false
   case "expiry":clock+=120_001
   case "Stop":client.cancelPairing()
   default:break
   }
   return ["approve","deny","cancel"].contains(command) ? command : "approve"
  },remembered:RememberedKeys(directory:root),now:{clock},consequenceIsCurrent:{active})
  client.setConsequenceEnvironment(.foreground)
  await client.pollOnce();await client.pollOnce()
  try emit(["event":"done","posts":posts,"decision":decision]);client.close();session.invalidateAndCancel()
 }
}
