import Foundation
import Darwin
@main struct QualificationGuardTests {
 static func main() throws {
  try productionLoginRecord()
  let entry=getpwuid(getuid())!,home=String(cString:entry.pointee.pw_dir),name=String(cString:entry.pointee.pw_name)
  let policy:[String:Any] = ["schema":2,"account":name,"uid":Int(getuid()),"home":home]
  precondition(QualificationGuard.permitted([:]))
  precondition(QualificationGuard.permitted(["ZeroOSQualification":policy]))
  for (key,value) in [("uid",Int(getuid())+1 as Any),("account","wrong-account" as Any),("home","/different-home" as Any)] {
   var wrong=policy;wrong[key]=value;precondition(!QualificationGuard.permitted(["ZeroOSQualification":wrong]))
  }
  setenv("HOME","/different-home",1)
  precondition(!QualificationGuard.permitted(["ZeroOSQualification":policy]))
  print("PASS actual account metadata gate, UID/name/home mismatch, HOME override refusal; no UI or credentials")
 }
 static func productionLoginRecord() throws {
  let manager = FileManager.default
  let root = URL(fileURLWithPath: "/private/tmp/zeroos-login-guard-" + UUID().uuidString)
  defer { try? manager.removeItem(at: root) }
  let home = root.appendingPathComponent("tést")
  let folder = home.appendingPathComponent("Library/Application Support/zeroOS")
  let record = folder.appendingPathComponent("login-binding.json")
  let uid = getuid()
  let workspace = "zeroos-qualification"
  func refusal(_ account: String = "installtester", _ requestedWorkspace: String = "zeroos-qualification") -> QualificationGuard.LoginRefusal? {
   QualificationGuard.validateLoginRecord(home: home.path, uid: uid, account: account, workspace: requestedWorkspace)
  }
  precondition(refusal() == .cannotConfirm)
  precondition(!manager.fileExists(atPath: root.path))
  try manager.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  let asciiHome = root.path + (home.path.utf16.contains(0x0301) ? #"/te\u0301st"# : #"/t\u00e9st"#)
  let canonical = "{\"account\":\"installtester\",\"home\":\"\(asciiHome)\",\"kind\":\"zeroos-login-binding\",\"schema\":1,\"uid\":\(uid),\"workspace\":\"\(workspace)\"}\n"
  func write(_ value: String) throws {
   try Data(value.utf8).write(to: record)
   precondition(chmod(record.path, 0o600) == 0)
  }
  try write(canonical)
  precondition(refusal() == nil)
  precondition(refusal("different") == .cannotConfirm)
  precondition(refusal("installtester", "different") == .cannotConfirm)
  precondition(chmod(record.path, 0o644) == 0)
  precondition(refusal() == .cannotConfirm)
  try write(canonical.replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#))
  precondition(refusal() == .newerSetup)
  try write(canonical.replacingOccurrences(of: #""schema":1"#, with: #""schema":true"#))
  precondition(refusal() == .cannotConfirm)
  try write(canonical + "\n")
  precondition(refusal() == .cannotConfirm)
  try write(canonical)
  let backup = folder.appendingPathComponent("other.json")
  try manager.moveItem(at: record, to: backup)
  try manager.createSymbolicLink(at: record, withDestinationURL: backup)
  precondition(refusal() == .cannotConfirm)
  try manager.removeItem(at: record)
  try manager.linkItem(at: backup, to: record)
  precondition(refusal() == .cannotConfirm)
  print("PASS account-free native record custody, canonical Unicode bytes, versions and no writes")
 }

}
