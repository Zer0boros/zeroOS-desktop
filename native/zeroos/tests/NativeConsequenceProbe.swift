// Opt-in uninstalled Run40 app. Production window/host/owned launcher/client; real LA and AppKit events.
// Only transport and lifecycle observation use the disposable test composition.
import AppKit
@main @MainActor final class NativeConsequenceProbe:NSObject,NSApplicationDelegate {
 private var view:ControllerWindow!,host:ControllerHost!,entry:HostEntryClient!,owned:OwnedControllerLauncher?
 private var timer:Timer?,observers:[(NotificationCenter,NSObjectProtocol)]=[],lastState="",lastReadback="",checking=false
 private let base=URL(fileURLWithPath:"/private/tmp/zero-identity-run40-evidence-20261020/probe")
 private var root:URL!,session=URLSession(configuration:.ephemeral)
 static func main(){let app=NSApplication.shared;let delegate=NativeConsequenceProbe();app.delegate=delegate;app.setActivationPolicy(.regular);withExtendedLifetime(delegate){app.run()}}
 private func record(_ value:[String:Any]) {
  var row=value;row["at"]=Date().timeIntervalSince1970*1000
  guard var data=try? JSONSerialization.data(withJSONObject:row) else{return};data.append(10)
  let url=root.appendingPathComponent("native.jsonl")
  if !FileManager.default.fileExists(atPath:url.path){FileManager.default.createFile(atPath:url.path,contents:nil)}
  if let handle=try? FileHandle(forWritingTo:url){_ = try? handle.seekToEnd();try? handle.write(contentsOf:data);try? handle.close()}
 }
 private func configuration() throws -> [String:String] {try JSONSerialization.jsonObject(with:Data(contentsOf:root.appendingPathComponent("transport.json"))) as! [String:String]}
 private func endpoint(_ kind:String,_ path:String)throws->URL {
  let config=try configuration();guard let value=config[kind],let origin=URL(string:value),origin.scheme=="http",origin.host=="127.0.0.1",let port=origin.port,port != 8787,port != 8080 else{throw ControllerIntentError.unconfirmed}
  return origin.appendingPathComponent(path)
 }
 func applicationDidFinishLaunching(_ notification:Notification) {
  do {
   root=base.appendingPathComponent("session-"+UUID().uuidString)
   try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
   try root.path.write(to:base.appendingPathComponent("current-session"),atomically:true,encoding:.utf8)
   try String(ProcessInfo.processInfo.processIdentifier).write(to:root.appendingPathComponent("app.pid"),atomically:true,encoding:.utf8)
   let config=try JSONSerialization.jsonObject(with:Data(contentsOf:Bundle.main.resourceURL!.appendingPathComponent("probe.json"))) as! [String:String]
   let shim="import os\nos.environ['TMPDIR']="+String(reflecting:root.path)+"\nos.execv("+String(reflecting:config["node"]!)+", ["+[config["node"]!,"--import",config["tsx"]!,config["fixture"]!,root.path].map{String(reflecting:$0)}.joined(separator:",")+"])\n"
   try shim.write(to:root.appendingPathComponent("launcher.py"),atomically:true,encoding:.utf8)
   host=ControllerHost(observe:{[unowned self] in
    let ready=owned?.isRunning==true && FileManager.default.fileExists(atPath:root.appendingPathComponent("transport.json").path)
    return ControllerObservation(backend:ready ? .available(lifecycle:"ready"):.unavailable,frontend:ready ? .compatible:.unavailable)
   },makeLauncher:{[unowned self] in
    try? FileManager.default.removeItem(at:root.appendingPathComponent("transport.json"))
    entry=HostEntryClient(exchange:{[unowned self] request in
     var translated=request;translated.url=try endpoint("origin",request.url!.path)
     if request.url!.path.hasSuffix("confirmation"),request.httpMethod=="POST" {
      let row=try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:String]
      record(["event":"confirmation-POST","decision":row["decision"]!,"id":row["id"]!,"active":NSApp.isActive,"visible":view.window.isVisible,"miniaturized":view.window.isMiniaturized,"hidden":NSApp.isHidden])
     }
     let (data,response)=try await session.data(for:translated);return(data,(response as! HTTPURLResponse).statusCode)
    },remembered:RememberedKeys(directory:root.appendingPathComponent("remembered")),
      bringHoldForward:{[weak self] in self?.view?.bringHoldForward()},
      consequenceIsCurrent:{[weak self] in self?.view?.currentForHold == true}) // Real window and LA, as in ControllerApp.
    let launcher=try OwnedControllerLauncher(release:ControllerRelease.Backend(root:root,python:URL(fileURLWithPath:"/usr/bin/python3"),launcher:root.appendingPathComponent("launcher.py")),entryClient:entry)
    owned=launcher;return launcher
   },forgetLocalKeys:{throw ControllerIntentError.refused})
   view=ControllerWindow(host:host,openBrowser:{[unowned self] url in
    guard !(url.fragment ?? "").contains("start=1") else{return}
    Task {await prepare()}
   })
   view.window.title="Run40 · DISPOSABLE Studio hold test"
   view.window.setContentSize(NSSize(width:620,height:580))
   view.startButton.title="Start test fixture";view.openButton.title="Prepare Studio test";view.shutdownButton.title="Stop test fixture"
   view.pairButton.isHidden=true;view.forgetButton.isHidden=true
   installMenus()
   for name in [NSApplication.didBecomeActiveNotification,NSApplication.didResignActiveNotification,NSApplication.didHideNotification,NSApplication.didUnhideNotification,NSWindow.willCloseNotification,NSWindow.didMiniaturizeNotification,NSWindow.didDeminiaturizeNotification] {
    let center=NotificationCenter.default;observers.append((center,center.addObserver(forName:name,object:nil,queue:.main){[weak self] _ in Task{@MainActor in self?.record(["event":name.rawValue])}}))
   }
   for name in [NSWorkspace.sessionDidResignActiveNotification,NSWorkspace.sessionDidBecomeActiveNotification,NSWorkspace.willSleepNotification,NSWorkspace.didWakeNotification,NSWorkspace.screensDidSleepNotification,NSWorkspace.screensDidWakeNotification] {
    let center=NSWorkspace.shared.notificationCenter;observers.append((center,center.addObserver(forName:name,object:nil,queue:.main){[weak self] _ in Task{@MainActor in self?.record(["event":name.rawValue])}}))
   }
   timer=Timer.scheduledTimer(withTimeInterval:0.1,repeats:true){[weak self] _ in Task{@MainActor in await self?.sample()}}
   record(["event":"app-open","realLA":true,"actualControllerChain":true]);view.show()
  }catch{NSApp.terminate(nil)}
 }
 private func prepare() async {
  do {var request=URLRequest(url:try endpoint("controlOrigin","prepare"));request.httpMethod="POST"
   let (data,response)=try await session.data(for:request);record(["event":"prepare","http":(response as! HTTPURLResponse).statusCode,"fixture":try JSONSerialization.jsonObject(with:data)])
  }catch{record(["event":"prepare-unconfirmed"])}
 }
 private func sample() async {
  let state:[String:Any]=["event":"native-state","phase":entry?.consequencePresentation.map{String(describing:$0.phase)} ?? "none","id":entry?.consequencePresentation?.request.id ?? "none","canApply":entry?.consequencePresentation?.canApply ?? false,"active":NSApp.isActive,"visible":view.window.isVisible,"miniaturized":view.window.isMiniaturized,"hidden":NSApp.isHidden,"status":entry?.consequenceStatus ?? "none"]
  let serialized=String(data:try! JSONSerialization.data(withJSONObject:state,options:.sortedKeys),encoding:.utf8)!
  if serialized != lastState {lastState=serialized;record(state)}
  guard !checking,owned?.isRunning==true else{return};checking=true;defer{checking=false}
  if let url=try? endpoint("controlOrigin","status"),let (data,_)=try? await session.data(from:url),let row=try? JSONSerialization.jsonObject(with:data) as? [String:Any] {
   let attempt=row["attempt"] as? Int ?? 0,released=row["currentlyReleased"] as? Bool ?? false
   view.window.title="Run40 DISPOSABLE · test \(attempt) · Studio hold \(released ? "RELEASED":"HELD")"
   // Read-back receipts are intentionally scoped to synthetic hashes/outcomes.
   let readback=String(data:try! JSONSerialization.data(withJSONObject:row,options:.sortedKeys),encoding:.utf8)!
   if attempt>0 && readback != lastReadback {lastReadback=readback;record(["event":"synthetic-readback","fixture":row])}
  }
 }
 private func installMenus(){
  let bar=NSMenu(),item=NSMenuItem(),menu=NSMenu();item.submenu=menu;bar.addItem(item)
  menu.addItem(withTitle:"Hide Run40 test",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
  menu.addItem(withTitle:"Quit Run40 test",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
  let windowItem=NSMenuItem(),windows=NSMenu(title:"Window");windowItem.submenu=windows;bar.addItem(windowItem)
  windows.addItem(withTitle:"Minimize",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
  windows.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
  let show=NSMenuItem(title:"Show Run40 test",action:#selector(showWindow),keyEquivalent:"");show.target=self;windows.addItem(show)
  NSApp.mainMenu=bar;NSApp.windowsMenu=windows
 }
 @objc private func showWindow(){view.show()}
 func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows:Bool)->Bool{view.show();return true}
 func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool{false}
 func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
  view.dispose();entry?.close();owned?.requestGracefulStop();return .terminateNow
 }
 func applicationWillTerminate(_ notification:Notification){timer?.invalidate();view.dispose();entry?.close();owned?.requestGracefulStop();for(center,token) in observers{center.removeObserver(token)};record(["event":"app-closed"])}
}
