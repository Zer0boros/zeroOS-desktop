import AppKit
import WebKit
@main @MainActor struct ServicesContainmentTests {
 static func main() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let session=SessionHost(probe:{.unavailable})
  var saved:Any?;let themes=ThemePreferences(allowedIDs:["steel"],read:{saved},write:{saved=$0})
  let host=WindowHost(session:session,themePreferences:themes,frameAutosaveName:"",reduceMotion:{true})
  let props=Dictionary(uniqueKeysWithValues:Mirror(reflecting:host).children.compactMap{c in c.label.map{($0,c.value)}})
  let panel=props["servicesPanel"] as! ServicesPanelView,stack=props["servicesStack"] as! NSStackView,button=props["servicesButton"] as! NSButton,details=props["detailsButton"] as! NSButton,scroll=props["servicesScroll"] as! NSScrollView
  var checks=0
  func expect(_ b:Bool,_ message:String){checks += 1;precondition(b,message)}
  func field(_ name:String)->NSTextField {props[name] as! NSTextField}
  expect(panel.isDescendant(of:host.window.contentView!),"Panel must be clipped/positioned in its existing application content hierarchy")
  expect(ServicesLayout.frame(in:NSRect(x:0,y:0,width:1440,height:920),preferredHeight:140)==NSRect(x:1048,y:712,width:380,height:140),"Right anchor has hand-derived body coordinates")
  expect(ServicesLayout.frame(in:NSRect(x:0,y:0,width:1440,height:920),preferredHeight:140,rightAligned:false)==NSRect(x:12,y:712,width:380,height:140),"Accepted RTL services anchor remains on left")
  expect(ServicesLayout.frame(in:NSRect(x:0,y:0,width:640,height:420),preferredHeight:800)==NSRect(x:248,y:12,width:380,height:340),"Oversized expanded request clamps to the available body")
  host.window.minSize=NSSize(width:640,height:420) // This hidden fixture also stresses smaller than the preserved product minimum.
  let old=host.window.firstResponder;button.performClick(nil)
  expect(!panel.isHidden && (host.window.firstResponder === props["reconnectButton"] as? NSButton || host.window.firstResponder === panel),"Open moves focus to native panel controls without opening a second window")
  for size in [NSSize(width:1440,height:920),NSSize(width:1080,height:720),NSSize(width:800,height:520),NSSize(width:640,height:420)] {
   host.window.setContentSize(size);host.windowDidResize(Notification(name:NSWindow.didResizeNotification,object:host.window));host.window.contentView!.layoutSubtreeIfNeeded()
   for expanded in [false,true,false] {
    let diagnostic=props["diagnosticDetails"] as! NSStackView;if diagnostic.isHidden == expanded {details.performClick(nil)}
    host.windowDidResize(Notification(name:NSWindow.didResizeNotification,object:host.window));let b=host.window.contentView!.bounds,r=panel.frame
    expect(r.minX>=b.minX+12 && r.maxX<=b.maxX-12 && r.minY>=b.minY+12 && r.maxY<=b.maxY-68,"Entire panel stays in the body at every size/expansion")
    expect(r.width>=360,"Readable width is preserved at supported and stressed sizes")
    expect(abs(r.height-ceil(stack.fittingSize.height))<=1,"Height follows actual arranged content, with no reserved expanded space")
    if expanded {expect(scroll.frame.height>0 && scroll.frame.height<=240 && scroll.documentView!.frame.height>scroll.contentSize.height,"Grouped advanced facts scroll inside their bounded viewport")}
    else {expect(r.height<180,"Normal panel remains compact")}
    for control in [props["reconnectButton"] as! NSButton,props["detailsButton"] as! NSButton,props["status"] as! NSTextField,props["statusDetail"] as! NSTextField] {
     expect(panel.bounds.contains(control.convert(control.bounds,to:panel)),"Actual visible primary controls and labels are not clipped")
    }
   }
  }
  func projection(_ lifecycle:String,status:String="online",code:String="NOT_ACTIVATED")->ConnectionProjection {ConnectionProjection(["version":1,"attempt":1,"status":status,"stage":status=="online" ? "complete" : "lifecycle","backend":status=="online" ? "available" : "stale","session":status=="online" ? "verified" : status=="loading" ? "pending" : "failed","lifecycle":lifecycle,"model":"unavailable","product":"not_activated","code":code,"httpStatus":code=="NOT_ACTIVATED" ? 409 : 401,"elapsedSeconds":5])!}
  for lifecycle in ["off","starting","ready"] {session.presentConnection(projection(lifecycle));host.updateStatus();expect(field("status").stringValue==ServicesSummary.operationalTitle(lifecycle) && field("statusDetail").stringValue.contains(lifecycle.uppercased()),"Actual lifecycle is separate from verified connection")
   expect(!field("statusDetail").stringValue.contains("409") && props["startButton"]==nil,"Project refusal remains advanced; useless Start hidden")}
  session.presentConnection(projection("unknown",status:"loading",code:"NONE"));host.updateStatus();expect(field("stageStatus").stringValue.contains("5s elapsed") && !(props["stageIndicator"] as! NSProgressIndicator).isHidden,"Pending read retains live stage/time and reduced-motion-compatible indeterminate indication")
  session.presentConnection(projection("ready",status:"offline",code:"AUTHORITY_DENIED"));host.updateStatus();expect(field("status").stringValue != "Connected to zeroOS" && field("stageStatus").stringValue.contains("session was refused"),"Genuine protected loss cannot retain stale Connected")
  expect(field("diagnosticStatus").stringValue.contains("Lifecycle: ready · Unknown/stale"),"Advanced lifecycle preserves the stale observed fact without claiming current readiness")
  panel.cancelOperation(nil);expect(panel.isHidden && host.window.firstResponder === old,"Escape/Close restores prior focus")
  let before=session.startup.stages.count;button.performClick(nil);expect(!panel.isHidden && session.startup.stages.count==before,"Reopening does not reset state or run a probe")
  panel.cancelOperation(nil)
  expect(!host.window.isVisible,"No test showed or activated a Mac app, loaded a WK document or used an Owner service")
  print("Native services containment/layout/focus: \(checks) checks PASS; synthetic hidden components only")
 }
}
