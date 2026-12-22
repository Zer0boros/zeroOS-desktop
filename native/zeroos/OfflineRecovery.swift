import Foundation
import LocalAuthentication

/// Existing private-pipe custody, not protection against malicious same-user native code.
// Reader/finish use one serial queue; input send/close have MainActor custody.
final class RecoveryPipe: @unchecked Sendable {
    let process=Process()
    private let input=Pipe(),output=Pipe()
    private let queue=DispatchQueue(label:"zeroos.offline-recovery")
    init(backend:ControllerRelease.Backend,worker:URL) throws {
        process.executableURL=backend.python
        process.arguments=["-E","-s","-B",worker.path]
        process.currentDirectoryURL=backend.root
        process.standardInput=input;process.standardOutput=output;process.standardError=FileHandle.nullDevice
        try process.run()
        try? input.fileHandleForReading.close();try? output.fileHandleForWriting.close()
    }
    func send(_ value:[String:Any]) throws {
        var bytes=try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys])
        guard bytes.count<65536 else{throw ControllerIntentError.unconfirmed}
        bytes.append(10);try input.fileHandleForWriting.write(contentsOf:bytes)
    }
    func cancel(){try? input.fileHandleForWriting.close()}
    func receive(canonicalCodingOutcome:Bool=false) async throws -> [String:Any] {
        try await withCheckedThrowingContinuation { continuation in queue.async { [self] in
            do {
                var data=Data()
                while data.count<(canonicalCodingOutcome ? 1024:65536) {
                    guard let byte=try output.fileHandleForReading.read(upToCount:1),!byte.isEmpty else{throw ControllerIntentError.unconfirmed}
                    if byte[0]==10 {
                        guard let row=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw ControllerIntentError.unconfirmed}
                        if canonicalCodingOutcome {
                            let canonical=try JSONSerialization.data(withJSONObject:row,options:[.sortedKeys,.withoutEscapingSlashes])
                            guard canonical==data else{throw ControllerIntentError.unconfirmed}
                        }
                        continuation.resume(returning:row);return
                    }
                    data.append(byte)
                }
                throw ControllerIntentError.unconfirmed
            } catch {continuation.resume(throwing:error)}
        }}
    }
    func finish() async -> Int32 {
        await withCheckedContinuation { continuation in queue.async { [self] in
            process.waitUntilExit();try? output.fileHandleForReading.close()
            continuation.resume(returning:process.terminationStatus)
        }}
    }
}

@MainActor final class RecoveryAuthentication {
    private var context:LAContext?
    private var finish:((Bool)->Void)?
    func cancel(){finish?(false);context?.invalidate();context=nil}
    func evaluate(_ reason:String) async -> Bool {
        guard context==nil else{return false}
        let auth=LAContext();context=auth;auth.touchIDAuthenticationAllowableReuseDuration=0
        var error:NSError?
        guard auth.canEvaluatePolicy(.deviceOwnerAuthentication,error:&error) else{context=nil;return false}
        return await withCheckedContinuation { continuation in
            var settled=false
            let complete:(Bool)->Void={ [weak self] value in
                guard !settled else{return};settled=true
                auth.invalidate();self?.context=nil;self?.finish=nil;continuation.resume(returning:value)
            }
            finish=complete
            auth.evaluatePolicy(.deviceOwnerAuthentication,localizedReason:reason){ok,_ in Task { @MainActor in complete(ok) }}
        }
    }
}

@MainActor final class OfflineRecovery {
    var onChange:(()->Void)?
    var environment=ConsequenceEnvironment.unavailable {didSet{if !environment.present {cancel()}}}
    private(set) var running=false,phase:ConsequencePhase?,disclosure="",status:String?
    private let authenticate:(String) async -> Bool,invalidateAuthentication:()->Void,clearTrust:() throws -> Void,now:()->Double
    private(set) var approvalSubmitted=false
    private var cancelled=false
    private var generation=0,expires=0.0
    private var choice:CheckedContinuation<Bool,Never>?,expiry:Task<Void,Never>?
    private var pipe:RecoveryPipe?
    private var consumed=Set<String>()
    private var operationID:String?
    static func interruption(_ message:String,operationID:String?,receipt:[String:Any]?=nil)->String {
        let received=receipt?["operationId"] as? String
        let id=operationID ?? received
        let valid=id.flatMap{UUID(uuidString:$0) == nil ? nil : $0}
        let state=receipt?["journalState"] as? String
        let known=["prepared","qualified","staged","retaining","retained","promoting","completed","abandoned","rolled_back"]
        let journal=(valid != nil && received==valid && state.map{known.contains($0)}==true) ? "Last readable journal: \(state!)." : "Journal state unconfirmed."
        let identity=valid.map{"Operation \($0). "} ?? ""
        return identity+message+" "+journal+" Durability and final outcome are unconfirmed. Inspect before retrying; use Recover interrupted operation for a non-terminal journal. No automatic rollback or completed recovery is claimed."
    }
    var canApply:Bool {phase == .awaitingApply && environment.foreground && now()<expires}
    init(authenticate:@escaping (String) async -> Bool,invalidateAuthentication:@escaping ()->Void,
         clearTrust:@escaping () throws -> Void,now:@escaping ()->Double={Date().timeIntervalSince1970*1000}) {
        self.authenticate=authenticate;self.invalidateAuthentication=invalidateAuthentication;self.clearTrust=clearTrust;self.now=now
    }
    convenience init() {
        let auth=RecoveryAuthentication()
        self.init(authenticate:{await auth.evaluate($0)},invalidateAuthentication:{auth.cancel()},clearTrust:{
            let keys=RememberedKeys();try keys.forget()
            guard try keys.read().isEmpty else{throw RememberedKeyError.writeUncertain}
        })
    }
    func cancel() {
        guard !cancelled,phase != nil || pipe != nil else{return}
        cancelled=true
        generation+=1;phase=nil;expiry?.cancel();expiry=nil
        let pending=choice;choice=nil;pending?.resume(returning:false)
        invalidateAuthentication();pipe?.cancel()
        status=Self.interruption("Recovery cancelled or interrupted.",operationID:operationID)
        onChange?()
    }
    @discardableResult func apply()->Bool {
        guard canApply else{return false}
        phase = .submitting;let pending=choice;choice=nil;pending?.resume(returning:true);onChange?();return true
    }
    func confirm(_ row:[String:Any],send:([String:Any]) throws -> Void) async {
        guard phase==nil,environment.foreground,
              row["kind"] as? String=="approval",let digest=row["digest"] as? String,ControllerRelease.digestValid(digest),
              let binding=row["binding"] as? [String:Any],let nonce=binding["nonce"] as? String,
              nonce.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
              let deadline=binding["expiresAt"] as? Double,deadline>now(),deadline<=now()+120000,
              let operation=binding["operation"] as? [String:Any],let id=operation["operationId"] as? String,UUID(uuidString:id) != nil,
              let consequences=binding["consequence"] as? String,
              !consumed.contains(digest),consumed.count<256 else {pipe?.cancel();return}
        operationID=id
        approvalSubmitted=false;cancelled=false;consumed.insert(digest);expires=deadline;generation+=1;let current=generation
        // The bounded full worker disclosure carries exact backup, reader, roots,
        // permission list/count, retention and operation identity. No default Apply.
        let backup=operation["backup"] as? [String:Any] ?? [:]
        let reader=binding["reader"] as? [String:Any] ?? [:]
        let live=operation["live"] as? [String:Any] ?? [:]
        let retained=operation["retained"] as? [String:Any] ?? [:]
        let approvals=operation["activeApprovalList"] as? [[String:Any]] ?? []
        let permissions=approvals.map{row in row.keys.sorted().map{"\($0): \(row[$0]!)"}.joined(separator:", ")}.joined(separator:"\n")
        let plan=binding["recoveryPlan"] as? String
        let permissionLabel=(plan=="rollback" || plan=="abandon") ? "Recorded checkpoint permissions (not applied by this recovery)" : "Preserved checkpoint permission records"
        disclosure="Operation \(id)\nBackup: \(backup["path"] ?? "recorded journal")\nManifest: \(backup["manifestSha256"] ?? "recorded journal")\nReader: \(reader["releaseID"] ?? "unknown")\nReader inventory: \(reader["inventorySha256"] ?? "unknown")\nDestination: \(live["path"] ?? "unknown")\nRetained previous root: \(retained["path"] ?? "unknown")\n\(consequences)\n\(permissionLabel): \(approvals.count)\n\(permissions)"
        status="Operation \(id). Recovery not yet approved.";phase = .authenticating
        let delay=UInt64(max(0,deadline-now())*1_000_000)
        expiry=Task { [weak self] in
            do {try await Task.sleep(nanoseconds:delay)} catch{return}
            self?.cancel()
        }
        onChange?()
        defer{phase=nil;expiry?.cancel();expiry=nil;onChange?()}
        guard current==generation,phase != nil else{return}
        let proof=await authenticate("Authorize offline checkpoint recovery \(id). \(consequences) Approval digest \(digest).")
        guard proof,current==generation,environment.present,now()<deadline else{pipe?.cancel();return}
        let applied=await withCheckedContinuation { continuation in
            choice=continuation;phase = .awaitingApply;onChange?()
        }
        guard applied,current==generation,environment.foreground,now()<deadline else{pipe?.cancel();return}
        do {
            try clearTrust()
            guard current==generation,environment.foreground,now()<deadline else{pipe?.cancel();return}
            try send(["action":"apply","digest":digest,"nonce":nonce,"trustCleared":true])
            approvalSubmitted=true
            status="Operation \(id). Approval submitted; remembered keys cleared. Recovery completion is not yet confirmed."
        } catch {
            status=Self.interruption("Recovery refused: durable remembered-key cleanup or approval delivery unconfirmed.",operationID:id)
            pipe?.cancel()
        }
    }
    static func matchesPortableOffer(_ offer:[String:Any],request:[String:Any])->Bool {
        guard let action=request["action"] as? String,["portable-restore","portable-recover"].contains(action) else{return true}
        guard let expectedInventory=request["readerInventorySha256"] as? String,ControllerRelease.digestValid(expectedInventory),
            let expectedRelease=request["expectedReleaseID"] as? String,!expectedRelease.isEmpty,
            let binding=offer["binding"] as? [String:Any],binding["action"] as? String==action,
            let reader=binding["reader"] as? [String:Any],reader["inventorySha256"] as? String==expectedInventory,
            let release=reader["releaseID"] as? String,release==expectedRelease,
            let operation=binding["operation"] as? [String:Any],let id=operation["operationId"] as? String,UUID(uuidString:id) != nil,
            let backup=operation["backup"] as? [String:Any],let archive=backup["path"] as? String,archive.hasPrefix("/"),
            let manifest=backup["manifestSha256"] as? String,ControllerRelease.digestValid(manifest),
            let live=operation["live"] as? [String:Any],let root=live["path"] as? String,root.hasPrefix("/"),
            let retained=operation["retained"] as? [String:Any],let previous=retained["path"] as? String,previous.hasPrefix("/"),
            operation["activeApprovalList"] is [[String:Any]] else{return false}
        if action=="portable-restore"{return archive==request["archive"] as? String && root==request["destination"] as? String}
        return id==request["operationId"] as? String && ["complete","rollback"].contains(binding["recoveryPlan"] as? String ?? "")
    }
    func begin(backend:ControllerRelease.Backend,worker:URL,request:[String:Any]) throws {
        guard !running,phase==nil,environment.foreground else{throw ControllerIntentError.unconfirmed}
        let transport=try RecoveryPipe(backend:backend,worker:worker)
        operationID=nil;approvalSubmitted=false;cancelled=false;pipe=transport;running=true;status="Checking offline eligibility and qualifying the selected checkpoint. No live root has been replaced."
        transport.process.terminationHandler={ [weak self] _ in Task { @MainActor in
            // Loss while native proof is pending invalidates it. Normal exit after
            // receipt is handled below and cannot manufacture a success result.
            if self?.phase != nil {self?.cancel()}
        }}
        onChange?()
        Task { [self] in
            var receipt:[String:Any]?,expectedID:String?,expectedDestination:String?
            do {
                var wire=request;wire.removeValue(forKey:"expectedReleaseID")
                try transport.send(wire)
                let offer=try await transport.receive()
                if offer["kind"] as? String=="approval" {
                    expectedID=((offer["binding"] as? [String:Any])?["operation"] as? [String:Any])?["operationId"] as? String
                    guard Self.matchesPortableOffer(offer,request:request) else{throw ControllerIntentError.refused}
                    if let action=request["action"] as? String,["portable-restore","portable-recover"].contains(action) {
                        let operation=(offer["binding"] as? [String:Any])?["operation"] as? [String:Any]
                        expectedDestination=(operation?["live"] as? [String:Any])?["path"] as? String
                    }
                    await confirm(offer,send:transport.send)
                    receipt=try await transport.receive()
                } else {receipt=offer}
            } catch {status=Self.interruption("Recovery response incomplete.",operationID:operationID)}
            transport.cancel();let exit=await transport.finish()
            if exit==0,approvalSubmitted,let expectedID,let receipt,receipt["kind"] as? String=="result",receipt["operationId"] as? String==expectedID,
               let state=receipt["state"] as? String,["completed","rolled_back","abandoned"].contains(state),
               expectedDestination==nil || receipt["destination"] as? String==expectedDestination {
                status="Recovery journal: \(state). Operation \(expectedID). Remembered keys cleared. Restart remains subject to Identity holds/refusal; no access or task was resumed."
            } else if let message=receipt?["message"] as? String {
                status=Self.interruption("Recovery refused or incomplete: \(message).",operationID:operationID,receipt:receipt)
            } else {
                status=Self.interruption("Recovery completion unconfirmed.",operationID:operationID)
            }
            pipe=nil;running=false;onChange?()
        }
    }
}
