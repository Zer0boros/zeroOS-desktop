import Foundation
import Darwin
@main struct RequiredSelectionTests {
 static func main(){
  let a=getpwuid(getuid())!,home=String(cString:a.pointee.pw_dir),name=String(cString:a.pointee.pw_name)
  let p:[String:Any]=["schema":1,"mode":"production-required","scope":"preview","uid":Int(getuid()),"account":name,"home":home,"namespace":"zeroos-p2-preview-test"]
  precondition(QualificationGuard.permitted(["ZeroOSIdentity":p]))
  var wrong=p;wrong["uid"]=Int(getuid())+1
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":wrong]),"required profile must enforce actual UID")
  wrong=p;wrong["namespace"]="../canonical"
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":wrong]),"preview may not escape")
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":p,"ZeroOSQualification":[:]]))
  let production:[String:Any]=["schema":2,"mode":"production-required","scope":"production",
    "binding":"login-record-v1","namespace":"","workspace":"zeroos-qualification"]
  var missing=production;missing.removeValue(forKey:"workspace")
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":missing]),"production without a profile workspace is refused")
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":production]),"a disposable test executable is not an installed app")
  wrong=p;wrong["scope"]="production";wrong["namespace"]="";wrong["workspace"]="zeroos-qualification"
  precondition(!QualificationGuard.permitted(["ZeroOSIdentity":wrong]),"legacy production is refused without the adapter")
  print("required native selection checks PASS")
 }
}
