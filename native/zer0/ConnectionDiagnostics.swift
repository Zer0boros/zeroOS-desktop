import Foundation
import CoreFoundation

/// Closed decoration facts from the existing web observers; never a process or lifecycle owner.
struct ConnectionProjection: Equatable {
    static let lifecycles = ["off","starting","ready","active","stopping","startup_failed","recovery","unknown"]
    static let codes = ["NONE","OFFLINE","UNKNOWN_SERVICE","CONNECTION_ERROR","INVALID_REQUEST","AUTHORITY_DENIED","NOT_FOUND","NOT_ACTIVATED","STALE_VIEW","SOURCE_UNAVAILABLE","WORKSPACE_BLOCKED","LIFECYCLE_UNAVAILABLE","CAPACITY","PROFILE_UNAVAILABLE","OWNER_REVIEW_REQUIRED"]
    let attempt: Int, elapsed: Int
    let status: String, stage: String, backend: String, session: String, lifecycle: String, model: String, product: String, code: String
    let httpStatus: Int?
    static func integer(_ value: Any?, min: Int = 0, max: Int = Int.max) -> Int? {
        guard let n=value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite,
              n.doubleValue >= Double(min), n.doubleValue <= Double(max), n.doubleValue.rounded(.down)==n.doubleValue else { return nil }
        return n.intValue
    }
    init?(_ body: Any) {
        guard let v=body as? [String:Any], Set(v.keys)==["version","attempt","status","stage","backend","session","lifecycle","model","product","code","httpStatus","elapsedSeconds"],
              Self.integer(v["version"],min:1,max:1)==1,let attempt=Self.integer(v["attempt"],max:9007199254740991),let elapsed=Self.integer(v["elapsedSeconds"],max:31536000) else { return nil }
        func field(_ key:String,_ allowed:[String])->String? { guard let s=v[key] as? String,allowed.contains(s) else{return nil};return s }
        guard let status=field("status",["idle","loading","online","offline"]),let stage=field("stage",["idle","health","session","lifecycle","workspaces","complete"]),
              let backend=field("backend",["unknown","available","unavailable","stale"]),let session=field("session",["unknown","pending","verified","failed","stale"]),
              let lifecycle=field("lifecycle",Self.lifecycles),let model=field("model",["unknown","unavailable","observed","stale"]),
              let product=field("product",["unknown","available","not_activated","unavailable","stale"]),let code=field("code",Self.codes) else { return nil }
        let httpStatus=Self.integer(v["httpStatus"],min:100,max:599)
        guard httpStatus != nil || v["httpStatus"] is NSNull,
              status != "online" || (backend=="available" && session=="verified") else { return nil }
        self.attempt=attempt;self.elapsed=elapsed;self.status=status;self.stage=stage;self.backend=backend;self.session=session;self.lifecycle=lifecycle;self.model=model;self.product=product;self.code=code;self.httpStatus=httpStatus
    }
    var text: String { "Last verified API: \(backend)\nSession: \(session)\nSupervisor lifecycle: \(lifecycle)\(status == "online" ? "" : " · Unknown/stale")\nModel residency: \(model) · Coding qualification pending\nProduct read: \(product)\nConnection stage: \(stage) · \(elapsed)s elapsed/terminal duration\nError: \(code) · HTTP \(httpStatus.map(String.init) ?? "Unknown")" }
}
enum StartupPhase:String {case idle,checking,apiAvailable="api_available",connected,uncertain}
enum StartupCode:String {case none="NONE",unknownService="UNKNOWN_SERVICE"}
enum StartupVerified:String {case none,api="api_verified",authenticated="authenticated_lifecycle_read"}
struct StartupStage {let phase:StartupPhase,elapsedSeconds:Int}
struct StartupAttempt {
    private(set) var stages:[StartupStage]=[]
    var phase=StartupPhase.idle,code=StartupCode.none,operation="idle",pending=false
    var startedAt:Double?,finishedAt:Double?,baselineWebAttempt=0
    var verified=StartupVerified.none
    mutating func begin(_ operation:String,now:Double,webAttempt:Int) {self.operation="reconnect";stages=[];phase = .checking;code = .none;pending=true;startedAt=now;finishedAt=nil;baselineWebAttempt=webAttempt;record(.checking,now:now)}
    mutating func finish(_ phase:StartupPhase,now:Double,code:StartupCode = .none) {record(phase,now:now);self.code=code;pending=false;finishedAt=now;verified = phase == .apiAvailable ? .api : phase == .connected ? .authenticated : .none}
    mutating func record(_ phase:StartupPhase,now:Double) {self.phase=phase;if stages.last?.phase != phase && stages.count<8 {stages.append(StartupStage(phase:phase,elapsedSeconds:elapsed(now)))}}
    func elapsed(_ now:Double)->Int {guard let start=startedAt else{return 0};return Int(min(31536000,max(0,((finishedAt ?? now)-start).rounded(.down))))}
    func value(now:Double,frontend:String)->[String:Any] {["version":2,"operation":operation,"phase":phase.rawValue,"pending":pending,"elapsedSeconds":elapsed(now),"code":code.rawValue,"frontend":frontend,"stages":stages.map{["phase":$0.phase.rawValue,"elapsedSeconds":$0.elapsedSeconds] as [String:Any]}]}
    func summary(_ now:Double)->String {"\(ServicesSummary.stage(phase)) · \(elapsed(now))s \(pending ? "elapsed" : "read duration")"}
}
struct ServicesSummary {
    let title:String,detail:String,progress:String?,completion:String?,error:String?
    static func stage(_ phase:StartupPhase)->String {switch phase {case .idle:return "No native read";case .checking:return "Checking local services";case .apiAvailable:return "Backend API verified";case .connected:return "Authenticated connection verified";case .uncertain:return "Connection unverified"}}
    static func operationalTitle(_ lifecycle:String)->String {switch lifecycle {case "ready","active":return "Connected to zeroOS";case "off":return "Waiting for zeroOS to start";case "starting":return "zeroOS starting…";default:return "zeroOS unavailable for normal Coding operations"}}
    static func make(startup:StartupAttempt,connection:ConnectionProjection?,now:Double,frontend:FrontendObservation? = nil)->ServicesSummary {
        if frontend == .incompatible {return ServicesSummary(title:"Incompatible zeroOS interface version",detail:"Use the matching zeroOS release. Your loaded draft is retained.",progress:nil,completion:nil,error:nil)}
        if let c=connection {
            if c.status == "online" {return ServicesSummary(title:operationalTitle(c.lifecycle),detail:"Supervisor \(c.lifecycle.uppercased()) · Backend API available",progress:nil,completion:nil,error:nil)}
            if c.status == "loading" {let stage=["health":"Checking backend API","session":"Authenticating local session","lifecycle":"Verifying Supervisor state","workspaces":"Reading Projects"][c.stage] ?? "Verifying connection";return ServicesSummary(title:"Connecting to zeroOS",detail:c.backend == "available" ? "Backend API available · authentication pending" : "Backend API not yet verified",progress:"\(stage) · \(c.elapsed)s elapsed",completion:nil,error:nil)}
            if c.status == "offline" {return ServicesSummary(title:c.code == "UNKNOWN_SERVICE" ? "Backend endpoint is not zeroOS" : c.backend == "unavailable" ? "Waiting for zeroOS backend" : "Connection unverified",detail:"Supervisor state is unknown or stale.",progress:nil,completion:nil,error:c.code == "AUTHORITY_DENIED" ? "The session ended or needs reconnecting. Choose Reconnect." : c.code == "UNKNOWN_SERVICE" ? "The endpoint did not identify zeroOS. Resolve the local service before reconnecting." : "The connection read failed. Reconnect to verify current availability.")}
        }
        if startup.pending {return ServicesSummary(title:"Connecting to zeroOS",detail:"Readiness and authentication are being verified.",progress:"\(stage(startup.phase)) · \(startup.elapsed(now))s elapsed",completion:nil,error:nil)}
        // A pairing refusal can prevent the page from mounting and sending its first session observation.
        if frontend == .compatible || startup.phase == .apiAvailable {
            return ServicesSummary(title:"ZER0 connection unverified",detail:"Follow any pairing message in ZER0. Otherwise, unlock zeroOS on this computer and choose Reconnect.",progress:nil,completion:nil,error:nil)
        }
        return ServicesSummary(title:"Waiting for zeroOS",detail:"Start zeroOS from its own interface. ZER0 will connect automatically when ready.",progress:nil,completion:nil,error:nil)
    }
}
