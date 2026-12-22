import AppKit
/// Real build-time Dock artwork, synthetic activity only. No SessionHost, WebKit, defaults or Dock tile.
@main @MainActor struct OrbitRenderTests {
 static func main() throws {
  let root=URL(fileURLWithPath:CommandLine.arguments[1]);let out=URL(fileURLWithPath:CommandLine.arguments[2])
  let base=NSImage(contentsOf:root.appendingPathComponent("ZER0-dock-base.png"))!,rim=NSImage(contentsOf:root.appendingPathComponent("ZER0-dock-rim.png"))!
  func bitmap(_ image:NSImage)->NSBitmapImageRep {
   let cg=image.cgImage(forProposedRect:nil,context:nil,hints:nil)!
   let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:cg.width,pixelsHigh:cg.height,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:cg.width*4,bitsPerPixel:32)!
   NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep)
   NSGraphicsContext.current!.cgContext.draw(cg,in:CGRect(x:0,y:0,width:cg.width,height:cg.height));NSGraphicsContext.restoreGraphicsState();return rep
  }
  func raster(_ view:DockOrbView,_ name:String?=nil)throws->NSBitmapImageRep {
   let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:128,pixelsHigh:128,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:512,bitsPerPixel:32)!
   NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep);view.draw(view.bounds);NSGraphicsContext.restoreGraphicsState()
   if let name {try rep.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent(name))};return rep
  }
  func bytes(_ rep:NSBitmapImageRep)->[UInt8] {Array(UnsafeBufferPointer(start:rep.bitmapData!,count:rep.bytesPerRow*rep.pixelsHigh))}
  func diff(_ a:NSBitmapImageRep,_ b:NSBitmapImageRep)->(all:Int,center:Int) {
   let x=bytes(a),y=bytes(b);var all=0,center=0
   // Symbol extent is 13.6×20.4px around the center (≤24.5px); its 26px disc is inside the rim glow.
   for p in 0..<(128*128) where x[p*4..<p*4+4] != y[p*4..<p*4+4] {all+=1;let dx=p%128-64,dy=p/128-64;if dx*dx+dy*dy<=26*26 {center+=1}}
   return (all,center)
  }
  var checks=0
  func expect(_ value:Bool,_ label:String) {checks+=1;precondition(value,label)}
  var log=""
  // Recolor is exact: alpha/geometry unchanged, rim colors on the theme's skin-c→skin-b segment.
  let sourceBase=bitmap(base),sourceRim=bitmap(rim)
  for (id,palette) in DockPalette.appearances.sorted(by:{$0.key<$1.key}) {
   let b=bytes(bitmap(DockArtwork.base(base,palette))),r=bytes(bitmap(DockArtwork.rim(rim,palette))),sb=bytes(sourceBase),sr=bytes(sourceRim)
   var alphaSame=true,offSegment=0,strong=0,nearHead=0,nearTail=0
   let head=DockArtwork.rgb(palette.accent),span=DockArtwork.rgb(palette.highlight)-head
   for p in stride(from:0,to:r.count,by:4) {
    if b[p+3] != sb[p+3] || r[p+3] != sr[p+3] {alphaSame=false}
    let a=Double(r[p+3]);guard a>=200 else {continue};strong+=1
    let c=SIMD3(Double(r[p]),Double(r[p+1]),Double(r[p+2]))*(255/a)
    let t=(span*span).sum()==0 ? 0 : min(max(((c-head)*span).sum()/(span*span).sum(),0),1),d=c-(head+span*t)
    if (d*d).sum().squareRoot()>4 {offSegment+=1}
    if t<0.1 {nearHead+=1};if t>0.9 {nearTail+=1}
   }
   expect(alphaSame,"\(id): recolor preserves alpha and geometry")
   expect(strong>500 && offSegment==0,"\(id): every opaque rim pixel uses the theme's skin-c→skin-b colors")
   expect(nearHead>0 && nearTail>0,"\(id): rim spans head and tail theme tokens")
   log+="\(id): opaque rim pixels=\(strong) offSegment=\(offSegment) head=\(nearHead) tail=\(nearTail)\n"
  }
  // Blue keeps the Owner-approved artwork closely; Metallic removes the blue cast.
  func meanDelta(_ a:[UInt8],_ b:[UInt8])->Double {var sum=0;for i in 0..<a.count where i%4 != 3 {sum+=abs(Int(a[i])-Int(b[i]))};return Double(sum)/Double(a.count/4*3)}
  let blueBase=meanDelta(bytes(bitmap(DockArtwork.base(base,DockPalette.appearances["grok"]!))),bytes(sourceBase))
  let blueRim=meanDelta(bytes(bitmap(DockArtwork.rim(rim,DockPalette.appearances["grok"]!))),bytes(sourceRim))
  expect(blueBase<3 && blueRim<3,"Blue theme stays close to the approved artwork")
  let steel=bytes(bitmap(DockArtwork.base(base,DockPalette.appearances["steel"]!)));var cast=0.0,n=0.0
  for p in stride(from:0,to:steel.count,by:4) where steel[p+3]==255 {cast+=Double(Int(steel[p+2])-Int(steel[p]));n+=1}
  expect(cast/n<3,"Metallic tile has no blue cast")
  log+="blue mean delta base=\(blueBase) rim=\(blueRim); steel mean blue-red=\(cast/n)\n"

  var reduced=false,frames=0
  let dock=DockPresentation(icon:base,rim:rim,appearance:"grok",reducedMotion:{reduced},display:{frames+=1})
  dock.update(working:false);expect(!dock.animating && !dock.view.rimVisible,"idle has no timer or rim")
  let idle=try raster(dock.view,"grok-idle.png")
  let probe=DockOrbView(icon:dock.view.icon,rim:dock.view.rim);probe.rimVisible=true
  let frozen=try raster(probe,"grok-frozen-rim-defect.png")
  expect(diff(idle,frozen).all>100,"idle pixels exclude the rim overlay the old frozen state showed")
  let bare=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:128,pixelsHigh:128,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:512,bitsPerPixel:32)!
  NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:bare);dock.view.icon.draw(in:NSRect(x:0,y:0,width:128,height:128),from:.zero,operation:.sourceOver,fraction:1);NSGraphicsContext.restoreGraphicsState()
  expect(diff(idle,bare).all==0,"idle Dock is exactly the clean themed base")

  dock.update(working:true);RunLoop.current.run(until:Date(timeIntervalSinceNow:0.6))
  expect(dock.animating && dock.view.rimVisible && frames>=8 && dock.view.angle>45 && dock.view.angle<150,"active rim animates")
  let active=try raster(dock.view,"grok-active.png");let moved=diff(idle,active)
  expect(moved.all>100 && moved.center==0,"rim moves while central symbol stays fixed")
  let later=dock.view.angle;RunLoop.current.run(until:Date(timeIntervalSinceNow:0.25))
  let active2=try raster(dock.view);expect(dock.view.angle != later && diff(active,active2).all>50 && diff(active,active2).center==0,"rim keeps rotating")
  log+="grok active: changed=\(moved.all) central=\(moved.center) angle=\(later)\n"

  dock.update(working:false);expect(!dock.animating && !dock.view.rimVisible,"finished work stops and hides rim")
  expect(diff(idle,try raster(dock.view,"grok-finished.png")).all==0,"finished returns to the clean themed base")

  // Theme change while idle and active; reinitialization restores the same pixels.
  dock.apply(appearance:"green");let greenIdle=try raster(dock.view,"green-idle.png")
  expect(diff(idle,greenIdle).all>1000 && !dock.view.rimVisible,"idle base follows theme change without rim")
  let fresh=DockPresentation(icon:base,rim:rim,appearance:"green",reducedMotion:{false},display:{})
  expect(diff(greenIdle,try raster(fresh.view)).all==0,"reinitialized presentation restores the same themed base")
  dock.update(working:true);RunLoop.current.run(until:Date(timeIntervalSinceNow:0.5))
  let greenActive=try raster(dock.view,"green-active.png");expect(diff(greenIdle,greenActive).center==0,"green rim leaves symbol fixed")
  var greenish=0,bluish=0
  let gi=bytes(greenIdle),ga=bytes(greenActive)
  for p in stride(from:0,to:ga.count,by:4) where ga[p..<p+4] != gi[p..<p+4] && Int(ga[p+1])>Int(gi[p+1])+40 {
   if ga[p+1]>ga[p+2] && ga[p+1]>ga[p] {greenish+=1};if ga[p+2]>ga[p+1] {bluish+=1}
  }
  expect(greenish>50 && bluish==0,"active rim uses selected green theme colors")
  dock.apply(appearance:"teal");expect(dock.animating && dock.view.rimVisible,"theme change during work keeps animation")
  log+="green rim pixels greenish=\(greenish) bluish=\(bluish)\n"

  // Reduced Motion: static clean themed icon, no timer, no redraws.
  reduced=true;dock.motionPreferenceChanged();expect(!dock.animating && !dock.view.rimVisible && dock.view.angle==0,"reduced motion stops and hides rim")
  let tealIdle=try raster(dock.view,"teal-reduced.png")
  expect(diff(tealIdle,try raster(DockPresentation(icon:base,rim:rim,appearance:"teal",reducedMotion:{false},display:{}).view)).all==0,"reduced motion shows the clean themed base")
  dock.update(working:true);expect(!dock.animating && !dock.view.rimVisible,"reduced motion refuses animation during work")
  let stoppedFrames=frames;RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15));expect(frames==stoppedFrames,"no redraws while reduced")
  reduced=false;dock.motionPreferenceChanged();expect(dock.animating,"motion resumes for still-observed work")
  dock.update(working:false);expect(!dock.animating && !dock.view.rimVisible && dock.view.angle==0,"stop after resume is clean")

  // Contact sheet for every supported theme: idle (top) and one active frame (bottom).
  let ids=DockPalette.appearances.keys.sorted()
  let sheet=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:128*ids.count,pixelsHigh:256,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
  var tiles:[(NSBitmapImageRep,NSBitmapImageRep)]=[]
  for id in ids {
   let view=DockPresentation(icon:base,rim:rim,appearance:id,reducedMotion:{false},display:{}).view
   let top=try raster(view);view.rimVisible=true;view.angle=60;tiles.append((top,try raster(view)))
  }
  NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:sheet)
  for (i,tile) in tiles.enumerated() {
   tile.0.draw(in:NSRect(x:i*128,y:128,width:128,height:128));tile.1.draw(in:NSRect(x:i*128,y:0,width:128,height:128))
  }
  NSGraphicsContext.restoreGraphicsState()
  try sheet.representation(using:.png,properties:[:])!.write(to:out.appendingPathComponent("all-themes-idle-top-active-bottom.png"))
  log+="contact sheet order: \(ids.joined(separator:","))\n"
  FileHandle.standardError.write(Data(log.utf8))
  print("Dock render: \(checks) PASS")
 }
}
