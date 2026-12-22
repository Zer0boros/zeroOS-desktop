import WebKit

/// Closed message schema; exact trusted ZER0 content main frame only. Narrow signing (which tuples,
/// which session, origin, clock) is enforced by the key helper itself, not here (checklist D3).
/// Page script can only read state, prepare an unbound key, sign helper-accepted tuples and bind once.
/// It cannot clear the key (native Local services only) and cannot drop an existing binding (review 5).
enum PairingKeyPolicy {
    static let maxMessage = 16384
    /// Concurrent page requests in flight; more are refused at once, never queued (no unbounded queue).
    static let maxInFlight = 4
    static func message(_ body: Any, frameURL: URL?, currentURL: URL?, mainFrame: Bool, scheme: String, host: String, port: Int, sameWebView: Bool) -> (action: String, value: String?)? {
        // Structured WKSecurityOrigin (scheme, host, port) + main frame + exact entry for both the frame
        // request URL and the web view URL (MenuPolicy.trusted), same web view.
        guard MenuPolicy.trusted(currentURL: currentURL, frameURL: frameURL, mainFrame: mainFrame, scheme: scheme, host: host, port: port, sameWebView: sameWebView),
              let row = body as? [String: Any], let action = row["action"] as? String else { return nil }
        switch action {
        case "state", "prepare": return Set(row.keys) == ["action"] ? (action, nil) : nil
        case "sign":
            guard Set(row.keys) == ["action", "message"], let m = row["message"] as? String, !m.isEmpty, m.utf8.count <= maxMessage else { return nil }
            return (action, m)
        case "bind":
            guard Set(row.keys) == ["action", "sessionId"], let s = row["sessionId"] as? String, PairingSession.valid(s) else { return nil }
            return (action, s)
        default: return nil
        }
    }
    static let repairText = "This ZER0 pairing key can no longer be used (keychain access was denied or the key belongs to another key helper). Automatic reconnect is paused. Do not retry, clear or disconnect anything; report this message. Never enter your login password for it in a prompt."
    static let helperChangedText = "ZER0's key helper changed since this client was paired, so the old pairing is not used. Automatic reconnect is paused. Do not retry, clear or disconnect anything; report this message."
    static let pairedText = "This ZER0 still holds a pairing that zeroOS no longer accepts, or a new pairing was requested while one is bound. Automatic reconnect is paused. Do not retry, clear or disconnect anything; report this message."
    static func failureText(_ error: Error) -> String {
        switch error as? PairingKeyError {
        case .repairRequired: return repairText
        case .helperChanged: return helperChangedText
        case .alreadyPaired: return pairedText
        default: return "Pairing key storage is unavailable."
        }
    }
    /// Failures the Owner must act on natively (shown outside the page as well).
    static func needsOwner(_ error: Error) -> Bool { [.repairRequired, .helperChanged, .alreadyPaired].contains(error as? PairingKeyError) }
}

@MainActor final class PairingKeyBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    let store: PairingKeyStore
    /// Native presentation of re-pair instructions (WindowHost); page text alone is not trusted to show them.
    var onOwnerAction: ((String) -> Void)?
    private var inFlight = 0
    /// Helper calls block (bounded by the transport timeout), so they run off the main thread, serially.
    private let queue = DispatchQueue(label: "local.zeroos.zer0.pairing-key")
    init(store: PairingKeyStore = PairingKeyStore()) { self.store = store; super.init() }
    /// Native "Clear client pairing" only: nil on success, otherwise a user-facing failure (checklist F3).
    func clear() -> String? {
        let store = self.store
        return queue.sync { do { try store.clear(); return nil } catch { return PairingKeyPolicy.failureText(error) } }
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo, origin = frame.securityOrigin
        guard let webView, let parsed = PairingKeyPolicy.message(message.body, frameURL: frame.request.url, currentURL: webView.url, mainFrame: frame.isMainFrame,
                                                                  scheme: origin.protocol, host: origin.host, port: origin.port, sameWebView: message.webView === webView)
        else { replyHandler(nil, "Pairing key message outside the trusted ZER0 main frame or schema."); return }
        guard inFlight < PairingKeyPolicy.maxInFlight else { replyHandler(nil, "Pairing key is busy."); return }
        inFlight += 1
        let store = self.store
        queue.async {
            var value: Any? = nil, failure: String? = nil, owner: String? = nil
            do {
                switch parsed.action {
                case "state":
                    if let s = try store.state() { var row: [String: Any] = ["publicKey": s.publicKey]; if let id = s.sessionId { row["sessionId"] = id }; value = row } else { value = NSNull() }
                case "prepare": value = ["publicKey": try store.prepare()]
                case "sign": value = ["signature": try store.sign(parsed.value!)]
                case "bind": try store.bind(parsed.value!); value = ["ok": true]
                default: failure = "Unsupported pairing key action."
                }
            } catch {
                value = nil; failure = PairingKeyPolicy.failureText(error)
                if PairingKeyPolicy.needsOwner(error) { owner = failure }
            }
            let reply = value, text = failure, notice = owner
            DispatchQueue.main.async { [weak self] in
                self?.inFlight -= 1
                if let notice { self?.onOwnerAction?(notice) }
                replyHandler(reply, text)
            }
        }
    }
}
