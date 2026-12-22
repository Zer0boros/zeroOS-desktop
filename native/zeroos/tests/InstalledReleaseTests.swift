import Foundation
/// Pure real pinned-file resolver fixtures; no app, Process, HTTP or real HOME.
@main struct InstalledReleaseTests {
 static func main() throws {
  let original=URL(fileURLWithPath:CommandLine.arguments[1]).resolvingSymlinksInPath()
  let fm=FileManager.default
  let temporary=URL(fileURLWithPath:NSTemporaryDirectory()).resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
  try fm.createDirectory(at:temporary,withIntermediateDirectories:true)
  defer{try? fm.removeItem(at:temporary)}
  var checks=0
  func expect(_ value:Bool,_ message:String){checks+=1;precondition(value,message)}
  let id="zeroos-run54-20261010",home=temporary.appendingPathComponent("synthetic-home"),apps=temporary.appendingPathComponent("Applications")
  let root=home.appendingPathComponent("Library/Application Support/zeroOS/releases/"+id)
  let legacy=apps.appendingPathComponent("releases/"+id)
  let resources=temporary.appendingPathComponent("resources"),oldResources=temporary.appendingPathComponent("old-resources")
  for path in [root,legacy,resources,oldResources]{try fm.createDirectory(at:path,withIntermediateDirectories:true)}
  let files=ControllerRelease.pythonPins.map{$0.0}+["backend-release.json","scripts/launcher.py","scripts/controller_intents.py","scripts/controller_startup.py"]
  for path in files {
   for target in [root,legacy] {
    let file=target.appendingPathComponent(path);try fm.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true)
    try fm.copyItem(at:original.appendingPathComponent(path),to:file)
   }
  }
  let proof=root.deletingLastPathComponent().appendingPathComponent(id+".inventory.json")
  let inventory=Data("{\"fixture\":\"critical-boundary-only; full inventory tested by package verifier\"}".utf8)
  try inventory.write(to:proof)
  let common:[String:Any]=["releaseID":id,"backendManifestSha256":ControllerRelease.hash(try Data(contentsOf:root.appendingPathComponent("backend-release.json"))),"frontendDigest":"717ce45d1e2e5f17de765ffdf7cb7a12a40dff4507a350e7684b0bbce2a95c1d"]
  var config=common;config.merge(["schema":2,"layout":"application-support","runtimeInventorySha256":ControllerRelease.hash(inventory),"controllerIntentsSha256":ControllerRelease.hash(try Data(contentsOf:root.appendingPathComponent("scripts/controller_intents.py"))),"controllerStartupSha256":ControllerRelease.hash(try Data(contentsOf:root.appendingPathComponent("scripts/controller_startup.py")))]){_,new in new}
  let configFile=resources.appendingPathComponent("zeroos-controller.json")
  try JSONSerialization.data(withJSONObject:config).write(to:configFile)
  let release=try ControllerRelease(resources:resources)
  let selected=try release.backend(pairRoot:apps,home:home)
  expect(selected.root.path==root.standardizedFileURL.path,"only approved support runtime selected")
  expect(selected.helperInventorySHA256==ControllerRelease.hash(inventory),"launcher receives native-verified inventory digest")
  expect(selected.launcher==root.appendingPathComponent("scripts/launcher.py"),"release-local launcher")
  expect(ControllerRelease.arguments(launcher:selected.launcher)==["-E","-s","-B",selected.launcher.path,"--profile","packaged-desktop","--no-browser","--start-zeroos","--controller-intents","--host-entry"],"private channel/order arguments unchanged")
  var old=common;old.merge(["schema":1,"layout":"paired-sibling"]){_,new in new}
  try JSONSerialization.data(withJSONObject:old).write(to:oldResources.appendingPathComponent("zeroos-controller.json"))
  let paired=try ControllerRelease(resources:oldResources)
  expect(try paired.backend(pairRoot:apps,home:home).root.path==legacy.standardizedFileURL.path,"old paired branch unchanged")
  func rejected(_ action:()->Void){checks+=1;action()}
  for path in ["scripts/launcher.py","scripts/controller_startup.py","scripts/controller_intents.py","backend-release.json"] {
   let file=root.appendingPathComponent(path),bytes=try Data(contentsOf:file)
   try Data("wrong".utf8).write(to:file)
   rejected{do{_ = try release.backend(pairRoot:apps,home:home);preconditionFailure("altered installed critical file accepted")}catch{}}
   try bytes.write(to:file)
  }
  try Data("wrong".utf8).write(to:proof)
  rejected{do{_ = try release.backend(pairRoot:apps,home:home);preconditionFailure("wrong proof accepted")}catch{}}
  try inventory.write(to:proof)
  let saved=temporary.appendingPathComponent("saved-runtime");try fm.moveItem(at:root,to:saved)
  rejected{do{_ = try release.backend(pairRoot:apps,home:home);preconditionFailure("missing runtime fell back to paired/repo/Downloads")}catch{}}
  try fm.createSymbolicLink(at:root,withDestinationURL:saved)
  rejected{do{_ = try release.backend(pairRoot:apps,home:home);preconditionFailure("symlink runtime accepted")}catch{}}
  try fm.removeItem(at:root);try fm.moveItem(at:saved,to:root)
  try fm.removeItem(at:proof)
  rejected{do{_ = try release.backend(pairRoot:apps,home:home);preconditionFailure("missing proof accepted")}catch{}}
  try inventory.write(to:proof)
  var wrong=config;wrong["layout"]="search";try JSONSerialization.data(withJSONObject:wrong).write(to:configFile)
  rejected{do{_ = try ControllerRelease(resources:resources);preconditionFailure("unknown layout accepted")}catch{}}
  expect(try release.backend(pairRoot:apps,home:home).root.path==root.standardizedFileURL.path,"valid installed state recovers without latch")
  print("Installed/paired native resolution: \(checks) checks PASS; synthetic HOME, no fallback, no app/services")
 }
}
