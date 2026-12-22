import Foundation
import CryptoKit
import Darwin
@main struct RememberedKeyTests {
 static func main() throws {
  let root=URL(fileURLWithPath:String(cString:realpath(FileManager.default.temporaryDirectory.path,nil)!)).appendingPathComponent("pair-store-"+UUID().uuidString)
  try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
  let store=RememberedKeys(directory:root)
  let key=P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
  let row=RememberedKey(publicKey:key,ceiling:"admin",storeId:UUID().uuidString.lowercased(),epoch:1,pairedAt:1_800_000_000_000)
  let empty=try store.read();precondition(empty.isEmpty)
  try store.remember(row);precondition((try? store.read())==[row])
  let again=RememberedKeys(directory:root);precondition((try? again.read())==[row],"restart retains only approved public binding")
  let file=root.appendingPathComponent("controller-paired-keys.json")
  let attrs=try FileManager.default.attributesOfItem(atPath:file.path);precondition((attrs[.posixPermissions] as! NSNumber).intValue==0o600)
  // Fail before promotion: previous approved bytes remain intact.
  let before=try Data(contentsOf:file)
  try FileManager.default.setAttributes([.posixPermissions:0o500],ofItemAtPath:root.path)
  do {try store.forget();preconditionFailure("unwritable parent accepted")}catch{}
  try FileManager.default.setAttributes([.posixPermissions:0o700],ofItemAtPath:root.path)
  precondition((try? Data(contentsOf:file))==before)
  for _ in 0..<3 {let publicKey=P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"");try store.remember(RememberedKey(publicKey:publicKey,ceiling:"admin",storeId:row.storeId,epoch:1,pairedAt:row.pairedAt))}
  let extra=P256.Signing.PrivateKey().publicKey.x963Representation.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
  do {try store.remember(RememberedKey(publicKey:extra,ceiling:"admin",storeId:row.storeId,epoch:1,pairedAt:row.pairedAt));preconditionFailure("fifth key accepted")}catch{}
  precondition((try? store.read())?.count==4)
  try Data("{}".utf8).write(to:file)
  do {_ = try store.read();preconditionFailure("corrupt accepted")}catch{}
  try store.forget();precondition((try? store.read())?.isEmpty==true)
  try FileManager.default.removeItem(at:file)
  let target=root.appendingPathComponent("untouched");try Data("sentinel".utf8).write(to:target)
  try FileManager.default.createSymbolicLink(at:file,withDestinationURL:target)
  try store.forget();precondition((try? store.read())?.isEmpty==true)
  precondition((try? String(contentsOf:target,encoding:.utf8))=="sentinel")
  print("Remembered public-key file absent/restart/0600/corrupt/Forget/symlink PASS; disposable directory only")
 }
}
