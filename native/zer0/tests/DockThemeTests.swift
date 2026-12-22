import AppKit

// In-memory theme preference only: never reads/writes Owner defaults or touches the Dock tile.
@main @MainActor struct DockThemeTests {
    static func main() throws {
        var checks=0
        func expect(_ value:@autoclosure ()->Bool,_ message:String) {checks+=1;precondition(value(),message)}
        // Parity with the one real APPEARANCES collection: exact IDs and skin-b/skin-c tokens.
        let source=try String(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]),encoding:.utf8)
        let body=source.components(separatedBy:"export const APPEARANCES =")[1].components(separatedBy:"] as const")[0]+"]"
        let collection=try JSONSerialization.jsonObject(with:Data(body.utf8)) as! [[String:Any]]
        func hex(_ value:Any?)->UInt32? {(value as? String).flatMap {$0.count==7 && $0.hasPrefix("#") ? UInt32($0.dropFirst(),radix:16) : nil}}
        expect(Set(collection.map {$0["id"] as! String})==Set(DockPalette.appearances.keys),"Dock palette covers exactly the supported theme IDs")
        for entry in collection {
            let id=entry["id"] as! String,dark=entry["dark"] as! [String:Any],light=entry["light"] as! [String:Any]
            expect(DockPalette.appearances[id]==DockPalette(highlight:hex(dark["skin-b"])!,accent:hex(dark["skin-c"])!),"\(id): exact skin-b/skin-c tokens")
            expect(light["skin-b"]==nil && light["skin-c"]==nil,"\(id): rail tokens are mode-independent")
        }
        // Existing preference authority drives the Dock: first launch, change, relaunch.
        let ids=Set(DockPalette.appearances.keys)
        var stored:Any?=nil
        let image=NSImage(size:NSSize(width:8,height:8))
        func launch()->(ThemePreferences,DockPresentation) {
            let preferences=ThemePreferences(allowedIDs:ids,read:{stored},write:{stored=$0})
            return (preferences,DockPresentation(icon:image,rim:image,appearance:preferences.current.appearance,reducedMotion:{false},display:{}))
        }
        var (first,dock)=launch()
        expect(dock.appearance=="steel" && stored==nil,"first launch uses the accepted Metallic default without writing")
        first.onChange={dock.apply(appearance:$0.appearance)}
        _=first.accept(["version":1,"mode":"light","appearance":"ember"])
        expect(dock.appearance=="ember","accepted theme change updates the Dock")
        _=first.accept(["version":1,"mode":"dark","appearance":"ember"])
        expect(dock.appearance=="ember","mode change keeps the appearance's Dock colors")
        // Two windows share one key; the Dock follows the last accepted (persisted) preference.
        let second=ThemePreferences(allowedIDs:ids,read:{stored},write:{stored=$0})
        second.onChange={dock.apply(appearance:$0.appearance)}
        _=second.accept(["version":1,"mode":"dark","appearance":"teal"])
        expect(dock.appearance=="teal","second window's later choice wins")
        _=first.accept(["version":1,"mode":"dark","appearance":"cobalt"])
        expect(dock.appearance=="cobalt","first window's later choice wins")
        _=first.accept(["version":1,"mode":"dark","appearance":"unknown"])
        expect(dock.appearance=="cobalt","rejected preference cannot change the Dock")
        (_,dock)=launch()
        expect(dock.appearance=="cobalt","relaunch restores the last accepted theme")
        stored=["version":1,"mode":"dark","appearance":"retired-theme"]
        (_,dock)=launch()
        expect(dock.appearance=="steel","unsupported persisted theme falls back to Metallic")
        print("Dock theme: \(checks) PASS")
    }
}
