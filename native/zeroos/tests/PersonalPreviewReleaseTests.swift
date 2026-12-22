import Foundation
@main struct PersonalPreviewReleaseTests {
 static func main() throws {
  let fm=FileManager.default,root=URL(fileURLWithPath:NSTemporaryDirectory()).resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
  try fm.createDirectory(at:root,withIntermediateDirectories:true);defer{try? fm.removeItem(at:root)}
  let policy=root.appendingPathComponent("identity-build.json"),marker=root.appendingPathComponent("personal-preview.json")
  let bytes=Data("{\"scope\":\"preview\",\"mode\":\"production-required\"}".utf8),preview=Data("synthetic bound marker".utf8)
  try bytes.write(to:policy);try preview.write(to:marker)
  let manifest:[String:Any]=["identityPolicySha256":ControllerRelease.hash(bytes),"personalPreviewSha256":ControllerRelease.hash(preview)]
  var checks=0
  var keys:[String:Any]=["schema":1,"releaseID":"fixture","pythonVersion":"3.9.6","pythonSha256":"pin","launcherSha256":"pin"]
  precondition(ControllerRelease.validBackendKeys(keys),"legacy manifest keys must remain valid");checks+=1
  keys.merge(manifest){_,new in new};precondition(ControllerRelease.validBackendKeys(keys),"bound preview manifest keys must reach the real decoder");checks+=1
  keys["environmentEnable"]=true;precondition(!ControllerRelease.validBackendKeys(keys),"unknown manifest fields must refuse");checks+=1
  func refused(_ action:()throws->Void){checks+=1;do{try action();preconditionFailure("invalid Personal preview accepted")}catch{}}
  try ControllerRelease.validatePersonalPreview([:],root:root,previewEligible:false);checks+=1
  try ControllerRelease.validatePersonalPreview(manifest,root:root,previewEligible:true);checks+=1
  refused{try ControllerRelease.validatePersonalPreview(manifest,root:root,previewEligible:false)}
  var bad=manifest;bad["personalPreviewSha256"]=42;refused{try ControllerRelease.validatePersonalPreview(bad,root:root,previewEligible:true)}
  bad=manifest;bad["identityPolicySha256"]=nil;refused{try ControllerRelease.validatePersonalPreview(bad,root:root,previewEligible:true)}
  try Data("changed".utf8).write(to:marker);refused{try ControllerRelease.validatePersonalPreview(manifest,root:root,previewEligible:true)};try preview.write(to:marker)
  let production=Data("{\"scope\":\"production\",\"mode\":\"production-required\"}".utf8);try production.write(to:policy);bad=manifest;bad["identityPolicySha256"]=ControllerRelease.hash(production)
  refused{try ControllerRelease.validatePersonalPreview(bad,root:root,previewEligible:true)};try bytes.write(to:policy)
  try fm.removeItem(at:marker);try fm.createSymbolicLink(at:marker,withDestinationURL:policy);refused{try ControllerRelease.validatePersonalPreview(manifest,root:root,previewEligible:true)}
  print("Personal preview native manifest: \(checks) synthetic checks PASS; no app, services, Keychain or native authentication")
 }
}
