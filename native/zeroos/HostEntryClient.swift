import Foundation
import CryptoKit
import LocalAuthentication
import AppKit
import os

/// Independent of the serialized safety-intent pipe. No cookie jar or browser authority.
private final class HostNoRedirect:NSObject,URLSessionTaskDelegate {
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping (URLRequest?)->Void) {completionHandler(nil)}
}
/// Classify only the transient failures that can settle while the owned API starts.
enum HostEntryRetryableFailure:String,Error {
    case refused,forbidden="403",conflict="409",unavailable,timeout
    static func classify(_ error:Error)->Self? {
        if let failure=error as? Self {return failure}
        switch (error as? URLError)?.code {
        case .cannotConnectToHost: return .refused
        case .networkConnectionLost,.notConnectedToInternet: return .unavailable
        case .timedOut: return .timeout
        default: return nil
        }
    }
}
struct HostConfirmation:Equatable {
    let id:String,digest:String,target:String,kind:String,details:String
    let revision:Int,epoch:Int,expiresAt:Double
    /// RB3 M2: sha256 of the requesting admin session's browser key (absent or empty: not bindable).
    let session:String?
    private static let actions:[String:String]=[
        "backup.restore":"Restore backup to temporary folder",
        "data-root.select":"Select data root", "data-root.create":"Create data root",
        "data-root.adopt":"Adopt data root", "data-root.repair":"Repair data root",
        "data-root.move":"Move data root", "purge-clock.confirm":"Confirm time and allow scheduled cleanup",
        "coding.expiry":"Permanently expire Coding history", "coding.expiry-retry":"Retry exact Coding expiry",
        "storage.eject":"Eject external storage", "lifecycle.recover":"Apply lifecycle recovery",
        "identity.revoke-session":"End the selected Identity session",
        "identity.remote":"Review Personal remote access"
    ]
    private static func safeText(_ value:String,_ limit:Int)->Bool {
        !value.isEmpty && value.utf8.count<=limit && !value.unicodeScalars.contains {
            $0.value<32 || $0.value==127 || (0x202a...0x202e).contains($0.value) || (0x2066...0x2069).contains($0.value)
        }
    }
    init?(_ row:[String:Any],now:Double) {
        guard let kind=row["kind"] as? String,let id=row["id"] as? String,
              id.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
              let digest=row["digest"] as? String,digest.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil,
              let target=row["target"] as? String,
              let revision=row["revision"] as? Int,revision>=0,let epoch=row["epoch"] as? Int,epoch>=0,
              let expires=row["expiresAt"] as? Double,expires.isFinite,expires>now,expires<=now+120_000 else{return nil}
        if kind=="identity.review-hold" {
            guard Set(row.keys)==["id","digest","kind","target","revision","epoch","expiresAt"],
                  target=="studio" || target.range(of:"^person_[a-f0-9]{32}\\z",options:.regularExpression) != nil else{return nil}
            details="This does not change lifecycle or permissions, or restore ended sessions.";session=nil
        } else {
            let legacy:Set<String>=["id","digest","kind","target","details","fingerprint","revision","epoch","expiresAt"]
            guard Self.actions[kind] != nil,
                  Set(row.keys)==legacy || Set(row.keys)==legacy.union(["session"]),
                  Self.safeText(target,1024),let detail=row["details"] as? String,Self.safeText(detail,2048),
                  let fingerprint=row["fingerprint"] as? String,fingerprint.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else{return nil}
            details=detail
            if let tag=row["session"] {
                guard let tag=tag as? String,tag.isEmpty || tag.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else{return nil}
                session=tag.isEmpty ? nil:tag
            } else {session=nil}
        }
        self.kind=kind;self.id=id;self.digest=digest;self.target=target;self.revision=revision;self.epoch=epoch;self.expiresAt=expires
    }
    static func sessionTag(_ publicKey:String)->String {SHA256.hash(data:Data(publicKey.utf8)).map{String(format:"%02x",$0)}.joined()}
    var reason:String {
        let action=kind=="identity.review-hold" ? "Release the Identity hold on \(target)" : "\(actionTitle): \(target)"
        return "\(action), revision \(revision), epoch \(epoch). \(details) Operation \(digest)."
    }
    /// Owner t519u 15:55 / RB3: granting Super or the restart/shut-down permission always asks
    /// for a fresh local authentication. Anchored to one account id (Auditor L2).
    var isSuperGrant:Bool {
        kind=="identity.remote" &&
            target.range(of:"^[A-Za-z0-9_-]{1,80}: (grant super|grant power|allow invite)$",options:.regularExpression) != nil
    }
    /// RB3 H1 (Owner t519u allow-list): only invite, approve, decline, block, unblock, disconnect and
    /// recovery may be covered by the one-per-session unlock. Everything else (data location, purge,
    /// restore, eject, Coding expiry, pairing, Protected Owner management, Super, power) is fresh.
    var sessionCovered:Bool {
        if Self.coveredKinds.contains(kind) {return true}
        switch kind {
        case "identity.remote":
            return !isSuperGrant && target.range(of:Self.coveredRemote,options:.regularExpression) != nil
        default:return false
        }
    }
    /// Kept byte-identical to shared/contracts/freshAuth.ts (server/rb3FreshAuth.test.ts compares them).
    static let coveredKinds=["lifecycle.recover","identity.revoke-session"]
    static let coveredRemote="^(new person: invite|all phones and browsers: disconnect|person_[0-9a-f]{32}: (invite|cancel|decline|block|unblock|revoke-sessions|revoke-device|revoke super|revoke power|disallow invite|feature (chat|projects|library|memory|imagine|biovault) (on|off)))$"
    var actionTitle:String {
        kind=="identity.review-hold" ? (target=="studio" ? "Release Admin recovery hold" : "Release person recovery hold") : Self.actions[kind]!
    }
}
/// Losing focus cancels hold review only. Session availability remains the separate lock signal.
struct ConsequenceEnvironment:Equatable {
    let visible:Bool,minimized:Bool,hidden:Bool,active:Bool,sessionAvailable:Bool
    var present:Bool {visible && !minimized && !hidden && sessionAvailable}
    var foreground:Bool {present && active}
    static let unavailable=Self(visible:false,minimized:false,hidden:false,active:false,sessionAvailable:false)
    static let foreground=Self(visible:true,minimized:false,hidden:false,active:true,sessionAvailable:true)
}
enum ConsequencePhase:Equatable {case authenticating,awaitingApply,submitting}
struct ConsequencePresentation {
    let request:HostConfirmation,phase:ConsequencePhase,canApply:Bool
}
struct HostPairing {
    let reauthorize:Bool
    let id:String,digest:String,entryHash:String?,intent:String?,binding:RememberedKey
    let expiresAt:Double,generation:Int
    init?(_ row:[String:Any],now:Double) {
        reauthorize=row["reauthorize"] != nil
        if reauthorize {
            guard let flag=row["reauthorize"] as? NSNumber,CFGetTypeID(flag)==CFBooleanGetTypeID(),flag.boolValue,
                  row["ceiling"] as? String=="content",row["intent"] is String else{return nil}
        }
        guard Set(row.keys).subtracting(["reauthorize"])==["id","digest","kind","publicKey","ceiling","entryHash","intent","storeId","epoch","generation","expiresAt"],
              row["kind"] as? String=="identity.pair",let id=row["id"] as? String,id.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
              let digest=row["digest"] as? String,digest.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil,
              let key=row["publicKey"] as? String,let ceiling=row["ceiling"] as? String,let store=row["storeId"] as? String,
              let epoch=row["epoch"] as? Int,epoch>=1,let generation=row["generation"] as? Int,generation>=0,
              let expiry=row["expiresAt"] as? Double,expiry.rounded()==expiry,expiry>now,expiry<=now+60_000 else{return nil}
        let binding=RememberedKey(publicKey:key,ceiling:ceiling,storeId:store,epoch:epoch,pairedAt:floor(now))
        guard binding.valid else{return nil}
        if ceiling=="admin" {guard let hash=row["entryHash"] as? String,hash.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else{return nil};entryHash=hash}
        else {guard row["entryHash"] is NSNull else{return nil};entryHash=nil}
        if let nonce=row["intent"] as? String {guard ceiling=="content",nonce.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else{return nil};intent=nonce}
        else {guard row["intent"] is NSNull else{return nil};intent=nil}
        self.id=id;self.digest=digest;self.binding=binding;self.expiresAt=expiry;self.generation=generation
    }
    var code:String {
        let bytes=Array(SHA256.hash(data:Data(("zeroos-pair-v1"+binding.publicKey+id).utf8)))
        let alphabet=Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567");var bits=0,value=0,result=""
        for byte in bytes.prefix(5) {value=(value<<8)|Int(byte);bits+=8;while bits>=5 {bits-=5;result.append(alphabet[(value>>bits)&31])}}
        return String(result.prefix(4))+"-"+String(result.suffix(4))
    }
}
@MainActor final class HostEntryClient {
    typealias Exchange=(URLRequest) async throws -> (Data,Int)
    typealias Confirm=(HostConfirmation) async -> String
    private var key:Data
    private let remembered:RememberedKeys
    private let pairConfirmation:((HostPairing) async -> String)?
    typealias ComparisonPresenter = (@escaping (Bool)->Void)->()->Void
    private let comparisonWindow:@MainActor ()->NSWindow?
    private let comparisonPresenter:ComparisonPresenter?
    private var minted:[String:Double]=[:]
    private var busy=false
    private var rememberingFailed=false
    private var contentIntent:(nonce:String,expires:Double)?
    /// 4a (the lead's call (AppArchitect) 10:25 CET): the one immediately previous Pair ZER0 intent, kept only so a
    /// ZER0 that reserved just before the automatic renew can still finish. Server expiry as held; never extended.
    private var previousContentIntent:(nonce:String,expires:Double)?
    // A higher-priority item may cover a comparison. Retain only that unanswered presentation,
    // never its answer or a reusable pairing intent. All hard interruptions drop it.
    private var interruptedComparison:(request:HostPairing,deadline:Double,launcher:Int,pairing:Int)?
    private func clearContentIntent() {contentIntent=nil;previousContentIntent=nil;interruptedComparison=nil}
    /// Current or immediately previous intent, each only before its own server expiry; anything else is refused.
    private func matchingContentIntent(_ nonce:String?)->(nonce:String,expires:Double)? {
        if let previous=previousContentIntent,now()>=previous.expires {previousContentIntent=nil}
        guard let nonce else{return nil}
        return [contentIntent,previousContentIntent].compactMap{$0}.first{$0.nonce==nonce && now()<$0.expires}
    }
    private var statusText:String?,statusExpiry:Double=0
    private var pairingEnabled=false
    var canPairContent:Bool {pairingEnabled && !ended}
    private(set) var pairingStatus:String? {
        get {rememberingFailed || now()<statusExpiry ? statusText:nil}
        set {statusText=newValue;statusExpiry=now()+60_000;onPairingStatus?()}
    }
    var onPairingStatus:(()->Void)?
    enum ForgetError:Error {case unconfirmed, cleanupFailed}
    private let exchange:Exchange
    private let ownedSession:URLSession?
    private let confirmation:Confirm?
    private let authentication:((String,Double) async -> String)?
    private let now:()->Double
    private var ended=false
    private var polling:Task<Void,Never>?
    var canPresentBackupFolderPicker:(()->Bool)?
    var onBackupFolderPicker:(()->Void)?
    private var lastBackupFolderPicker:String?
    /// The browser requests presentation only; the existing native selection/authentication owns every write.
    private func pollBackupFolderPicker() async throws {
        guard !ended,consequenceEnvironment.sessionAvailable,canPresentBackupFolderPicker?()==true else{return}
        let current=generation,environment=consequenceGeneration,pairing=pairingGeneration
        let row=try await request("backup-folder-picker")
        guard Set(row.keys)==["picker"],let picker=row["picker"] as? [String:Any],Set(picker.keys)==["id","expiresAt"],
              let id=picker["id"] as? String,id.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
              let expires=picker["expiresAt"] as? Double,expires.isFinite,expires>now(),expires<=now()+30_000,
              id != lastBackupFolderPicker,current==generation,environment==consequenceGeneration,pairing==pairingGeneration,
              consequenceEnvironment.sessionAvailable,canPresentBackupFolderPicker?()==true else{return}
        let receipt=try await request("backup-folder-picker","POST",body:["id":id])
        guard Set(receipt.keys)==["ok"],receipt["ok"] as? Bool==true,!ended,current==generation,
              environment==consequenceGeneration,pairing==pairingGeneration,now()<expires,consequenceEnvironment.sessionAvailable,
              canPresentBackupFolderPicker?()==true else{return}
        lastBackupFolderPicker=id
        onBackupFolderPicker?()
    }
    private var context:LAContext?
    private var settlePrompt:((String)->Void)?
    private var generation=0
    private var consequenceEnvironment=ConsequenceEnvironment.unavailable
    private var consequenceGeneration=0
    private var consumedConsequences:[String:Double]=[:]
    private struct PendingConsequence {
        let request:HostConfirmation,generation:Int,cancellationGeneration:Int
        var phase:ConsequencePhase
    }
    private var pendingConsequence:PendingConsequence?
    /// Owner t519u (2026-10-30): one local authentication per admin session, memory only.
    /// Ends at Shut down, Mac lock, sleep, session switch or controller exit. No idle timeout.
    private(set) var sessionUnlocked=false
    /// RB3 M2: the unlock covers exactly one admin session (browser key hash) in one epoch.
    private var unlockBinding:(tag:String,epoch:Int)?
    /// RB3 M3: bumped by lock/sleep/session loss so a late pairing callback can never approve.
    private var pairingGeneration=0
    private var lockRevision=0
    private var adminSubmission:(id:UUID, task:Task<(Data,Int),Error>)?
    private var attemptedAdmin:[String:(id:String,digest:String,until:Double)]=[:]
    var onSessionChange:(()->Void)?
    func lockSession() {
        lockRevision+=1
        attemptedAdmin.removeAll()
        // A first login can still be awaiting issuance while the controller is locked.
        adminSubmission?.task.cancel()
        guard sessionUnlocked else{return}
        sessionUnlocked=false;unlockBinding=nil;clearContentIntent();onSessionChange?()
    }
    private func unlockSession(tag:String,epoch:Int) {guard !ended,!sessionUnlocked,consequenceEnvironment.sessionAvailable else{return};sessionUnlocked=true;unlockBinding=(tag,epoch);onSessionChange?()}
    func covers(_ effect:HostConfirmation)->Bool {
        guard sessionUnlocked,consequenceEnvironment.sessionAvailable,effect.sessionCovered,let tag=effect.session,let bound=unlockBinding else{return false}
        return bound.tag==tag && bound.epoch==effect.epoch
    }
    static let unlockReason="unlock zeroOS admin on this computer until you shut down, lock or sleep this computer"
    static let superReason="give Super access to a new sign-in (always asked)"
    static let freshReason="approve this change in zeroOS (always asked)"
    static let powerReason="let this person restart or shut down zeroOS (always asked)"
    static let inviteReason="let this person invite people (always asked)"
    static let pairingPausedText="Pairing paused. Report this message."
    static let pairReason="connect a new browser or ZER0 to zeroOS (always asked)"
    static let replacePairReason="connect this new ZER0 and replace the oldest saved ZER0 pairing in zeroOS"
    /// 206 fix 6: an approved replacement that zeroOS did not confirm. Nothing claims success; every saved key is kept.
    static let replacementUnfinishedText="The new ZER0 pairing did not finish. Follow the message in ZER0, then approve again here."
    /// Fix 10: renew the content pairing window while at least this much remains. The browser refuses
    /// to start with less than 20 s left (browserProof.ts:141), so 25 s leaves a 5 s margin above it.
    static let browserPairingMinimumMs:Double=20_000
    static let contentPairingRenewMarginMs:Double=browserPairingMinimumMs+5_000
    /// Fix 11: every refused deliberate pairing shows its reason (pairOnce). Unsolicited requests stay silent on screen
    /// (PairingRecoveryTests.swift:46,56: they must not drive advice) and are recorded in the event log only.
    static let deniedUnlockText="Administrator sign-in was not approved. Choose Open zeroOS to try again."
    static let deniedConfirmText="Pairing refused: Touch ID or the password on this computer was not confirmed. Nothing was approved. Reconnect to try again."
    /// Fix 12: unlock and pairing events only. Never log keys, tokens, ids, nonces, digests or secrets.
    private static let eventLog=Logger(subsystem:"arpa.home.zeroos.controller",category:"pairing")
    private var consequenceChoice:CheckedContinuation<String,Never>?
    private var consequenceExpiry:Task<Void,Never>?
    var onConsequenceChange:(()->Void)?
    private(set) var consequenceStatus:String?
    var consequencePresentation:ConsequencePresentation? {
        pendingConsequence.map {ConsequencePresentation(request:$0.request,phase:$0.phase,
            canApply:$0.phase == .awaitingApply && consequenceEnvironment.foreground && consequenceIsCurrent() &&
                !ended && $0.generation==generation && $0.cancellationGeneration==consequenceGeneration && now()<$0.request.expiresAt)}
    }
    private let bringHoldForward:@MainActor ()->Void
    private var requestedHoldFocus:String?
    private let consequenceIsCurrent:@MainActor ()->Bool
    init(exchange:Exchange?=nil,confirm:Confirm?=nil,authenticate:((String,Double) async -> String)?=nil,remembered:RememberedKeys=RememberedKeys(),confirmPair:((HostPairing) async -> String)?=nil,now:@escaping ()->Double={Date().timeIntervalSince1970*1000},
         comparisonWindow:@escaping @MainActor ()->NSWindow?={nil},comparisonPresenter:ComparisonPresenter?=nil,
         bringHoldForward:@escaping @MainActor ()->Void={NSApp?.activate(ignoringOtherApps:true)},
         consequenceIsCurrent:@escaping @MainActor ()->Bool={NSApp?.isActive == true && NSApp?.isHidden == false}) {
        key=SymmetricKey(size:.bits256).withUnsafeBytes{Data($0)}
        if let exchange {
            ownedSession=nil;self.exchange=exchange
        } else {
            let config=URLSessionConfiguration.ephemeral
            config.httpCookieStorage=nil;config.httpShouldSetCookies=false;config.urlCache=nil
            config.timeoutIntervalForRequest=5;config.timeoutIntervalForResource=5
            let session=URLSession(configuration:config,delegate:HostNoRedirect(),delegateQueue:nil)
            ownedSession=session
            self.exchange={request in
                let lane:URLSession
                if request.timeoutInterval>5 {
                    // Confirmation waits for both browser redemption and the save result.
                    let receiptConfiguration=session.configuration
                    receiptConfiguration.timeoutIntervalForRequest=request.timeoutInterval
                    receiptConfiguration.timeoutIntervalForResource=request.timeoutInterval
                    lane=URLSession(configuration:receiptConfiguration,delegate:HostNoRedirect(),delegateQueue:nil)
                } else {lane=session}
                defer {if lane !== session {lane.invalidateAndCancel()}}
                let (data,response)=try await withTaskCancellationHandler {
                    try Task.checkCancellation()
                    return try await lane.data(for:request)
                } onCancel: {
                    // Only the long confirmation request owns a dedicated connection.
                    if lane !== session {lane.invalidateAndCancel()}
                }
                guard data.count<=4096,let http=response as? HTTPURLResponse else{throw ControllerIntentError.unconfirmed}
                return (data,http.statusCode)
            }
        }
        self.bringHoldForward=bringHoldForward
        self.comparisonWindow=comparisonWindow;self.comparisonPresenter=comparisonPresenter
        confirmation=confirm;authentication=authenticate;self.now=now;self.remembered=remembered;pairConfirmation=confirmPair;self.consequenceIsCurrent=consequenceIsCurrent
    }
    deinit {ownedSession?.invalidateAndCancel()}
    private var encodedKey:String {key.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")}
    func handshake() throws -> Data {
        guard !ended else{throw ControllerIntentError.unconfirmed}
        var value=try JSONSerialization.data(withJSONObject:["v":1,"key":encodedKey]);value.append(10)
        guard value.count<=128 else{throw ControllerIntentError.unconfirmed};return value
    }
    private func submitAdmin(_ request:URLRequest) async throws -> (Data,Int) {
        guard adminSubmission==nil else{throw ControllerIntentError.unconfirmed}
        try Task.checkCancellation()
        let id=UUID()
        let submission=Task { @MainActor [exchange] in
            try Task.checkCancellation()
            let reply=try await exchange(request)
            try Task.checkCancellation()
            return reply
        }
        adminSubmission=(id,submission)
        defer {if adminSubmission?.id==id {adminSubmission=nil}}
        return try await withTaskCancellationHandler {
            try await submission.value
        } onCancel: {
            submission.cancel()
        }
    }
    private func request(_ path:String,_ method:String="GET",body:[String:Any]?=nil,timeout:TimeInterval=5) async throws -> [String:Any] {
        guard !ended else{throw ControllerIntentError.unconfirmed};let current=generation
        var request=URLRequest(url:URL(string:"http://127.0.0.1:8787/identity/host/"+path)!)
        request.httpMethod=method;request.httpShouldHandleCookies=false;request.timeoutInterval=timeout
        request.setValue(encodedKey,forHTTPHeaderField:"X-Zeroos-Host-Key")
        if let body {request.httpBody=try JSONSerialization.data(withJSONObject:body);request.setValue("application/json",forHTTPHeaderField:"Content-Type")}
        let (data,status):(Data,Int)
        if path=="confirmation",method=="POST",body?["awaitAdminIssuance"] as? Bool==true {
            (data,status)=try await submitAdmin(request)
        } else {
            (data,status)=try await exchange(request)
        }
        if path=="entry" {
            try Task.checkCancellation()
            if !ended,current==generation {
                if status==403 {throw HostEntryRetryableFailure.forbidden}
                if status==409 {throw HostEntryRetryableFailure.conflict}
            }
        }
        if path=="backup-folder", status==409, data.count<=4096,
           let row=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
           let error=row["error"] as? [String:Any],let message=error["message"] as? String {
            throw BackupFolderChoiceError(message:message)
        }
        guard !ended,current==generation,status==200,data.count<=4096,
              let row=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw ControllerIntentError.unconfirmed}
        if Set(row.keys)==["status","state"],row["status"] as? String=="unavailable",row["state"] as? String=="disabled" {pairingEnabled=false;clearContentIntent()}
        else if path=="entry" && row["entry"] is String || path=="confirmation" && Set(row.keys)==["confirmation"] || path=="pair-content" && row["nonce"] is String {pairingEnabled=true}
        onPairingStatus?()
        return row
    }
    func backupFolder() async throws -> BackupFolderChoice {
        let row=try await request("backup-folder")
        guard let value=row["folder"] as? [String:Any],let path=value["path"] as? String,let saved=value["saved"] as? Bool else {throw ControllerIntentError.unconfirmed}
        return BackupFolderChoice(path:path,saved:saved,error:value["error"] as? String)
    }
    func chooseBackupFolder(_ url:URL,makeDefault:Bool) async throws {
        guard url.isFileURL,consequenceEnvironment.foreground,!ended else {throw ControllerIntentError.refused}
        let current=generation,environment=consequenceGeneration
        let reason=makeDefault ? "Choose the zeroOS backup folder" : "Back up zeroOS to the selected folder"
        guard await authenticate(reason:reason,expiresAt:now()+120_000)=="approve",
              !ended,generation==current,environment==consequenceGeneration,consequenceEnvironment.foreground else {throw ControllerIntentError.refused}
        _ = try await request("backup-folder","POST",body:["path":url.path,"action":makeDefault ? "default" : "once"])
    }
    func entryURL(start:Bool=false,timeout:TimeInterval=5) async throws -> URL {
        let row=try await request("entry","POST",body:[:],timeout:timeout)
        if Set(row.keys)==["legacyEntry"],let entry=row["legacyEntry"] as? String,
           entry.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil {
            return URL(string:"http://127.0.0.1:8080/#entry="+entry+"&mode=legacy")!
        }
        if Set(row.keys)==["status","state"],row["status"] as? String=="unavailable",let state=row["state"] as? String,["uninitialized","unreadable","closed"].contains(state) {
            // Open the existing content-denying recovery shell; never mint or Start.
            return URL(string:"http://127.0.0.1:8080/")!
        }
        guard Set(row.keys)==["entry"],let entry=row["entry"] as? String,entry.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else{throw ControllerIntentError.unconfirmed}
        minted=minted.filter{$0.value>now()};minted[SHA256.hash(data:Data(entry.utf8)).map{String(format:"%02x",$0)}.joined()]=now()+60_000
        return URL(string:"http://127.0.0.1:8080/#entry="+entry+(start ? "&start=1" : ""))!
    }
    /// nil is observed idle; disabled alone selects the legacy private intent path.
    func chatShutdownObservation() async throws -> (disabled:Bool,target:ControllerChatShutdown?) {
        let row=try await request("chat-shutdown")
        if Set(row.keys)==["status","state"],row["status"] as? String=="unavailable",row["state"] as? String=="disabled" {return (true,nil)}
        guard Set(row.keys)==["target"] else{throw ControllerIntentError.unconfirmed}
        if row["target"] is NSNull {return (false,nil)}
        guard let target=row["target"] as? [String:String],Set(target.keys)==["requestId","sessionId"],
              let request=target["requestId"],let session=target["sessionId"],
              request.range(of:"^[a-zA-Z0-9_-]{1,200}$",options:.regularExpression) != nil,
              session.range(of:"^[a-zA-Z0-9_-]{1,200}$",options:.regularExpression) != nil else{throw ControllerIntentError.unconfirmed}
        return (false,ControllerChatShutdown(requestId:request,sessionId:session))
    }
    func startPolling() {
        guard polling==nil,!ended else{return}
        polling=Task { [weak self] in
            while !Task.isCancelled {
                guard let self,!self.ended else{return}
                await self.pollOnce()
                await self.keepContentPairingOpen()
                try? await Task.sleep(nanoseconds:1_000_000_000)
            }
        }
    }
    private func canConfirm(_ effect:HostConfirmation)->Bool {
        consequenceEnvironment.sessionAvailable && (effect.kind != "identity.review-hold" ||
            (consequenceEnvironment.foreground && consequenceIsCurrent()))
    }
    func pollOnce() async {
        guard !busy else{return};busy=true;defer{busy=false}
        var attemptedConsequence=false
        do {
            let row=try await request("confirmation")
            guard Set(row.keys)==["confirmation"] else{interruptedComparison=nil;return}
            let resumedDeadline=takeInterruptedComparison(row["confirmation"] as? [String:Any])
            if row["confirmation"] is NSNull {try await pollBackupFolderPicker();return}
            guard let data=row["confirmation"] as? [String:Any] else{return}
            if data["kind"] as? String=="identity.pair" {
                // RB3 M3/N1: no pairing prompt, silent re-pair or approval while the Mac is locked or asleep.
                guard !ended,consequenceEnvironment.sessionAvailable else{return}
                if let pair=HostPairing(data,now:now()){try await pairOnce(pair,resumedDeadline:resumedDeadline)};return
            }
            guard let effect=HostConfirmation(data,now:now()) else{return}
            // Only a fresh native decision (or this session's unlock) can approve. Super is always fresh.
            guard !ended,consequenceEnvironment.sessionAvailable else{return}
            consumedConsequences=consumedConsequences.filter{$0.value>now()}
            guard consumedConsequences[effect.id]==nil,consumedConsequences.count<256 else{return}
            // Chrome may have focus at entry. Request activation once, then re-poll the server
            // before starting Touch ID. If still ineligible, cancel without prompting.
            if !canConfirm(effect),requestedHoldFocus != effect.id {
                requestedHoldFocus=effect.id
                bringHoldForward()
                return
            }
            requestedHoldFocus=nil
            consumedConsequences[effect.id]=effect.expiresAt
            attemptedConsequence=true
            let current=generation,consequence=consequenceGeneration
            pendingConsequence=PendingConsequence(request:effect,generation:current,cancellationGeneration:consequence,phase:.authenticating)
            consequenceStatus=nil
            let expiryDelay=UInt64(max(0,effect.expiresAt-now())*1_000_000)
            consequenceExpiry=Task { [weak self] in
                do {try await Task.sleep(nanoseconds:expiryDelay)} catch {return}
                guard let self,self.pendingConsequence?.request.id==effect.id else{return}
                self.cancelConsequence()
            }
            onConsequenceChange?()
            defer {clearConsequence(effect.id)}
            // A synchronous presentation observer may already have reported a hard loss.
            var decision="cancel"
            if pendingConsequence?.request.id==effect.id,consequence==consequenceGeneration,canConfirm(effect) {
                if covers(effect) {decision="approve"}
                else {
                    let reason=effect.kind=="identity.review-hold" ? effect.reason : effect.isSuperGrant ? (effect.target.hasSuffix(": grant power") ? Self.powerReason : effect.target.hasSuffix(": allow invite") ? Self.inviteReason : Self.superReason) : effect.sessionCovered ? Self.unlockReason : Self.freshReason
                    if effect.kind != "identity.review-hold" {NSApp?.activate(ignoringOtherApps:true)}
                    if let confirmation {decision=await confirmation(effect)} else {decision=await authenticate(reason:reason,expiresAt:effect.expiresAt)}
                    let live=current==generation && consequence==consequenceGeneration && pendingConsequence?.request.id==effect.id && canConfirm(effect) && now()<effect.expiresAt
                    // Only an allow-listed request from a bindable admin session opens the unlock.
                    if decision=="approve" && live && effect.sessionCovered, let tag=effect.session {unlockSession(tag:tag,epoch:effect.epoch)}
                    // A local authentication for this exact request is reported as fresh (server M1).
                    if decision=="approve" {decision="approve-fresh"}
                }
            }
            guard !ended,current==generation,now()<effect.expiresAt,!Task.isCancelled,["approve","approve-fresh","deny","cancel"].contains(decision) else{return}
            let eligible=consequence==consequenceGeneration && pendingConsequence?.request.id==effect.id && canConfirm(effect)
            let result=decision.hasPrefix("approve") ? (eligible ? decision:"cancel") : decision
            pendingConsequence?.phase = .submitting
            clearConsequence(effect.id,notify:false)
            let receipt=try await request("confirmation","POST",body:["id":effect.id,"digest":effect.digest,"decision":result])
            consequenceStatus=result.hasPrefix("approve") && receipt["ok"] as? Bool==true ? nil : "Not approved on this computer. Nothing changed."
            onConsequenceChange?()
        } catch {
            if attemptedConsequence {
                consequenceStatus="Could not confirm on this computer. Nothing changed."
                onConsequenceChange?()
            }
        }
    }
    func setConsequenceEnvironment(_ environment:ConsequenceEnvironment) {
        consequenceEnvironment=environment
        if !environment.sessionAvailable {
            lockSession()
            // RB3 M3: a pending pairing prompt dies with the session; a late callback cannot approve.
            pairingGeneration+=1;clearContentIntent()
            if pendingConsequence==nil {settlePrompt?("cancel");context?.invalidate();context=nil}
        }
        // Latch the interruption. Becoming active again cannot revive an old approval.
        if let pending=pendingConsequence, !canConfirm(pending.request) || now()>=pending.request.expiresAt {cancelConsequence()}
    }
    /// Only a new explicit native control action calls this. It never authenticates or extends expiry.
    @discardableResult func applyConsequence(_ id:String)->Bool {
        guard let presentation=consequencePresentation,presentation.request.id==id,presentation.canApply else {
            if pendingConsequence.map({now()>=$0.request.expiresAt}) == true {cancelConsequence()}
            return false
        }
        pendingConsequence?.phase = .submitting
        let choice=consequenceChoice;consequenceChoice=nil
        choice?.resume(returning:"approve")
        onConsequenceChange?()
        return true
    }
    func cancelConsequence(_ id:String?=nil) {
        guard let pending=pendingConsequence,id==nil || id==pending.request.id else{return}
        consequenceGeneration+=1
        clearConsequence(pending.request.id)
        let choice=consequenceChoice;consequenceChoice=nil;choice?.resume(returning:"cancel")
        settlePrompt?("cancel");context?.invalidate();context=nil
        consequenceStatus="Cancelled. Nothing changed."
        onConsequenceChange?()
    }
    private func clearConsequence(_ id:String,notify:Bool=true) {
        guard pendingConsequence?.request.id==id else{return}
        pendingConsequence=nil;consequenceExpiry?.cancel();consequenceExpiry=nil
        if notify {onConsequenceChange?()}
    }
    private enum ComparisonState {case current,interrupted,ended,cancelled}
    // The server reports only the queue head. An Admin or other confirmation can cover a live pair.
    private func comparisonState(_ pair:HostPairing,_ data:[String:Any]?) -> ComparisonState {
        guard let data else{return .ended}
        if let pending=HostPairing(data,now:now()) {
            if pending.id != pair.id {return .interrupted}
            guard pending.reauthorize,pending.digest==pair.digest,pending.intent==pair.intent,
                  pending.expiresAt==pair.expiresAt,pending.generation==pair.generation,
                  pending.binding.publicKey==pair.binding.publicKey,pending.binding.storeId==pair.binding.storeId,
                  pending.binding.epoch==pair.binding.epoch else{return .ended}
            return .current
        }
        if let other=HostConfirmation(data,now:now()),other.id != pair.id {return .interrupted}
        return .ended
    }
    private func takeInterruptedComparison(_ data:[String:Any]?) -> Double? {
        guard let waiting=interruptedComparison else{return nil}
        guard waiting.launcher==generation,waiting.pairing==pairingGeneration,now()<waiting.deadline,
              consequenceEnvironment.sessionAvailable,!Task.isCancelled else{interruptedComparison=nil;return nil}
        let state=comparisonState(waiting.request,data)
        if state != .interrupted {interruptedComparison=nil}
        return state == .current ? waiting.deadline:nil
    }
    private func observeComparison(_ pair:HostPairing) async -> ComparisonState {
        guard let row=try? await request("confirmation"),Set(row.keys)==["confirmation"] else{return .ended}
        return comparisonState(pair,row["confirmation"] as? [String:Any])
    }
    private func watchComparison(_ pair:HostPairing,changed:@escaping (ComparisonState)->Void) -> Task<Void,Never> {
        Task {
            while !Task.isCancelled {
                do {try await Task.sleep(nanoseconds:500_000_000)} catch {return}
                let state=await observeComparison(pair)
                if state != .current {
                    if !Task.isCancelled {changed(state)}
                    return
                }
            }
        }
    }
    private func compare(_ pair:HostPairing,live:()->Bool,present:ComparisonPresenter) async -> ComparisonState {
        // Each sheet owns its answer and dismissal. A delayed callback cannot answer a later sheet.
        var answer:ComparisonState?
        let dismiss=present { accepted in
            if !accepted {answer = .cancelled}
            else if answer==nil {answer = .current}
        }
        let observer=watchComparison(pair) {state in if answer != .cancelled {answer=state}}
        defer {observer.cancel();dismiss()}
        // Keep local expiry and session loss independent of a slow confirmation read.
        while answer==nil && live() {
            do {try await Task.sleep(nanoseconds:100_000_000)} catch {return .ended}
        }
        return live() ? (answer ?? .ended):.ended
    }
    private func interruptedLogin(_ receipt:[String:Any],pair:HostPairing,decision:String) -> String? {
        guard Set(receipt.keys)==["ok","ceiling","id","digest","decision","issued","interruption"],
              receipt["ceiling"] as? String=="admin",receipt["id"] as? String==pair.id,
              receipt["digest"] as? String==pair.digest,receipt["decision"] as? String==decision,
              let ok=receipt["ok"] as? NSNumber,CFGetTypeID(ok)==CFBooleanGetTypeID(),ok.boolValue,
              let issued=receipt["issued"] as? NSNumber,CFGetTypeID(issued)==CFBooleanGetTypeID(),!issued.boolValue
        else {return nil}
        switch receipt["interruption"] as? String {
        case "saved": return "This browser was saved, but sign-in was interrupted. Open zeroOS again."
        case "unconfirmed": return "Sign-in was interrupted. Open zeroOS again to check this browser."
        default: return nil
        }
    }
    private func pairOnce(_ pair:HostPairing,resumedDeadline:Double?) async throws {
        let current=generation,pairing=pairingGeneration,lockAtStart=lockRevision,wasUnlocked=sessionUnlocked
        if let entry=pair.entryHash {
            attemptedAdmin=attemptedAdmin.filter{$0.value.until>now()}
            guard (minted[entry] ?? 0)>now() else {
                if let seen=attemptedAdmin[entry],seen.id==pair.id,seen.digest==pair.digest {
                    pairingStatus="Sign-in was interrupted. Open zeroOS to try again."
                    Self.eventLog.notice("pairing denied: interrupted sign-in");try await refuse(pair,decision:"cancel")
                    attemptedAdmin.removeValue(forKey:entry)
                }
                return
            }
        }
        if rememberingFailed {if statusText==nil {pairingStatus=Self.pairingPausedText};Self.eventLog.notice("pairing denied: paused");try await refuse(pair);return}
        let intent=matchingContentIntent(pair.intent)
        let deliberate=pair.binding.ceiling=="admin" || intent != nil || resumedDeadline != nil
        // Storage failures are visible, never interpreted as an unknown-but-safe empty record.
        let keys:[RememberedKey]
        do {keys=try remembered.read()} catch {if deliberate {storageFailure(error,pair:pair)};Self.eventLog.notice("pairing denied: saved pairings unreadable");try await refuse(pair);return}
        let known=keys.contains{$0.publicKey==pair.binding.publicKey && $0.ceiling==pair.binding.ceiling && $0.storeId==pair.binding.storeId && $0.epoch==pair.binding.epoch}
        // A fresh Pair ZER0 request can reuse a saved key after a missed browser response.
        // It still needs local approval because the helper has no session ID to prove on resume.
        let knownResume=known && pair.intent==nil
        let occupied=keys.filter{$0.ceiling==pair.binding.ceiling && $0.publicKey != pair.binding.publicKey}
        let oldest=RememberedKeys.oldestCurrentContentKey(for:pair.binding,in:occupied)
        let replacement = !pair.reauthorize && !known && intent != nil ? oldest:nil
        let approvalDeadline = min(pair.expiresAt,resumedDeadline ?? intent?.expires ?? pair.expiresAt)
        if !knownResume && pair.binding.ceiling=="content" {
            if !deliberate && pair.intent==nil {
                // MAE-217: saved pairings were read and this remembered key is not among them (for example a fresh
                // workspace). Say so, so ZER0 can offer Set up new pairing. This never approves anything.
                Self.eventLog.notice("pairing denied: remembered key unknown");try await refuse(pair,decision:"deny-unknown");return
            }
            guard deliberate else{Self.eventLog.notice("pairing denied: missing live Pair ZER0 intent");try await refuse(pair);return}
            if resumedDeadline==nil {clearContentIntent()} // Consume once. Resuming the same sheet cannot spend a newer intent.
        }
        guard known || occupied.count<4 || replacement != nil else{storageFailure(RememberedKeyError.full,pair:pair);Self.eventLog.notice("pairing denied: saved pairings full");try await refuse(pair);return}
        // The reservation is single-use. Never ask again if delivery of this decision is uncertain.
        if pair.binding.ceiling=="admin" {
            guard let hash=pair.entryHash,minted.removeValue(forKey:hash) != nil else{return}
            attemptedAdmin[hash]=(pair.id,pair.digest,pair.expiresAt)
        }
        var decision:String
        // RB3 M2: a remembered key re-enters only while the Mac session is available (N1); a new
        // key is never silent, even while unlocked, and always asks for a fresh local authentication.
        // Fix 9 (the lead's call (AppArchitect) 09:07 CET): one Touch ID per controller run. A remembered admin key
        // re-enters, but a stored key alone never unlocks: while locked it asks once, then unlocks bound to that key.
        if known && pair.binding.ceiling=="admin" && !sessionUnlocked {
            NSApp?.activate(ignoringOtherApps:true)
            if let pairConfirmation {decision=await pairConfirmation(pair)} else {decision=await authenticate(reason:Self.unlockReason,expiresAt:pair.expiresAt)}
            let live=current==generation && pairing==pairingGeneration && consequenceEnvironment.sessionAvailable && now()<pair.expiresAt && !Task.isCancelled
            if decision=="approve" && !live {decision="cancel"}
            guard lockAtStart==lockRevision,!Task.isCancelled else{return}
            if decision != "approve" {pairingStatus=Self.deniedUnlockText;Self.eventLog.notice("pairing denied: unlock not confirmed")}
        }
        else if knownResume {decision="approve"}
        else {
            NSApp?.activate(ignoringOtherApps:true)
            if pair.reauthorize && pairConfirmation == nil {
                func live()->Bool {
                    !ended && current==generation && pairing==pairingGeneration && consequenceEnvironment.sessionAvailable &&
                        now()<approvalDeadline && !Task.isCancelled
                }
                let present:ComparisonPresenter=comparisonPresenter ?? { [self] finish in
                    bringHoldForward()
                    guard let window=comparisonWindow(),window.attachedSheet==nil,live() else{finish(false);return {}}
                    let alert=NSAlert()
                    alert.messageText="Allow this ZER0 connection?"
                    alert.informativeText="Only continue if you requested a new pairing and ZER0 shows this code: "+pair.code
                    alert.addButton(withTitle:"Cancel")
                    alert.addButton(withTitle:"Continue")
                    alert.beginSheetModal(for:window) { answer in finish(answer == .alertSecondButtonReturn) }
                    return {
                        if window.attachedSheet === alert.window {window.endSheet(alert.window,returnCode:.abort)}
                    }
                }
                // The user can click Continue between observations. Recheck before starting Touch ID.
                guard live() else{return}
                var state=await compare(pair,live:live,present:present)
                if state == .current && live() {state=await observeComparison(pair)}
                decision="cancel"
                if state == .current && live() {
                    // Continue ends the sheet, but the request can still be withdrawn during Touch ID.
                    decision=await authenticate(reason:Self.pairReason,expiresAt:approvalDeadline,watch:{ stop in
                        self.watchComparison(pair) { observed in
                            state=observed
                            stop()
                        }
                    })
                    // A positive answer may arrive between polls. Never convert a refusal into a retry.
                    if decision=="approve" && state == .current && live() {state=await observeComparison(pair)}
                }
                if state == .interrupted && live() {
                    interruptedComparison=(pair,approvalDeadline,current,pairing)
                    return // Let the normal poll handle the other item. A return requires a fresh Continue.
                }
                guard state == .current,live() else {
                    if current==generation && pairing==pairingGeneration && !ended {
                        pairingStatus="ZER0 connection cancelled or expired. Reconnect to try again."
                    }
                    Self.eventLog.notice("pairing denied: comparison no longer current")
                    if state == .cancelled && live() {Self.eventLog.notice("pairing denied: comparison cancelled");try await refuse(pair)}
                    return
                }
            } else {
                let reason=pair.binding.ceiling=="admin" ? Self.unlockReason : replacement==nil ? Self.pairReason : Self.replacePairReason
                if let pairConfirmation {decision=await pairConfirmation(pair)} else {decision=await authenticate(reason:reason,expiresAt:approvalDeadline)}
            }
            let live=current==generation && pairing==pairingGeneration && consequenceEnvironment.sessionAvailable && now()<approvalDeadline && !Task.isCancelled
            if decision=="approve" && !live {decision="cancel"}
            if pair.binding.ceiling=="admin" && (lockAtStart != lockRevision || Task.isCancelled) {return}
            if decision != "approve" {pairingStatus=pair.binding.ceiling=="admin" ? Self.deniedUnlockText:Self.deniedConfirmText;Self.eventLog.notice("pairing denied: not confirmed on this Mac")}
        }
        guard !ended,current==generation,pairing==pairingGeneration,consequenceEnvironment.sessionAvailable || decision != "approve",now()<approvalDeadline,!Task.isCancelled,["approve","deny","cancel"].contains(decision) else{return}
        // approve-known requires a remembered entry. Fresh local approval can also rebind a saved ZER0 key.
        var responseDecision=decision
        if decision=="approve" {responseDecision=knownResume ? "approve-known":replacement==nil ? "approve-fresh":"approve-fresh-replace"}
        if decision=="approve" && pair.reauthorize {responseDecision="approve-bound"}
        let waitsForIssuance=responseDecision=="approve-fresh-replace" || responseDecision=="approve-bound"
        let admin = decision=="approve" && pair.binding.ceiling=="admin"
        let remaining=min(60,(approvalDeadline-now())/1000)
        if admin && remaining<=0 {return}
        let timeout=waitsForIssuance ? remaining : (admin ? remaining+5 : 5)
        guard timeout>0 else{return}
        // 206 fix 6: "replace the oldest" names the exact saved key, so zeroOS removes that one in the same save.
        var body:[String:Any]=["id":pair.id,"digest":pair.digest,"decision":responseDecision]
        if admin {
            guard lockAtStart==lockRevision,wasUnlocked==sessionUnlocked else{return}
            body["awaitAdminIssuance"]=true
        }
        if waitsForIssuance,let replacement {body["replaces"]=replacement.publicKey}
        // An approved replacement that reached the rename can finish its durable receipt after approval expires.
        let receipt=try await request("confirmation","POST",body:body,timeout:waitsForIssuance ? timeout+5:timeout)
        // A saved-but-interrupted attempt is never a successful login.
        if admin,!ended,current==generation,pairing==pairingGeneration,lockAtStart==lockRevision,
           wasUnlocked==sessionUnlocked,consequenceEnvironment.sessionAvailable,!Task.isCancelled,
           let notice=interruptedLogin(receipt,pair:pair,decision:responseDecision) {
            pairingStatus=notice
            return
        }
        guard receipt["ok"] as? Bool==true,decision=="approve",!ended,current==generation,pairing==pairingGeneration,consequenceEnvironment.sessionAvailable,waitsForIssuance || now()<approvalDeadline,!Task.isCancelled else{return}
        if waitsForIssuance {
            guard Set(receipt.keys)==["ok","issued"],receipt["issued"] as? Bool==true else{pairingStatus=Self.replacementUnfinishedText;return}
        }
        if admin {
            guard lockAtStart==lockRevision,wasUnlocked==sessionUnlocked,
                  Set(receipt.keys)==["ok","ceiling","id","digest","decision","issued"],
                  receipt["ceiling"] as? String=="admin",receipt["id"] as? String==pair.id,
                  receipt["digest"] as? String==pair.digest,receipt["decision"] as? String==responseDecision,
                  let ok=receipt["ok"] as? NSNumber,CFGetTypeID(ok)==CFBooleanGetTypeID(),ok.boolValue,
                  let issued=receipt["issued"] as? NSNumber,CFGetTypeID(issued)==CFBooleanGetTypeID(),issued.boolValue
            else {pairingStatus=Self.deniedUnlockText;return}
            if !wasUnlocked {unlockSession(tag:HostConfirmation.sessionTag(pair.binding.publicKey),epoch:pair.binding.epoch)}
        }
        Self.eventLog.notice("pairing approved: \(pair.binding.ceiling=="admin" ? "admin":"content", privacy:.public) \(known ? "remembered":"new", privacy:.public)")
        if known {pairingStatus=nil;return}
        // Capacity replacement needs confirmed issuance as well as native approval.
        do {try remembered.remember(pair.binding,replacing:replacement);pairingStatus=nil} catch {storageFailure(error,pair:pair);throw error}
    }
    private func refuse(_ pair:HostPairing,decision:String="deny") async throws {
        _ = try await request("confirmation","POST",body:["id":pair.id,"digest":pair.digest,"decision":decision])
    }
    private func storageFailure(_ error:Error,pair:HostPairing) {
        let detail:String
        switch error as? RememberedKeyError {
        case .unsafe:detail="unsafe or unreadable"
        case .corrupt:detail="corrupt"
        case .full:
            let next=pair.binding.ceiling=="admin" ? "Then choose Open zeroOS." :
                "Then unlock the Admin session. Press Retry in ZER0 and approve in zeroOS."
            pairingStatus="Saved pairings are full. In zeroOS, choose Disconnect all browsers on this computer. \(next)"
            return // Capacity never latches other use of the controller.
        case .writeUncertain:detail="writeUncertain; durable storage was not confirmed"
        default:detail="unavailable"
        }
        rememberingFailed=true
        pairingStatus="Saved pairings are \(detail). New pairing is paused on this computer. Report this message; disconnecting browsers would also end ZER0's pairing."
    }
    func beginContentPairing() async throws {
        guard !rememberingFailed else{if statusText==nil {pairingStatus=Self.pairingPausedText};throw ForgetError.unconfirmed}
        // A renew moves only a still-live current intent into the single previous slot (replacing any older one).
        if let live=contentIntent,now()<live.expires {previousContentIntent=live}
        contentIntent=nil
        let pairing=pairingGeneration
        let row=try await request("pair-content","POST",body:[:])
        guard pairing==pairingGeneration else{throw ControllerIntentError.unconfirmed}
        if row["state"] as? String=="disabled" {pairingStatus="Identity is OFF. Pair ZER0 is unavailable; normal Start and Open remain available.";return}
        guard Set(row.keys)==["nonce","expiresAt"],let nonce=row["nonce"] as? String,nonce.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
              let expires=row["expiresAt"] as? Double,expires>now(),expires<=now()+60_000 else{throw ControllerIntentError.unconfirmed}
        contentIntent=(nonce,expires);pairingStatus=nil
    }
    /// Owner t519u: Pair ZER0 is automatic while this admin session is unlocked.
    func keepContentPairingOpen() async {
        guard sessionUnlocked,!ended,!rememberingFailed,pairingEnabled,contentIntent.map({now()<$0.expires-Self.contentPairingRenewMarginMs}) != true else{return}
        try? await beginContentPairing()
    }
    func cancelPairing() {
        lockSession();generation+=1;pairingGeneration+=1;cancelConsequence();clearContentIntent();settlePrompt?("cancel");context?.invalidate();context=nil;minted.removeAll()
    }
    static let savedForgetText="zeroOS saved the sign-out for paired browsers and ZER0."
    static let removedForgetText="Local keys removed durably."
    func forget() async throws {
        cancelPairing();rememberingFailed=true
        pairingStatus="Forget pending. Server revocation and durable local removal are not yet confirmed."
        var revoked=false,disabled=false,removed=false
        do {
            let receipt=try await request("forget","POST",body:[:])
            revoked=receipt["ok"] as? Bool==true
            disabled=Set(receipt.keys)==["status","state"] && receipt["status"] as? String=="unavailable" && receipt["state"] as? String=="disabled"
        } catch { /* Local cleanup is still required and attempted below. */ }
        do {try remembered.forget();removed=true} catch { /* Report uncertainty, never fabricate durability. */ }
        let server=disabled ? "Identity is OFF; no live Identity session revocation was performed." : revoked ? Self.savedForgetText : "Server revocation NOT confirmed."
        let local: String
        if removed {local=Self.removedForgetText}
        else if revoked {local="Local key removal NOT confirmed."}
        else {local="Local key removal NOT confirmed; remembered trust may survive controller restart."}
        if removed && (revoked || disabled) {
            rememberingFailed=false;pairingStatus=(disabled ? "Local Forget completed. " : "Forget completed. ")+server+" "+local
            return
        }
        pairingStatus="Forget incomplete. "+server+" "+local+" Pairing remains paused in this controller. Retry Forget after server/storage recovery."
        throw revoked || disabled ? ForgetError.cleanupFailed : ForgetError.unconfirmed
    }
    private func authenticate(reason:String,expiresAt:Double,watch:((@escaping ()->Void)->Task<Void,Never>)?=nil) async -> String {
        guard !ended,context==nil else{return "deny"}
        if let authentication,watch==nil {return await authentication(reason,expiresAt)}
        let auth=authentication==nil ? LAContext():nil
        if let auth {
            context=auth;auth.touchIDAuthenticationAllowableReuseDuration=0
            var error:NSError?
            guard auth.canEvaluatePolicy(.deviceOwnerAuthentication,error:&error) else{context=nil;return "deny"}
        }
        return await withCheckedContinuation { continuation in
            var settled=false
            var observer:Task<Void,Never>?
            let finish:(String)->Void={ [weak self] value in
                guard !settled else{return};settled=true
                observer?.cancel();observer=nil
                auth?.invalidate();self?.context=nil;self?.settlePrompt=nil;continuation.resume(returning:value)
            }
            settlePrompt=finish
            // Scope observation to this evaluation. A late poll must never settle a later prompt.
            observer=watch?{finish("cancel")}
            let delay=max(0,min(120_000,expiresAt-now()))
            Task {try? await Task.sleep(nanoseconds:UInt64(delay*1_000_000));finish("cancel")}
            if let authentication {
                Task {let answer=await authentication(reason,expiresAt);finish(answer)}
                return
            }
            auth?.evaluatePolicy(.deviceOwnerAuthentication,localizedReason:reason) {ok,error in
                Task { @MainActor in
                    let code=(error as? LAError)?.code
                    finish(ok ? "approve" : [.userCancel,.appCancel,.systemCancel].contains(code) ? "cancel" : "deny")
                }
            }
        }
    }
    func close() {guard !ended else{return};lockSession();ended=true;clearContentIntent();generation+=1;cancelConsequence();polling?.cancel();polling=nil;settlePrompt?("cancel");context?.invalidate();context=nil;ownedSession?.invalidateAndCancel();key.resetBytes(in:0..<key.count)}
}
