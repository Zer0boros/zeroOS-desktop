import AppKit

// L247: the decision that lets zeroOS and ZER0 skip their own "Quit …?" confirmation. Build as main.swift with
// native/zer0/InstallerQuitRequest.swift and native/zeroos/InstallerQuitRequirement.swift. The code-signing check is
// injected: a real installer quit needs the signed issuer (virtual test Mac), so here only the decision and the
// zeroOS requirement text are exercised. ZER0's release requirement is compared in installer-public-update.test.py.
func expect(_ condition: Bool, _ message: String) { if !condition { FileHandle.standardError.write((message + "\n").data(using: .utf8)!); exit(1) } }

let quitClass = AEEventClass(kCoreEventClass), quitID = AEEventID(kAEQuitApplication)
let token = Data(count: MemoryLayout<audit_token_t>.size)
let requirement = InstallerQuitRequest.controllerRequirement(team: "ABCDE12345")
var seen: [(Data, String)] = []
let accept: (Data, String) -> Bool = { token, requirement in seen.append((token, requirement)); return true }
let refuse: (Data, String) -> Bool = { token, requirement in seen.append((token, requirement)); return false }

expect(requirement == "identifier \"local.zeroos.installer.entry\" and anchor apple generic"
       + " and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]"
       + " and certificate leaf[subject.OU] = \"ABCDE12345\"", "the official issuer, Developer ID, zeroOS's own team")
expect(InstallerQuitRequest.isInstallerQuit(eventClass: quitClass, eventID: quitID, senderToken: token, requirement: requirement, sender: accept),
       "a quit from the verified installer skips the confirmation")
expect(seen.count == 1 && seen[0].0 == token && seen[0].1 == requirement, "the sender's own audit token is checked against the app's requirement")
seen = []
expect(!InstallerQuitRequest.isInstallerQuit(eventClass: quitClass, eventID: quitID, senderToken: token, requirement: requirement, sender: refuse),
       "any other sender keeps the confirmation")
expect(seen.count == 1, "the signature is checked once")
seen = []
for (eventClass, eventID) in [(AEEventClass(kCoreEventClass), AEEventID(kAEOpenApplication)), (AEEventClass(kAEMiscStandards), quitID)] {
    expect(!InstallerQuitRequest.isInstallerQuit(eventClass: eventClass, eventID: eventID, senderToken: token, requirement: requirement, sender: accept),
           "only the standard quit request counts")
}
for missing in [nil, Data(), Data(count: MemoryLayout<audit_token_t>.size - 1), Data(count: MemoryLayout<audit_token_t>.size + 1)] {
    expect(!InstallerQuitRequest.isInstallerQuit(eventClass: quitClass, eventID: quitID, senderToken: missing, requirement: requirement, sender: accept),
           "no sender token, no skip")
}
for bad in [nil, "", "abcde12345", "ABCDE1234", "ABCDE123456", "ABCDE\"1234", "ABCDE 1234", "ABCDÉ12345"] as [String?] {
    let none = InstallerQuitRequest.controllerRequirement(team: bad)
    expect(none == nil, "a zeroOS without a plain team has no requirement: \(bad ?? "nil")")
    expect(!InstallerQuitRequest.isInstallerQuit(eventClass: quitClass, eventID: quitID, senderToken: token, requirement: none, sender: accept),
           "no requirement, no skip: \(bad ?? "nil")")
}
expect(!InstallerQuitRequest.isInstallerQuit(eventClass: quitClass, eventID: quitID, senderToken: token, requirement: "", sender: accept),
       "an empty requirement never skips")
expect(seen.isEmpty, "the signature check runs only for a well-formed quit with a sender token and a requirement")
// Outside an Apple Event (a menu Quit or Cmd-Q in the app itself) there is no current event: the confirmation stays.
expect(NSAppleEventManager.shared().currentAppleEvent == nil && !InstallerQuitRequest.current(requirement: requirement), "no event, no skip")
// This test binary is unsigned or ad hoc: it has no team, so zeroOS built like it would keep the confirmation.
expect(InstallerQuitRequest.controllerRequirement() == nil, "an unsigned or ad hoc zeroOS has no requirement")
print("installer-quit-request: 8 checks passed")
