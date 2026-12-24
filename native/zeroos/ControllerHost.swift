import Foundation
import Darwin
import os

struct ControllerChatShutdown:Equatable {let requestId:String,sessionId:String}
enum ControllerIntentError:Error {case unconfirmed,refused}

/// Bounded private stdio of the retained Process; never an HTTP/credential client.
private final class ControllerIntentChannel:@unchecked Sendable {
    private let writer:FileHandle,reader:FileHandle
    private let queue=DispatchQueue(label:"zeroos.controller.intent")
    private var failed=false
    init(writer:FileHandle,reader:FileHandle) {
        self.writer=writer;self.reader=reader
        _ = fcntl(writer.fileDescriptor,F_SETNOSIGPIPE,1)
    }
    func send(_ command:[String:Any]) async throws -> [String:Any] {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { [self] in
                do {
                    guard !failed else{throw ControllerIntentError.unconfirmed}
                    let nonce=UUID().uuidString
                    var row=command;row["nonce"]=nonce
                    var data=try JSONSerialization.data(withJSONObject:row);data.append(10)
                    try writer.write(contentsOf:data)
                    let deadline=ProcessInfo.processInfo.systemUptime+10
                    var received=Data()
                    while !received.contains(10) {
                        let remaining=deadline-ProcessInfo.processInfo.systemUptime
                        guard remaining>0 else{throw ControllerIntentError.unconfirmed}
                        var descriptor=pollfd(fd:reader.fileDescriptor,events:Int16(POLLIN),revents:0)
                        let ready=Darwin.poll(&descriptor,1,Int32(remaining*1000))
                        if ready<0 && errno==EINTR {continue}
                        guard ready>0 else{throw ControllerIntentError.unconfirmed}
                        var bytes=[UInt8](repeating:0,count:1024)
                        let count=Darwin.read(reader.fileDescriptor,&bytes,bytes.count)
                        guard count>0 else{throw ControllerIntentError.unconfirmed}
                        received.append(contentsOf:bytes.prefix(count))
                        guard received.count<=4096 else{throw ControllerIntentError.unconfirmed}
                    }
                    guard received.last==10,let value=try JSONSerialization.jsonObject(with:received) as? [String:Any],
                          value["nonce"] as? String==nonce,let accepted=value["ok"] as? Bool else{throw ControllerIntentError.unconfirmed}
                    guard accepted else{throw ControllerIntentError.refused}
                    continuation.resume(returning:value)
                } catch {if case ControllerIntentError.refused=error {} else{failed=true};continuation.resume(throwing:error)}
            }
        }
    }
}

struct ControllerObservation {
    let backend:BackendObservation
    let frontend:FrontendObservation
}
struct BackupFolderChoice {let path:String,saved:Bool,error:String?}
struct BackupFolderChoiceError:LocalizedError {let message:String;var errorDescription:String? {message}}
@MainActor protocol ControllerLauncher:AnyObject {
    var isRunning:Bool {get}
    var exitCode:Int32? {get}
    func trustedEntryURL(start:Bool,timeout:TimeInterval) async throws -> URL
    func forgetPairedKeys() async throws
    func configureBackupFolderPicker(available:@escaping ()->Bool,present:@escaping ()->Void)
    func backupFolder() async throws -> BackupFolderChoice
    func chooseBackupFolder(_ url:URL,makeDefault:Bool) async throws
    func setConsequenceEnvironment(_ environment:ConsequenceEnvironment)
    var consequencePresentation:ConsequencePresentation? {get}
    var consequenceStatus:String? {get}
    func applyConsequence(_ id:String)->Bool
    func cancelConsequence(_ id:String?)
    func beginContentPairing() async throws
    var pairingStatus:String? {get}
    var canPairContent:Bool {get}
    func requestGracefulStop()
    func watchStartup(_ changed:@escaping ()->Void)
    func startupSnapshot(at now:Double)->ControllerStartupSnapshot?
    func prepareChatShutdown() async throws -> ControllerChatShutdown?
    func requestConfirmedStop(_ identity:ControllerChatShutdown?) async throws
}
extension ControllerLauncher {
    var pairingStatus:String? {nil}
    var canPairContent:Bool {false}
    func beginContentPairing() async throws {throw ControllerIntentError.unconfirmed}
    func forgetPairedKeys() async throws {throw ControllerIntentError.unconfirmed}
    func configureBackupFolderPicker(available:@escaping ()->Bool,present:@escaping ()->Void) {}
    func backupFolder() async throws -> BackupFolderChoice {throw ControllerIntentError.unconfirmed}
    func chooseBackupFolder(_ url:URL,makeDefault:Bool) async throws {throw ControllerIntentError.unconfirmed}
    func setConsequenceEnvironment(_ environment:ConsequenceEnvironment) {}
    var consequencePresentation:ConsequencePresentation? {nil}
    var consequenceStatus:String? {nil}
    func applyConsequence(_ id:String)->Bool {false}
    func cancelConsequence(_ id:String?) {}
    func trustedEntryURL(start:Bool,timeout:TimeInterval) async throws -> URL {URL(string:"http://127.0.0.1:8080/")!}
    func watchStartup(_ changed:@escaping ()->Void) {}
    func startupSnapshot(at now:Double)->ControllerStartupSnapshot? {nil}
    func prepareChatShutdown() async throws -> ControllerChatShutdown? {nil}
    func requestConfirmedStop(_ identity:ControllerChatShutdown?) async throws {requestGracefulStop()}
}

/// Only this target has launcher custody. The launcher owns its children and authenticated lifecycle requests.
@MainActor final class OwnedControllerLauncher:ControllerLauncher {
    private let process=Process()
    private let intent:ControllerIntentChannel
    private let startup:ControllerStartupReceiver
    private let entry:HostEntryClient
    init(release:ControllerRelease.Backend,entryClient:HostEntryClient?=nil) throws {
        entry=entryClient ?? HostEntryClient()
        let commands=Pipe(),replies=Pipe(),status=Pipe()
        startup=ControllerStartupReceiver(reader:status.fileHandleForReading)
        intent=ControllerIntentChannel(writer:commands.fileHandleForWriting,reader:replies.fileHandleForReading)
        process.executableURL=release.python
        process.arguments=ControllerRelease.arguments(launcher:release.launcher)
        var environment=ProcessInfo.processInfo.environment
        environment["ZEROOS_RELEASE_HELPER_INVENTORY_SHA256"]=release.helperInventorySHA256
        process.environment=environment
        process.currentDirectoryURL=release.root
        process.standardInput=commands
        process.standardOutput=replies
        process.standardError=status
        do {try process.run()}
        catch {entry.close();throw error}
        do {try commands.fileHandleForWriting.write(contentsOf:entry.handshake())}
        catch {entry.close();try? commands.fileHandleForWriting.close();throw error}
        let retainedEntry=entry
        process.terminationHandler={ [weak retainedEntry] _ in Task { @MainActor in retainedEntry?.close() }}
        try? commands.fileHandleForReading.close();try? replies.fileHandleForWriting.close();try? status.fileHandleForWriting.close()
    }
    var isRunning:Bool {process.isRunning}
    var exitCode:Int32? {process.isRunning || process.terminationReason != .exit ? nil : process.terminationStatus}
    func requestGracefulStop() {entry.cancelPairing();if process.isRunning {process.interrupt()}}
    func trustedEntryURL(start:Bool,timeout:TimeInterval) async throws -> URL {
        guard process.isRunning else{throw ControllerIntentError.unconfirmed}
        entry.startPolling()
        return try await withThrowingTaskGroup(of:URL.self) { group in
            group.addTask { [entry] in try await entry.entryURL(start:start,timeout:timeout) }
            group.addTask {
                try await Task.sleep(nanoseconds:UInt64(timeout*1_000_000_000))
                throw HostEntryRetryableFailure.timeout
            }
            defer {group.cancelAll()}
            guard let url=try await group.next() else{throw ControllerIntentError.unconfirmed}
            return url
        }
    }
    var pairingStatus:String? {entry.pairingStatus}
    var canPairContent:Bool {entry.canPairContent}
    func beginContentPairing() async throws {try await entry.beginContentPairing();entry.startPolling()}
    func forgetPairedKeys() async throws {try await entry.forget()}
    func configureBackupFolderPicker(available:@escaping ()->Bool,present:@escaping ()->Void) {entry.canPresentBackupFolderPicker=available;entry.onBackupFolderPicker=present}
    func backupFolder() async throws -> BackupFolderChoice {try await entry.backupFolder()}
    func chooseBackupFolder(_ url:URL,makeDefault:Bool) async throws {try await entry.chooseBackupFolder(url,makeDefault:makeDefault)}
    func setConsequenceEnvironment(_ environment:ConsequenceEnvironment) {entry.setConsequenceEnvironment(environment)}
    var consequencePresentation:ConsequencePresentation? {entry.consequencePresentation}
    var consequenceStatus:String? {entry.consequenceStatus}
    func applyConsequence(_ id:String)->Bool {entry.applyConsequence(id)}
    func cancelConsequence(_ id:String?) {entry.cancelConsequence(id)}
    func watchStartup(_ changed:@escaping ()->Void) {startup.watch(changed);entry.onPairingStatus=changed;entry.onConsequenceChange=changed}
    func startupSnapshot(at now:Double)->ControllerStartupSnapshot? {startup.snapshot(at:now)}
    func prepareChatShutdown() async throws -> ControllerChatShutdown? {
        let observed=try await entry.chatShutdownObservation()
        if !observed.disabled {return observed.target}
        let reply=try await intent.send(["action":"observe"])
        if reply["target"] is NSNull {return nil}
        guard let target=reply["target"] as? [String:String],Set(target.keys)==["requestId","sessionId"],
              let request=target["requestId"],let session=target["sessionId"],
              request.range(of:"^[a-zA-Z0-9_-]{1,200}$",options:.regularExpression) != nil,
              session.range(of:"^[a-zA-Z0-9_-]{1,200}$",options:.regularExpression) != nil else{throw ControllerIntentError.unconfirmed}
        return ControllerChatShutdown(requestId:request,sessionId:session)
    }
    func requestConfirmedStop(_ identity:ControllerChatShutdown?) async throws {
        entry.cancelPairing()
        let target:Any=identity.map{["requestId":$0.requestId,"sessionId":$0.sessionId]} ?? NSNull()
        _ = try await intent.send(["action":"shutdown","target":target])
    }
    // No destructor, application-termination cleanup or parent-death signal.
}

enum ControllerPhase:Equatable {case idle,checking,launching,observing,shutdownPending,shutdownComplete,startupFailedClean,uncertain}
@MainActor final class ControllerHost {
    var onChange:(()->Void)?
    let recovery=OfflineRecovery()
    let setup=IdentitySetup()
    var prepareSetup:(() throws -> (ControllerRelease.Backend,URL,String))?
    var preparePortable:(() throws -> (ControllerRelease.Backend,URL,String))?
    var prepareRecovery:(() throws -> (ControllerRelease.Backend,URL,String))?
    private let observe:() async -> ControllerObservation
    private let makeLauncher:() throws -> ControllerLauncher
    private let sleep:() async -> Void
    private let now:()->Double
    private let pauseBeforeEntryRetry:(TimeInterval) async throws -> Void
    private static let openLog=Logger(subsystem:"arpa.home.zeroos.controller",category:"open")
    private let shutdownTimeout:Double
    private let forgetLocalKeys:() throws -> Void
    // Display provenance only: the HostEntryClient latch never transfers to a new launcher.
    private struct RetainedForgetGuidance {
        weak var origin:ControllerLauncher?
        let hadLauncher:Bool
        let text:String
        @MainActor func status(current:ControllerLauncher?) -> String {
            if hadLauncher {
                if let origin,origin === current,origin.isRunning {return text}
                // Replace only the old client's pause claim; keep its outcome facts verbatim.
                let facts=text.replacingOccurrences(of:" Pairing remains paused in this controller.",with:"")
                let saved=text.contains(HostEntryClient.savedForgetText) || text.contains(HostEntryClient.removedForgetText)
                let risk=saved ? "" : " Remembered browsers and ZER0 may be approved again."
                return "Earlier Forget outcome: \(facts) That launcher's pairing pause ended with it. A new Start does not keep that pause.\(risk) Retry Forget while zeroOS is running."
            }
            guard current?.isRunning == true else{return text}
            return "Forget outcome recorded earlier: " + text.replacingOccurrences(
                of:"No owned running launcher; server revocation NOT confirmed. Retry Forget when the owned server is available.",
                with:"server revocation NOT confirmed at that time. Retry Forget now that an owned launcher is running.")
        }
    }
    private var localPairingStatus:RetainedForgetGuidance?
    private var consequenceEnvironment=ConsequenceEnvironment.unavailable
    private var launcher:ControllerLauncher?
    private var startFlight:Task<Void,Never>?,readFlight:Task<ControllerObservation,Never>?
    private var shutdownFlight:Task<Bool,Never>?
    private var cancelStart=false,shutdownRequested=false,shuttingDown=false
    private var startedAt:Double?
    private var autoOpenPending=false
    // t1945u: display memory only. This launcher reported READY/ACTIVE at least once, so a later
    // OFF/STOPPING/absent API while it still runs is its shutdown, not a new startup.
    private var launcherWasOperational=false
    private(set) var observation=ControllerObservation(backend:.unavailable,frontend:.unavailable)
    private(set) var phase=ControllerPhase.idle
    private(set) var message="Start zeroOS explicitly. Opening this controller starts nothing."
    init(observe:@escaping () async -> ControllerObservation,makeLauncher:@escaping () throws -> ControllerLauncher,
         now:@escaping ()->Double={ProcessInfo.processInfo.systemUptime},shutdownTimeout:Double=120,
         sleep:@escaping () async -> Void={try? await Task.sleep(nanoseconds:100_000_000)},
         pauseBeforeEntryRetry:@escaping (TimeInterval) async throws -> Void={try await Task.sleep(nanoseconds:UInt64($0*1_000_000_000))},
         forgetLocalKeys:@escaping () throws -> Void={try RememberedKeys().forget()}) {
        self.forgetLocalKeys=forgetLocalKeys;self.observe=observe;self.makeLauncher=makeLauncher;self.now=now;self.shutdownTimeout=shutdownTimeout;self.sleep=sleep
        self.pauseBeforeEntryRetry=pauseBeforeEntryRetry
        setup.onChange={ [weak self] in self?.changed() }
        setup.onRootPublished={ [weak self] in Task { @MainActor in guard let self else{return};await self.refresh();await self.start() }}
        recovery.onChange={ [weak self] in self?.changed() }
    }
    var packagedHelpersDamaged:Bool {launcher?.exitCode == 21}
    var hasRunningLauncher:Bool {launcher?.isRunning == true}
    var pending:Bool {startFlight != nil || phase == .launching || phase == .shutdownPending || (hasRunningLauncher && lifecycle == "starting")}
    var quitNeedsShutdown:Bool {startFlight != nil || hasRunningLauncher || shuttingDown}
    var elapsedSeconds:Int {startedAt.map{max(0,Int(now()-$0))} ?? 0}
    // Presentation only. Readiness checks and launcher ownership continue unchanged.
    var startupWaitExpired:Bool {hasRunningLauncher && !launcherWasOperational && !shuttingDown && !canOpenBrowser && elapsedSeconds>=60}
    var lifecycle:String {if case let .available(value)=observation.backend {return value};return "unknown"}
    var isOperational:Bool {observation.frontend == .compatible && ["ready","active"].contains(lifecycle)}
    var canStart:Bool {!setup.running && !recovery.running && !hasRunningLauncher && startFlight == nil && !shuttingDown && observation.backend == .unavailable && observation.frontend == .unavailable}
    var onBackupFolderPicker:(()->Void)?
    var backupFolderPickerAvailable:(()->Bool)?
    var canChooseBackupFolder:Bool {hasRunningLauncher && isOperational && !shuttingDown && !setup.running && !recovery.running}
    func backupFolder() async throws -> BackupFolderChoice {
        guard canChooseBackupFolder,let launcher else {throw ControllerIntentError.unconfirmed}
        return try await launcher.backupFolder()
    }
    func chooseBackupFolder(_ url:URL,makeDefault:Bool) async throws {
        guard canChooseBackupFolder,consequenceEnvironment.foreground,let launcher else {throw ControllerIntentError.unconfirmed}
        try await launcher.chooseBackupFolder(url,makeDefault:makeDefault)
    }
    var canShutdown:Bool {hasRunningLauncher && !shuttingDown}
    var canOpenBrowser:Bool {
        guard observation.frontend == .compatible else{return false}
        if !hasRunningLauncher {return true}
        if case .available=observation.backend {return true}
        return false
    }
    var canStartFromOpen:Bool {
        hasRunningLauncher && canOpenBrowser && !shuttingDown && !stopObserved &&
            lifecycle == "off" && presentationLifecycle == "off"
    }
    var startupSnapshot:ControllerStartupSnapshot? {hasRunningLauncher ? launcher?.startupSnapshot(at:now()) : nil}
    var presentationLifecycle:String {startupSnapshot?.lifecycle ?? lifecycle}
    /// t1945u: a stop is under way (Supervisor STOPPING, or this owned launcher is still cleaning up after it was READY). Presentation only; no phase, ownership or command authority.
    var stopObserved:Bool {
        if lifecycle == "stopping" || presentationLifecycle == "stopping" {return true}
        return hasRunningLauncher && launcherWasOperational && !["ready","active","starting","recovery","startup_failed"].contains(lifecycle)
    }
    var ownership:String {hasRunningLauncher ? "Started by this controller; launcher owns API and frontend." : observation.backend != .unavailable || observation.frontend != .unavailable ? "External/unknown owner. This controller has no shutdown authority." : "No running launcher owned by this controller."}
    private func changed(){onChange?()}
    private func read() async -> ControllerObservation {
        if let readFlight {return await readFlight.value}
        let task=Task {
            let value=await observe()
            readFlight=nil
            return value
        }
        readFlight=task;return await task.value
    }
    func refresh() async {
        observation=await read()
        if hasRunningLauncher && (["ready","active"].contains(lifecycle) || ["ready","active"].contains(presentationLifecycle)) {launcherWasOperational=true}
        if let launcher,!launcher.isRunning {
            launcher.cancelConsequence(nil)
            if launcher.exitCode==20 {presentCleanStartupFailure()}
            else if launcher.exitCode==22 {phase = .startupFailedClean;message=Self.updateInterruptedMessage}
            else if launcher.exitCode==23 {phase = .startupFailedClean;message=Self.installationCheckMessage}
            else if launcher.exitCode==0 {phase = .shutdownComplete;message="Owned launcher settled successfully under its existing cleanup contract. Current lifecycle is shown separately."}
            else {phase = .uncertain;message="Launcher exited without confirmed clean shutdown. Inspect zeroOS status; no service was adopted or restarted."}
        } else if !shuttingDown && startFlight == nil && phase != .uncertain {
            if hasRunningLauncher && lifecycle == "unknown" {phase = .launching;message="Waiting for the owned launcher's API/frontend readiness."}
            else {phase = .observing;message=hasRunningLauncher ? "Observed Supervisor \(lifecycle.uppercased()). Coding/model qualification remains separate." : ownership}
        }
        changed()
    }
    func start() async {
        if let startFlight {await startFlight.value;return}
        guard !setup.running,!recovery.running,!hasRunningLauncher,!shuttingDown else{return}
        cancelStart=false;startedAt=now();phase = .checking;message="Checking services before explicit startup.";changed()
        let task=Task { [self] in
            observation=await read()
            guard !cancelStart,!Task.isCancelled else {phase = .idle;message="Startup cancelled before creating a launcher.";changed();return}
            guard observation.backend == .unavailable,observation.frontend == .unavailable else {
                phase = .observing;message="Existing or partial services detected. No launcher was created; use the zeroOS that is already running or inspect compatibility.";changed();return
            }
            do {
                let created=try makeLauncher();launcher=created;shutdownRequested=false;launcherWasOperational=false
                created.configureBackupFolderPicker(available:{[weak self,weak created] in
                    guard let self,let created,self.launcher === created else{return false}
                    return self.canChooseBackupFolder && self.backupFolderPickerAvailable?()==true
                },present:{[weak self,weak created] in
                    guard let self,let created,self.launcher === created,self.canChooseBackupFolder else{return}
                    self.onBackupFolderPicker?()
                })
                created.setConsequenceEnvironment(consequenceEnvironment)
                autoOpenPending=false // Start prepares services. The Owner opens the page explicitly.
                var startupSequence:Int?
                created.watchStartup{[weak self,weak created] in
                    guard let self,let created,self.launcher === created else{return}
                    self.changed() // Observation only; no phase, ownership or command changes.
                    // Pairing and confirmation also notify appearance. Read the API only on a new startup snapshot.
                    let sequence=created.startupSnapshot(at:self.now())?.sequence
                    guard startupSequence != sequence else{return}
                    startupSequence=sequence
                    Task { [weak self,weak created] in
                        guard let self,let created else{return}
                        if let current=self.readFlight {_ = await current.value}
                        guard self.launcher === created else{return}
                        await self.refresh()
                    }
                }
                phase = .launching;message="Launcher created for packaged-desktop. Backend/frontend and Supervisor readiness are not yet verified."
            } catch {phase = .uncertain;message="Selected qualified release could not launch. Verify its manifest/runtime files; no automatic retry."}
            changed()
        }
        startFlight=task;await task.value;startFlight=nil;changed()
    }
    // B4c (b2), gate 2026-12-07 §5 (F2), a 205-A part: the launcher refused over an interrupted update
    // (exit 22) before it held or started anything.
    // SW-2: the same text as launcher.UPDATE_INTERRUPTED (INSTALLER-MISSING-APPS-RECOVERY-01).
    static let updateInterruptedMessage="zeroOS cannot start because an installation or update did not finish. zeroOS cannot repair this yet. Your data is safe. See the zeroOS FAQ on GitHub."
    static let installationCheckMessage="zeroOS couldn’t verify the apps in Applications. Open the zeroOS installer and choose Check before trying again."
    private func presentCleanStartupFailure() {
        phase = .startupFailedClean
        message="Startup failed before handoff. That attempt confirmed its owned lifecycle and process cleanup. Current services are observed separately."
    }
    var canMaintain:Bool {canStart && (launcher==nil || launcher?.exitCode==0)}
    func beginSetup(checkpoint:URL) {
        guard canMaintain,consequenceEnvironment.foreground,let prepareSetup else{return}
        do {let (backend,worker,digest)=try prepareSetup();try setup.begin(backend:backend,worker:worker,inventory:digest,checkpoint:checkpoint)}
        catch {message="Local setup unavailable: exact package, stopped state or checkpoint could not be verified.";changed()}
    }
    func beginRootChange(checkpoint:URL,change:[String:String],confirmChat:@escaping (ControllerChatShutdown)->Bool,confirmUnknown:@escaping ()->Bool) async {
        guard !setup.running,!recovery.running,consequenceEnvironment.foreground else{return}
        if hasRunningLauncher {guard await shutdown(confirmChat:confirmChat,confirmUnknown:confirmUnknown) else{return}}
        await refresh()
        guard canMaintain,consequenceEnvironment.foreground,let prepareSetup else{return}
        do {let (backend,worker,digest)=try prepareSetup();try setup.begin(backend:backend,worker:worker,inventory:digest,checkpoint:checkpoint,change:change)}
        catch {message="Data location change refused: retirement, exact package or checkpoint is unconfirmed.";changed()}
    }
    func beginPortableExport(folder:URL) {
        guard canMaintain,consequenceEnvironment.foreground,let preparePortable else{return}
        do {let (backend,worker,digest)=try preparePortable();try setup.begin(backend:backend,worker:worker,inventory:digest,checkpoint:folder,operation:"portable-export")}
        catch {message="Portable Backup needs the verified production build and a clean shutdown.";changed()}
    }
    func beginPortableRestore(archive:URL,destination:URL,recoveryCode:String) {
        beginPortableRecovery(["action":"portable-restore","archive":archive.path,"destination":destination.path,"recoveryCode":recoveryCode])
    }
    func recoverPortableRestore(operationID:String) {
        guard let id=UUID(uuidString:operationID) else{return}
        beginPortableRecovery(["action":"portable-recover","operationId":id.uuidString.lowercased()])
    }
    private func beginPortableRecovery(_ selected:[String:Any]) {
        setup.resetPresentation()
        guard canMaintain,consequenceEnvironment.foreground,let preparePortable else{return}
        do {
            let (backend,worker,digest)=try preparePortable()
            var request=selected
            request["version"]=1;request["readerInventorySha256"]=digest;request["expectedReleaseID"]=backend.root.lastPathComponent
            try recovery.begin(backend:backend,worker:worker,request:request)
        }catch {message="Portable recovery needs the verified production build and a clean shutdown or fresh setup.";changed()}
    }
    func beginRecovery(backup:URL?=nil,operationID:String?=nil) {
        setup.resetPresentation()
        guard canStart,consequenceEnvironment.foreground,let prepareRecovery else{return}
        do {
            let (backend,worker,digest)=try prepareRecovery()
            var request:[String:Any]=["version":1,"readerInventorySha256":digest]
            if let backup,operationID==nil {request["action"]="promote";request["backup"]=backup.path}
            else if let operationID,UUID(uuidString:operationID) != nil,backup==nil {request["action"]="recover";request["operationId"]=operationID.lowercased()}
            else{throw ControllerIntentError.unconfirmed}
            try recovery.begin(backend:backend,worker:worker,request:request)
        } catch {message="Offline recovery unavailable: this exact release or selection could not be verified. No fallback reader or command was used.";changed()}
    }
    func takeAutomaticOpen() -> Bool {guard autoOpenPending,hasRunningLauncher,canOpenBrowser else{return false};autoOpenPending=false;return true}
    func setConsequenceEnvironment(_ environment:ConsequenceEnvironment) {
        consequenceEnvironment=environment;launcher?.setConsequenceEnvironment(environment);recovery.environment=environment;setup.environment=environment
    }
    var consequencePresentation:ConsequencePresentation? {hasRunningLauncher && !shuttingDown ? launcher?.consequencePresentation:nil}
    var consequenceStatus:String? {launcher?.consequenceStatus}
    @discardableResult func applyConsequence(_ id:String)->Bool {
        guard !shuttingDown,let launcher,launcher.isRunning else{return false}
        return launcher.applyConsequence(id)
    }
    func cancelConsequence(_ id:String?=nil) {launcher?.cancelConsequence(id);recovery.cancel();setup.cancel()}
    var pairingStatus:String? {
        let retained=localPairingStatus?.status(current:launcher)
        return hasRunningLauncher ? (launcher?.pairingStatus ?? retained) : (retained ?? launcher?.pairingStatus)
    }
    var canPairContent:Bool {launcher?.canPairContent == true}
    func beginContentPairing() async {
        guard let launcher,launcher.isRunning,!shuttingDown else{message="ZER0 pairing needs zeroOS to be running.";changed();return}
        do {try await launcher.beginContentPairing()} catch {message="ZER0 pairing could not be opened. Try again."}
        changed()
    }
    func forgetPairedKeys() async {
        let origin=hasRunningLauncher ? launcher : nil
        do {
            if let origin {try await origin.forgetPairedKeys();localPairingStatus=nil;message=origin.pairingStatus ?? "Forget outcome unavailable; do not assume revocation."}
            else {try forgetLocalKeys();message="Forget incomplete. Local keys removed durably. No owned running launcher; server revocation NOT confirmed. Retry Forget when the owned server is available.";localPairingStatus=RetainedForgetGuidance(origin:nil,hadLauncher:false,text:message)}
        } catch {
            message=origin?.pairingStatus ?? "Forget incomplete. Server revocation and local key removal could not be confirmed. Retry Forget after the owned server/storage is available; remembered trust may survive controller restart."
            localPairingStatus=RetainedForgetGuidance(origin:origin,hadLauncher:origin != nil,text:message)
        }
        onChange?()
    }
    /// Freeze the owner for the click before browser preparation suspends.
    func entryForOpen(start:Bool) -> () async -> URL? {
        let owner=launcher,owned=hasRunningLauncher
        return { [weak self] in
            guard let self,self.launcher === owner,self.hasRunningLauncher == owned else{return nil}
            return await self.trustedEntryURL(start:start)
        }
    }
    private func trustedEntryURL(start:Bool) async -> URL? {
        guard canOpenBrowser,!shuttingDown,!Task.isCancelled else{return nil}
        guard let launcher,launcher.isRunning else{return URL(string:"http://127.0.0.1:8080/")!}
        let deadline=now()+10
        while !Task.isCancelled,!shuttingDown,self.launcher === launcher,launcher.isRunning {
            let remaining=deadline-now()
            guard remaining>0 else{break}
            do {
                let url=try await launcher.trustedEntryURL(start:start && canStartFromOpen,timeout:min(5,remaining))
                guard !Task.isCancelled,!shuttingDown,self.launcher === launcher,launcher.isRunning,now()<=deadline else{return nil}
                return url
            } catch {
                guard !Task.isCancelled else{return nil}
                guard let failure=HostEntryRetryableFailure.classify(error) else {
                    Self.openLog.notice("Entry unavailable")
                    return nil
                }
                Self.openLog.notice("Entry unavailable: \(failure.rawValue,privacy:.public)")
                let delay=min(0.25,deadline-now())
                guard delay>0 else{break}
                do {try await pauseBeforeEntryRetry(delay)} catch {return nil}
            }
        }
        if !Task.isCancelled,now()>=deadline {Self.openLog.notice("Entry retry timed out")}
        return nil
    }
    func shutdown(confirmChat:@escaping (ControllerChatShutdown)->Bool={_ in false},confirmUnknown:@escaping ()->Bool={false}) async -> Bool {
        // Stop cancels this confirmation even if later chat observation or an alert declines shutdown.
        launcher?.cancelConsequence(nil)
        recovery.cancel();setup.cancel()
        if let shutdownFlight {return await shutdownFlight.value}
        shuttingDown=true;cancelStart=true
        let task=Task {await settleShutdown(confirmChat:confirmChat,confirmUnknown:confirmUnknown)};shutdownFlight=task
        let settled=await task.value
        shutdownFlight=nil;shuttingDown=false;changed()
        return settled
    }
    private func settleShutdown(confirmChat:(ControllerChatShutdown)->Bool,confirmUnknown:()->Bool) async -> Bool {
        if let startFlight {await startFlight.value}
        guard let launcher else{return true} // Cancelled preflight has no owner to signal.
        guard launcher.isRunning else{
            if launcher.exitCode==20 {presentCleanStartupFailure();changed();return true}
            return launcher.exitCode==0
        }
        if !shutdownRequested {
            var target:ControllerChatShutdown?
            do { target=try await launcher.prepareChatShutdown() }
            catch {
                guard confirmUnknown() else {message="Chat status cannot be verified. Shutdown was not requested.";changed();return false}
                // Existing signal goes only to this controller's retained launcher.
                // It requests ordinary graceful Stop, never a fabricated null observation.
                launcher.requestGracefulStop();shutdownRequested=true
            }
            if !shutdownRequested {
                if let target,!confirmChat(target) {message="Shutdown cancelled. The response continues.";changed();return false}
                do {try await launcher.requestConfirmedStop(target);shutdownRequested=true}
                catch {phase = .uncertain;message="Chat cancellation or shutdown handoff is unconfirmed. No replacement response was targeted. Inspect zeroOS; no force-kill or automatic retry.";changed();return false}
            }
        }
        startedAt=now();phase = .shutdownPending;message="Waiting for the owned launcher's graceful stop, drain and cleanup. OFF is not yet verified.";changed()
        let deadline=now()+shutdownTimeout
        while launcher.isRunning && now()<deadline {await sleep();changed()}
        if !launcher.isRunning && launcher.exitCode==20 {
            presentCleanStartupFailure();changed();return true
        }
        if !launcher.isRunning && launcher.exitCode==0 {
            phase = .shutdownComplete;message="Owned launcher completed its existing cleanup. Current Supervisor availability is a separate observation.";changed();return true
        }
        phase = .uncertain;message="Shutdown settlement is unconfirmed. Keep this controller open and inspect zeroOS. No force-kill or ownership transfer.";changed();return false
    }
}
