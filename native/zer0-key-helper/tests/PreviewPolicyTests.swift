import Foundation
import CryptoKit
final class PreviewMemory: KHStore {
 var data:Data?;var writes=0
 func read() throws -> Data? {data}
 func create(_ bytes:Data)throws {guard data == nil else{throw KHFailure.unavailable};writes += 1;data=bytes}
 func replace(_ bytes:Data)throws {writes += 1;data=bytes}
 func verifyStored()throws {}
 func remove()throws {writes += 1;data=nil}
}
final class PreviewBackend:KHItemBackend {
 var bytes:Data?;var log:[String]=[];var collision=false
 func copyData()->(KHItemStatus,Data?){log.append("read");return bytes == nil ? (.notFound,nil):(.ok,bytes)}
 func delete()->KHItemStatus{log.append("delete");bytes=nil;return .ok}
 func add(_ value:Data)->KHItemStatus{log.append("add");if collision{bytes=Data("collision".utf8);return .duplicate};guard bytes == nil else{return .duplicate};bytes=value;return .ok}
 func storedAccess()->KHStoredAccess?{log.append("access");return KHStoredAccess(entries:[KHACLEntry(authorizations:["ACLAuthorizationDecrypt","ACLAuthorizationEncrypt"],apps:[true],prompt:0)],partitions:["cdhash:"+String(repeating:"ab",count:20)])}
}
@main struct PreviewPolicyTests {
 static func main()throws {
  var checks=0
  func expect(_ value:Bool,_ line:Int = #line){checks += 1;if !value{print("FAIL \(line)");exit(1)}}
  expect(KHConstants.helperIdentifier == "local.zeroos.zer0.keyhelper.preview20261031rb3")
  expect(KHConstants.service == "local.zeroos.zer0.pairing.preview20261031rb3.v3")
  expect(KHConstants.peers.count == 1)
  expect(KHPeerPolicy.account(matched:"local.zeroos.zer0.preview20261031rb3",status:0x10001)=="zer0-preview20261031rb3-v1")
  for id in ["local.zeroos.zer0.development","local.zeroos.zer0.p2qualification","local.zeroos.zer0.preview20261024a","local.zeroos.zer0.preview20261025b","local.zeroos.zer0.preview20261030rb","forged"]{expect(KHPeerPolicy.account(matched:id,status:0x10001)==nil)}
  expect(KHPeerPolicy.account(matched:"local.zeroos.zer0.preview20261031rb3",status:1)==nil)
  let requirement=KHConstants.peerRequirement("local.zeroos.zer0.preview20261031rb3")
  expect(requirement.contains("info [CFBundleVersion] = \"6911703\""))
  expect(requirement.contains("info [ZeroOSPreviewIdentity] = \"preview20261031rb3\""))
  let me="3:"+String(repeating:"ab",count:20),store=PreviewMemory()
  func request(_ engine:KHEngine,_ op:String)->[String:Any]{try! JSONSerialization.jsonObject(with:engine.handle(try! JSONSerialization.data(withJSONObject:["op":op]))) as! [String:Any]}
  let engine=KHEngine(store:store,helperIdentity:me)
  expect(request(engine,"prepare")["ok"] as? Bool == true)
  let snapshot=store.data,writes=store.writes
  expect(request(KHEngine(store:store,helperIdentity:me),"prepare")["ok"] as? Bool == false)
  expect(store.data==snapshot && store.writes==writes)
  store.data=Data("unknown".utf8)
  expect(request(KHEngine(store:store,helperIdentity:me),"prepare")["ok"] as? Bool == false)
  expect(store.data==Data("unknown".utf8) && store.writes==writes)
  expect(request(engine,"clear")["ok"] as? Bool == false)
  expect(store.writes==writes)
  var accesses=0
  let backend=PreviewBackend()
  for account:String? in [nil,"zer0-production-v1","zer0-qualification-v1","zer0-preview20261024a-v1","zer0-preview20261025b-v1","zer0-preview20261030rb-v1","forged"] {
   expect(KHConnectionAdmission.engine(account:account,identity:me,backend:{_ in accesses += 1;return backend}) == nil)
  }
  expect(accesses==0 && backend.log.isEmpty)
  expect(KHConnectionAdmission.engine(account:"zer0-preview20261031rb3-v1",identity:"unknown",backend:{_ in accesses += 1;return backend})==nil)
  expect(accesses==0)
  let admitted=KHConnectionAdmission.engine(account:"zer0-preview20261031rb3-v1",identity:me,backend:{_ in accesses += 1;return backend})!
  backend.collision=true
  expect(request(admitted,"prepare")["ok"] as? Bool == false)
  expect(!backend.log.contains("delete") && backend.bytes==Data("collision".utf8))
  print("PASS preview policy \(checks) checks")
 }
}
