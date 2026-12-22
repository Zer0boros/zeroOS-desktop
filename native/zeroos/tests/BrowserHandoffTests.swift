import AppKit
@main struct BrowserHandoffTests {
 @MainActor static func main() async {
  var events:[String]=[];var release:CheckedContinuation<URL,Error>?
  let app=URL(fileURLWithPath:"/synthetic/browser"),entry=URL(string:"http://127.0.0.1:8080/#synthetic")!
  let opener=BrowserHandoff(prepare:{events.append("prepare");return try await withCheckedThrowingContinuation{release=$0}},deliver:{url,browser in precondition(url==entry && browser==app);events.append("deliver")})
  let first=Task{await opener.open{events.append("entry");return entry}}
  while release==nil {await Task.yield()}
  precondition(opener.opening && events==["prepare"],"No private entry minted before browser readiness")
  await opener.open{fatalError("Duplicate pending click must not mint another entry")}
  release!.resume(returning:app);await first.value
  precondition(events==["prepare","entry","deliver"] && !opener.opening && opener.error==nil)
  var minted=false
  let refused=BrowserHandoff(prepare:{throw NSError(domain:"private-url-must-not-leak",code:1)},deliver:{_,_ in fatalError("delivery after preparation failure")})
  await refused.open{minted=true;return entry};precondition(!minted && !refused.opening && refused.error != nil)
  precondition(!refused.error!.contains("private-url"))
  var deliveries=0
  let failed=BrowserHandoff(prepare:{app},deliver:{_,_ in deliveries+=1;throw NSError(domain:"secret-entry",code:2)})
  await failed.open{entry};precondition(deliveries==1 && failed.error != nil && !failed.opening)
  await failed.open{nil}
  precondition(deliveries==1 && failed.error=="zeroOS isn't ready to open yet. Try Open zeroOS again in a moment.","Unavailable entry is visible and never delivers")
  await coldLaunchChecks()
  print("Browser handoff PASS: cold ordering, coalescing, failure privacy, once-only delivery; no browser opened")
 }
 @MainActor static func coldLaunchChecks() async {
  // Removing readiness admits the private entry before late restored windows exist.
  var tick=0;var mintedAt = -1;var delivered=0
  let app=URL(fileURLWithPath:"/synthetic/browser"),entry=URL(string:"http://127.0.0.1:8080/#synthetic")!
  let restoration=BrowserHandoff(prepare:{
   try await BrowserHandoff.waitForColdLaunch(observe:{
    BrowserLaunchObservation(terminated:false,finished:tick>=2,windows:tick<3 ? [] : tick<8 ? [1] : [1,2,3])
   },now:{Double(tick)/10},pause:{tick+=1})
   return app
  },deliver:{_,_ in delivered+=1})
  await restoration.open{mintedAt=tick;return entry}
  precondition(mintedAt>=18 && delivered==1 && restoration.error==nil,"Entry must wait for restored windows, then deliver once")
  // Time accrued while launch is unfinished must not count as stable readiness.
  tick=0
  do {try await BrowserHandoff.waitForColdLaunch(observe:{BrowserLaunchObservation(terminated:false,finished:tick>=20,windows:[1])},now:{Double(tick)/10},pause:{tick+=1})}catch{fatalError("late launch refused")}
  precondition(tick>=30 && tick<35,"A stable second must follow launch completion")
  // Headless/unobservable browsers retain one best-effort delivery after a bounded wait.
  tick=0;mintedAt = -1;delivered=0
  let empty=BrowserHandoff(prepare:{try await BrowserHandoff.waitForColdLaunch(observe:{BrowserLaunchObservation(terminated:false,finished:true,windows:[])},now:{Double(tick)/10},pause:{tick+=1});return app},deliver:{_,_ in delivered+=1})
  await empty.open{mintedAt=tick;return entry}
  precondition(mintedAt>=120 && mintedAt<=121 && delivered==1,"Unobservable windows must not hang or replay")
  tick=0;mintedAt = -1;delivered=0
  let terminated=BrowserHandoff(prepare:{try await BrowserHandoff.waitForColdLaunch(observe:{BrowserLaunchObservation(terminated:tick>=5,finished:true,windows:[1])},now:{Double(tick)/10},pause:{tick+=1});return app},deliver:{_,_ in delivered+=1})
  await terminated.open{mintedAt=tick;return entry}
  precondition(mintedAt == -1 && delivered==0 && terminated.error != nil,"Known termination must refuse before entry minting")
  var entered=false
  let cancelled=Task{ @MainActor in
   let opener=BrowserHandoff(prepare:{app},deliver:{_,_ in fatalError("cancelled delivery")})
   await opener.open{entered=true;return entry}
  }
  cancelled.cancel();await cancelled.value
  precondition(!entered,"Cancellation after preparation must not mint an entry")
  var alive=true;var pendingEntry:CheckedContinuation<URL?,Never>?;var sent=0
  let quitsDuringEntry=BrowserHandoff(prepare:{app},canDeliver:{alive},deliver:{_,_ in sent+=1})
  let opening=Task{await quitsDuringEntry.open{await withCheckedContinuation{pendingEntry=$0}}}
  while pendingEntry==nil {await Task.yield()}
  alive=false;pendingEntry!.resume(returning:entry);await opening.value
  precondition(sent==0 && quitsDuringEntry.error != nil,"Browser exit during entry retrieval must not relaunch it")
  print("Cold readiness PASS: restored windows, late launch, bounded fallback, termination, cancellation")
 }
}
