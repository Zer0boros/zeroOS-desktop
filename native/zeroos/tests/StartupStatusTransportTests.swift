import Foundation
@main struct StartupStatusTransportTests {
 @MainActor static func main() async throws {
  let root=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent("startup-status-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true);defer{try? FileManager.default.removeItem(at:root)}
  let path=String(data:try JSONSerialization.data(withJSONObject:[CommandLine.arguments[1]]),encoding:.utf8)!
  let script=root.appendingPathComponent("peer.py")
  try """
  import sys,json,threading,time,os
  sys.path.insert(0,json.loads('\(path)')[0])
  from controller_startup import ControllerStartupPublisher,STAGES
  from controller_intents import ControllerIntents
  from host_entry import HostLane
  lane=HostLane.from_controller(sys.stdin)
  stopped=threading.Event()
  publisher=ControllerStartupPublisher.from_stderr()
  state={'lifecycle':'starting','message':'Checking AI runtime','bootStages':[{'name':n,'state':'ready' if i<6 else 'running' if i==6 else 'optional' if i==7 else 'waiting','message':'Actual '+n} for i,n in enumerate(STAGES)]}
  publisher.publish(state)
  print("ordinary discarded diagnostic fixture",file=sys.stderr,flush=True)
  observations=0
  def request(path,method='GET',**kwargs):
      global observations
      if path=='/ai-runtime/requests':
          observations+=1
          if observations==1:
              publisher.publish({})
              os.write(publisher.descriptor,b'not-json\\n')
          elif observations==2:
              publisher.publish(state)
              threading.Thread(target=lambda:time.sleep(15),daemon=True).start()
          return {'ok':True,'sessionId':'session','requests':[{'status':'running','origin':{'id':'response','mode':'chat','capability':'chat'}}]}
      if path=='/lifecycle/stop':return {'lifecycle':'stopping'}
      return state
  intent=ControllerIntents(request,lambda:True,sys.stdin,sys.stdout,shutdown_requested=stopped.set,on_disconnect=lane.close_writer)
  if not stopped.wait(4):raise SystemExit(2)
  """.write(to:script,atomically:true,encoding:.utf8)
  let owner=try OwnedControllerLauncher(release:ControllerRelease.Backend(root:root,python:URL(fileURLWithPath:"/usr/bin/python3"),launcher:script))
  let deadline=ProcessInfo.processInfo.systemUptime+2
  while owner.startupSnapshot(at:ProcessInfo.processInfo.systemUptime)==nil && ProcessInfo.processInfo.systemUptime<deadline {try await Task.sleep(nanoseconds:5_000_000)}
  precondition(owner.startupSnapshot(at:ProcessInfo.processInfo.systemUptime)?.readyCount==6,"actual inherited stage pipe")
  let initialTarget=try await owner.prepareChatShutdown()
  precondition(initialTarget==ControllerChatShutdown(requestId:"response",sessionId:"session"))
  let failureDeadline=ProcessInfo.processInfo.systemUptime+2
  while owner.startupSnapshot(at:ProcessInfo.processInfo.systemUptime)?.stages != nil && ProcessInfo.processInfo.systemUptime<failureDeadline {try await Task.sleep(nanoseconds:5_000_000)}
  precondition(owner.startupSnapshot(at:ProcessInfo.processInfo.systemUptime)?.stages==nil,"failed/malformed status remains observation only")
  let refreshed=try await owner.prepareChatShutdown();precondition(refreshed==initialTarget)
  let recoveryDeadline=ProcessInfo.processInfo.systemUptime+2
  while owner.startupSnapshot(at:ProcessInfo.processInfo.systemUptime)?.readyCount != 6 && ProcessInfo.processInfo.systemUptime<recoveryDeadline {try await Task.sleep(nanoseconds:5_000_000)}
  precondition(owner.startupSnapshot(at:ProcessInfo.processInfo.systemUptime)?.readyCount==6,"status recovers without intent latch")
  let began=ProcessInfo.processInfo.systemUptime
  let target=try await owner.prepareChatShutdown();precondition(target==ControllerChatShutdown(requestId:"response",sessionId:"session"))
  try await owner.requestConfirmedStop(target)
  while owner.isRunning && ProcessInfo.processInfo.systemUptime-began<2 {try await Task.sleep(nanoseconds:5_000_000)}
  precondition(!owner.isRunning && owner.exitCode==0 && ProcessInfo.processInfo.systemUptime-began<2,"stalled status cannot delay Chat confirmation/Shutdown")
  print("Actual native status/private Chat/Shutdown independent PASS; real Python reader+separate pipe, failed/stalled status; no HTTP/services/GUI")
 }
}
