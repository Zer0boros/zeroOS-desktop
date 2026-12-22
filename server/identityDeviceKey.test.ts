import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {IDENTITY_FORMAT_VERSION} from './identityFormat.js';
import {assertIdentityFormatSupported as historicalV5Gate} from './fixtures/identityFormatV5.fixture.js';
import {personalRouteAllowed} from './identity.js';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {registeredAdmissionFixture} from './registeredAdmission.fixture.js';
import {createIdentityRuntime,parseIdentityStore,readIdentityCheckpoint,durableIdentityIO,identityContentProof,type RegisteredAccount,type IdentityRuntimeOptions} from './identity.js';
import {deviceBootstrapMessage,deviceEnrollmentMessage,deviceLoginMessage,deviceRawKey,deviceSPKI,deviceHash,deviceBytes,verifyDeviceSignature,type DeviceKeyAuthority,type DeviceService,type DevicePeer} from './deviceKeyCrypto.js';
import {isDeviceCredential,isDeviceInvitation,parseRemoteIdentity} from './identityRemoteStore.js';
import {browserProofMessage} from '../shared/contracts/identityProof.js';
import {enrollmentStatus,EnrollmentNonces,EnrollmentStatusLimiter} from './enrollmentStatus.js';
import {enrollmentStatusMessage} from '../shared/contracts/enrollmentStatus.js';
import {requiresFreshAuthentication} from './hostEntry.js';
import {readContentLayout} from './contentLayout.js';

const service:DeviceService={serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa'};
const peer:DevicePeer={stableId:'synthetic-device',nodeKey:'nodekey:'+'a'.repeat(64),tag:'tag:zeroos-phone-'+service.serverId};
function key(){const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const spki=pair.publicKey.export({format:'der',type:'spki'}).toString('base64url');return {...pair,spki,raw:deviceRawKey(spki),sign:(message:Uint8Array)=>sign('sha256',message,{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};}
function authority(){const handles=new WeakMap<object,{peer:DevicePeer;live:boolean}>();const issue=(p:DevicePeer=peer)=>{const handle={};const row={peer:{...p},live:true};handles.set(handle,row);return {handle,end:()=>{row.live=false;}};};const owner:DeviceKeyAuthority={service:{...service},authorize(h){const row=h&&typeof h==='object'?handles.get(h):undefined;return row?{...row.peer,valid:()=>row.live}:null;}};return {owner,issue};}
async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 let at=Date.now();const a=authority(),effects:string[]=[];
 const f=await registeredAdmissionFixture(t,undefined,{now:()=>at,deviceKeyAuthority:a.owner,nativeConfirmation:{confirm:async()=>({valid:()=>true}),confirmEffect:async b=>{effects.push(b.effect.target);return {valid:()=>true};}},...extra},['Device account']);
 const account=f.accounts[0].id,legacy=f.client(account);await legacy.enroll();await legacy.login();
 const proofKey=key(),deviceKey=key(),connection=a.issue();
 const bootstrap=(target:'/enroll/begin'|'/login/begin',args:Record<string,string>,k=proofKey)=>{const body=JSON.stringify(Object.fromEntries(Object.entries({...args,kind:'device-key'}).sort(([a],[b])=>a.localeCompare(b))));const p={v:1 as const,serverId:service.serverId,browserKey:k.spki,at,nonce:randomBytes(16).toString('base64url'),body:deviceHash(body)};return {...p,signature:k.sign(deviceBootstrapMessage(service,target,p))};};
 const invite=()=>f.identity.prepareDeviceInvitation(f.admin,account,f.binding);
 const begin=(secret:string,k=proofKey,h:unknown=connection.handle)=>f.identity.beginDeviceEnrollment(h,secret,k.spki,bootstrap('/enroll/begin',{browserKey:k.spki,invitation:secret},k));
 const finish=(c:{id:string;challenge:string},inviteId:string,h:unknown=connection.handle)=>{const signature=deviceKey.sign(deviceEnrollmentMessage({serverId:service.serverId,ceremonyId:c.id,challenge:c.challenge,invitationId:inviteId,publicKeySPKI:deviceKey.spki,proofKey:proofKey.raw}));return {signature,run:()=>f.identity.finishDeviceEnrollment(h,c.id,deviceKey.spki,signature)};};
 const enroll=async()=>{const i=await invite(),c=await begin(i.secret),fin=finish(c,i.id),pending=await fin.run();return {i,c,fin,pending};};
 const approve=async(p:{id:string;readBack:string})=>f.identity.approveRemoteCredential(f.admin,p.id,p.readBack,undefined,account);
 const login=async(id:string,h:unknown=connection.handle)=>{const c=await f.identity.beginDeviceAuthentication(h,id,bootstrap('/login/begin',{credentialId:id}));return f.identity.finishDeviceAuthentication(h,c.id,deviceKey.sign(deviceLoginMessage({...c,credentialId:id})));};
 const envelope=()=>(f.identity.snapshot()!.accounts.find(a=>a.id===account) as RegisteredAccount).remote;
 return {...f,get identity(){return f.identity;},account,legacy,proofKey,deviceKey,connection,a,effects,bootstrap,invite,begin,finish,enroll,approve,login,envelope,now:()=>at,advance:(ms:number)=>{at+=ms;}};
}
async function tree(root:string):Promise<Record<string,string>>{const result:Record<string,string>={};async function walk(dir:string){for(const name of await fs.readdir(dir)){const p=path.join(dir,name),s=await fs.lstat(p);if(s.isDirectory())await walk(p);else result[path.relative(root,p)]=deviceHash(await fs.readFile(p));}}await walk(root);return result;}

test('P3 adds one key to the existing account while legacy access and content stay intact',async t=>{
 const f=await setup(t),before=f.identity.snapshot()!,content=await tree(path.join(f.root,'personal')),old=f.envelope().credentials[0];assert.equal(before.schemaVersion,5);
 const {i,c,fin,pending}=await f.enroll();assert.equal(c.credentialId,pending.id);assert.equal(f.identity.snapshot()!.schemaVersion,6);assert.equal(f.envelope().version,4);
 assert.equal(f.envelope().credentials.length,2);assert.deepEqual(f.envelope().credentials[0],old);assert.deepEqual(await tree(path.join(f.root,'personal')),content);
 const current=f.identity.snapshot()!;assert.deepEqual(current.roles,before.roles);for(const name of ['id','partitionId','revision','lifecycle','hold'] as const)assert.deepEqual((current.accounts[1] as RegisteredAccount)[name],(before.accounts[1] as RegisteredAccount)[name]);
 assert.deepEqual(current.enrolledAuthority,before.enrolledAuthority);assert.notEqual(f.identity.privateAuthority.origin,service.origin);
 await assert.rejects(f.login(pending.id));assert.equal(f.identity.remoteRequestStatus(pending.id),'pending');
 await assert.rejects(f.identity.approveRemoteCredential(f.admin,pending.id,'0'.repeat(64),undefined,f.account));await f.approve(pending);
 assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:f.effects.at(-1)!}),true);
 assert.equal(f.identity.remoteRequestStatus(pending.id),'approved');assert.deepEqual(await fin.run(),pending,'same finish returns exact durable result after approval');
 const session=await f.login(pending.id),ticket=f.identity.admitDeviceRemote(session.token,f.connection.handle)!;assert.ok(ticket);assert.equal(identityContentProof(ticket).principal,f.account);ticket.release();
 assert.equal((await f.legacy.request('GET','/context')).status,200);await f.legacy.login();assert.equal((await f.legacy.request('GET','/context')).status,200);
 assert.equal((f.envelope().invitations.find(x=>x.id===i.id) as {secret?:string}).secret,undefined);
});

test('session and proof lanes reject legacy fallback, foreign peers, forged handles and lost ingress',async t=>{
 const f=await setup(t),{pending}=await f.enroll();await f.approve(pending);const session=await f.login(pending.id);
 assert.equal(f.identity.admitRemote(session.token),null);assert.equal(f.identity.admit(session.token),null);assert.equal(f.identity.admitDeviceRemote(f.legacy.token(),f.connection.handle),null);
 assert.equal(f.identity.admitDeviceRemote(session.token,{}),null);const foreign=f.a.issue({...peer,stableId:'other'});assert.equal(f.identity.admitDeviceRemote(session.token,foreign.handle),null);
 const request={method:'GET',url:service.origin+'/context',contentType:'',filename:''},p={sessionId:session.sessionId,at:f.now(),nonce:randomBytes(16).toString('base64url'),body:deviceHash('')};const encoded=Buffer.from(JSON.stringify({...p,signature:f.proofKey.sign(Buffer.from(browserProofMessage(p,request)))})).toString('base64url');
 assert.equal(f.identity.verifyBrowserRequest(session.token,encoded,request,'content'),false);assert.equal(f.identity.verifyDeviceRequest(session.token,encoded,request,foreign.handle),false);assert.equal(f.identity.verifyDeviceRequest(session.token,encoded,request,f.connection.handle),true);assert.equal(f.identity.verifyDeviceRequest(session.token,encoded,request,f.connection.handle),false,'nonce is one-use');
 const ticket=f.identity.admitDeviceRemote(session.token,f.connection.handle)!;assert.ok(ticket);const scope=identityContentProof(ticket);f.connection.end();assert.equal(ticket.valid(),false);assert.throws(()=>scope.check());ticket.release();
 const reconnect=f.a.issue();const again=f.identity.admitDeviceRemote(session.token,reconnect.handle);assert.ok(again,'same peer reconnect is eligible');again.release();
});

test('bootstrap signs exact canonical arguments, fixed target and trusted service; wrong proof cannot spend invite',async t=>{
 const f=await setup(t),i=await f.invite(),before=f.identity.snapshot(),proof=f.bootstrap('/enroll/begin',{browserKey:f.proofKey.spki,invitation:i.secret});
 await assert.rejects(f.identity.beginDeviceEnrollment(f.connection.handle,randomBytes(32).toString('base64url'),f.proofKey.spki,proof));assert.deepEqual(f.identity.snapshot(),before);
 await assert.rejects(f.identity.beginDeviceEnrollment(f.connection.handle,i.secret,key().spki,proof));assert.deepEqual(f.identity.snapshot(),before);
 await assert.rejects(f.identity.beginDeviceEnrollment({},i.secret,f.proofKey.spki,proof));
 const c=await f.identity.beginDeviceEnrollment(f.connection.handle,i.secret,f.proofKey.spki,proof);assert.ok(c.credentialId);
 await assert.rejects(f.identity.beginDeviceEnrollment(f.connection.handle,i.secret,f.proofKey.spki,proof),'same nonce refuses');
 const repeat=await f.begin(i.secret);assert.deepEqual(repeat,c,'fresh proof recovers the exact resident begin');
});

test('response-loss result is correlated, fixed-deadline and single-publication',async t=>{
 const f=await setup(t),{c,pending,fin}=await f.enroll(),before=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8');
 const p={credentialId:c.credentialId,browserKey:f.proofKey.raw,at:f.now(),nonce:randomBytes(16).toString('base64url')};const header=Buffer.from(JSON.stringify({...p,signature:f.proofKey.sign(Buffer.from(enrollmentStatusMessage(service.origin,p)))})).toString('base64url');
 const status=enrollmentStatus({header,origin:service.origin,now:f.now()},{store:()=>f.identity.snapshot(),limiter:new EnrollmentStatusLimiter(),nonces:new EnrollmentNonces()});assert.equal(status.status,200);assert.equal((status.body as {data:{status:string}}).data.status,'pending');
 assert.deepEqual(await fin.run(),pending);assert.equal(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'),before);
 f.advance(120000);await assert.rejects(fin.run());assert.equal(f.identity.remoteRequestStatus(pending.id),'pending','review is independent of ceremony deadline');f.advance(900000);assert.equal(f.identity.remoteRequestStatus(pending.id),'expired');
});

test('wrong finish signature is consumed, and another account/device cannot substitute the transcript',async t=>{
 const f=await setup(t),i=await f.invite(),c=await f.begin(i.secret),before=f.identity.snapshot();
 await assert.rejects(f.identity.finishDeviceEnrollment(f.connection.handle,c.id,f.deviceKey.spki,f.proofKey.sign(deviceEnrollmentMessage({serverId:service.serverId,ceremonyId:c.id,challenge:c.challenge,invitationId:i.id,publicKeySPKI:f.deviceKey.spki,proofKey:f.proofKey.raw}))));
 assert.deepEqual(f.identity.snapshot(),before);await assert.rejects(f.finish(c,i.id).run());assert.equal(f.envelope().credentials.length,1);
});

test('two simultaneous claims spend only one invitation and reserve one enrollment',async t=>{
 const f=await setup(t),i=await f.invite(),j=await f.invite(),other=key();const results=await Promise.allSettled([f.begin(i.secret),f.begin(j.secret,other)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.envelope().invitations.filter(i=>isDeviceInvitation(i)&&i.state==='spent').length,1);
});

test('fresh Mac denial, cancellation and revoke preserve other device access',async t=>{
 const f=await setup(t),{pending}=await f.enroll(),phone=f.identity.admitRemote(f.legacy.token())!;await assert.rejects(f.identity.approveRemoteCredential(phone,pending.id,pending.readBack,undefined,f.account));phone.release();await f.approve(pending);
 const session=await f.login(pending.id),ticket=f.identity.admitDeviceRemote(session.token,f.connection.handle)!;assert.ok(ticket);
 await f.identity.revokeRemoteCredential(f.admin,pending.id,undefined,f.account);assert.equal(ticket.valid(),false);ticket.release();assert.equal(f.identity.admitDeviceRemote(session.token,f.connection.handle),null);assert.equal((await f.legacy.request('GET','/context')).status,200);
 const row=f.envelope().credentials.find(k=>k.id===pending.id)!;assert.ok(isDeviceCredential(row));assert.equal(row.state,'revoked');assert.equal(row.publicKeySPKI,f.deviceKey.spki);
});

test('clean restart retains public keys and account history but no sessions; fresh login works',async t=>{
 const f=await setup(t),{pending}=await f.enroll();await f.approve(pending);const session=await f.login(pending.id),content=await tree(path.join(f.root,'personal'));await f.restart();assert.equal(f.identity.admitDeviceRemote(session.token,f.connection.handle),null);assert.deepEqual(await tree(path.join(f.root,'personal')),content);
 const next=await f.login(pending.id),ticket=f.identity.admitDeviceRemote(next.token,f.connection.handle)!;assert.ok(ticket);ticket.release();assert.equal(f.identity.snapshot()!.schemaVersion,6);
});

test('restart never resurrects a claimed ceremony and a new auth generation cancels pending review',async t=>{
 const f=await setup(t),{i,c,fin,pending}=await f.enroll();await f.restart();const host=await f.identity.issueHostSession({description:'new synthetic host'});const admin=f.identity.admit(host.token,'admin')!;
 await assert.rejects(f.begin(i.secret));await assert.rejects(fin.run());assert.equal(f.identity.remoteRequestStatus(c.credentialId),'declined');assert.equal(f.envelope().credentials.filter(k=>k.id===pending.id).length,1);admin.release();
});

test('unclean restart preserves the existing unknown-affected hold rule',async t=>{
 const f=await setup(t),{pending}=await f.enroll();await f.approve(pending);
 const reopened=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},remotePreview:true,deviceKeyAuthority:f.a.owner});assert.equal(await reopened.open(),'ready');assert.ok(reopened.snapshot()!.recovery);assert.ok(reopened.snapshot()!.accounts.every(a=>a.hold));assert.equal(reopened.admitDeviceRemote('not-a-token',f.connection.handle),null);await reopened.close({timeoutMs:10});
});

test('capture refuses new P3 mutation, releases cleanly, and current checkpoint/layout readers accept v6',async t=>{
 const f=await setup(t),before=f.identity.snapshot(),fence=await f.identity.beginBackupCapture(f.root);await assert.rejects(f.invite(),/capture/);assert.deepEqual(f.identity.snapshot(),before);fence.release();await f.enroll();const checkpoint=await readIdentityCheckpoint(f.root);assert.equal(checkpoint!.store.schemaVersion,6);assert.equal(readContentLayout(f.root,2).partitions!.length,1);
});

test('required write failure remains latched and cannot be reconciled as a successful finish',async t=>{
 let fail=false;const f=await setup(t,{io:{read:durableIdentityIO.read,write:async(d,b,e)=>{if(fail)throw Error('synthetic required write failure');await durableIdentityIO.write(d,b,e);}}});const i=await f.invite(),c=await f.begin(i.secret),fin=f.finish(c,i.id);fail=true;await assert.rejects(fin.run());assert.match(f.identity.latched??'',/write failed/);await assert.rejects(fin.run());assert.equal(f.envelope().credentials.length,1);
});

test('closed device rows reject wrong key encoding, fake passkey fields and unsupported versions',async t=>{
 const f=await setup(t);await f.enroll();const store=f.identity.snapshot()!,original=JSON.stringify(store),row=(store.accounts[1] as RegisteredAccount).remote.credentials.find(isDeviceCredential)!;
 for(const change of [{publicKeySPKI:f.proofKey.raw},{publicKeySPKI:row.publicKeySPKI+'='},{counter:0},{extra:true},{enrollmentTranscriptHash:'0'.repeat(64)},{browserDigest:'0'.repeat(64)},{tag:'tag:foreign'}]){const bad=JSON.parse(original);Object.assign(bad.accounts[1].remote.credentials.find((c:{kind?:string})=>c.kind==='device-key-v1'),change);assert.throws(()=>parseIdentityStore(JSON.stringify(bad)));}
 for(const schemaVersion of [8,IDENTITY_FORMAT_VERSION]){
  const current=parseIdentityStore(JSON.stringify({...store,schemaVersion}));
  assert.deepEqual((current.accounts[1] as RegisteredAccount).remote,(store.accounts[1] as RegisteredAccount).remote);
 }
 assert.throws(()=>parseIdentityStore(JSON.stringify({...store,schemaVersion:IDENTITY_FORMAT_VERSION+1})),/identity-format-newer/);
 assert.deepEqual(parseRemoteIdentity((store.accounts[1] as RegisteredAccount).remote),(store.accounts[1] as RegisteredAccount).remote);
});

test('absent service composition leaves new methods unavailable while legacy login is usable',async t=>{
 const f=await setup(t,{deviceKeyAuthority:undefined});await assert.rejects(f.invite());assert.equal((await f.legacy.request('GET','/context')).status,200);
});

test('P256 SPKI/raw adapter and raw signature format reject DER, foreign curves and malformed points',()=>{
 const k=key(),message=Buffer.from('synthetic P3 bytes');assert.equal(deviceSPKI(k.raw),k.spki);assert.equal(verifyDeviceSignature(k.spki,k.sign(message),message),true);assert.equal(verifyDeviceSignature(k.spki,sign('sha256',message,k.privateKey).toString('base64url'),message),false);assert.equal(verifyDeviceSignature(k.spki,k.sign(message),Buffer.from('changed')),false);const wrong=generateKeyPairSync('ec',{namedCurve:'secp384r1'}).publicKey.export({format:'der',type:'spki'}).toString('base64url');assert.throws(()=>deviceRawKey(wrong));assert.throws(()=>deviceRawKey(Buffer.alloc(91).toString('base64url')));
});

test('current Python readers accept v6, the frozen v5 gate refuses it, and prior reader contracts stay recognized',async t=>{
 const f=await setup(t);await f.enroll();const bytes=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8');assert.throws(()=>historicalV5Gate(JSON.parse(bytes)),/identity-format-newer/);
 const program="import sys,json,pathlib;sys.path.insert(0,'scripts');import content_layout as c,private_connection as p,restore_promotion as r;root=pathlib.Path(sys.argv[1]);s=json.loads((root/'identity/store.json').read_text());assert c.read_layout(root)['layoutVersion']==2;assert r.identity_evidence(root)[0]['schemaVersion']==6;assert p.enrolled(s) is not None;assert len(c.reader_capability(c.BASE)['readerFingerprint'])==64;print('v6 readers PASS')";
 const output=execFileSync('/usr/bin/python3',['-B','-c',program,f.root],{encoding:'utf8'});assert.match(output,/v6 readers PASS/);assert.equal(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'),bytes);
 const downgrade=JSON.parse(bytes);downgrade.schemaVersion=5;assert.throws(()=>parseIdentityStore(JSON.stringify(downgrade)),/remote-format-version/);
});

test('device context observes current feature grants without modifying roles or ending other sessions',async t=>{
 const f=await setup(t),{pending}=await f.enroll();await f.approve(pending);const session=await f.login(pending.id),ticket=f.identity.admitDeviceRemote(session.token,f.connection.handle)!;assert.ok(ticket);
 const scope=identityContentProof(ticket);assert.equal(personalRouteAllowed(scope,'/projects'),true);
 const row=f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===f.account)!;
 await f.identity.hostManage(f.admin,{action:'set-feature',targetId:f.account,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,feature:'imagine',on:false},f.binding);
 assert.equal(ticket.valid(),true);assert.equal(f.identity.personContext(ticket)!.features.imagine,false);assert.equal(personalRouteAllowed(scope,'/projects'),true);assert.equal(f.identity.personContext(ticket)!.features.chat,true);ticket.release();assert.equal((await f.legacy.request('GET','/context')).status,200);
});

test('P3 secrets and credentials cannot enter the legacy enrollment/login branches',async t=>{
 const f=await setup(t),i=await f.invite(),before=f.identity.snapshot();
 const refused=await f.legacy.request('POST','/enroll/begin',{invitation:i.secret,browserKey:f.legacy.browserKey},false);assert.equal(refused.status,403);assert.deepEqual(f.identity.snapshot(),before);
 const c=await f.begin(i.secret),pending=await f.finish(c,i.id).run();await f.approve(pending);
 assert.equal((await f.legacy.request('POST','/login/begin',{credentialId:pending.id,browserKey:f.legacy.browserKey},false)).status,403);
 const extra=f.client(f.account);await extra.enroll();await extra.login();assert.equal((await extra.request('GET','/context')).status,200);
});

test('mixed retention respects the ordinary cap and preserves existing host-passkey recovery',async t=>{
 const f=await setup(t),{pending}=await f.enroll();await f.approve(pending);for(let n=0;n<14;n++)await f.client(f.account).enroll();assert.equal(f.envelope().credentials.length,16);
 const before=f.identity.snapshot();await assert.rejects(f.invite(),/16/);assert.deepEqual(f.identity.snapshot(),before);
 const revision=()=>{const row=f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===f.account)!;return {targetId:f.account,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision};};
 await f.identity.hostManage(f.admin,{action:'revoke-device',...revision(),credentialId:f.legacy.auth.id},f.binding);
 const invite=(await f.identity.hostManage(f.admin,{action:'invite',...revision()},f.binding)).invitation!;assert.ok(invite);assert.equal(f.envelope().version,4);
 const replacement=f.client(f.account),begun=await replacement.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:replacement.browserKey},false);assert.equal(begun.status,200,begun.text);const c=begun.value.data;replacement.auth.userHandle=c.userHandle;
 const result=await replacement.request('POST','/enroll/finish',{id:c.id,response:replacement.auth.registration(c.challenge)},false);assert.equal(result.status,200,result.text);
 await f.identity.hostManage(f.admin,{action:'approve',...revision(),credentialId:result.value.data.id,readBack:result.value.data.readBack},f.binding);await replacement.login();assert.equal(f.envelope().credentials.length,17);assert.equal(f.envelope().version,4);assert.equal(f.identity.snapshot()!.schemaVersion,6);
 const deviceSession=await f.login(pending.id),ticket=f.identity.admitDeviceRemote(deviceSession.token,f.connection.handle)!;assert.ok(ticket);ticket.release();
});

test('full legacy remote3 refuses ordinary P3 addition without conversion or deleting retained keys',async t=>{
 const f=await setup(t);await f.restart(async file=>{
   const raw=await fs.readFile(file,'utf8'),store=parseIdentityStore(raw),r=(store.accounts[1] as RegisteredAccount).remote,source=r.credentials[0];assert.equal(source.kind,undefined);if(isDeviceCredential(source))throw Error('fixture expects WebAuthn');
   r.credentials=Array.from({length:16},()=>({...source,id:randomBytes(24).toString('base64url'),userHandle:randomBytes(32).toString('base64url'),state:'revoked' as const}));r.version=3;r.invitations=r.invitations.map(i=>({...i,policy:'legacy' as const,codeHash:null,claimedAt:null,browserDigest:null}));parseIdentityStore(JSON.stringify(store));await durableIdentityIO.write(path.dirname(file),JSON.stringify(store)+'\n',raw);
 });
 const host=await f.identity.issueHostSession({description:'synthetic capacity host'}),admin=f.identity.admit(host.token,'admin')!,before=f.identity.snapshot();await assert.rejects(f.identity.prepareDeviceInvitation(admin,f.account,f.binding),/16/);assert.deepEqual(f.identity.snapshot(),before);assert.equal(f.envelope().version,3);assert.equal(f.identity.snapshot()!.schemaVersion,5);admin.release();
});

test('denied native approval and revoked invite never activate a pending device',async t=>{
 let allow=true;const f=await setup(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>allow?{valid:()=>true}:null}}),{i,pending}=await f.enroll();allow=false;const before=f.identity.snapshot();await assert.rejects(f.approve(pending));assert.deepEqual(f.identity.snapshot(),before);allow=true;await f.identity.revokeRemoteInvitation(f.admin,i.id,undefined,f.account);assert.equal(f.identity.remoteRequestStatus(pending.id),'declined');await assert.rejects(f.approve(pending));
});

test('published synthetic P3 transcripts and signatures match fixed independent vectors',async()=>{
 const v=JSON.parse(await fs.readFile(new URL('../shared/contracts/deviceKey.vectors.json',import.meta.url),'utf8')),i=v.inputs;
 for(const name of ['invitationId','ceremonyId','credentialId','nonce'])assert.equal(deviceBytes(i[name],16).length,16,'owner reachable '+name);
 assert.equal(v.enrollBegin.canonicalBody,JSON.stringify({browserKey:i.proofSPKI,invitation:i.invitation,kind:'device-key'}));assert.equal(v.loginBegin.canonicalBody,JSON.stringify({credentialId:i.credentialId,kind:'device-key'}));
 assert.equal(deviceRawKey(i.proofSPKI),i.proofRaw);assert.equal(deviceSPKI(i.proofRaw),i.proofSPKI);
 for(const row of [v.enrollBegin,v.loginBegin]){
  const message=deviceBootstrapMessage(service,row.target,row.proof);assert.equal(message.toString('hex'),row.messageHex);assert.equal(deviceHash(message),row.sha256);assert.equal(deviceHash(row.canonicalBody),row.proof.body);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(row.canonicalBody)).sort(([a],[b])=>a.localeCompare(b)))),row.canonicalBody);
  assert.equal(verifyDeviceSignature(i.proofSPKI,row.signature,message),true);assert.equal(verifyDeviceSignature(i.deviceSPKI,row.signature,message),false);
 }
 const enroll=deviceEnrollmentMessage({serverId:i.serverId,ceremonyId:i.ceremonyId,challenge:i.challenge,invitationId:i.invitationId,publicKeySPKI:i.deviceSPKI,proofKey:i.proofRaw});
 const login=deviceLoginMessage({serverId:i.serverId,id:i.ceremonyId,credentialId:i.credentialId,challenge:i.challenge,nonce:i.nonce});
 for(const [message,row] of [[enroll,v.enrollFinish],[login,v.loginFinish]] as const){assert.equal(message.toString('hex'),row.messageHex);assert.equal(deviceHash(message),row.sha256);assert.equal(verifyDeviceSignature(i.deviceSPKI,row.signature,message),true);assert.equal(verifyDeviceSignature(i.proofSPKI,row.signature,message),false);}
});
