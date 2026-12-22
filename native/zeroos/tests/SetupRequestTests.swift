import Foundation
@main struct SetupRequestTests {
 static func main()throws {
  let move=try SetupRequest.rootChange(action:"move",destination:"/private/tmp/new");precondition(move==["action":"move","to":"/private/tmp/new"])
  for (action,target) in [("delete","/private/tmp/new"),("select","relative"),("adopt","/private/tmp/../elsewhere"),("repair","//server/share")] {
   do {_ = try SetupRequest.rootChange(action:action,destination:target);fatalError("unsafe proposal accepted")}catch{}
  }
  print("SetupRequest: 5 checks passed")
 }
}
