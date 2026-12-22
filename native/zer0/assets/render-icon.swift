import AppKit

// Build-time system SVG rasterization only; no window, app launch, or image acquisition.
let source = CommandLine.arguments[1], output = CommandLine.arguments[2]
let size = CommandLine.arguments.count > 3 ? Int(CommandLine.arguments[3])! : 1024
precondition([16,32,64,128,256,512,1024].contains(size), "Unsupported icon size")
guard let image = NSImage(contentsOfFile: source) else { fatalError("System SVG reader unavailable") }
let rep = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:size,pixelsHigh:size,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
let context = NSGraphicsContext(bitmapImageRep:rep)!
NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = context
image.draw(in:NSRect(x:0,y:0,width:size,height:size),from:.zero,operation:.copy,fraction:1)
NSGraphicsContext.restoreGraphicsState()
try rep.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:output))
print("System SVG render → \(size) PNG")
