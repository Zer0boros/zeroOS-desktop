import AppKit
import WebKit

/// Actual hidden Details and Copy controls; captures the write without accessing any pasteboard.
@main @MainActor struct DiagnosticCopyTests {
    static func main() async {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let sentinel="PRIVATE /Users/Owner/secret token Bearer\nforged-state"
        let session=SessionHost(probe:{.available(lifecycle:sentinel)},now:{100})
        let themes=ThemePreferences(allowedIDs:["steel"],read:{nil},write:{_ in})
        var copied=""
        let host=WindowHost(session:session,themePreferences:themes,frameAutosaveName:"",writeDiagnosticText:{copied=$0})
        defer { host.dispose();session.dispose() }
        let fields=Dictionary(uniqueKeysWithValues:Mirror(reflecting:host).children.compactMap { item -> (String,Any)? in item.label.map{($0,item.value)} })
        let status=fields["diagnosticStatus"] as! NSTextField
        let details=fields["diagnosticDetails"] as! NSStackView
        let copy=details.arrangedSubviews.compactMap{$0 as? NSButton}.first{$0.title=="Copy Sanitized Diagnostics"}!
        var checks=0
        func expect(_ ok:Bool,_ message:String) { checks += 1;if !ok {print("FAIL: "+message);exit(1)} }
        await session.connect()
        for code in ["NONE","AUTHORITY_DENIED"] {
            let value:[String:Any]=["version":1,"attempt":1,"status":"offline","stage":"session","backend":"stale","session":"failed","lifecycle":"unknown","model":"unknown","product":"unknown","code":code,"httpStatus":403,"elapsedSeconds":4]
            session.presentConnection(ConnectionProjection(value));host.updateStatus()
            let shown=status.attributedStringValue.string
            expect(shown.contains("Independent native observation") && shown.contains("Observed connection stages"),"Details includes actual native observations")
            copy.performClick(nil)
            expect(copied==shown,"Copy must contain exactly the facts shown in Details")
            expect(!copied.contains(sentinel) && !copied.contains("Bearer") && !copied.contains("/Users/"),"Native service text must never enter the report")
            expect(!copied.lowercased().contains("revoked"),"Opaque refusal does not prove revocation")
            var hostile=value;hostile["code"]=sentinel
            expect(ConnectionProjection(hostile)==nil,"Untrusted projection rejected")
        }
        session.presentConnection(nil);host.updateStatus();copy.performClick(nil)
        expect(copied==status.attributedStringValue.string,"Missing web observation copies the displayed Unknown state")
        expect(!host.window.isVisible,"Fixture never opens an application window")
        print("Diagnostic Copy: \(checks) checks PASS; no Owner clipboard, service, credentials or model")
    }
}
