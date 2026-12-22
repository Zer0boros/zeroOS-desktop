import Foundation
@main struct SetupCeremonyTests {
 @MainActor static func main() async throws {
  // A render republishes the environment synchronously from onChange.
  // Idle cancellation must not start another render, even before the window exists.
  let idle=IdentitySetup(authenticate:{_ in false},invalidateAuthentication:{})
  var idleChanges=0
  idle.onChange={idleChanges+=1;if idleChanges<3 {idle.environment = .unavailable}}
  idle.environment = .unavailable
  idle.cancel()
  precondition(idleChanges==0,"idle environment/cancel triggered recursive rendering")
  let root=FileManager.default.temporaryDirectory.appendingPathComponent("setup-ceremony-"+UUID().uuidString);try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
  defer {try? FileManager.default.removeItem(at:root)}
  var scenarios=["approve","deny","lock","eof","expired","lost-ack","portable-clean","portable-retained",
                   "portable-number","portable-string","portable-missing","portable-extra","portable-archive-mismatch","portable-bad-count"]
  #if ZEROOS_CODING_PREVIEW
  scenarios += ["coding-valid","coding-duplicate","coding-extra","coding-crossed","coding-bool","coding-unknown","coding-preoffer","coding-success","coding-bad-store"]
  #endif
  for scenario in scenarios {
   let dir=root.appendingPathComponent(scenario);try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
   let worker=dir.appendingPathComponent("worker.py"),effect=dir.appendingPathComponent("effect")
   let program="""
import sys,json,time,pathlib
request=json.loads(sys.stdin.readline())
scenario=pathlib.Path(__file__).parent.name
if scenario=='eof':sys.exit(1)
if scenario=='coding-preoffer':
 print(json.dumps({'kind':'refused','message':'private setup file token'}),flush=True);sys.exit(1)
binding={'operationId':'abcdef00-0000-4000-8000-000000000001','nonce':'a'*43,'expiresAt':time.time()*1000+(-1000 if scenario=='expired' else 120000),'target':{'action':request['action'],'identityAbsent':True,'identityTarget':'synthetic/identity','checkpoint':'synthetic/checkpoint'}}
if scenario.startswith('coding-'):
 binding['target'].update({'scope':'preview','setupLifecycle':{'kind':'coding-preview-first-use','markerAbsent':True}})
if scenario.startswith('portable-'):
 binding['target'].update({'folder':request['folder'],'archive':request['folder']+'/synthetic.zeroosbackup'})
print(json.dumps({'kind':'local-setup-approval','binding':binding,'digest':'b'*64}),flush=True)
reply=sys.stdin.readline()
if not reply:sys.exit(1)
if json.loads(reply)!={'action':'apply','digest':'b'*64,'nonce':'a'*43}:sys.exit(1)
if scenario.startswith('coding-'):
 row={'kind':'coding-first-use-refused','state':'not-started','operationId':binding['operationId'],'approvalDigest':'b'*64,'reason':'reader-unverified','recheckMs':19,'effectMs':4}
 if scenario=='coding-extra':row['path']='private setup file token'
 if scenario=='coding-crossed':row['operationId']='12345678-1234-4234-8234-123456789012'
 if scenario=='coding-bool':row['recheckMs']=True
 if scenario=='coding-unknown':row['reason']='private setup file token'
 if scenario in ('coding-success','coding-bad-store'):
  del row['reason'];row.update({'kind':'result','state':'completed','storeId':binding['operationId'] if scenario=='coding-success' else 'not a UUID','epoch':1})
 text=json.dumps(row,sort_keys=True,separators=(',',':'))
 if scenario=='coding-duplicate':text=text[:-1]+',"reason":"reader-unverified"}'
 print(text,flush=True);sys.exit(0)
pathlib.Path(__file__).with_name('effect').write_text('one approved synthetic effect')
if scenario.endswith('lost-ack'):sys.exit(1)
receipt={'kind':'result','state':'completed','operationId':binding['operationId']}
if scenario.startswith('portable-'):
 receipt.update({'archive':binding['target']['archive'],'recoveryCode':'r'*43})
 if scenario!='portable-missing':
  receipt['privateStageRetained']={'portable-number':1,'portable-string':'true'}.get(scenario,scenario=='portable-retained')
 if scenario=='portable-extra':receipt['extra']=True
 if scenario=='portable-retained':receipt['excludedPaths']={'models':1,'desktop-metadata':2}
 if scenario=='portable-bad-count':receipt['excludedPaths']={'models':True}
 if scenario=='portable-archive-mismatch':receipt['archive']+='-wrong'
print(json.dumps(receipt),flush=True)
"""
   try program.write(to:worker,atomically:true,encoding:.utf8)
   var authentications=0
   let setup=IdentitySetup(authenticate:{_ in authentications+=1;return !scenario.hasSuffix("deny")},invalidateAuthentication:{})
   setup.environment = .foreground
   let portable=scenario.hasPrefix("portable-")
   var codeReceived=false
   setup.onPortableCode={archive,code,retained in
    precondition(archive==dir.path+"/synthetic.zeroosbackup")
    precondition(code==String(repeating:"r",count:43))
    precondition(retained==(scenario=="portable-retained"))
    codeReceived=true
   }
   var notifications=0,locked=false
   setup.onChange={
    notifications+=1
    precondition(notifications<30,"cancel recursively notified the render callback")
    if locked {setup.environment = .unavailable}
    if setup.phase == .awaitingApply {if scenario.hasSuffix("lock") {locked=true;setup.environment = .unavailable}else{setup.apply()}}
   }
   try setup.begin(backend:ControllerRelease.Backend(root:dir,python:URL(fileURLWithPath:"/usr/bin/python3"),launcher:worker),worker:worker,inventory:String(repeating:"c",count:64),checkpoint:dir,operation:portable ? "portable-export" : nil)
   let until=Date().addingTimeInterval(10)
   while setup.running && Date()<until {try await Task.sleep(nanoseconds:1_000_000)}
   precondition(!setup.running,"fixture did not settle")
   precondition(FileManager.default.fileExists(atPath:effect.path)==(portable || ["approve","lost-ack"].contains(scenario)),"unapproved effect")
   if portable {
    let accepted=["portable-clean","portable-retained"].contains(scenario)
    precondition(codeReceived==accepted)
    precondition(setup.disclosure.contains("unencrypted backup data may remain"))
    if accepted {
     precondition(setup.status?.contains("Encrypted portable backup saved")==true)
     precondition((setup.status?.contains("unencrypted backup data remains")==true)==(scenario=="portable-retained"))
     precondition((setup.status?.contains("Finder metadata files (2), model folders (1)")==true)==(scenario=="portable-retained"))
    }else{precondition(setup.status?.contains("unconfirmed")==true)}
   }
   if scenario.hasPrefix("coding-") {
    if scenario=="coding-valid" {precondition(setup.status?.contains("signed reader could not be verified again")==true)}
    else if scenario=="coding-preoffer" {precondition(authentications==0 && setup.status?.contains("could not verify")==true)}
    else if scenario=="coding-success" {precondition(setup.status?.contains("initialized and read back")==true)}
    else {precondition(setup.status?.contains("unconfirmed")==true)}
    precondition(setup.status?.contains("private setup file token")==false)
   }
   if scenario=="approve" {precondition(setup.status?.contains("initialized and read back")==true)}
   if scenario.hasSuffix("lost-ack") {precondition(setup.status?.contains("unconfirmed")==true)}
   if ["eof","expired"].contains(scenario){precondition(authentications==0)}
  }
  print("Setup ceremony: approve, deny, pending lock, EOF, expiry, lost acknowledgement and closed Portable result PASS; injected authentication/private synthetic worker, no GUI")
 }
}
