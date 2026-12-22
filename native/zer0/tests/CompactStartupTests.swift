import AppKit
import WebKit
@main @MainActor struct CompactStartupTests {
 static func main() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  var now=100.0,resume:CheckedContinuation<BackendObservation,Never>?
  let session=SessionHost(probe:{await withCheckedContinuation{resume=$0}},now:{now})
  let preferences=ThemePreferences(allowedIDs:["steel"],read:{nil},write:{_ in})
  let host=WindowHost(session:session,themePreferences:preferences,frameAutosaveName:"")
  let fields=Dictionary(uniqueKeysWithValues:Mirror(reflecting:host).children.compactMap{ item -> (String,Any)? in item.label.map{($0,item.value)}})
  let read=Task{await session.connect()};while resume==nil {await Task.yield()}
  now=113;host.updateStatus()
  precondition((fields["stageStatus"] as! NSTextField).stringValue.contains("13s elapsed"))
  precondition(fields["startButton"]==nil && fields["fallbackStartButton"]==nil)
  precondition(!host.window.isVisible,"Hidden qualification never activates an application")
  precondition(host.menuAvailable(.mode) && host.menuAvailable(.appearance) && host.menuAvailable(.diagnostics))
  precondition(!host.menuAvailable(.stopTask) && !host.menuAvailable(.newChat))
  host.sendMenu(.mode,value:"light");precondition(preferences.current.mode=="light")
  resume?.resume(returning:.available(lifecycle:"off"));await read.value
  precondition(session.connectionPresentation==nil,"Public API cannot imply authenticated READY")
  host.dispose();session.dispose()
  print("Hidden native waiting/menu/read-progress PASS; no window show, service, microphone or Owner preference.")
 }
}
