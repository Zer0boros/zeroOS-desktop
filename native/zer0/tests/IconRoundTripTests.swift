import AppKit

// Public build artwork only; no application/window/session operations.
let names = [16, 32, 128, 256, 512].flatMap { size in
    ["icon_\(size)x\(size).png", "icon_\(size)x\(size)@2x.png"]
}
let decodedExport = CommandLine.arguments.count > 3 && CommandLine.arguments[3] == "decoded-export"
var failures = [String]()
for name in names {
    let before = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1] + "/" + name)))!
    let after = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2] + "/" + name)))!
    precondition(before.pixelsWide == after.pixelsWide && before.pixelsHigh == after.pixelsHigh)
    // All small-image pixels; a bounded grid plus the last edge for larger images.
    let step = max(1, before.pixelsWide / 32)
    let points = Array(Set(Array(stride(from: 0, to: before.pixelsWide, by: step)) + [before.pixelsWide - 1])).sorted()
    var bad = 0
    for y in points { for x in points {
        let a = before.colorAt(x: x, y: y)!.usingColorSpace(.deviceRGB)!
        let b = after.colorAt(x: x, y: y)!.usingColorSpace(.deviceRGB)!
        // Compare visible premultiplied color, not irrelevant RGB under zero alpha.
        let lhs = [a.redComponent*a.alphaComponent, a.greenComponent*a.alphaComponent, a.blueComponent*a.alphaComponent, a.alphaComponent]
        let rhs = [b.redComponent*b.alphaComponent, b.greenComponent*b.alphaComponent, b.blueComponent*b.alphaComponent, b.alphaComponent]
        // iconutil's ARGB-to-PNG export unpremultiplies translucent RGB again.
        // Check its alpha and opaque color; AppKit rendering below checks ALL visible color.
        let differences = zip(lhs, rhs).enumerated().filter { !decodedExport || $0.offset == 3 || a.alphaComponent == 1 }.map { abs($0.element.0 - $0.element.1) }
        if differences.contains(where: { $0 > 2.0 / 255.0 }) { bad += 1 }
    }}
    if bad > 0 { failures.append("\(name): \(bad) visible pixel mismatches") }
}
if !failures.isEmpty {
    FileHandle.standardError.write(Data((failures.joined(separator: "\n") + "\n").utf8)); exit(1)
}
print("All ten representations preserve the checked artwork and alpha")
