import AppKit

/// Exact skin-b/skin-c tokens from the shared APPEARANCES collection (src/lib/zeroos/appearance.ts,
/// parity-tested). The in-app orb rail uses these mode-independent tokens, so the Dock follows the
/// selected appearance in both light and dark mode. Unknown IDs normalize to Metallic, as in the UI.
struct DockPalette: Equatable {
    static let defaultID="steel"
    /// Approved artwork colors: rim tail, and rim head/glow/tile tint.
    static let source=DockPalette(highlight:0xc2d8ff,accent:0x4d86ff)
    let highlight:UInt32
    let accent:UInt32
    static let appearances:[String:DockPalette]=[
        "steel":DockPalette(highlight:0xffffff,accent:0xe7edf5),"graphite":DockPalette(highlight:0xffffff,accent:0xc8ced8),
        "fog":DockPalette(highlight:0xf4f8fb,accent:0xc5d6e4),"grok":DockPalette(highlight:0xd7e4ff,accent:0x3d74ff),
        "cobalt":DockPalette(highlight:0xf1f4fb,accent:0x9fb2dc),"teal":DockPalette(highlight:0xd8f6f4,accent:0x3ec4bb),
        "boreal":DockPalette(highlight:0xf0f5f6,accent:0x8f9bc9),"green":DockPalette(highlight:0xf4fff8,accent:0x7dffa0),
        "deep":DockPalette(highlight:0xd7f3e4,accent:0x2f9a68),"verdant":DockPalette(highlight:0xeef5f1,accent:0x91b7a6),
        "ember":DockPalette(highlight:0xf5efe8,accent:0xc2a083)]
    static func normalized(_ id:String)->String {appearances[id] == nil ? defaultID : id}
}

/// Recolors the sealed build-time artwork in memory; bundle resources are never written.
enum DockArtwork {
    private static let luma=SIMD3<Double>(0.2126,0.7152,0.0722)
    static func rgb(_ value:UInt32)->SIMD3<Double> {SIMD3(Double(value>>16&0xff),Double(value>>8&0xff),Double(value&0xff))}
    private static func chroma(_ c:SIMD3<Double>)->SIMD3<Double> {c-SIMD3(repeating:(c*luma).sum())}
    /// Per-pixel map over premultiplied sRGB RGBA8; alpha and geometry are unchanged.
    private static func map(_ image:NSImage,_ transform:(SIMD3<Double>,Double)->SIMD3<Double>)->NSImage {
        guard let cg=image.cgImage(forProposedRect:nil,context:nil,hints:nil),let space=CGColorSpace(name:CGColorSpace.sRGB),
              let context=CGContext(data:nil,width:cg.width,height:cg.height,bitsPerComponent:8,bytesPerRow:cg.width*4,space:space,
                bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue),let data=context.data else {return image}
        context.draw(cg,in:CGRect(x:0,y:0,width:cg.width,height:cg.height))
        let p=data.bindMemory(to:UInt8.self,capacity:cg.width*cg.height*4)
        for i in stride(from:0,to:cg.width*cg.height*4,by:4) {
            let a=Double(p[i+3]);guard a>0 else {continue}
            let out=transform(SIMD3(Double(p[i]),Double(p[i+1]),Double(p[i+2])),a)
            for k in 0..<3 {p[i+k]=UInt8(min(max(out[k],0),a).rounded())}
        }
        guard let result=context.makeImage() else {return image}
        return NSImage(cgImage:result,size:image.size)
    }
    /// Luma-preserving chroma transfer: the artwork's blue chroma becomes the theme accent's chroma.
    static func base(_ image:NSImage,_ palette:DockPalette)->NSImage {
        let reference=chroma(rgb(DockPalette.source.accent)),target=chroma(rgb(palette.accent)),scale=1/(reference*reference).sum()
        return map(image) {c,_ in SIMD3(repeating:(c*luma).sum())+target*((chroma(c)*reference).sum()*scale)}
    }
    /// Exact two-stop map: the approved accent→highlight rim becomes skin-c→skin-b.
    static func rim(_ image:NSImage,_ palette:DockPalette)->NSImage {
        let start=rgb(DockPalette.source.accent),span=rgb(DockPalette.source.highlight)-start,length=(span*span).sum()
        let head=rgb(palette.accent),tail=rgb(palette.highlight)
        return map(image) {c,a in
            let t=min(max(((c*(255/a)-start)*span).sum()/length,0),1)
            return (head+(tail-head)*t)*(a/255)
        }
    }
}

@MainActor final class DockOrbView:NSView {
    var icon:NSImage
    var rim:NSImage
    var angle:CGFloat=0
    /// Only actual animation shows the rim; idle, finished and reduced motion show the clean orb.
    var rimVisible=false
    init(icon:NSImage,rim:NSImage) {self.icon=icon;self.rim=rim;super.init(frame:NSRect(x:0,y:0,width:128,height:128))}
    required init?(coder:NSCoder) {nil}
    override func draw(_ dirtyRect:NSRect) {
        icon.draw(in:bounds,from:.zero,operation:.sourceOver,fraction:1)
        guard rimVisible else {return}
        NSGraphicsContext.saveGraphicsState()
        let transform=NSAffineTransform()
        transform.translateX(by:bounds.midX,yBy:bounds.midY)
        transform.rotate(byDegrees:-angle)
        transform.translateX(by:-bounds.midX,yBy:-bounds.midY)
        transform.concat()
        rim.draw(in:bounds,from:.zero,operation:.sourceOver,fraction:1)
        NSGraphicsContext.restoreGraphicsState()
    }
}

/// Owner-approved rotating rim; existing fresh visible-work projection owns activity.
/// One timer while active; none while idle or reduced motion. Colors follow the last accepted
/// ZER0 theme preference; there is no separate theme storage.
@MainActor final class DockPresentation {
    let view:DockOrbView
    private(set) var appearance:String
    private let sourceIcon:NSImage
    private let sourceRim:NSImage
    private var timer:Timer?
    private var observedWorking=false
    private var started:TimeInterval=0
    private let reducedMotion:()->Bool
    private let display:()->Void
    var animating:Bool {timer != nil}
    init(icon:NSImage,rim:NSImage,appearance:String=DockPalette.defaultID,reducedMotion:@escaping ()->Bool,display:@escaping ()->Void) {
        let id=DockPalette.normalized(appearance),palette=DockPalette.appearances[id]!
        sourceIcon=icon;sourceRim=rim;self.appearance=id
        view=DockOrbView(icon:DockArtwork.base(icon,palette),rim:DockArtwork.rim(rim,palette));self.reducedMotion=reducedMotion;self.display=display
    }
    /// Base and rim change together; activity state is unchanged.
    func apply(appearance value:String) {
        let id=DockPalette.normalized(value);guard id != appearance else {return}
        let palette=DockPalette.appearances[id]!
        appearance=id;view.icon=DockArtwork.base(sourceIcon,palette);view.rim=DockArtwork.rim(sourceRim,palette)
        view.needsDisplay=true;display()
    }
    func update(working:Bool) {
        observedWorking=working
        guard working && !reducedMotion() else {stop();return}
        guard timer == nil else {return}
        started=ProcessInfo.processInfo.systemUptime
        let tick=Timer(timeInterval:1.0/24,repeats:true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.paint() }
        }
        tick.tolerance=0.005;timer=tick;RunLoop.main.add(tick,forMode:.common)
    }
    func motionPreferenceChanged() {update(working:observedWorking)}
    private func paint() {
        guard observedWorking && !reducedMotion() else {stop();return}
        view.rimVisible=true
        view.angle=CGFloat(((ProcessInfo.processInfo.systemUptime-started)/2.4).truncatingRemainder(dividingBy:1)*360)
        view.needsDisplay=true;display()
    }
    func stop() {
        timer?.invalidate();timer=nil
        if view.rimVisible || view.angle != 0 {view.rimVisible=false;view.angle=0;view.needsDisplay=true;display()}
    }
}
