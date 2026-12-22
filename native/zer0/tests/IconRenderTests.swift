import AppKit
let rep=NSBitmapImageRep(data:try Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1])))!
var lit:[Bool]=[]
for i in 0..<360 {
 let a=Double(i)*Double.pi/180
 let x=Int((512+300*cos(a)).rounded()),y=Int((512+300*sin(a)).rounded())
 let c=rep.colorAt(x:x,y:y)!.usingColorSpace(.deviceRGB)!
 lit.append(c.blueComponent>0.6 && c.redComponent>0.2 && c.blueComponent>c.redComponent)
}
let starts=(0..<360).filter{lit[$0] && !lit[($0+359)%360]}.count
precondition(starts==1,"One contiguous rim segment required")
let count=lit.filter{$0}.count
precondition(count>70 && count<100,"Concept D rim covers about 23 percent of the circle")
precondition(rep.colorAt(x:0,y:0)!.alphaComponent==0,"Transparent outside tile")
print("Native raster: one rim segment, \(count)/360 degrees; transparent corners PASS")
