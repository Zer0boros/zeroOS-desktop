import Foundation
final class PreviewRecords:PairingHelperRecordStore {
 var value:PairingHelperIdentity?
 func load()->PairingHelperIdentity?{value}
 func save(_ identity:PairingHelperIdentity){value=identity}
 func remove(){value=nil}
}
final class PreviewTransport:PairingKeyTransport {
 var helperIdentity:PairingHelperIdentity?=PairingHelperIdentity(version:3,cdhash:String(repeating:"ab",count:20),requirement:HelperProcessTransport.requirement)
 var calls=0
 var reply=Data("{\"ok\":true,\"publicKey\":\"\(String(repeating:"A",count:87))\",\"sessionId\":\"s_abcdefghijkl\"}".utf8)
 func connect()throws{}
 func exchange(_ request:Data)throws->Data{calls += 1;return reply}
}
final class PreviewStore:KHStore {
 var bytes:Data?
 func read()throws->Data?{bytes}
 func create(_ data:Data)throws{guard bytes == nil else{throw KHFailure.unavailable};bytes=data}
 func replace(_ data:Data)throws{bytes=data}
 func verifyStored()throws{}
 func remove()throws{bytes=nil}
}
final class EngineTransport:PairingKeyTransport {
 let engine:KHEngine
 var helperIdentity:PairingHelperIdentity?=PairingHelperIdentity(version:3,cdhash:String(repeating:"ab",count:20),requirement:HelperProcessTransport.requirement)
 init(_ store:PreviewStore){engine=KHEngine(store:store,helperIdentity:"3:"+String(repeating:"ab",count:20))}
 func connect()throws{}
 func exchange(_ data:Data)throws->Data{engine.handle(data)}
}
@main struct PreviewClientTests {
 static func main()throws {
  var checks=0
  func expect(_ value:Bool,_ line:Int = #line){checks += 1;if !value{print("FAIL \(line)");exit(1)}}
  func fails(_ body:()throws->Void)->Bool{do{try body();return false}catch{return true}}
  let ownHello=try JSONSerialization.data(withJSONObject:["hello":PreviewProfile.helper,"v":1,"helperVersion":3])
  let installedHello=try JSONSerialization.data(withJSONObject:["hello":"local.zeroos.zer0.keyhelper","v":1,"helperVersion":3])
  let oldHello=try JSONSerialization.data(withJSONObject:["hello":"local.zeroos.zer0.keyhelper.preview20261024a","v":1,"helperVersion":3])
  expect(PairingHelperWire.hello(oldHello)==nil)
  expect(PairingHelperWire.hello(ownHello)==3)
  expect(PairingHelperWire.hello(installedHello)==nil)
  let valid:[String:Any] = ["CFBundleIdentifier":PreviewProfile.viewer,"CFBundleVersion":"6911703","ZeroOSPreviewIdentity":PreviewProfile.marker,"ZeroOSPreviewHelperCDHash":String(repeating:"ab",count:20),"ZeroOSIdentity":["scope":"preview","namespace":PreviewProfile.namespace]]
  expect(PreviewProfile.controller=="local.zeroos.controller.preview20261031rb3")
  var controller=valid;controller["CFBundleIdentifier"]=PreviewProfile.controller;expect(PreviewProfile.metadataPermitted(controller))
  controller["CFBundleIdentifier"]="local.zeroos.controller.preview20261024a";expect(!PreviewProfile.metadataPermitted(controller))
  expect(PreviewProfile.metadataPermitted(valid))
  for (field,value) in [("CFBundleIdentifier","local.zeroos.zer0.preview20261024a"),("CFBundleVersion","6911701"),("ZeroOSPreviewIdentity","preview20261024a")] {var old=valid;old[field]=value;expect(!PreviewProfile.metadataPermitted(old))}
  var oldNamespace=valid;oldNamespace["ZeroOSIdentity"]=["scope":"preview","namespace":"zeroos-p2-preview-20261024a"];expect(!PreviewProfile.metadataPermitted(oldNamespace))
  for (field,value) in [("CFBundleIdentifier","local.zeroos.zer0.preview20261025b"),("CFBundleVersion","6911702"),("ZeroOSPreviewIdentity","preview20261025b")] {var old=valid;old[field]=value;expect(!PreviewProfile.metadataPermitted(old))}
  var usedNamespace=valid;usedNamespace["ZeroOSIdentity"]=["scope":"preview","namespace":"zeroos-p2-preview-20261025b"];expect(!PreviewProfile.metadataPermitted(usedNamespace))
  controller=valid;controller["CFBundleIdentifier"]="local.zeroos.controller.preview20261025b";expect(!PreviewProfile.metadataPermitted(controller))
  let usedHello=try JSONSerialization.data(withJSONObject:["hello":"local.zeroos.zer0.keyhelper.preview20261025b","v":1,"helperVersion":3])
  expect(PairingHelperWire.hello(usedHello)==nil)
  for field in ["CFBundleIdentifier","CFBundleVersion","ZeroOSPreviewIdentity","ZeroOSPreviewHelperCDHash"]{var bad=valid;bad[field]="forged";expect(!PreviewProfile.metadataPermitted(bad))}
  var bad=valid;bad["ZeroOSIdentity"]=["scope":"preview","namespace":"zeroos-qualification"];expect(!PreviewProfile.metadataPermitted(bad))
  bad=valid;bad["ZeroOSQualification"]=["schema":2];expect(!PreviewProfile.metadataPermitted(bad))
  let transport=PreviewTransport(),records=PreviewRecords(),client=PairingKeyStore(transport:transport,records:records)
  expect(fails{_ = try client.state()});expect(records.value == nil)
  records.value=transport.helperIdentity
  expect(try client.state()?.sessionId == "s_abcdefghijkl")
  let reopened=PairingKeyStore(transport:transport,records:records)
  expect(try reopened.state()?.sessionId == "s_abcdefghijkl")
  let count=transport.calls
  transport.helperIdentity=PairingHelperIdentity(version:3,cdhash:String(repeating:"cd",count:20),requirement:HelperProcessTransport.requirement)
  expect(fails{_ = try reopened.state()});expect(transport.calls==count)
  transport.helperIdentity=nil;expect(fails{_ = try reopened.state()});expect(transport.calls==count)
  expect(HelperProcessTransport.requirement.contains(PreviewProfile.helper))
  let stored=PreviewStore(),remembered=PreviewRecords()
  let first=PairingKeyStore(transport:EngineTransport(stored),records:remembered)
  expect(try first.state()==nil)
  let publicKey=try first.prepare()
  let registration=KHMessage.register(reservation:String(repeating:"R",count:43),publicKey:publicKey)
  expect(try first.sign(registration.canonical).count==86)
  try first.bind("s_abcdefghijkl")
  let later=PairingKeyStore(transport:EngineTransport(stored),records:remembered)
  expect(try later.state()?.sessionId=="s_abcdefghijkl")
  expect(try later.state()?.publicKey==publicKey)
  print("PASS preview client \(checks) checks")
 }
}
