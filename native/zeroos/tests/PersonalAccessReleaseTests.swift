import Foundation
// RB3 phone phase 1: the installed production layout's Personal access binding (personal-access.json, personalAccessSha256).
@main struct PersonalAccessReleaseTests {
 static func main() throws {
  let fm=FileManager.default,root=URL(fileURLWithPath:NSTemporaryDirectory()).resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
  try fm.createDirectory(at:root,withIntermediateDirectories:true);defer{try? fm.removeItem(at:root)}
  let policy=root.appendingPathComponent("identity-build.json"),marker=root.appendingPathComponent("personal-access.json")
  let bytes=Data("{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":null,\"workspace\":\"zeroos-qualification\"}".utf8),access=Data("synthetic bound access marker".utf8)
  try bytes.write(to:policy);try access.write(to:marker)
  let manifest:[String:Any]=["identityPolicySha256":ControllerRelease.hash(bytes),"personalAccessSha256":ControllerRelease.hash(access)]
  var checks=0
  var keys:[String:Any]=["schema":1,"releaseID":"fixture","pythonVersion":"3.9.6","pythonSha256":"pin","launcherSha256":"pin"]
  precondition(ControllerRelease.validBackendKeys(keys),"legacy manifest keys must remain valid");checks+=1
  keys.merge(manifest){_,new in new};precondition(ControllerRelease.validBackendKeys(keys),"bound access manifest keys must reach the real decoder");checks+=1
  keys["environmentEnable"]=true;precondition(!ControllerRelease.validBackendKeys(keys),"unknown manifest fields must refuse");checks+=1
  func refused(_ action:()throws->Void){checks+=1;do{try action();preconditionFailure("invalid Personal access accepted")}catch{}}
  try ControllerRelease.validatePersonalAccess([:],root:root,accessEligible:false);checks+=1
  try ControllerRelease.validatePersonalAccess(manifest,root:root,accessEligible:true);checks+=1
  refused{try ControllerRelease.validatePersonalAccess(manifest,root:root,accessEligible:false)}
  var bad=manifest;bad["personalAccessSha256"]=42;refused{try ControllerRelease.validatePersonalAccess(bad,root:root,accessEligible:true)}
  bad=manifest;bad["identityPolicySha256"]=nil;refused{try ControllerRelease.validatePersonalAccess(bad,root:root,accessEligible:true)}
  bad=manifest;bad["personalPreviewSha256"]=ControllerRelease.hash(access);refused{try ControllerRelease.validatePersonalAccess(bad,root:root,accessEligible:true)}
  try Data("changed".utf8).write(to:marker);refused{try ControllerRelease.validatePersonalAccess(manifest,root:root,accessEligible:true)};try access.write(to:marker)
  let preview=Data("{\"scope\":\"preview\",\"mode\":\"production-required\"}".utf8);try preview.write(to:policy);bad=manifest;bad["identityPolicySha256"]=ControllerRelease.hash(preview)
  refused{try ControllerRelease.validatePersonalAccess(bad,root:root,accessEligible:true)};try bytes.write(to:policy)
  // N6 + B1 (FROZEN v2): a production policy without namespace null or without a valid profile workspace is refused.
  // FROZEN v3 (audit N-R2): reserved home folders, case-insensitive, and dot-prefixed names.
  let reserved=["zeroos","ZEROOS","Library","Applications","Desktop","Documents","Downloads","Movies","Music","Pictures","Public","Sites",".Trash",".x"].map({
   "{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":null,\"workspace\":\"\($0)\"}"})
  for body in reserved+["{\"scope\":\"production\",\"mode\":\"production-required\",\"workspace\":\"zeroos-qualification\"}",
               "{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":\"x\",\"workspace\":\"zeroos-qualification\"}",
               "{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":null}",
               "{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":null,\"workspace\":\".zeroos\"}",
               "{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":null,\"workspace\":\"../x\"}"] {
   let other=Data(body.utf8);try other.write(to:policy);bad=manifest;bad["identityPolicySha256"]=ControllerRelease.hash(other)
   refused{try ControllerRelease.validatePersonalAccess(bad,root:root,accessEligible:true)}
  }
  // 206 fix 8 (gate 2026-12-08-206-data-folder-name): exactly ZeroOS is the one accepted reserved name.
  let zero=Data("{\"scope\":\"production\",\"mode\":\"production-required\",\"namespace\":null,\"workspace\":\"ZeroOS\"}".utf8)
  try zero.write(to:policy);bad=manifest;bad["identityPolicySha256"]=ControllerRelease.hash(zero)
  try ControllerRelease.validatePersonalAccess(bad,root:root,accessEligible:true);checks+=1
  try bytes.write(to:policy)
  try fm.removeItem(at:marker);try fm.createSymbolicLink(at:marker,withDestinationURL:policy);refused{try ControllerRelease.validatePersonalAccess(manifest,root:root,accessEligible:true)}
  // The preview validator still refuses an installed layout (previewEligible false) and is not satisfied by an access binding.
  try ControllerRelease.validatePersonalPreview(manifest,root:root,previewEligible:false);checks+=1
  print("Personal access native manifest: \(checks) synthetic checks PASS; no app, services, Keychain or native authentication")
 }
}
