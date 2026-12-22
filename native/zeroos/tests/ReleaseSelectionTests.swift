import Foundation
/// Actual controller parsers and selected relocated release; no Process, app, HTTP or GUI.
@main struct ReleaseSelectionTests {
 static func main() throws {
  var checks=0
  func expect(_ ok:Bool,_ message:String){checks+=1;precondition(ok,message)}
  let pair=URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL
  let config=pair.appendingPathComponent("zeroOS.app/Contents/Resources")
  let release=try ControllerRelease(resources:config),backend=try release.backend(pairRoot:pair)
  expect(backend.root.path==pair.appendingPathComponent("releases/zeroos-run25-20261009").path,"selected sibling release")
  expect(ControllerRelease.arguments(launcher:backend.launcher)==["-E","-s","-B",backend.launcher.path,"--profile","packaged-desktop","--no-browser","--start-zeroos","--controller-intents","--host-entry"],"qualified launcher invocation with private intent channel")
  expect(release.frontendDigest=="1378dd55b68a156238d3c46b70b375a8c42c4cd761c26cedb1074593db2e17e6","exact frontend identity")
  let temporary=URL(fileURLWithPath:ProcessInfo.processInfo.environment["TMPDIR"]!).appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at:temporary,withIntermediateDirectories:true);defer{try? FileManager.default.removeItem(at:temporary)}
  let moved=temporary.appendingPathComponent("relocated")
  try FileManager.default.copyItem(at:pair,to:moved)
  let relocated=try ControllerRelease(resources:moved.appendingPathComponent("zeroOS.app/Contents/Resources"))
  let selected=try relocated.backend(pairRoot:moved)
  expect(selected.python.path.contains("/relocated/releases/\(release.releaseID)/") && !selected.python.path.hasPrefix(pair.path),"native selection relocates together")
  let manifest=moved.appendingPathComponent("releases/\(release.releaseID)/backend-release.json")
  let original=try Data(contentsOf:manifest);try Data("{}".utf8).write(to:manifest)
  do {_ = try relocated.backend(pairRoot:moved);preconditionFailure("bad manifest accepted")}catch{checks+=1}
  try original.write(to:manifest)
  let launcher=moved.appendingPathComponent("releases/\(release.releaseID)/scripts/launcher.py")
  var source=try Data(contentsOf:launcher);source.append(Data("\n# corrupted".utf8));try source.write(to:launcher)
  do {_ = try relocated.backend(pairRoot:moved);preconditionFailure("bad launcher accepted")}catch{checks+=1}
  let alone=temporary.appendingPathComponent("controller-alone")
  try FileManager.default.createDirectory(at:alone,withIntermediateDirectories:true)
  try FileManager.default.copyItem(at:pair.appendingPathComponent("zeroOS.app"),to:alone.appendingPathComponent("zeroOS.app"))
  let isolated=try ControllerRelease(resources:alone.appendingPathComponent("zeroOS.app/Contents/Resources"))
  do {_ = try isolated.backend(pairRoot:alone);preconditionFailure("controller moved alone accepted")}catch{checks+=1}
  var value=try JSONSerialization.jsonObject(with:Data(contentsOf:config.appendingPathComponent("zeroos-controller.json"))) as! [String:Any]
  value["schema"]=true;try JSONSerialization.data(withJSONObject:value).write(to:temporary.appendingPathComponent("zeroos-controller.json"))
  do {_ = try ControllerRelease(resources:temporary);preconditionFailure("boolean schema accepted")}catch{checks+=1}
  print("Native controller release selection: \(checks) checks PASS; actual paired files, relocation and refusal; no services/GUI.")
 }
}
