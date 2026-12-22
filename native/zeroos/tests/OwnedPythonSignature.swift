import Foundation
import Security
import Darwin

@main
struct OwnedPythonSignatureControl {
    static func main() {
        let args = CommandLine.arguments
        guard args.count == 6, let fd = Int32(args[1]), args[2].range(of:"^[A-Z0-9]{10}$",options:.regularExpression) != nil else {exit(2)}
        let condition = "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \""+args[2]+"\""
        var req: SecRequirement?
        guard SecRequirementCreateWithString(condition as CFString,[],&req)==errSecSuccess, let req else {exit(2)}
        let flags = SecCSFlags(rawValue:kSecCSStrictValidate | kSecCSCheckAllArchitectures | (1 << 29))
        let file = URL(fileURLWithPath:args[3])
        let bundle = args[4]=="-" ? nil : URL(fileURLWithPath:args[4],isDirectory:true)
        var info = stat()
        guard fstat(fd,&info)==0, lseek(fd,1,SEEK_SET)==1 else {exit(2)}
        let accepted = try? ControllerRelease.checkPythonArtifact(fd:fd,path:file,bundle:bundle,requirement:req,
                                                                  flags:flags,size:Int(info.st_size),expected:args[5])
        exit(accepted == true ? 0 : 1)
    }
}
