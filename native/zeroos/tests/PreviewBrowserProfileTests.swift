import Foundation
import Darwin
@main struct PreviewBrowserProfileTests {
 enum Failure:Error {case assertion(Int)}
 static func require(_ value:Bool,_ line:Int = #line)throws {if !value{throw Failure.assertion(line)}}
 static func refuses(_ parent:URL,_ line:Int = #line)throws {
  var refused=false
  do{_ = try PreviewBrowserProfile.prepare(in:parent)}catch{refused=true}
  try require(refused,line)
 }
 static func run()throws {
  // Honor the synthetic harness; Foundation may ignore TMPDIR on macOS.
  let requested=ProcessInfo.processInfo.environment["TMPDIR"] ?? FileManager.default.temporaryDirectory.path
  guard let canonical=realpath(requested,nil) else{throw Failure.assertion(#line)}
  let temporary=URL(fileURLWithPath:String(cString:canonical),isDirectory:true)
  free(canonical)
  let root=temporary.appendingPathComponent("preview-browser-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  print("FIXTURE \(root.path)")
  // Throwing assertions unwind this scope; exit only after it returns.
  defer{do{try FileManager.default.removeItem(at:root)}catch{print("CLEANUP FAILED \(root.path): \(error)")}}
  let alias=root.appendingPathComponent("parent-alias")
  try FileManager.default.createSymbolicLink(at:alias,withDestinationURL:root)
  try refuses(alias)
  try require(!FileManager.default.fileExists(atPath:root.appendingPathComponent("browser-profile").path))
  let child=root.appendingPathComponent("child")
  try FileManager.default.createDirectory(at:child,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  try refuses(alias.appendingPathComponent("child"))
  try require(!FileManager.default.fileExists(atPath:child.appendingPathComponent("browser-profile").path))
  for mode:mode_t in [0o720,0o702] {
   try require(chmod(root.path,mode)==0)
   try refuses(root)
   try require(!FileManager.default.fileExists(atPath:root.appendingPathComponent("browser-profile").path))
  }
  try require(chmod(root.path,0o700)==0)
  let profile=try PreviewBrowserProfile.prepare(in:root)
  try require(try PreviewBrowserProfile.prepare(in:root)==profile)
  let marker=profile.appendingPathComponent("zeroos-preview-owner.json")
  try require(try Data(contentsOf:marker)==Data("{\"profile\":\"preview20261031rb3\",\"version\":1}\n".utf8))
  let usedMarker=Data("{\"profile\":\"preview20261025b\",\"version\":1}\n".utf8)
  try usedMarker.write(to:marker)
  try refuses(root)
  try require(try Data(contentsOf:marker)==usedMarker)
  let oldMarker=Data("{\"profile\":\"preview20261024a\",\"version\":1}\n".utf8)
  try oldMarker.write(to:marker)
  try refuses(root)
  try require(try Data(contentsOf:marker)==oldMarker)
  try Data("other".utf8).write(to:marker)
  try refuses(root)
  try require(try Data(contentsOf:marker)==Data("other".utf8))
  try FileManager.default.removeItem(at:marker)
  try refuses(root)
  try FileManager.default.removeItem(at:profile)
  try FileManager.default.createSymbolicLink(at:profile,withDestinationURL:root)
  try refuses(root)
  print("PASS preview browser create/reopen/occupied/partial/leaf and intermediate symlink/parent permissions")
 }
 static func main(){do{try run()}catch{print("FAIL \(error)");exit(1)}}
}
