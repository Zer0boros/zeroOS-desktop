import Foundation
import Darwin

/// Ephemeral, read-only projection of launcher-authenticated Supervisor status.
struct ControllerStartupSnapshot:Equatable {
    static let names=["Supervisor","System","Critical storage","State integrity","Security","Core services","AI runtime","Main Assistant","Reasoning"]
    static let lifecycles=Set(["off","starting","ready","active","stopping","startup_failed","recovery"])
    struct Stage:Equatable {let name:String,state:String,message:String}
    let sequence:Int,lifecycle:String?,message:String,stages:[Stage]?
    var readyCount:Int {stages?.filter{$0.state == "ready"}.count ?? 0}
    var resolvedCount:Int {stages?.filter{["ready","optional","waiting"].contains($0.state)}.count ?? 0}
    var progress:Double? {stages == nil ? nil : Double(resolvedCount)/Double(Self.names.count)}
    var summary:String {stages == nil ? "Startup stage status unavailable" : "\(readyCount) of 9 ready · \(resolvedCount) of 9 resolved"}
    static func decode(_ data:Data)->Self? {
        guard data.count<=8192,let v=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              Set(v.keys)==["schema","sequence","lifecycle","message","stages"],
              ConnectionProjection.integer(v["schema"],min:1,max:1)==1,
              let seq=ConnectionProjection.integer(v["sequence"],min:1,max:9_007_199_254_740_991),
              let message=v["message"] as? String,message.utf8.count<=512 else{return nil}
        if v["lifecycle"] is NSNull && v["stages"] is NSNull {return Self(sequence:seq,lifecycle:nil,message:message,stages:nil)}
        guard let lifecycle=v["lifecycle"] as? String,lifecycles.contains(lifecycle),
              let rows=v["stages"] as? [[String:Any]],rows.count==names.count else{return nil}
        var stages:[Stage]=[]
        for (i,row) in rows.enumerated() {
            guard Set(row.keys)==["name","state","message"],row["name"] as? String==names[i],
                  let state=row["state"] as? String,["pending","running","ready","optional","waiting","failed"].contains(state),
                  let detail=row["message"] as? String,detail.utf8.count<=512 else{return nil}
            stages.append(Stage(name:names[i],state:state,message:detail))
        }
        return Self(sequence:seq,lifecycle:lifecycle,message:message,stages:stages)
    }
}

/// One background reader independent of the command/reply queue. No writes,
/// HTTP, credentials, permanent error latch or process/lifecycle authority.
final class ControllerStartupReceiver:@unchecked Sendable {
    private let reader:FileHandle,queue=DispatchQueue(label:"zeroos.controller.startup")
    private let source:DispatchSourceRead,lock=NSLock()
    private var bytes=Data(),discarding=false,lastSequence=0
    private var latest:(ControllerStartupSnapshot,Double)?
    private var callback:(()->Void)?,deliveryScheduled=false
    static let freshness:Double=6
    init(reader:FileHandle) {
        self.reader=reader
        _ = fcntl(reader.fileDescriptor,F_SETFL,fcntl(reader.fileDescriptor,F_GETFL)|O_NONBLOCK)
        source=DispatchSource.makeReadSource(fileDescriptor:reader.fileDescriptor,queue:queue)
        source.setEventHandler{[weak self] in self?.drain()}
        source.setCancelHandler{try? reader.close()}
        source.resume()
    }
    deinit {source.cancel()} // Closes only this read descriptor; never signals a process.
    func watch(_ changed:@escaping ()->Void) {lock.lock();callback=changed;lock.unlock()}
    func snapshot(at now:Double)->ControllerStartupSnapshot? {
        lock.lock();defer{lock.unlock()}
        guard let (value,received)=latest,now>=received,now-received<=Self.freshness else{return nil}
        return value
    }
    private func replace(_ value:ControllerStartupSnapshot?) {
        lock.lock();latest=value.map{($0,ProcessInfo.processInfo.systemUptime)}
        let schedule = !deliveryScheduled;deliveryScheduled=true;lock.unlock()
        guard schedule else{return}
        DispatchQueue.main.async{[weak self] in
            guard let self else{return}
            self.lock.lock();self.deliveryScheduled=false;let changed=self.callback;self.lock.unlock()
            changed?()
        }
    }
    private func drain() {
        // Bound work per wake; DispatchSource reawakens if more data remains.
        var chunk=[UInt8](repeating:0,count:8192)
        for _ in 0..<4 {
            let count=Darwin.read(reader.fileDescriptor,&chunk,chunk.count)
            if count==0 {replace(nil);source.cancel();return}
            if count<0 {if errno != EAGAIN && errno != EINTR {replace(nil);source.cancel()};return}
            for byte in chunk.prefix(count) {
                if byte==10 {
                    if !discarding {
                        if let value=ControllerStartupSnapshot.decode(bytes) {
                            if value.sequence>lastSequence {lastSequence=value.sequence;replace(value)}
                        } else {replace(nil)}
                    }
                    bytes.removeAll(keepingCapacity:true);discarding=false
                } else if !discarding {
                    if bytes.count<8192 {bytes.append(byte)} else {bytes.removeAll(keepingCapacity:true);discarding=true;replace(nil)}
                }
            }
        }
    }
}
