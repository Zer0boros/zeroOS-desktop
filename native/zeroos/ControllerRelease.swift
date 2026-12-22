import Foundation
import CryptoKit
import Security
import Darwin

enum ControllerReleaseError:Error {case invalidRelease}
/// Explicit paired-sibling or per-user installed release. No discovery/fallback.
struct ControllerRelease {
    let releaseID:String,backendManifestSha256:String,frontendDigest:String
    struct InstalledPins {let inventory:String,intents:String,startup:String}
    let installedPins:InstalledPins?
    let installedLayout:Bool
    init(resources:URL) throws {
        let data=try Self.owned(resources.appendingPathComponent("zeroos-controller.json"),root:resources)
        guard data.count<=4096,let value=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw ControllerReleaseError.invalidRelease}
        let installed=value["layout"] as? String == "application-support"
        installedLayout=installed
        let pinned=installed || value["schema"] as? Int == 3
        let keys:Set<String>=["schema","releaseID","backendManifestSha256","frontendDigest","layout"]
        guard Set(value.keys)==(pinned ? keys.union(["runtimeInventorySha256","controllerIntentsSha256","controllerStartupSha256"]):keys),
              ConnectionProjection.integer(value["schema"],min:pinned ? (installed ? 2:3):1,max:pinned ? (installed ? 2:3):1) != nil,
              installed || value["layout"] as? String == "paired-sibling",
              let id=value["releaseID"] as? String,!id.isEmpty,id.count<=80,
              id.allSatisfy({$0.isASCII && ($0.isLetter || $0.isNumber || $0=="-" || $0=="_")}),
              let sha=value["backendManifestSha256"] as? String,Self.digestValid(sha),
              let digest=value["frontendDigest"] as? String,Self.digestValid(digest) else{throw ControllerReleaseError.invalidRelease}
        releaseID=id;backendManifestSha256=sha;frontendDigest=digest
        if pinned {
            guard let inventory=value["runtimeInventorySha256"] as? String,Self.digestValid(inventory),
                  let intents=value["controllerIntentsSha256"] as? String,Self.digestValid(intents),
                  let startup=value["controllerStartupSha256"] as? String,Self.digestValid(startup) else{throw ControllerReleaseError.invalidRelease}
            installedPins=InstalledPins(inventory:inventory,intents:intents,startup:startup)
        } else {installedPins=nil}
    }
    struct Backend {let root:URL,python:URL,launcher:URL; var helperInventorySHA256:String? = nil}
    static func arguments(launcher:URL)->[String] { ["-E","-s","-B",launcher.path,"--profile","packaged-desktop","--no-browser","--start-zeroos","--controller-intents","--host-entry"] }
    func backend(pairRoot:URL,home:URL=FileManager.default.homeDirectoryForCurrentUser) throws -> Backend {
        let base=installedLayout ? home.appendingPathComponent("Library/Application Support/zeroOS") : pairRoot
        let root=base.appendingPathComponent("releases").appendingPathComponent(releaseID).standardizedFileURL
        if let pins=installedPins {
            guard home.isFileURL,home.resolvingSymlinksInPath()==home.standardizedFileURL else{throw ControllerReleaseError.invalidRelease}
            let proof=try Self.owned(root.deletingLastPathComponent().appendingPathComponent(releaseID+".inventory.json"),root:root.deletingLastPathComponent())
            guard proof.count<=16*1024*1024,Self.hash(proof)==pins.inventory,
                  Self.hash(try Self.owned(root.appendingPathComponent("scripts/controller_intents.py"),root:root))==pins.intents,
                  Self.hash(try Self.owned(root.appendingPathComponent("scripts/controller_startup.py"),root:root))==pins.startup else{throw ControllerReleaseError.invalidRelease}
        }
        let data=try Self.owned(root.appendingPathComponent("backend-release.json"),root:root)
        guard Self.hash(data)==backendManifestSha256,let v=try JSONSerialization.jsonObject(with:data) as? [String:Any],
              Self.validBackendKeys(v),
              ConnectionProjection.integer(v["schema"],min:1,max:1)==1,v["releaseID"] as? String == releaseID,
              let launcherSHA=v["launcherSha256"] as? String,Self.digestValid(launcherSHA) else {throw ControllerReleaseError.invalidRelease}
        try Self.validatePersonalPreview(v,root:root,previewEligible:!installedLayout && installedPins != nil)
        try Self.validatePersonalAccess(v,root:root,accessEligible:installedLayout && installedPins != nil)
        let python: URL
        if let signed = v["ownedPython"] {
            guard installedPins != nil else {throw ControllerReleaseError.invalidRelease}
            #if ZEROOS_FIRST_USER_RUNTIME && ZEROOS_PREVIEW
            guard !installedLayout, let policy = Bundle.main.infoDictionary?["ZeroOSIdentity"] as? [String:Any],
                  policy["scope"] as? String == "preview", policy["namespace"] as? String == PreviewProfile.namespace,
                  Bundle.main.bundleIdentifier == PreviewProfile.controller, QualificationGuard.permitted(),
                  PreviewProfile.packagePermitted() else {throw ControllerReleaseError.invalidRelease}
            #endif
            python = try Self.ownedPython(root:root, manifest:v, signed:signed)
        } else {
            guard v["pythonVersion"] as? String == "3.9.6", v["pythonSha256"] as? String == Self.pythonPins[0].1 else {
                throw ControllerReleaseError.invalidRelease
            }
            for (path,pin) in Self.pythonPins {
                guard Self.hash(try Self.owned(root.appendingPathComponent(path),root:root))==pin else {throw ControllerReleaseError.invalidRelease}
            }
            python=root.appendingPathComponent(Self.pythonPins[0].0)
        }
        let launcher=root.appendingPathComponent("scripts/launcher.py")
        guard FileManager.default.isExecutableFile(atPath:python.path),Self.hash(try Self.owned(launcher,root:root))==launcherSHA else{throw ControllerReleaseError.invalidRelease}
        if let identity=v["identityPolicySha256"] as? String {
            guard Self.digestValid(identity),Self.hash(try Self.owned(root.appendingPathComponent("identity-build.json"),root:root))==identity else{throw ControllerReleaseError.invalidRelease}
        }
        return Backend(root:root,python:python,launcher:launcher,helperInventorySHA256:installedPins?.inventory)
    }
    static func validBackendKeys(_ v:[String:Any])->Bool {
        Set(v.keys)==Set(["schema","releaseID","pythonVersion","pythonSha256","launcherSha256"]).union(v["ownedPython"] == nil ? [] : ["ownedPython"]).union(v["identityPolicySha256"] == nil ? [] : ["identityPolicySha256"]).union(v["personalPreviewSha256"] == nil ? [] : ["personalPreviewSha256"]).union(v["personalAccessSha256"] == nil ? [] : ["personalAccessSha256"])
    }
    /// Only the inventory-pinned uninstalled preview can carry this additional binding.
    /// Python selection owns the closed profile/address/assets validation before owners start.
    static func validatePersonalPreview(_ manifest:[String:Any],root:URL,previewEligible:Bool)throws {
        guard manifest["personalPreviewSha256"] != nil else{return}
        guard previewEligible,let pin=manifest["personalPreviewSha256"] as? String,digestValid(pin),
              let identityPin=manifest["identityPolicySha256"] as? String,digestValid(identityPin) else{throw ControllerReleaseError.invalidRelease}
        let policy=try owned(root.appendingPathComponent("identity-build.json"),root:root)
        guard hash(policy)==identityPin,let value=try JSONSerialization.jsonObject(with:policy) as? [String:Any],
              value["scope"] as? String=="preview",value["mode"] as? String=="production-required" else{throw ControllerReleaseError.invalidRelease}
        let selected=try owned(root.appendingPathComponent("personal-preview.json"),root:root)
        guard selected.count<=65536,hash(selected)==pin else{throw ControllerReleaseError.invalidRelease}
    }
    /// RB3 phone phase 1: only the inventory-pinned INSTALLED production layout can carry the Personal access binding,
    /// never together with the preview binding. Python selection owns the closed profile/address/assets validation.
    static func validatePersonalAccess(_ manifest:[String:Any],root:URL,accessEligible:Bool)throws {
        guard manifest["personalAccessSha256"] != nil else{return}
        guard accessEligible,manifest["personalPreviewSha256"] == nil,let pin=manifest["personalAccessSha256"] as? String,digestValid(pin),
              let identityPin=manifest["identityPolicySha256"] as? String,digestValid(identityPin) else{throw ControllerReleaseError.invalidRelease}
        let policy=try owned(root.appendingPathComponent("identity-build.json"),root:root)
        guard hash(policy)==identityPin,let value=try JSONSerialization.jsonObject(with:policy) as? [String:Any],
              value["scope"] as? String=="production",value["mode"] as? String=="production-required",
              // N6 (audit 4e6e914) and B1 (FROZEN v2): as Python validate_policy, production has namespace null and a valid
              // profile-bound workspace (identity_selection.py WORKSPACE_PATTERN); the app never assumes ~/.zeroos.
              // FROZEN v3: the one native workspace rule (reserved names, dot-prefixed, preview prefix), QualificationGuard.workspace.
              value["namespace"] is NSNull,QualificationGuard.workspace(value) != nil else{throw ControllerReleaseError.invalidRelease}
        let selected=try owned(root.appendingPathComponent("personal-access.json"),root:root)
        guard selected.count<=65536,hash(selected)==pin else{throw ControllerReleaseError.invalidRelease}
    }
    /// Recovery requires independently pinned inventory. The sole paired exception is
    /// the fixed compile-time preview, bound to the same actual-account native policy.
    /// ControllerApp's existing signed-package/account gate runs before this entry.
    func recoveryBackend(pairRoot:URL) throws -> (Backend,URL,String) {
        guard let pins=installedPins else{throw ControllerReleaseError.invalidRelease}
        let selected=try backend(pairRoot:pairRoot)
        if !installedLayout {
            let bytes=try Self.owned(selected.root.appendingPathComponent("identity-build.json"),root:selected.root)
            guard let policy=try JSONSerialization.jsonObject(with:bytes) as? [String:Any] else{throw ControllerReleaseError.invalidRelease}
            try Self.validatePreviewRecovery(native:Bundle.main.infoDictionary ?? [:],policy:policy)
        }
        let proof=try Self.owned(selected.root.deletingLastPathComponent().appendingPathComponent(releaseID+".inventory.json"),root:selected.root.deletingLastPathComponent())
        guard Self.hash(proof)==pins.inventory,
              let inventory=try JSONSerialization.jsonObject(with:proof) as? [String:Any],
              let rows=inventory["files"] as? [[String:Any]] else{throw ControllerReleaseError.invalidRelease}
        var found=false
        for row in rows {
            guard let path=row["path"] as? String else{throw ControllerReleaseError.invalidRelease}
            if path.hasPrefix("scripts/"),path.hasSuffix(".py") {
                guard row["type"] as? String=="file",let digest=row["sha256"] as? String,
                      Self.hash(try Self.owned(selected.root.appendingPathComponent(path),root:selected.root))==digest else{throw ControllerReleaseError.invalidRelease}
                if path=="scripts/offline_recovery.py" {found=true}
            }
        }
        guard found else{throw ControllerReleaseError.invalidRelease}
        return(selected,selected.root.appendingPathComponent("scripts/offline_recovery.py"),pins.inventory)
    }
    static func validatePreviewRecovery(native:[String:Any],policy:[String:Any]) throws {
        guard PreviewProfile.enabled,PreviewProfile.metadataPermitted(native),
              native["CFBundleIdentifier"] as? String == PreviewProfile.controller,
              QualificationGuard.permitted(native),
              Set(policy.keys)==["schema","mode","scope","account","uid","home","namespace"],
              ConnectionProjection.integer(policy["schema"],min:1,max:1)==1,
              policy["mode"] as? String == "production-required",policy["scope"] as? String == "preview",
              policy["namespace"] as? String == PreviewProfile.namespace,
              let bound=native["ZeroOSIdentity"] as? NSDictionary,bound.isEqual(to:policy) else{throw ControllerReleaseError.invalidRelease}
    }
    /// Required-profile setup may use an inventory-pinned uninstalled preview.
    func setupBackend(pairRoot:URL,portable:Bool=false) throws -> (Backend,URL,String) {
        guard let pins=installedPins else{throw ControllerReleaseError.invalidRelease}
        let selected=try backend(pairRoot:pairRoot)
        let policy=try Self.owned(selected.root.appendingPathComponent("identity-build.json"),root:selected.root)
        guard var row=try JSONSerialization.jsonObject(with:policy) as? [String:Any],row["mode"] as? String=="production-required" else{throw ControllerReleaseError.invalidRelease}
        if row["namespace"] is NSNull {row["namespace"]=""}
        guard let native=Bundle.main.infoDictionary?["ZeroOSIdentity"] as? NSDictionary,native.isEqual(to:row) else{throw ControllerReleaseError.invalidRelease}
        let proof=try Self.owned(selected.root.deletingLastPathComponent().appendingPathComponent(releaseID+".inventory.json"),root:selected.root.deletingLastPathComponent())
        guard Self.hash(proof)==pins.inventory,let inventory=try JSONSerialization.jsonObject(with:proof) as? [String:Any],let files=inventory["files"] as? [[String:Any]] else{throw ControllerReleaseError.invalidRelease}
        let worker=portable ? "scripts/portable_backup_offline.py" : "scripts/identity_setup.py"
        guard files.contains(where:{$0["path"] as? String==worker}) else{throw ControllerReleaseError.invalidRelease}
        for name in files.compactMap({$0["path"] as? String}).filter({$0.hasPrefix("scripts/") && $0.hasSuffix(".py")}) {
            guard let item=files.first(where:{$0["path"] as? String==name}),let digest=item["sha256"] as? String,Self.hash(try Self.owned(selected.root.appendingPathComponent(name),root:selected.root))==digest else{throw ControllerReleaseError.invalidRelease}
        }
        return(selected,selected.root.appendingPathComponent(worker),pins.inventory)
    }
    static let ownedPythonPaths: Set<String> = [
        "Python",
        "Resources/Python.app/Contents/MacOS/Python",
        "bin/python3.12",
        "lib/python3.12/lib-dynload/_asyncio.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_bisect.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_blake2.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_bz2.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_codecs_cn.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_codecs_hk.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_codecs_iso2022.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_codecs_jp.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_codecs_kr.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_codecs_tw.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_contextvars.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_crypt.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_csv.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_ctypes.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_curses.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_curses_panel.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_datetime.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_decimal.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_elementtree.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_hashlib.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_heapq.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_json.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_lsprof.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_lzma.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_md5.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_multibytecodec.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_multiprocessing.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_opcode.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_pickle.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_posixshmem.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_posixsubprocess.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_queue.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_random.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_scproxy.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_sha1.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_sha2.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_sha3.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_socket.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_sqlite3.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_ssl.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_statistics.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_struct.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_uuid.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/_zoneinfo.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/array.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/audioop.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/binascii.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/cmath.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/fcntl.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/grp.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/math.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/mmap.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/nis.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/pyexpat.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/resource.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/select.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/syslog.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/termios.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/unicodedata.cpython-312-darwin.so",
        "lib/python3.12/lib-dynload/zlib.cpython-312-darwin.so",
        "vendor/libcrypto.3.dylib",
        "vendor/liblzma.5.dylib",
        "vendor/libmpdec.4.dylib",
        "vendor/libsqlite3.dylib",
        "vendor/libssl.3.dylib"
    ]
    static func checkPythonSignature(fd:Int32, path:URL, bundle:URL?, requirement:SecRequirement,
                                     flags:SecCSFlags) -> Bool {
        let alias = URL(fileURLWithPath:"/dev/fd/"+String(fd))
        var code:SecStaticCode?
        guard SecStaticCodeCreateWithPath((bundle ?? alias) as CFURL,[],&code)==errSecSuccess, let code,
              SecStaticCodeCheckValidity(code,flags,requirement)==errSecSuccess else {return false}
        guard bundle != nil else {return true}
        var heldCode:SecStaticCode?, info:CFDictionary?, heldInfo:CFDictionary?
        let details=SecCSFlags(rawValue:kSecCSSigningInformation)
        guard SecCodeCopySigningInformation(code,details,&info)==errSecSuccess,
              let facts=info as? [String:Any],
              let exe=facts[kSecCodeInfoMainExecutable as String] as? URL,
              exe.standardizedFileURL==path.standardizedFileURL,
              let identity=facts[kSecCodeInfoUnique as String] as? Data, !identity.isEmpty,
              SecStaticCodeCreateWithPath(alias as CFURL,[],&heldCode)==errSecSuccess, let heldCode,
              SecCodeCopySigningInformation(heldCode,details,&heldInfo)==errSecSuccess,
              let heldFacts=heldInfo as? [String:Any] else {return false}
        return heldFacts[kSecCodeInfoUnique as String] as? Data == identity
    }

    static func checkPythonArtifact(fd:Int32, path:URL, bundle:URL?, requirement:SecRequirement,
                                    flags:SecCSFlags, size:Int, expected:String) throws -> Bool {
        guard checkPythonSignature(fd:fd,path:path,bundle:bundle,requirement:requirement,flags:flags) else {return false}
        let file = FileHandle(fileDescriptor:fd,closeOnDealloc:false)
        // Security opens /dev/fd/<fd> and can advance the shared file offset.
        try file.seek(toOffset:0)
        guard let bytes = try file.read(upToCount:size+1), bytes.count == size else {return false}
        return hash(bytes) == expected
    }

    static func ownedPython(root:URL, manifest:[String:Any], signed:Any)throws -> URL {
        guard let binding=signed as? [String:Any], Set(binding.keys)==["version","team","native","launcherSha256"],
              binding["version"] as? String=="3.12.14", manifest["pythonVersion"] as? String=="3.12.14",
              let team=binding["team"] as? String, team.utf8.count==10,
              team.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) }),
              let native=binding["native"] as? [String:String], Set(native.keys)==ownedPythonPaths,
              let shim=binding["launcherSha256"] as? String, digestValid(shim), manifest["pythonSha256"] as? String==shim
        else {throw ControllerReleaseError.invalidRelease}
        let condition="anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \""+team+"\""
        var requirement: SecRequirement?
        // kSecCSNoNetworkAccess is a C macro the Swift SDK does not import.
        let offline=SecCSFlags(rawValue:1 << 29)
        let strict=SecCSFlags(rawValue:kSecCSStrictValidate | kSecCSCheckAllArchitectures | offline.rawValue)
        guard SecRequirementCreateWithString(condition as CFString,[],&requirement)==errSecSuccess, let requirement else {throw ControllerReleaseError.invalidRelease}
        #if ZEROOS_FIRST_USER_RUNTIME && ZEROOS_PREVIEW
        guard team == FirstUserPythonSigner.team else {throw ControllerReleaseError.invalidRelease}
        #else
        var controller: SecCode?
        guard SecCodeCopySelf([],&controller)==errSecSuccess, let controller,
              SecCodeCheckValidity(controller,offline,requirement)==errSecSuccess else {throw ControllerReleaseError.invalidRelease}
        #endif
        let base=root.appendingPathComponent("runtime/python/Python.framework/Versions/3.12")
        for (relative,expected) in native {
            let path=base.appendingPathComponent(relative)
            guard digestValid(expected), path.resolvingSymlinksInPath()==path.standardizedFileURL else {throw ControllerReleaseError.invalidRelease}
            let fd=open(path.path,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC)
            guard fd>=0 else {throw ControllerReleaseError.invalidRelease}
            defer {close(fd)}
            var held=stat(), after=stat()
            let bundle:URL? = relative == "Resources/Python.app/Contents/MacOS/Python"
                ? base.appendingPathComponent("Resources/Python.app",isDirectory:true) : nil
            guard fstat(fd,&held)==0, (held.st_mode&S_IFMT)==S_IFREG, held.st_nlink==1,
                  held.st_uid==0 || held.st_uid==getuid(), held.st_mode&0o022==0,
                  held.st_size>0, held.st_size<=64*1024*1024,
                  try checkPythonArtifact(fd:fd,path:path,bundle:bundle,requirement:requirement,flags:strict,
                                          size:Int(held.st_size),expected:expected),
                  lstat(path.path,&after)==0, held.st_dev==after.st_dev, held.st_ino==after.st_ino,
                  held.st_ctimespec.tv_sec==after.st_ctimespec.tv_sec, held.st_ctimespec.tv_nsec==after.st_ctimespec.tv_nsec
            else {throw ControllerReleaseError.invalidRelease}
        }
        let entry=root.appendingPathComponent("runtime/python/bin/zeroos-python")
        guard hash(try owned(entry,root:root))==shim else {throw ControllerReleaseError.invalidRelease}
        return entry
    }
    static let pythonPins=[
        ("runtime/python/Python3.framework/Versions/3.9/bin/python3.9","6e7ae61f68a3838094fc56590f84c52069a97d7816f6bb79e0e85995b340e464"),
        ("runtime/python/Python3.framework/Versions/3.9/Python3","6d3f7badc96687779a34b0bb10b74800b69cd97f7cda4a39a41a35e5d7175d01"),
        ("runtime/python/Python3.framework/Versions/3.9/Resources/Python.app/Contents/MacOS/Python","295b2fd03b2b05f12b6f4887d70dbf43e5358173f8eec0909c121c9bdec2756f")]
    static func hash(_ data:Data)->String {SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()}
    static func digestValid(_ value:String)->Bool {value.count==64 && value.allSatisfy{$0.isASCII && ($0.isNumber || ("a"..."f").contains(String($0)))}}
    static func owned(_ file:URL,root:URL)throws->Data {
        let root=root.standardizedFileURL,file=file.standardizedFileURL
        guard root.resolvingSymlinksInPath()==root,file.resolvingSymlinksInPath()==file,
              file.path.hasPrefix(root.path+"/"),try file.resourceValues(forKeys:[.isRegularFileKey]).isRegularFile==true else{throw ControllerReleaseError.invalidRelease}
        return try Data(contentsOf:file)
    }
}
