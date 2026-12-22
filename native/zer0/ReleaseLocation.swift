import Foundation

enum ViewerReleaseError: Error { case invalidManifest }
/// Viewer configuration only. No backend root, runtime, launcher, helper or serving resources.
struct ReleaseLocation {
    let releaseID: String
    let frontendDigest: String
    init(resources: URL) throws {
        let manifest = resources.appendingPathComponent("zer0-release.json")
        let values = try manifest.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true else { throw ViewerReleaseError.invalidManifest }
        let data = try Data(contentsOf:manifest)
        guard data.count <= 4096, let value = try JSONSerialization.jsonObject(with:data) as? [String:Any],
              Set(value.keys) == ["schema","releaseID","frontendDigest"],
              ConnectionProjection.integer(value["schema"],min:2,max:2) == 2,
              let id=value["releaseID"] as? String, !id.isEmpty, id.count<=80,
              id.allSatisfy({$0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_")}),
              let digest=value["frontendDigest"] as? String, digest.count==64,
              digest.allSatisfy({"0123456789abcdef".contains($0)}) else { throw ViewerReleaseError.invalidManifest }
        releaseID=id;frontendDigest=digest
    }
    @MainActor func frontend() -> FrontendHost { FrontendHost(probe:{ await FrontendHost.observe(digest:frontendDigest) }) }
}
