import Foundation
/// Actual packaged parsers and pure frontend identity; no app, HTTP, Process or GUI.
@main struct MatchedReleaseTests {
 @MainActor static func main() throws {
  var checks=0
  func expect(_ ok:Bool,_ message:String){checks+=1;precondition(ok,message)}
  let pair=URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL
  let oldPair=URL(fileURLWithPath:CommandLine.arguments[2]).standardizedFileURL
  let current=try ReleaseLocation(resources:pair.appendingPathComponent("ZER0.app/Contents/Resources"))
  let old=try ReleaseLocation(resources:oldPair.appendingPathComponent("ZER0.app/Contents/Resources"))
  let newDigest="717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d"
  let oldDigest="1378dd55b68a156238d3c46b70b375a8c42c4cd761c26cedb1074593db2e17e6"
  expect(current.releaseID=="zeroos-run52-20261010" && current.frontendDigest==newDigest,"new sealed viewer pin")
  expect(old.frontendDigest==oldDigest,"actual legacy viewer pin")
  func identity(_ digest:String)throws->Data {try JSONSerialization.data(withJSONObject:["service":"zeroos-static-frontend","protocol":1,"digest":digest])}
  expect(FrontendHost.identity(try identity(newDigest),expectedDigest:current.frontendDigest) == .compatible,"new viewer accepts its matching frontend")
  expect(FrontendHost.identity(try identity(oldDigest),expectedDigest:current.frontendDigest) == .incompatible,"new viewer refuses old frontend")
  expect(FrontendHost.identity(try identity(newDigest),expectedDigest:old.frontendDigest) == .incompatible,"legacy viewer pin refuses new frontend")
  expect(FrontendHost.identity(try identity(oldDigest),expectedDigest:old.frontendDigest) == .compatible,"legacy frontend remains matching")
  let controller=try ControllerRelease(resources:pair.appendingPathComponent("zeroOS.app/Contents/Resources"))
  expect(controller.releaseID==current.releaseID && controller.frontendDigest==newDigest,"controller/viewer agree")
  let backend=try controller.backend(pairRoot:pair)
  expect(backend.root.path==pair.appendingPathComponent("releases/zeroos-run52-20261010").path,"exact new sibling release selected")
  expect(ControllerRelease.arguments(launcher:backend.launcher).contains("--controller-intents"),"R2 private channel selected")
  let temporary=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at:temporary,withIntermediateDirectories:true)
  defer{try? FileManager.default.removeItem(at:temporary)}
  let alone=temporary.appendingPathComponent("controller-alone")
  try FileManager.default.createDirectory(at:alone,withIntermediateDirectories:true)
  try FileManager.default.copyItem(at:pair.appendingPathComponent("zeroOS.app"),to:alone.appendingPathComponent("zeroOS.app"))
  let isolated=try ControllerRelease(resources:alone.appendingPathComponent("zeroOS.app/Contents/Resources"))
  do {_ = try isolated.backend(pairRoot:alone);preconditionFailure("controller-only selection accepted")}catch{checks+=1}
  // Viewer-only retains attach-only authority; its manifest does not acquire a backend.
  let viewerAlone=temporary.appendingPathComponent("viewer-alone")
  try FileManager.default.createDirectory(at:viewerAlone,withIntermediateDirectories:true)
  try FileManager.default.copyItem(at:pair.appendingPathComponent("ZER0.app"),to:viewerAlone.appendingPathComponent("ZER0.app"))
  let viewer=try ReleaseLocation(resources:viewerAlone.appendingPathComponent("ZER0.app/Contents/Resources"))
  expect(viewer.frontendDigest==newDigest,"standalone viewer retains only its frontend compatibility pin")
  let moved=temporary.appendingPathComponent("whole-pair")
  try FileManager.default.copyItem(at:pair,to:moved)
  let relocated=try ControllerRelease(resources:moved.appendingPathComponent("zeroOS.app/Contents/Resources"))
  let selected=try relocated.backend(pairRoot:moved)
  expect(selected.root == moved.appendingPathComponent("releases/zeroos-run52-20261010").standardizedFileURL && selected.root != backend.root,"whole-pair relocation selects relocated backend")
  let manifest=selected.root.appendingPathComponent("backend-release.json")
  let original=try Data(contentsOf:manifest);try Data("{}".utf8).write(to:manifest)
  do {_ = try relocated.backend(pairRoot:moved);preconditionFailure("wrong manifest accepted")}catch{checks+=1}
  try original.write(to:manifest)
  let launcher=selected.launcher;var bytes=try Data(contentsOf:launcher);bytes.append(Data("\n# tampered".utf8));try bytes.write(to:launcher)
  do {_ = try relocated.backend(pairRoot:moved);preconditionFailure("wrong launcher accepted")}catch{checks+=1}
  print("Matched native release/identity/relocation: \(checks) checks PASS; actual bundle resources, no app/services/GUI.")
 }
}
