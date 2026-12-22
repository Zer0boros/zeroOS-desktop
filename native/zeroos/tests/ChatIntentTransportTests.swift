import Foundation
@main struct ChatIntentTransportTests {
 @MainActor static func main() async throws {
  let root=URL(fileURLWithPath:NSTemporaryDirectory()).appendingPathComponent("chat-intent-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
  defer{try? FileManager.default.removeItem(at:root)}
  let script=root.appendingPathComponent("fixture.py")
  try """
  import json,sys
  handshake=json.loads(sys.stdin.readline())
  assert set(handshake)=={'v','key'} and handshake['v']==1 and len(handshake['key'])==43
  target={'requestId':'request','sessionId':'session'}
  for line in sys.stdin:
      row=json.loads(line)
      if row['action']=='observe':
          reply={'nonce':row['nonce'],'ok':True,'target':target}
      else:
          reply={'nonce':row['nonce'],'ok':row.get('target')==target}
      print(json.dumps(reply),flush=True)
      if row['action']=='shutdown' and reply['ok']: break
  """.write(to:script,atomically:true,encoding:.utf8)
  // An indefinitely suspended mint must not occupy or latch the safety pipe.
  var resumeMint:CheckedContinuation<(Data,Int),Error>?
  let entry=HostEntryClient(exchange:{_ in try await withCheckedThrowingContinuation{resumeMint=$0}})
  let owner=try OwnedControllerLauncher(release:ControllerRelease.Backend(root:root,python:URL(fileURLWithPath:"/usr/bin/python3"),launcher:script),entryClient:entry)
  let mint=Task{try? await entry.entryURL()}
  while resumeMint==nil {await Task.yield()}
  let target=try await owner.prepareChatShutdown()
  precondition(target==ControllerChatShutdown(requestId:"request",sessionId:"session"))
  // A refused exact-identity command neither exits nor poisons a future observation.
  do {try await owner.requestConfirmedStop(ControllerChatShutdown(requestId:"foreign",sessionId:"session"));preconditionFailure("foreign accepted")}
  catch {precondition(owner.isRunning)}
  let refreshed=try await owner.prepareChatShutdown();precondition(refreshed==target)
  try await owner.requestConfirmedStop(target)
  let deadline=ProcessInfo.processInfo.systemUptime+3
  while owner.isRunning && ProcessInfo.processInfo.systemUptime<deadline {try await Task.sleep(nanoseconds:10_000_000)}
  precondition(!owner.isRunning && owner.exitCode==0)
  entry.close();resumeMint?.resume(returning:(Data("{}".utf8),200));_ = await mint.value
  print("Actual retained Process private-pipe handshake/refusal/refresh/settlement PASS; synthetic Python peer, no API/ports/GUI.")
 }
}
