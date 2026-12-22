import Foundation

enum DictationPolicy {
    static let locale = "en-US"
    static let provider = "apple-speech-on-device"
    static func validID(_ id: String) -> Bool { id.hasPrefix("dc_") && id.count == 39 && UUID(uuidString: String(id.dropFirst(3))) != nil }
    static func capability(onDevice: Bool, localeSupported: Bool, serviceAvailable: Bool, microphone: String, speech: String) -> [String: Any] {
        let offline = onDevice && localeSupported
        let permission = [microphone,speech].allSatisfy { ["authorized","notDetermined"].contains($0) }
        let available = offline && serviceAvailable && permission
        let reason = !offline ? "Installed offline English (en-US) speech recognition unavailable. No cloud fallback or download." : !permission ? "Microphone or speech permission denied/restricted. Review ZER0 permissions in System Settings." : !serviceAvailable ? "Local speech recognition service unavailable." : [microphone,speech].contains("notDetermined") ? "Permission needed. Click microphone for the normal permission prompt; click again after approval if capture cancels." : "Offline English (en-US) recognition available."
        return ["available":available,"offline":offline,"providerId":provider,"locale":locale,"microphone":microphone,"speech":speech,"reason":reason]
    }
    static func message(_ body: Any, frameURL: URL?, mainFrame: Bool, scheme: String, host: String, port: Int) -> (action: String, id: String?)? {
        guard mainFrame, scheme == "http", host == "127.0.0.1", port == 8090, let url=frameURL, HostPolicy.navigationAllowed(url,mainFrame:true),
              let value=body as? [String:Any], let action=value["action"] as? String else { return nil }
        if action == "capabilities" { return Set(value.keys) == ["action"] ? (action,nil) : nil }
        guard ["begin","finish","cancel"].contains(action), let id=value["captureId"] as? String, validID(id) else { return nil }
        if action == "begin" { guard Set(value.keys) == ["action","captureId","locale"], value["locale"] as? String == locale else { return nil } }
        else { guard Set(value.keys) == ["action","captureId"] else { return nil } }
        return (action,id)
    }
}
struct CaptureGate {
    private(set) var id: String?
    private(set) var generation = 0
    private var partialSequence = 0
    private var retired: [String] = []
    mutating func reserve(_ capture: String) -> Int? {
        guard id == nil, DictationPolicy.validID(capture), !retired.contains(capture) else { return nil }
        generation += 1; partialSequence=0; id=capture; return generation
    }
    func current(_ capture: String, _ version: Int) -> Bool { id == capture && generation == version }
    mutating func partial(_ capture: String, _ version: Int, text: String) -> [String:Any]? {
        guard current(capture,version), text.utf16.count <= 8192 else { return nil }
        partialSequence += 1
        return ["captureId":capture,"text":text,"sequence":partialSequence]
    }
    func wasRetired(_ capture: String) -> Bool { retired.contains(capture) }
    private mutating func remember(_ capture: String) {
        if !retired.contains(capture) { retired.append(capture); if retired.count > 256 { retired.removeFirst() } }
    }
    // A stop may arrive before begin's actor task reserves the identity.
    mutating func cancel(_ capture: String) -> Bool {
        guard DictationPolicy.validID(capture) else { return false }
        if id == capture { retire();return true }
        remember(capture);return false
    }
    mutating func retire() { if let id { remember(id) }; id=nil; generation += 1 }
}
