import Foundation
@main struct DictationTests {
    static func main() {
        var checks=0
        func expect(_ condition: @autoclosure ()->Bool) { checks += 1; precondition(condition()) }
        let id="dc_11111111-1111-4111-8111-111111111111",url=HostPolicy.entry
        func parse(_ body: [String:Any], _ main: Bool=true, _ frame: URL=url, _ scheme: String="http", _ host: String="127.0.0.1", _ port: Int=8090) -> Bool { DictationPolicy.message(body,frameURL:frame,mainFrame:main,scheme:scheme,host:host,port:port) != nil }
        expect(parse(["action":"capabilities"]));expect(parse(["action":"begin","captureId":id,"locale":"en-US"]));expect(parse(["action":"finish","captureId":id]));expect(parse(["action":"cancel","captureId":id]))
        expect(!parse(["action":"begin","captureId":id,"locale":"fr-FR"]));expect(!parse(["action":"capabilities","command":"ls"]));expect(!parse(["action":"submit","captureId":id]));expect(!parse(["action":"cancel","captureId":"foreign"]));expect(!parse(["action":"capabilities"],false));expect(!parse(["action":"capabilities"],true,URL(string:"https://example.org/")!));expect(!parse(["action":"capabilities"],true,url,"http","localhost"));expect(!parse(["action":"capabilities"],true,url,"http","127.0.0.1",8787))
        for permission in ["authorized","notDetermined","denied","restricted","unavailable"] {
            let c=DictationPolicy.capability(onDevice:true,localeSupported:true,serviceAvailable:true,microphone:permission,speech:permission)
            expect(c["available"] as? Bool == ["authorized","notDetermined"].contains(permission));expect(c["offline"] as? Bool == true)
        }
        expect(DictationPolicy.capability(onDevice:false,localeSupported:true,serviceAvailable:true,microphone:"authorized",speech:"authorized")["available"] as? Bool == false)
        expect(DictationPolicy.capability(onDevice:true,localeSupported:false,serviceAvailable:true,microphone:"authorized",speech:"authorized")["available"] as? Bool == false)
        var gate=CaptureGate();let token=gate.reserve(id)!;expect(gate.current(id,token));expect(gate.reserve(id)==nil);gate.retire();expect(!gate.current(id,token));expect(gate.wasRetired(id));expect(gate.reserve(id)==nil)
        let other="dc_22222222-2222-4222-8222-222222222222";let second=gate.reserve(other)!;expect(gate.current(other,second));expect(!gate.current(id,token));gate.retire()
        var live=CaptureGate();let liveVersion=live.reserve(id)!
        expect(live.partial(id,liveVersion,text:"hello")?["sequence"] as? Int == 1)
        expect(live.partial(id,liveVersion,text:"hello world")?["sequence"] as? Int == 2)
        expect(live.partial(other,liveVersion,text:"foreign") == nil)
        expect(live.partial(id,liveVersion,text:String(repeating:"x",count:8193)) == nil)
        live.retire();expect(live.partial(id,liveVersion,text:"late") == nil)
        var cancelledBeforeStart=CaptureGate()
        expect(!cancelledBeforeStart.cancel(id));expect(cancelledBeforeStart.reserve(id) == nil)
        let current=cancelledBeforeStart.reserve(other)!
        expect(!cancelledBeforeStart.cancel(id));expect(cancelledBeforeStart.current(other,current))
        expect(cancelledBeforeStart.cancel(other));expect(!cancelledBeforeStart.current(other,current))
        print("Native dictation policy: \(checks) assertions PASS; no Speech permission, audio or GUI invoked.")
    }
}
