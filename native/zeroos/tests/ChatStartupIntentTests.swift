import Foundation
@main struct ChatStartupIntentTests {
 @MainActor static func main() async throws {
  let root=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent("chat-startup-intent-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
  defer{try? FileManager.default.removeItem(at:root)}
  let scripts=String(data:try JSONSerialization.data(withJSONObject:[CommandLine.arguments[1]]),encoding:.utf8)!
  let script=root.appendingPathComponent("fixture.py")
  try """
  import sys,threading,json
  sys.path.insert(0,json.loads('\(scripts)')[0])
  from controller_intents import ControllerIntents
  from host_entry import HostLane
  lane=HostLane.from_controller(sys.stdin)
  stopped=threading.Event()
  # Main is waiting for slow readiness; private intent must work immediately.
  intent=ControllerIntents(lambda *a,**kw: {},lambda:False,sys.stdin,sys.stdout,shutdown_requested=stopped.set,on_disconnect=lane.close_writer)
  if not stopped.wait(15): raise SystemExit(1)
  """.write(to:script,atomically:true,encoding:.utf8)
  let owner=try OwnedControllerLauncher(release:ControllerRelease.Backend(root:root,python:URL(fileURLWithPath:"/usr/bin/python3"),launcher:script))
  let began=ProcessInfo.processInfo.systemUptime
  let target=try await owner.prepareChatShutdown();precondition(target==nil)
  try await owner.requestConfirmedStop(target)
  let deadline=began+3
  while owner.isRunning && ProcessInfo.processInfo.systemUptime<deadline {try await Task.sleep(nanoseconds:10_000_000)}
  precondition(!owner.isRunning && owner.exitCode==0)
  precondition(ProcessInfo.processInfo.systemUptime-began<3)
  print("Actual retained Process + real Python intent reader during 15-second readiness wait PASS; no API/services/GUI.")
 }
}
