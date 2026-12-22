import Foundation

/// Keeps the process awake while observed work is true via `ProcessInfo.beginActivity`.
/// Options match Apple's user-initiated set: idle sleep + sudden termination disabled.
/// No IOPMAssertion — beginActivity covers the B12 keep-awake need.
@MainActor final class DockKeepAwake {
    private var token:NSObjectProtocol?
    private(set) var active=false
    /// Test hook: counts begin/end pairs without asserting ProcessInfo.
    var beginCount=0
    var endCount=0
    private let begin:(ProcessInfo.ActivityOptions,String)->NSObjectProtocol
    private let end:(NSObjectProtocol)->Void
    init(begin:@escaping (ProcessInfo.ActivityOptions,String)->NSObjectProtocol = { options,reason in
            ProcessInfo.processInfo.beginActivity(options:options,reason:reason)
         },
         end:@escaping (NSObjectProtocol)->Void = { token in
            ProcessInfo.processInfo.endActivity(token)
         }) {
        self.begin=begin;self.end=end
    }
    func update(working:Bool) {
        if working {
            guard token==nil else {return}
            token=begin([.idleSystemSleepDisabled,.suddenTerminationDisabled],"ZER0 Coding task in progress")
            active=true;beginCount+=1
        } else if let token {
            end(token);self.token=nil;active=false;endCount+=1
        }
    }
}
