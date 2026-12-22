import Foundation
@main struct StartupProjectionTests {
 @MainActor static func main() async throws {
  var checks=0
  func expect(_ ok:Bool,_ detail:String){checks+=1;precondition(ok,detail)}
  func row(_ seq:Int,_ lifecycle:String="starting",_ states:[String]=["ready","ready","ready","ready","ready","ready","running","optional","waiting"])->[String:Any] {
   ["schema":1,"sequence":seq,"lifecycle":lifecycle,"message":"Checking AI runtime","stages":zip(ControllerStartupSnapshot.names,states).map{["name":$0.0,"state":$0.1,"message":"Actual "+$0.0]}]
  }
  func data(_ row:[String:Any])throws->Data {try JSONSerialization.data(withJSONObject:row)}
  let decoded=ControllerStartupSnapshot.decode(try data(row(1)))!
  expect(decoded.stages!.map{$0.name}==ControllerStartupSnapshot.names,"exact browser nine-row order")
  expect(decoded.readyCount==6 && decoded.resolvedCount==8 && decoded.progress==8.0/9,"optional/waiting resolved but never counted ready")
  let failed=ControllerStartupSnapshot.decode(try data(row(2,"startup_failed",["ready","ready","failed","pending","pending","pending","pending","pending","pending"])))!
  expect(failed.readyCount==2 && failed.resolvedCount==2 && failed.stages![2].state=="failed","failure never completes a stage")
  for lifecycle in ["ready","active","off","recovery","stopping"] {expect(ControllerStartupSnapshot.decode(try data(row(3,lifecycle)))?.lifecycle==lifecycle,"truthful terminal lifecycle")}
  for field in ["credential","sessionMarkerPath","runtime","nonce"] {var bad=row(4);bad[field]="fixture";expect(ControllerStartupSnapshot.decode(try data(bad))==nil,"closed metadata boundary")}
  var bad=row(4);bad["sequence"]=true;expect(ControllerStartupSnapshot.decode(try data(bad))==nil,"bool cannot be sequence")
  bad=row(4);bad["stages"]=[];expect(ControllerStartupSnapshot.decode(try data(bad))==nil,"no inferred missing stages")
  let unavailable=ControllerStartupSnapshot.decode(try data(["schema":1,"sequence":5,"lifecycle":NSNull(),"message":"Startup stage status unavailable","stages":NSNull()]))!
  expect(unavailable.progress==nil && unavailable.stages==nil,"unavailable is not queued or complete")
  let pipe=Pipe(),receiver=ControllerStartupReceiver(reader:pipe.fileHandleForReading)
  var notifications=0;receiver.watch{notifications+=1}
  func send(_ bytes:Data)throws {var value=bytes;value.append(10);try pipe.fileHandleForWriting.write(contentsOf:value)}
  func wait(_ condition:()->Bool) async {for _ in 0..<300 {if condition(){return};try? await Task.sleep(nanoseconds:1_000_000)}}
  try send(data(row(10)));await wait{receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)?.sequence==10}
  expect(receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)?.readyCount==6,"real private pipe decoded")
  try send(data(row(9,"recovery")));try? await Task.sleep(nanoseconds:15_000_000)
  expect(receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)?.sequence==10,"stale sequence cannot replace current status")
  expect(receiver.snapshot(at:ProcessInfo.processInfo.systemUptime+7)==nil,"local monotonic freshness expires")
  try send(Data("malformed".utf8));await wait{receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)==nil}
  expect(receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)==nil,"malformed only clears observation")
  try send(Data(repeating:120,count:9000));try send(data(row(11)));await wait{receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)?.sequence==11}
  expect(receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)?.sequence==11,"oversize line drops and future valid status recovers")
  try pipe.fileHandleForWriting.close();await wait{receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)==nil}
  expect(receiver.snapshot(at:ProcessInfo.processInfo.systemUptime)==nil && notifications>0,"EOF is unavailable, not lifecycle mutation")
  print("Native startup projection/strict mapping/count/freshness/recovery: \(checks) assertions PASS; synthetic pipe only")
 }
}
