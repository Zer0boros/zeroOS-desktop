/** Disposable selected custody and issued Identity authority; no native SDK/network starts. */
import type test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {custodyFixture} from './p3Custody.fixture.js';
import {createIdentityRuntime,type IdentityRuntimeOptions,type RegisteredAccount} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {p3TestAuthority} from './p3Private.fixture.js';
import {createIdentityRouteHandler} from './routes/identity.js';
export const phoneKey='tskey-auth-SYNTHETIC_ONLY_NOT_A_CREDENTIAL';
export async function phoneIssuerFixture(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={},state:'absent'|'prepared'|'configured'='configured'){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=fn=>{cleanup.push(fn as ()=>unknown);};const f=await custodyFixture(context,state),a=p3TestAuthority();let at=Date.now(),confirms=0;
 const effects:unknown[]=[],control:{confirm?:()=>Promise<void>;denied?:boolean}={};
 const identity=createIdentityRuntime({directory:path.join(f.root,'identity'),remotePreview:true,listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority,deviceKeyAuthority:a.authority,now:()=>at,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async input=>{effects.push(input.effect);confirms++;await control.confirm?.();return control.denied?null:{valid:()=>true};}},...extra});assert.equal(await identity.open(),'ready');
 const host=await identity.issueHostSession({description:'synthetic phone invitation'}),admin=identity.admit(host.token,'admin')!;
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});for(const done of cleanup)await done();});
 const p=await identity.provisionRegisteredAccount(admin,f.binding,{displayName:'Synthetic phone person',expectedRevision:identity.snapshot()!.revision}),account=p.id;
 const publicKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'}),browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(publicKey.x!,'base64url'),Buffer.from(publicKey.y!,'base64url')]).toString('base64url');
 const auth=authenticatorFixture((identity.snapshot()!.accounts.find(row=>row.id===account) as RegisteredAccount).remote.userHandle,identity.privateAuthority),invite=await identity.prepareRemoteInvitation(admin,undefined,account),begin=await identity.beginRemoteEnrollment(invite.secret,browserKey),pending=await identity.finishRemoteEnrollment(begin.id,auth.bind(begin).registration(begin.challenge));await identity.approveRemoteCredential(admin,pending.id,pending.readBack,undefined,account);
 const body=async()=>{const view=await identity.p3SetupView(admin,f.binding),row=identity.hostUsersView(admin,f.binding).people.find(row=>row.id===account)!;return {targetId:account,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,configurationSha256:view.configurationSha256,recordSha256:'recordSha256' in view.custody?view.custody.recordSha256:'0'.repeat(64),authKey:phoneKey,keyUntil:at+60000};};
 return {...f,a,identity,host,admin,account,auth,browserKey,body,effects,control,confirms:()=>confirms,now:()=>at,advance:(ms:number)=>{at+=ms;}};
}
export async function callPhoneIssuer(f:Pick<Awaited<ReturnType<typeof phoneIssuerFixture>>,'identity'|'binding'|'host'>,raw:string,options:{origin?:string;token?:string;query?:string;method?:string;beforeSend?:()=>void;disconnect?:boolean;observe?:(req:IncomingMessage,res:ServerResponse)=>void}={}){
 const req=Object.assign(Readable.from([raw]),{method:options.method??'POST',headers:{origin:options.origin??'http://127.0.0.1:8080',cookie:'zeroos_identity='+(options.token??f.host.token)}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:!!options.disconnect}) as ServerResponse;let status=0,value:ReturnType<typeof JSON.parse>;let sends=0;options.observe?.(req,res);
 await createIdentityRouteHandler(f.identity,f.binding)({req,res,url:new URL('/identity/p3-invitation'+(options.query??''),'http://127.0.0.1:8080'),readJson,sendJson:(_r,s,b)=>{options.beforeSend?.();status=s;value=b;sends++;}});return {status,value,sends};
}
