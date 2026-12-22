import AppKit
import CoreFoundation
import Foundation
import Darwin

/// Package-bound actual account, checked before UI/WebKit. No HOME override.
/// Same-user malicious code remains outside the accepted custody boundary.
/// Home folder of the excluded (Owner) account, read from the account database; never a literal path.
/// nil (no account, or a uid that does not fit uid_t) makes the schema-1 check refuse.
private func excludedHome(_ uid:Int)->String? {
    guard uid>0,let u=uid_t(exactly:uid),let entry=getpwuid(u) else{return nil}
    return String(cString:entry.pointee.pw_dir)
}

enum QualificationGuard {
    enum LoginRefusal: String {
        case fixedLogin = "This zeroOS was built for one fixed login. Use the zeroOS installer to update it."
        case anotherLogin = "zeroOS on this computer is set up for another computer account. zeroOS changed nothing."
        case cannotConfirm = "zeroOS can't confirm that it belongs to this computer account, so it won't open. zeroOS changed nothing."
        case newerSetup = "This zeroOS is older than the setup on this computer. Install the newer build. zeroOS changed nothing."
    }

    private static func exactInteger(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              ["c", "s", "i", "l", "q", "C", "S", "I", "L", "Q"].contains(String(cString: number.objCType)) else { return nil }
        return number as? Int
    }

    private static func canonicalLoginRecord(uid: uid_t, account: String, home: String, workspace: String) -> Data? {
        let record: [String: Any] = ["schema": 1, "kind": "zeroos-login-binding", "uid": Int(uid),
                                     "account": account, "home": home, "workspace": workspace]
        guard let json = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys, .withoutEscapingSlashes]),
              let text = String(data: json, encoding: .utf8) else { return nil }
        // The Python writer uses ASCII JSON with fixed key ordering, no spaces and a trailing newline.
        var ascii = Data()
        for unit in text.utf16 {
            if unit < 0x7f { ascii.append(UInt8(unit)) }
            else { ascii.append(contentsOf: String(format: "\\u%04x", unit).utf8) }
        }
        ascii.append(0x0a)
        return ascii
    }

    static func validateLoginRecord(home: String, uid: uid_t, account: String, workspace: String) -> LoginRefusal? {
        guard home.hasPrefix("/"), home != "/", !home.utf8.contains(0),
              !home.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else { return .cannotConfirm }
        var directory = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard directory >= 0 else { return .cannotConfirm }
        defer { close(directory) }
        let components = home.split(separator: "/").map(String.init) + ["Library", "Application Support", "zeroOS"]
        for component in components {
            let next = openat(directory, component, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard next >= 0 else { return .cannotConfirm }
            close(directory)
            directory = next
        }
        var custody = stat()
        guard fstat(directory, &custody) == 0, custody.st_uid == uid, custody.st_mode & 0o022 == 0 else { return .cannotConfirm }
        let filename = "login-binding.json"
        let descriptor = openat(directory, filename, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard descriptor >= 0 else { return .cannotConfirm }
        defer { close(descriptor) }
        var first = stat()
        guard fstat(descriptor, &first) == 0, first.st_mode & S_IFMT == S_IFREG,
              first.st_mode & 0o7777 == 0o600, first.st_uid == uid, first.st_nlink == 1,
              (1...4096).contains(first.st_size) else { return .cannotConfirm }
        var bytes = [UInt8](repeating: 0, count: 4097)
        let count = Darwin.read(descriptor, &bytes, bytes.count)
        var last = stat(), named = stat()
        guard count == first.st_size, fstat(descriptor, &last) == 0,
              first.st_size == last.st_size, first.st_ctimespec.tv_sec == last.st_ctimespec.tv_sec,
              first.st_ctimespec.tv_nsec == last.st_ctimespec.tv_nsec,
              fstatat(directory, filename, &named, AT_SYMLINK_NOFOLLOW) == 0,
              named.st_dev == last.st_dev, named.st_ino == last.st_ino else { return .cannotConfirm }
        let data = Data(bytes.prefix(count))
        if let record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let schema = exactInteger(record["schema"]), schema > 1 { return .newerSetup }
        guard canonicalLoginRecord(uid: uid, account: account, home: home, workspace: workspace) == data else {
            return .cannotConfirm
        }
        return nil
    }

    private static func productionLoginRefusal(_ policy: [String: Any], app: URL) -> LoginRefusal? {
        if exactInteger(policy["schema"]) == 1 { return .fixedLogin }
        guard Set(policy.keys) == ["schema", "mode", "scope", "binding", "namespace", "workspace"],
              exactInteger(policy["schema"]) == 2, policy["mode"] as? String == "production-required",
              policy["scope"] as? String == "production", policy["namespace"] as? String == "",
              let binding = policy["binding"] as? String, let workspace = workspace(policy) else { return .cannotConfirm }
        if binding != "login-record-v1" {
            return binding.range(of: #"^login-record-v(?:[2-9]|[1-9][0-9]+)\z"#, options: .regularExpression) != nil
                ? .newerSetup : .cannotConfirm
        }
        let uid = getuid()
        guard uid > 0, uid == geteuid(), let actual = getpwuid(uid) else { return .cannotConfirm }
        let account = String(cString: actual.pointee.pw_name), home = String(cString: actual.pointee.pw_dir)
        guard ProcessInfo.processInfo.environment["HOME"] == home,
              FileManager.default.homeDirectoryForCurrentUser.path == home,
              URL(fileURLWithPath: home).resolvingSymlinksInPath().path == home else { return .cannotConfirm }
        let supported = ["/Applications/zeroOS.app", "/Applications/ZER0.app"]
        let paths: [String]
        if supported.contains(app.path) {
            paths = supported
        } else {
            #if ZEROOS_INSTALLED_CUTOVER_QUALIFICATION
            let suffix = "/home" + supported[0]
            guard app.path.hasSuffix(suffix), let descriptor = ComponentFixtureScope.openRoot(
                String(app.path.dropLast(suffix.count)), parent: MaintenanceCustodyScopeRules.parent,
                name: MaintenanceCustodyScopeRules.name) else { return .cannotConfirm }
            close(descriptor)
            paths = [app.path]
            #else
            return .cannotConfirm
            #endif
        }
        for path in paths {
            var bundle = stat()
            guard URL(fileURLWithPath: path).resolvingSymlinksInPath().path == path,
                  lstat(path, &bundle) == 0, bundle.st_mode & S_IFMT == S_IFDIR else { return .cannotConfirm }
            if bundle.st_uid != uid {
                return bundle.st_uid > 0 && getpwuid(bundle.st_uid) != nil ? .anotherLogin : .cannotConfirm
            }
        }
        return validateLoginRecord(home: home, uid: uid, account: account, workspace: workspace)
    }

    static func permitted(_ info:[String:Any] = Bundle.main.infoDictionary ?? [:])->Bool {
        if let value=info["ZeroOSIdentity"] {
            guard info["ZeroOSQualification"]==nil, let p=value as? [String:Any] else { return false }
            if p["scope"] as? String == "production" {
                return productionLoginRefusal(p, app: Bundle.main.bundleURL) == nil
            }
            guard Set(p.keys)==["schema","mode","scope","account","uid","home","namespace"],
                  p["schema"] as? Int==1,p["mode"] as? String=="production-required",
                  getuid()>0,getuid()==geteuid(),let a=getpwuid(getuid()),
                  p["uid"] as? Int==Int(getuid()),p["account"] as? String==String(cString:a.pointee.pw_name),
                  let home=p["home"] as? String,home==String(cString:a.pointee.pw_dir),ProcessInfo.processInfo.environment["HOME"]==home,
                  FileManager.default.homeDirectoryForCurrentUser.path==home else{return false}
            guard URL(fileURLWithPath:home).resolvingSymlinksInPath().path==home,
                  let attrs=try? FileManager.default.attributesOfItem(atPath:home),attrs[.type] as? FileAttributeType == .typeDirectory,
                  (attrs[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),
                  let mode=attrs[.posixPermissions] as? NSNumber,mode.intValue & 0o022 == 0 else{return false}
            guard p["scope"] as? String=="preview",let name=p["namespace"] as? String,
                  name.range(of:"^zeroos-p2-preview-[A-Za-z0-9_-]{1,64}$",options:.regularExpression) != nil else{return false}
            return true
        }
        guard let value=info["ZeroOSQualification"] else{return true}
        guard let policy=value as? [String:Any],let schema=policy["schema"] as? Int,
              getuid()>0,getuid()==geteuid(),let account=getpwuid(getuid()) else{return false}
        let name=String(cString:account.pointee.pw_name),home=String(cString:account.pointee.pw_dir)
        if schema==1 {
            guard Set(policy.keys)==["schema","account","excludedUID"],
                  policy["account"] as? String == "zeroos-qualification",name=="zeroos-qualification",
                  let excluded=policy["excludedUID"] as? Int,excluded>0,Int(getuid()) != excluded,let excludedHomePath=excludedHome(excluded),home != excludedHomePath else{return false}
        } else if schema==2 {
            guard Set(policy.keys)==["schema","account","uid","home"],
                  policy["account"] as? String == name,policy["uid"] as? Int == Int(getuid()),
                  policy["home"] as? String == home else{return false}
        } else {return false}
        guard ProcessInfo.processInfo.environment["HOME"]==home,
              FileManager.default.homeDirectoryForCurrentUser.path==home else{return false}
        let url=URL(fileURLWithPath:home)
        guard url.resolvingSymlinksInPath().path==home,
              let attrs=try? FileManager.default.attributesOfItem(atPath:home),attrs[.type] as? FileAttributeType == .typeDirectory,
              (attrs[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),
              let mode=attrs[.posixPermissions] as? NSNumber,mode.intValue & 0o022 == 0 else{return false}
        return true
    }
    static var isolatedQualification:Bool {
        guard let policy=Bundle.main.infoDictionary?["ZeroOSQualification"] as? [String:Any] else{return false}
        return policy["schema"] as? Int == 2
    }
    static var previewNamespace:String? {
        guard let p=Bundle.main.infoDictionary?["ZeroOSIdentity"] as? [String:Any],p["scope"] as? String=="preview" else{return nil}
        return p["namespace"] as? String
    }
    static var configurationDirectory:URL {
        configurationDirectory(info:Bundle.main.infoDictionary ?? [:],home:FileManager.default.homeDirectoryForCurrentUser)
    }
    /// RB3 phone B1 (audit 4e6e914; FROZEN v2): the production profile's workspace (identity.workspace), as
    /// scripts/identity_selection.py WORKSPACE_PATTERN validates it. Never a constant and never ~/.zeroos.
    /// FROZEN v3 (audit N-R2): names the Owner's home already uses are refused, case-insensitively (APFS); so is any dot-prefixed
    /// name. `\z` (not `$`) so a trailing newline never passes (audit N-R1).
    static let reservedWorkspaces:Set<String>=["zeroos","library","applications","desktop","documents","downloads","movies","music","pictures","public","sites",".trash"]
    /// 206 fix 8 (gate 2026-12-08-206-data-folder-name): the data folder, in exactly this spelling, is the one accepted reserved
    /// name. Mirrors identity_selection.py DATA_FOLDER.
    static let dataFolder="ZeroOS"
    static func workspace(_ p:[String:Any])->String? {
        guard let w=p["workspace"] as? String,!w.hasPrefix("."),w.range(of:"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\\z",options:.regularExpression) != nil,
              !w.lowercased().hasPrefix("zeroos-p2-preview-"),w==dataFolder || !reservedWorkspaces.contains(w.lowercased()) else{return nil}
        return w
    }
    static func configurationDirectory(info:[String:Any],home:URL)->URL {
        if let p=info["ZeroOSIdentity"] as? [String:Any] {
            if p["scope"] as? String=="preview",let name=p["namespace"] as? String {return home.appendingPathComponent(name+"/.zeroos")}
            if p["scope"] as? String=="production" {
                // permitted() refuses before this point; an invalid binding stops here rather than ever selecting ~/.zeroos.
                guard let w=workspace(p) else{preconditionFailure("Production Identity has no profile-bound workspace; no ~/.zeroos default")}
                return home.appendingPathComponent(w+"/.zeroos")
            }
        }
        let isolated=(info["ZeroOSQualification"] as? [String:Any])?["schema"] as? Int == 2
        return home.appendingPathComponent(isolated ? "zeroos-qualification/.zeroos" : ".zeroos")
    }
    @MainActor static func requireAccount() {
        let info = Bundle.main.infoDictionary ?? [:]
        if let policy = info["ZeroOSIdentity"] as? [String: Any], policy["scope"] as? String == "production" {
            let refusal: LoginRefusal? = info["ZeroOSQualification"] == nil
                ? productionLoginRefusal(policy, app: Bundle.main.bundleURL) : .cannotConfirm
            if let refusal {
                let app = NSApplication.shared
                app.setActivationPolicy(.regular)
                let alert = NSAlert()
                alert.messageText = "zeroOS can't open"
                alert.informativeText = refusal.rawValue
                alert.addButton(withTitle: "Close")
                app.activate(ignoringOtherApps: true)
                alert.runModal()
                exit(78)
            }
            if PreviewProfile.packagePermitted() { return }
        } else if permitted(info), PreviewProfile.packagePermitted() {
            return
        }
        FileHandle.standardError.write(Data("Qualification refused: the actual account must match this package's UID, name and home.\n".utf8))
        exit(78)
    }
}
