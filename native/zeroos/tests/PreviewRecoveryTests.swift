import Foundation
// Actual packaged reader selection; no app/service/GUI/biometric invocation.
@main struct PreviewRecoveryTests {
 static func main() throws {
  let pair=URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL
  let release=try ControllerRelease(resources:pair.appendingPathComponent("zeroOS.app/Contents/Resources"))
  if !PreviewProfile.enabled {
   do {_ = try release.recoveryBackend(pairRoot:pair);preconditionFailure("production binary admitted preview recovery")}catch{}
   print("Production binary refuses paired preview recovery PASS");return
  }
  do {
   let (backend,worker,digest)=try release.recoveryBackend(pairRoot:pair)
   precondition(backend.root==pair.appendingPathComponent("releases/"+release.releaseID),"wrong selected reader")
   precondition(worker==backend.root.appendingPathComponent("scripts/offline_recovery.py"),"wrong worker")
   precondition(digest==release.installedPins!.inventory,"wrong inventory")
   let info=Bundle.main.infoDictionary!,policy=info["ZeroOSIdentity"] as! [String:Any]
   var checks=3
   func refused(_ body:()throws->Void){checks+=1;do{try body();preconditionFailure("invalid preview recovery accepted")}catch{}}
   for (key,value) in [("CFBundleIdentifier","local.zeroos.zer0.preview20261031rb3"),("CFBundleVersion","6911704"),("ZeroOSPreviewIdentity","wrong")] {
    var bad=info;bad[key]=value;refused{try ControllerRelease.validatePreviewRecovery(native:bad,policy:policy)}
   }
   for (key,value) in [("namespace","zeroos-p2-preview-other"),("scope","production"),("mode","legacy"),("account","wrong"),("home","/private/tmp/other")] {
    var bad=policy;bad[key]=value;var native=info;native["ZeroOSIdentity"]=bad
    refused{try ControllerRelease.validatePreviewRecovery(native:native,policy:bad)}
   }
   for value:Any in [true,2] {var bad=policy;bad["schema"]=value;var native=info;native["ZeroOSIdentity"]=bad;refused{try ControllerRelease.validatePreviewRecovery(native:native,policy:bad)}}
   var mismatched=policy;mismatched["account"]="other-account";refused{try ControllerRelease.validatePreviewRecovery(native:info,policy:mismatched)}
   var extra=policy;extra["allowRecovery"]=true;refused{try ControllerRelease.validatePreviewRecovery(native:info,policy:extra)}
   let fm=FileManager.default,temp=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)
   try fm.createDirectory(at:temp,withIntermediateDirectories:true);defer{try? fm.removeItem(at:temp)}
   let original=try Data(contentsOf:pair.appendingPathComponent("zeroOS.app/Contents/Resources/zeroos-controller.json"))
   var config=try JSONSerialization.jsonObject(with:original) as! [String:Any]
   config["runtimeInventorySha256"]=String(repeating:"0",count:64)
   try JSONSerialization.data(withJSONObject:config).write(to:temp.appendingPathComponent("zeroos-controller.json"))
   refused{_ = try ControllerRelease(resources:temp).recoveryBackend(pairRoot:pair)}
   config["schema"]=1
   for key in ["runtimeInventorySha256","controllerIntentsSha256","controllerStartupSha256"]{config.removeValue(forKey:key)}
   try JSONSerialization.data(withJSONObject:config).write(to:temp.appendingPathComponent("zeroos-controller.json"))
   refused{_ = try ControllerRelease(resources:temp).recoveryBackend(pairRoot:pair)}
   print("Exact pinned preview recovery selection: \(checks) checks PASS; actual package bytes, synthetic unsigned test executable")
  } catch {
   FileHandle.standardError.write(Data("Exact pinned preview recovery selection refused: \(error)\n".utf8));exit(1)
  }
 }
}
