import AppKit

@main @MainActor struct DockTests {
    static func main() {
        var checks=0
        func expect(_ value:Bool,_ label:String) {checks+=1;precondition(value,label)}
        // v1 closed schema (existing callers)
        expect(DockActivityPolicy.decode(["version":1,"working":true])?.working==true,"v1 true projection")
        expect(DockActivityPolicy.decode(["version":1,"working":false])?.working==false,"v1 false projection")
        expect(DockActivityPolicy.decode(["version":1,"working":true])?.badge==nil,"v1 has no badge field")
        expect(DockActivityPolicy.decode(["version":1,"working":true])?.notify==nil,"v1 has no notify field")
        for body:Any in [[:], ["version":true,"working":true], ["version":1,"working":1], ["version":1,"working":"true"],
                         ["version":1,"working":true,"command":"start"], ["version":1,"working":true,"badge":1],
                         ["version":3,"working":true]] {
            expect(DockActivityPolicy.decode(body)==nil,"closed decorative schema refuses malformed/command payload")
        }
        // v2: working + optional badge/notify; exact key sets only
        expect(DockActivityPolicy.decode(["version":2,"working":true])?.working==true,"v2 working-only")
        let withBadge=DockActivityPolicy.decode(["version":2,"working":false,"badge":7])
        expect(withBadge?.working==false && withBadge?.badge==7,"v2 badge accepted")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"badge":0])?.badge==0,"badge 0 clears")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"badge":99])?.badge==99,"badge max")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"badge":100])==nil,"badge above cap refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"badge":-1])==nil,"negative badge refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"badge":true])==nil,"bool badge refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"badge":1.5])==nil,"non-int badge refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"extra":1])==nil,"v2 unknown key refused")
        let needs=DockActivityPolicy.decode(["version":2,"working":false,"notify":["kind":"needs_you"]])
        expect(needs?.notify?.kind == .needsYou && needs?.notify?.id==nil,"notify needs_you")
        expect(needs?.notify?.kind.title=="Needs you","Needs you wording")
        let ready=DockActivityPolicy.decode(["version":2,"working":false,"notify":["kind":"ready","id":"task-1"]])
        expect(ready?.notify?.kind == .ready && ready?.notify?.id=="task-1","notify ready with id")
        expect(ready?.notify?.kind.title=="Ready to review","Ready wording")
        let failed=DockActivityPolicy.decode(["version":2,"working":false,"notify":["kind":"failed"]])
        expect(failed?.notify?.kind.title=="Failed","Failed wording")
        for kind in ["working","queued","applied","stopped","Needs you","READY"] {
            expect(DockActivityPolicy.decode(["version":2,"working":true,"notify":["kind":kind]])==nil,"notify kind allowlist refuses \(kind)")
        }
        expect(DockActivityPolicy.decode(["version":2,"working":true,"notify":["kind":"needs_you","title":"x"]])==nil,"notify extra key refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"notify":["kind":"needs_you","id":""]])==nil,"empty notify id refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"notify":["kind":"needs_you","id":String(repeating:"a",count:65)]])==nil,"long notify id refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"notify":["kind":"needs_you","id":"../etc/passwd"]])==nil,"path-like notify id refused")
        expect(DockActivityPolicy.decode(["version":2,"working":true,"notify":"needs_you"])==nil,"notify must be object")
        expect(DockNotifyKind.allowed==Set(["needs_you","ready","failed"]),"kind allowlist exact")

        let bridge=DockActivityBridge();bridge.setVisible(false);bridge.invalidate()
        expect(!bridge.working && !bridge.documentReady && bridge.badge==0,"absent/invalidated document remains static")
        // Keep-awake follows working observation
        var began=0, ended=0
        let awake=DockKeepAwake(begin:{ _,_ in began+=1; return NSObject() }, end:{ _ in ended+=1 })
        awake.update(working:true);expect(awake.active && began==1,"beginActivity while working")
        awake.update(working:true);expect(began==1,"duplicate working does not re-begin")
        awake.update(working:false);expect(!awake.active && ended==1,"endActivity when idle")
        awake.update(working:false);expect(ended==1,"duplicate idle does not re-end")

        // Notifications: allowlist delivery + dedup; denied is a no-op
        let notes=DockNotifications();notes.authorizationOverride=true
        notes.deliver(DockNotifyRequest(kind:.needsYou,id:"a1"))
        expect(notes.lastPostedIdentifier=="needs_you:a1","posts needs_you")
        notes.deliver(DockNotifyRequest(kind:.needsYou,id:"a1"))
        expect(notes.lastSkippedReason=="duplicate","dedup identical kind+id")
        notes.authorizationOverride=false
        notes.deliver(DockNotifyRequest(kind:.failed,id:"b2"))
        expect(notes.lastSkippedReason=="denied" && notes.lastPostedIdentifier=="needs_you:a1","denied is no-op")

        var reduced=false,frames=0
        let dock=DockPresentation(icon:NSImage(size:NSSize(width:128,height:128)),rim:NSImage(size:NSSize(width:128,height:128)),reducedMotion:{reduced},display:{frames+=1})
        dock.update(working:false);expect(!dock.animating && !dock.view.rimVisible,"no idle timer or frozen rim")
        dock.update(working:true);expect(dock.animating,"observed work starts timer")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:0.4))
        expect(frames>0 && dock.view.rimVisible && dock.view.angle>0 && dock.view.angle<180,"actual timer shows and advances approved orbit")
        let activeFrames=frames;dock.apply(appearance:"green")
        expect(dock.appearance=="green" && dock.animating && dock.view.rimVisible && frames==activeFrames+1,"theme change keeps activity and redraws once")
        dock.apply(appearance:"green");expect(frames==activeFrames+1,"unchanged theme does not redraw")
        reduced=true;dock.motionPreferenceChanged();expect(!dock.animating && !dock.view.rimVisible && dock.view.angle==0,"reduced motion restores clean static icon")
        reduced=false;dock.motionPreferenceChanged();expect(dock.animating,"preference resumes only still-observed work")
        dock.update(working:false);expect(!dock.animating && !dock.view.rimVisible && dock.view.angle==0,"terminal/hidden/unverified observation removes rim and stops timer")
        let stoppedFrames=frames;RunLoop.current.run(until:Date(timeIntervalSinceNow:0.3))
        expect(frames==stoppedFrames,"no idle redraws")
        dock.motionPreferenceChanged();expect(!dock.animating && !dock.view.rimVisible,"preference cannot invent work")
        let idleFrames=frames;dock.apply(appearance:"teal");expect(dock.appearance=="teal" && !dock.animating && !dock.view.rimVisible && frames==idleFrames+1,"idle theme change redraws clean base only")
        dock.apply(appearance:"unknown");expect(dock.appearance=="steel","unsupported ID normalizes to Metallic like the UI")
        expect(DockPresentation(icon:NSImage(size:NSSize(width:8,height:8)),rim:NSImage(size:NSSize(width:8,height:8)),appearance:"#fff",reducedMotion:{false},display:{}).appearance=="steel","unsupported initial ID normalizes")
        print("Dock presentation: \(checks) PASS")
    }
}
