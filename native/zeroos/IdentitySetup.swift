import Foundation
import CoreFoundation
#if ZEROOS_CODING_PREVIEW
import OSLog
#endif

/// Separate first-setup ceremony. Never clears remembered trust or creates an online Admin session.
@MainActor final class IdentitySetup {
    var onChange:(()->Void)?
    var onRootPublished:(()->Void)?
    var onPortableCode:((String,String,Bool)->Void)?
    var environment=ConsequenceEnvironment.unavailable {didSet{if !environment.present {cancel()}}}
    private(set) var running=false,phase:ConsequencePhase?,disclosure="",status:String?
    private let authenticate:(String) async -> Bool,invalidateAuthentication:()->Void
    init(authenticate:((String) async -> Bool)?=nil,invalidateAuthentication:(()->Void)?=nil){
        let auth=RecoveryAuthentication()
        self.authenticate=authenticate ?? {await auth.evaluate($0)};self.invalidateAuthentication=invalidateAuthentication ?? {auth.cancel()}
    }
    private var pipe:RecoveryPipe?,choice:CheckedContinuation<Bool,Never>?,expiry:Task<Void,Never>?
    private var generation=0,deadline=0.0,submitted=false
    private var cancelled=false
    var canApply:Bool {phase == .awaitingApply && environment.foreground && Date().timeIntervalSince1970*1000<deadline}
    func cancel(){
        // Rendering republishes environment synchronously: settle once before notifying.
        guard running,!cancelled else{return}
        cancelled=true
        generation+=1;invalidateAuthentication();expiry?.cancel();expiry=nil
        let waiting=choice;choice=nil;waiting?.resume(returning:false);pipe?.cancel();phase=nil
        if running {status="Setup interrupted. Completion is unconfirmed if a write had started; preserve partial state."}
        onChange?()
    }
    func resetPresentation(){guard !running else{return};status=nil;disclosure="";onChange?()}
    func apply(){guard canApply else{return};phase = .submitting;let waiting=choice;choice=nil;waiting?.resume(returning:true);onChange?()}
    #if ZEROOS_CODING_PREVIEW
    /// Only this compiled preview consumes diagnostics from its private setup pipe.
    /// Nil means the existing durable success path continues. Any malformed message is uncertain.
    static func codingOutcome(_ receipt:[String:Any],exit:Int32,id:String,digest:String) throws -> String? {
        let base:Set<String>=["kind","state","operationId","approvalDigest","recheckMs","effectMs"]
        func duration(_ key:String)->Int? {
            guard let n=receipt[key] as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),
                  n.doubleValue>=0,n.doubleValue<=3_600_000,n.doubleValue==Double(n.intValue) else{return nil}
            return n.intValue
        }
        guard exit==0,receipt["operationId"] as? String==id,receipt["approvalDigest"] as? String==digest,
              let recheck=duration("recheckMs"),let effect=duration("effectMs") else{throw ControllerIntentError.unconfirmed}
        let reason:String,message:String?
        switch receipt["kind"] as? String {
        case "coding-first-use-refused":
            guard Set(receipt.keys)==base.union(["reason"]),receipt["state"] as? String=="not-started",
                  let code=receipt["reason"] as? String else{throw ControllerIntentError.unconfirmed}
            reason=code
            switch code {
            case "approval-expired":message="Setup did not start. The native approval expired."
            case "controller-unavailable":message="Setup did not start. The approval channel was unavailable."
            case "reader-unverified":message="Setup did not start. The signed reader could not be verified again."
            case "target-unverified":message="Setup did not start. The selected target or checkpoint could not be verified again."
            default:throw ControllerIntentError.unconfirmed
            }
        case "result":
            guard Set(receipt.keys)==base.union(["storeId","epoch"]),receipt["state"] as? String=="completed",
                  let store=receipt["storeId"] as? String,UUID(uuidString:store) != nil,let epoch=receipt["epoch"] as? NSNumber,
                  CFGetTypeID(epoch) != CFBooleanGetTypeID(),epoch.doubleValue==1 else{throw ControllerIntentError.unconfirmed}
            reason="completed";message=nil
        default:throw ControllerIntentError.unconfirmed
        }
        let logger=Logger(subsystem:Bundle.main.bundleIdentifier ?? "local.zeroos.preview",category:"CodingFirstUse")
        logger.notice("Setup outcome \(reason, privacy:.public), recheck \(recheck) ms, effect \(effect) ms")
        return message
    }
    #endif
    func begin(backend:ControllerRelease.Backend,worker:URL,inventory:String,checkpoint:URL,change:[String:String]?=nil,operation:String?=nil,operationID suppliedOperationID:String?=nil)throws {
        let operationID=suppliedOperationID?.lowercased()
        let action=operation ?? (change==nil ? "initialize-local-identity":"change-data-root")
        let portable=action=="portable-export"
        guard ["initialize-local-identity","change-data-root","portable-export"].contains(action),
              (action=="change-data-root") == (change != nil),
              operationID == nil,
              operationID == nil || UUID(uuidString:operationID!) != nil else{throw ControllerIntentError.refused}
        guard !running,environment.foreground else{throw ControllerIntentError.unconfirmed}
        let transport=try RecoveryPipe(backend:backend,worker:worker);pipe=transport;running=true;submitted=false;cancelled=false;generation+=1;let current=generation
        status=portable ? "Verifying the encrypted backup folder and clean shutdown." : "Verifying the exact checkpoint and stopped setup target.";onChange?()
        transport.process.terminationHandler={ [weak self] _ in Task { @MainActor in if self?.phase != nil {self?.cancel()} }}
        Task { [self] in
            defer {pipe=nil;running=false;phase=nil;expiry?.cancel();expiry=nil;onChange?()}
            var receiptOperationID:String?
            do {
                var request:[String:Any]=["version":1,"action":action,"readerInventorySha256":inventory,portable ? "folder" : "checkpoint":checkpoint.path]
                if let change {request["change"]=change}
                if let operationID {request["operationId"]=operationID}
                try transport.send(request)
                let offer=try await transport.receive()
                if offer["kind"] as? String=="refused" {
                    #if ZEROOS_CODING_PREVIEW
                    if action=="initialize-local-identity" {status="Setup could not verify the reader, checkpoint or selected target."}
                    else {status=offer["message"] as? String}
                    #else
                    status=offer["message"] as? String
                    #endif
                    transport.cancel();_ = await transport.finish();return
                }
                guard offer["kind"] as? String=="local-setup-approval",let binding=offer["binding"] as? [String:Any],
                      let digest=offer["digest"] as? String,ControllerRelease.digestValid(digest),
                      let nonce=binding["nonce"] as? String,nonce.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
                      let id=binding["operationId"] as? String,UUID(uuidString:id) != nil,
                      let expires=binding["expiresAt"] as? Double,expires>Date().timeIntervalSince1970*1000,expires<=Date().timeIntervalSince1970*1000+120000,
                      let target=binding["target"] as? [String:Any],target["action"] as? String==action,
                      action != "initialize-local-identity" || target["identityAbsent"] as? Bool==true,
                      current==generation,environment.foreground else{throw ControllerIntentError.refused}
                if let change {
                    guard let bound=target["change"] as? [String:String],change.allSatisfy({bound[$0.key]==$0.value}) else{throw ControllerIntentError.refused}
                }
                if portable {guard target["folder"] as? String==checkpoint.path,target["archive"] is String else{throw ControllerIntentError.refused}}
                receiptOperationID=id;deadline=expires
                disclosure="Initialize the one local administrator.\nTarget: \(target["identityTarget"] ?? "")\nCheckpoint: \(target["checkpoint"] ?? "")\nYour existing local content stays in place. No remote account is enabled.\nOperation: \(id)\nApproval: \(digest)"
                if action == "initialize-local-identity", let preview=target["personalPreview"] as? [String:Any] {
                    disclosure="Initialize the disposable Personal preview.\nTarget: \(target["identityTarget"] ?? "")\nCheckpoint: \(target["checkpoint"] ?? "")\nSource: \(preview["productCommit"] ?? "")\nExisting local content stays in place. This prepares Personal credentials; provisioning, services-only Start and each sign-in approval is separate. No service starts now.\nOperation: \(id)\nApproval: \(digest)"
                }
                if action == "initialize-local-identity", target["personalPreview"] as? [String:Any] == nil, let access=target["personalAccess"] as? [String:Any] {
                    disclosure="Initialize zeroOS with phone access.\nTarget: \(target["identityTarget"] ?? "")\nCheckpoint: \(target["checkpoint"] ?? "")\nSource: \(access["productCommit"] ?? "")\nExisting local content stays in place. This prepares Personal sign-in for your phone; the phone connection setup and each sign-in approval is separate. No service starts now.\nOperation: \(id)\nApproval: \(digest)"
                }
                if let change {disclosure="Change data location after full shutdown.\nAction: \(change["action"] ?? "")\nDestination: \(change["to"] ?? change["path"] ?? "")\nCheckpoint: \(target["checkpoint"] ?? "")\nThe existing transaction preserves retained copies and uncertainty.\nOperation: \(id)\nApproval: \(digest)"}
                if portable {disclosure="Create one encrypted backup while zeroOS is off.\nSource: \(target["root"] ?? "")\nBackup: \(target["archive"] ?? "")\nYou will receive a separate recovery code. If temporary cleanup cannot finish safely, unencrypted backup data may remain in a private folder on this computer.\nApproval: \(digest)"}
                phase = .authenticating;onChange?()
                expiry=Task { [weak self] in
                    do{try await Task.sleep(nanoseconds:UInt64(max(0,expires-Date().timeIntervalSince1970*1000)*1_000_000))}catch{return};self?.cancel()
                }
                guard await authenticate("Approve the exact displayed zeroOS setup or data-location operation. Approval \(digest)."),current==generation,environment.present,Date().timeIntervalSince1970*1000<expires else{throw ControllerIntentError.refused}
                let approved=await withCheckedContinuation {continuation in choice=continuation;phase = .awaitingApply;onChange?()}
                guard approved,current==generation,environment.foreground,Date().timeIntervalSince1970*1000<expires else{throw ControllerIntentError.refused}
                try transport.send(["action":"apply","digest":digest,"nonce":nonce]);submitted=true;phase=nil;expiry?.cancel();expiry=nil
                status="Setup approval submitted; waiting for durable read-back.";onChange?()
                #if ZEROOS_CODING_PREVIEW
                let lifecycle=target["setupLifecycle"] as? [String:Any]
                let codingOutcome=action=="initialize-local-identity" && target["scope"] as? String=="preview" && lifecycle?["kind"] as? String=="coding-preview-first-use"
                #else
                let codingOutcome=false
                #endif
                let receipt=try await transport.receive(canonicalCodingOutcome:codingOutcome);transport.cancel();let exit=await transport.finish()
                #if ZEROOS_CODING_PREVIEW
                if codingOutcome {
                    if let message=try Self.codingOutcome(receipt,exit:exit,id:id,digest:digest){status=message;return}
                }
                #endif
                if receipt["kind"] as? String=="refused",portable {status=receipt["message"] as? String;return}
                guard exit==0,receipt["kind"] as? String=="result",receipt["operationId"] as? String==id,receipt["state"] as? String=="completed" else{throw ControllerIntentError.unconfirmed}
                if portable {
                    let required:Set<String>=["kind","state","operationId","archive","recoveryCode","privateStageRetained"]
                    guard Set(receipt.keys)==required || Set(receipt.keys)==required.union(["excludedPaths"]),
                        let archive=receipt["archive"] as? String,archive==target["archive"] as? String,
                        let code=receipt["recoveryCode"] as? String,code.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
                        let retained=receipt["privateStageRetained"] as? NSNumber,
                        CFGetTypeID(retained)==CFBooleanGetTypeID() else{throw ControllerIntentError.unconfirmed}
                    let labels=["personal-staging":"unfinished personal files","health-staging":"unfinished health imports",
                                "desktop-metadata":"Finder metadata files","models":"model folders","node_modules":"dependency folders",
                                "runtime":"runtime folders"]
                    let omissions=receipt["excludedPaths"] as? [String:NSNumber] ?? [:]
                    guard receipt["excludedPaths"]==nil || receipt["excludedPaths"] is [String:NSNumber],
                          omissions.allSatisfy({key,count in labels[key] != nil && CFGetTypeID(count) != CFBooleanGetTypeID() &&
                            count.int64Value>0 && count.int64Value<=9_007_199_254_740_991 && count.doubleValue==Double(count.int64Value)})
                    else{throw ControllerIntentError.unconfirmed}
                    status="Encrypted portable backup saved at \(archive)."
                    if !omissions.isEmpty {
                        let summary=omissions.keys.sorted().compactMap{key in labels[key].flatMap{label in omissions[key].map{"\(label) (\($0.int64Value))"}}}
                        status! += " Skipped \(summary.joined(separator:", "))."
                    }
                    if retained.boolValue {status! += " Temporary unencrypted backup data remains in a private folder on this computer."}
                    onPortableCode?(archive,code,retained.boolValue);return
                }
                status=change==nil ? "Local Identity initialized and read back. Start zeroOS explicitly; no content was moved." : "Data location published and worker retired. Starting a fresh backend with the selected root."
                if change != nil {running=false;onRootPublished?()}
            }catch{
                transport.cancel();_ = await transport.finish()
                status=submitted ? "Setup completion unconfirmed. Preserve partial state; do not retry initialization." : "Setup refused or cancelled before approval. No completion is claimed."
                if let receiptOperationID {status! += " Operation: \(receiptOperationID)."}
            }
        }
    }
}
