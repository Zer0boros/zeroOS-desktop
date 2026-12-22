import Foundation

enum FrontendObservation: Equatable { case compatible, unavailable, incompatible }
private final class FrontendNoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
/// Read-only compatibility. This client has no helper factory, listener or process handle.
@MainActor final class FrontendHost {
    private let probe: () async -> FrontendObservation
    private var flight: Task<FrontendObservation, Never>?
    private var disposed = false
    private(set) var observation = FrontendObservation.unavailable
    var message: String { switch observation {
    case .compatible: return "Compatible zeroOS interface available."
    case .unavailable: return "Waiting for zeroOS. Start zeroOS from its own interface. ZER0 will connect automatically when ready."
    case .incompatible: return "Incompatible zeroOS interface version. Use the matching zeroOS release; no service was changed."
    }}
    init(probe: @escaping () async -> FrontendObservation) { self.probe = probe }
    static func identity(_ data: Data, expectedDigest: String) -> FrontendObservation {
        guard data.count <= 4096, let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(value.keys) == ["service", "protocol", "digest"], value["service"] as? String == "zeroos-static-frontend",
              ConnectionProjection.integer(value["protocol"], min:1, max:1) == 1,
              value["digest"] as? String == expectedDigest else { return .incompatible }
        return .compatible
    }
    static func observe(digest: String) async -> FrontendObservation {
        let config = URLSessionConfiguration.ephemeral; config.httpShouldSetCookies = false; config.urlCache = nil
        config.timeoutIntervalForRequest = 2; config.timeoutIntervalForResource = 2
        let session = URLSession(configuration: config, delegate: FrontendNoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (data, response) = try await session.data(from: URL(string: "http://127.0.0.1:8090/__zeroos_frontend")!)
            guard let response = response as? HTTPURLResponse, response.statusCode == 200 else { return .incompatible }
            return identity(data, expectedDigest: digest)
        } catch let error as URLError {
            return error.code == .cannotConnectToHost || error.code == .timedOut || error.code == .networkConnectionLost ? .unavailable : .incompatible
        } catch { return .unavailable }
    }
    func read() async -> FrontendObservation {
        if disposed { return .unavailable }
        if let flight { return await flight.value }
        let task = Task { await probe() }; flight = task
        let result = await task.value; flight = nil
        if !disposed { observation = result }
        return result
    }
    func ensure() async -> Bool { await read() == .compatible }
    func dispose() { disposed = true; flight?.cancel() }
}

/// Bootstrap observer only. Loaded React owns backend revalidation; hidden windows do not poll.
@MainActor final class FrontendWaitingObserver {
    var onObservation: ((FrontendObservation) -> Void)?
    private let frontend: FrontendHost
    private let intervalNanoseconds: UInt64
    private var loop: Task<Void, Never>?
    private var visible = false, loaded = false, disposed = false, loading = false
    private var epoch = 0
    init(frontend: FrontendHost, intervalNanoseconds: UInt64 = 2_500_000_000) { self.frontend = frontend; self.intervalNanoseconds = intervalNanoseconds }
    func setVisible(_ value: Bool) { visible = value; restart() }
    func documentLoaded() { loaded = true; loading = false; restart() }
    func documentLost() { loaded = false; loading = false; restart() }
    private func restart() {
        epoch += 1; loop?.cancel(); loop = nil
        guard visible, !loaded, !loading, !disposed else { return }
        let version = epoch
        loop = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled && self.epoch == version {
                let observation = await self.frontend.read()
                guard !Task.isCancelled, self.epoch == version, self.visible, !self.loaded, !self.disposed else { return }
                if observation == .compatible { self.loading = true }
                self.onObservation?(observation)
                if self.loading || self.loaded { return }
                try? await Task.sleep(nanoseconds:self.intervalNanoseconds)
            }
        }
    }
    func dispose() { disposed = true; epoch += 1; loop?.cancel(); loop = nil; frontend.dispose() }
}
