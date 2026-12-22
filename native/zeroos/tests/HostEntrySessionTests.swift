import Foundation
@main struct HostEntrySessionTests {
    @MainActor static func session(_ client:HostEntryClient) -> URLSession? {
        Mirror(reflecting:client).children.first(where:{$0.label == "ownedSession"})?.value as? URLSession
    }
    @MainActor static func main() async throws {
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("unused-synthetic-remembered")
        let keys=RememberedKeys(directory:directory)
        let injected=HostEntryClient(exchange:{_ in preconditionFailure("No network in lifetime test")},remembered:keys)
        precondition(session(injected)==nil,"Injected exchange must not allocate an unused session")
        injected.close()
        for explicitlyClose in [false,true] {
            var client:HostEntryClient?=HostEntryClient(remembered:keys)
            weak var observed=session(client!)
            precondition(observed != nil)
            precondition(observed!.configuration.httpCookieStorage==nil && observed!.configuration.urlCache==nil)
            if explicitlyClose {client!.close();client!.close()}
            client=nil
            for _ in 0..<100 where observed != nil {try await Task.sleep(nanoseconds:10_000_000)}
            precondition(observed==nil,"Closed or deinitialized host must release its session and delegate")
        }
        print("Host entry owned session lifetime: PASS; no requests, files, credentials or authentication")
    }
}
