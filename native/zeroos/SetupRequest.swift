import Foundation

/// Closed controller proposals. The stopped worker supplies current-root identity;
/// no online session or approval is carried into this request.
enum SetupRequest {
    enum Invalid:Error {case proposal}
    static func rootChange(action:String,destination:String)throws->[String:String] {
        guard ["select","create","adopt","repair","move"].contains(action),
              destination.hasPrefix("/"),!destination.hasPrefix("//"),
              destination.utf8.count<=4096,!destination.contains("\0"),
              !destination.split(separator:"/",omittingEmptySubsequences:false).contains("..") else {throw Invalid.proposal}
        return ["action":action,action=="move" ? "to":"path":destination]
    }
}
