import Foundation

enum HostPolicy {
    static let entry = URL(string: "http://127.0.0.1:8090/zer0.html")!
    static let health = URL(string: "http://127.0.0.1:8787/health")!
    static let revalidateScript = "window.dispatchEvent(new Event('zer0:revalidate'))"
    static func navigationAllowed(_ url: URL, mainFrame: Bool) -> Bool {
        mainFrame && url.scheme == "http" && url.host == "127.0.0.1" && url.port == 8090 &&
        url.path == "/zer0.html" && url.user == nil && url.password == nil && url.query == nil
    }
}
enum BackendObservation: Equatable { case available(lifecycle: String), unavailable, unrecognized }
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
/// One-shot public observation plus trusted web presentation; no service custody or commands.
@MainActor final class SessionHost {
    var onChange:(()->Void)?
    private var subscribers:[UUID:()->Void]=[:]
    @discardableResult func subscribe(_ callback:@escaping ()->Void)->UUID {
        let id=UUID();subscribers[id]=callback;return id
    }
    func unsubscribe(_ id:UUID) {subscribers.removeValue(forKey:id)}
    private func notify() {
        onChange?()
        for id in Array(subscribers.keys) {subscribers[id]?()}
    }
    private let probe:() async -> BackendObservation
    private(set) var startup=StartupAttempt()
    private(set) var connectionPresentation:ConnectionProjection?
    private(set) var lastAPI=BackendObservation.unavailable
    private let now:()->Double
    private var flight:Task<Void,Never>?
    init(probe:@escaping () async -> BackendObservation = SessionHost.observeBackend,now:@escaping ()->Double = {ProcessInfo.processInfo.systemUptime}) {self.probe=probe;self.now=now}
    var currentTime:Double {now()}
    var servicesSummary:ServicesSummary {ServicesSummary.make(startup:startup,connection:connectionPresentation,now:now())}
    var startupSummary:String {startup.summary(now())}
    var diagnosticText:String {"Backend endpoint: http://127.0.0.1:8787\nRead-only ZER0 client; zeroOS owns shared services.\n"+(connectionPresentation?.text ?? "Web session and Supervisor: Unknown")}
    func startupValue(frontend:String)->[String:Any] {startup.value(now:now(),frontend:frontend)}
    func presentConnection(_ value:ConnectionProjection?) {connectionPresentation=value;notify()}
    static func observeBackend() async -> BackendObservation {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForRequest = 3
        config.timeoutIntervalForResource = 3
        let session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            var request = URLRequest(url: HostPolicy.health)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            let (data, response) = try await session.data(for: request)
            guard let response = response as? HTTPURLResponse, response.statusCode == 200, data.count <= 65536,
                  let body = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  body["ok"] as? Bool == true, body["service"] as? String == "zeroos-supervisor-api" else { return .unrecognized }
            return .available(lifecycle: body["lifecycle"] as? String ?? "unavailable")
        } catch { return .unavailable }
    }
    func connect() async {
        if let flight {await flight.value;return}
        let task=Task { [weak self] in
            guard let self else{return}
            self.startup.begin("reconnect",now:self.now(),webAttempt:0);self.notify()
            self.lastAPI=await self.probe()
            guard !Task.isCancelled else{return}
            if case .available=self.lastAPI {self.startup.finish(.apiAvailable,now:self.now())} else {self.startup.finish(.uncertain,now:self.now(),code:self.lastAPI == .unrecognized ? .unknownService : .none)};self.notify()
        }
        flight=task;await task.value;flight=nil
    }
    func dispose() {flight?.cancel();flight=nil;subscribers.removeAll()}
}
