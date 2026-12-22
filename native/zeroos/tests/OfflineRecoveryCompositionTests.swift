import Foundation
@main struct OfflineRecoveryCompositionTests {
 @MainActor static func main() async throws {
  let env=ProcessInfo.processInfo.environment
  let root=URL(fileURLWithPath:env["ZEROOS_TEST_SOURCE"]!),tmp=URL(fileURLWithPath:env["TMPDIR"]!)
  // The peer builds a real protected checkpoint before reading the first frame.
  // We launch it using RecoveryPipe itself, then drive the same confirmation owner.
  let backend=ControllerRelease.Backend(root:root,python:URL(fileURLWithPath:"/usr/bin/python3"),launcher:root.appendingPathComponent("scripts/launcher.py"))
  let pipe=try RecoveryPipe(backend:backend,worker:root.appendingPathComponent("native/zeroos/tests/offline-recovery-peer.py"))
  let info=tmp.appendingPathComponent("native-recovery-fixture.json")
  let deadline=Date().addingTimeInterval(90)
  while !FileManager.default.fileExists(atPath:info.path) {precondition(Date()<deadline);try? await Task.sleep(nanoseconds:10_000_000)}
  let fixture=try JSONSerialization.jsonObject(with:Data(contentsOf:info)) as! [String:String]
  try pipe.send(["version":1,"action":"promote","backup":fixture["backup"]!,"readerInventorySha256":String(repeating:"a",count:64)])
  let offer=try await pipe.receive();precondition(offer["kind"] as? String=="approval")
  let live=URL(fileURLWithPath:fixture["live"]!),keys=RememberedKeys(directory:tmp.appendingPathComponent("composition-keys"))
  let recovery=OfflineRecovery(authenticate:{_ in true},invalidateAuthentication:{},clearTrust:{try keys.forget();precondition((try? keys.read().isEmpty)==true)})
  recovery.environment = .foreground
  let proof=Task {await recovery.confirm(offer,send:pipe.send)}
  while !recovery.canApply {precondition(Date()<deadline);await Task.yield()}
  precondition((try? String(contentsOf:live.appendingPathComponent("conversations/sentinel.txt")))=="forward\n")
  precondition(recovery.apply());await proof.value
  let result=try await pipe.receive();pipe.cancel();let exit=await pipe.finish()
  precondition(exit==0 && result["state"] as? String=="completed")
  let retained=(result["retained"] as! [String:Any])["path"] as! String
  precondition((try? String(contentsOf:live.appendingPathComponent("conversations/sentinel.txt")))=="checkpoint\n")
  precondition((try? String(contentsOf:URL(fileURLWithPath:retained).appendingPathComponent("conversations/sentinel.txt")))=="forward\n")
  print("PASS real Swift pipe → actual worker → actual reader/promoter; authentication alone inert; explicit Apply; durable key owner; completed receipt; checkpoint and retained prior bytes")
 }
}
