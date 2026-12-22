import Foundation

@main struct HostTests {
    @MainActor static func main() async throws {
        var checks=0
        func expect(_ ok: @autoclosure () -> Bool,_ message:String){checks+=1;precondition(ok(),message)}
        expect(HostPolicy.navigationAllowed(URL(string: "http://127.0.0.1:8090/zer0.html")!, mainFrame: true), "trusted entry")
        for u in ["https://example.org/", "file:///tmp/x", "http://localhost:8090/zer0.html", "http://127.0.0.1:8787/session", "http://127.0.0.1:8090/", "http://owner@127.0.0.1:8090/zer0.html", "http://127.0.0.1:8090/zer0.html?next=external"] {
            expect(!HostPolicy.navigationAllowed(URL(string: u)!, mainFrame: true), "reject arbitrary navigation")
        }
        expect(!HostPolicy.navigationAllowed(HostPolicy.entry, mainFrame: false), "no subframe navigation")
        for observation in [BackendObservation.available(lifecycle:"off"),.available(lifecycle:"ready"),.unrecognized,.unavailable] {
            var reads=0
            let host=SessionHost(probe:{reads+=1;return observation})
            await host.connect();expect(reads==1,"one read only");expect(host.lastAPI==observation,"public fact preserved")
            expect(host.connectionPresentation==nil,"public health grants no authenticated connection")
            host.dispose()
        }
        let shared=SessionHost(probe:{ .unavailable })
        var first=0,second=0,legacy=0
        shared.onChange={legacy+=1}
        let one=shared.subscribe{first+=1}
        let two=shared.subscribe{second+=1}
        shared.presentConnection(nil)
        expect(first==1 && second==1 && legacy==1,"Subscriptions fan out alongside legacy callback")
        shared.unsubscribe(one)
        shared.presentConnection(nil)
        expect(first==1 && second==2 && legacy==2,"Detaching one host does not overwrite another")
        shared.unsubscribe(two)
        shared.presentConnection(nil)
        expect(second==2 && legacy==3,"No detached callback")
        shared.dispose()
        // Owner Copy path failure: an identical page projection must not be re-forwarded, or the host's
        // evaluateJavaScript reply re-renders the page and loops, ending every click's user activation.
        let body:[String:Any]=["version":1,"attempt":1,"status":"online","stage":"complete","backend":"available","session":"verified","lifecycle":"ready","model":"observed","product":"available","code":"NONE","httpStatus":200,"elapsedSeconds":0]
        var changed=body;changed["lifecycle"]="active"
        let same=ConnectionProjection(body)!,next=ConnectionProjection(changed)!
        expect(same==ConnectionProjection(body)! && same != next,"Projection equality covers every field")
        var gate=ProjectionGate()
        expect(gate.accept(same),"First projection for a document is forwarded")
        expect(!gate.accept(ConnectionProjection(body)!),"Identical republish is not forwarded")
        expect(gate.accept(next) && !gate.accept(next),"A real change is forwarded once")
        expect(gate.accept(same),"Changing back is a real change")
        gate.reset();expect(gate.accept(same),"A new document receives the current projection again")
        print("Attach-only host: \(checks) assertions PASS; no process or listener.")
    }
}
