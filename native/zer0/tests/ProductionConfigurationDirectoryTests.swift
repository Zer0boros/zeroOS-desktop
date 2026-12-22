import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif
// RB3 phone B1 (audit 4e6e914; FROZEN v2): the native configuration directory for schema-3 production is the profile-bound
// workspace (ZeroOSIdentity.workspace), never ~/.zeroos and never a constant.
// Pure path/metadata decision on a synthetic home; no app, Keychain, defaults or real home is read.
@main struct ProductionConfigurationDirectoryTests {
 static func main() {
  let home=URL(fileURLWithPath:"/synthetic-home");var checks=0
  func dir(_ info:[String:Any])->String{QualificationGuard.configurationDirectory(info:info,home:home).path}
  let production:[String:Any]=["schema":2,"mode":"production-required","scope":"production","binding":"login-record-v1","namespace":"","workspace":"zeroos-qualification"]
  precondition(dir(["ZeroOSIdentity":production])=="/synthetic-home/zeroos-qualification/.zeroos","schema-3 production uses the profile workspace (device round: the U28 root)");checks+=1
  precondition(dir(["ZeroOSIdentity":production]) != "/synthetic-home/.zeroos","never the canonical ~/.zeroos");checks+=1
  var other=production;other["workspace"]="other-root"
  precondition(dir(["ZeroOSIdentity":other])=="/synthetic-home/other-root/.zeroos","the profile value, not a constant, decides");checks+=1
  for bad in [".zeroos","../x","a/b","","zeroos-p2-preview-x"] as [String] {var p=production;p["workspace"]=bad;precondition(QualificationGuard.workspace(p)==nil,"invalid workspace refused: "+bad);checks+=1}
  // FROZEN v3 (audit N-R2): reserved home folders (case-insensitive) and dot-prefixed names; N-R1: a trailing newline never passes.
  for bad in ["zeroos","ZEROOS","zeroOS","ZeroOs","Library","Applications","Desktop","Documents","Downloads","Movies","Music","Pictures","Public","Sites",".Trash",".trash",".x","ZeroOS-P2-Preview-x","name\n"] as [String] {var p=production;p["workspace"]=bad;precondition(QualificationGuard.workspace(p)==nil,"reserved workspace refused: "+bad);checks+=1}
  // 206 fix 8 (gate 2026-12-08-206-data-folder-name): exactly ZeroOS is the one accepted reserved name.
  for good in ["ZeroOS","zeroos-qualification","ZeroOS2","LibraryX"] as [String] {var p=production;p["workspace"]=good;precondition(QualificationGuard.workspace(p)==good,"accepted: "+good);checks+=1}
  // A real login-bound positive uses the isolated record and custody harness.
  // This path-only test never installs a bundle or reads a real login record.
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":production]),"a disposable executable is not an installed app");checks+=1
  var missing=production;missing.removeValue(forKey:"workspace");precondition(QualificationGuard.workspace(missing)==nil,"missing workspace refused");checks+=1
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":missing]),"a production binding without its workspace is not permitted");checks+=1
  let preview:[String:Any]=["schema":1,"mode":"production-required","scope":"preview","account":"a","uid":501,"home":"/synthetic-home","namespace":"zeroos-p2-preview-x"]
  precondition(dir(["ZeroOSIdentity":preview])=="/synthetic-home/zeroos-p2-preview-x/.zeroos","preview namespace unchanged");checks+=1
  var previewWithWorkspace=preview;previewWithWorkspace["workspace"]="zeroos-qualification"
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":previewWithWorkspace]),"the preview key set is unchanged (no workspace)");checks+=1
  precondition(dir(["ZeroOSQualification":["schema":2,"account":"a","uid":501,"home":"/synthetic-home"]])=="/synthetic-home/zeroos-qualification/.zeroos","schema-2 unchanged");checks+=1
  precondition(dir([:])=="/synthetic-home/.zeroos","legacy unbound development build unchanged");checks+=1
  print("Production configuration directory: \(checks) synthetic checks PASS")
 }
}
