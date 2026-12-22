import Foundation
@main struct StartupTests {
 @MainActor static func main() throws {
  var body:[String:Any]=["version":1,"attempt":1,"status":"online","stage":"complete","backend":"available","session":"verified","lifecycle":"off","model":"unavailable","product":"not_activated","code":"NOT_ACTIVATED","httpStatus":409,"elapsedSeconds":2]
  for (lifecycle,title) in [("off","Waiting for zeroOS to start"),("starting","zeroOS starting…"),("ready","Connected to zeroOS"),("active","Connected to zeroOS"),("stopping","zeroOS unavailable for normal Coding operations"),("recovery","zeroOS unavailable for normal Coding operations"),("startup_failed","zeroOS unavailable for normal Coding operations"),("unknown","zeroOS unavailable for normal Coding operations")] {
   body["lifecycle"]=lifecycle
   let projection=ConnectionProjection(body)!
   precondition(ServicesSummary.make(startup:StartupAttempt(),connection:projection,now:0).title==title)
  }
  body["session"]="pending";precondition(ConnectionProjection(body)==nil)
  var attempt=StartupAttempt();attempt.begin("reconnect",now:100,webAttempt:0);precondition(attempt.pending && attempt.elapsed(113)==13)
  attempt.finish(.apiAvailable,now:113);precondition(attempt.elapsed(500)==13)
  precondition(attempt.value(now:500,frontend:"unavailable")["version"] as? Int == 2)
  print("Native operational status/read-only diagnostics parity PASS.")
 }
}
