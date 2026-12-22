// TEST ONLY. Actual stores/Identity; no production importer or account/session issuer.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fullFixture} from './contentLayout.fixture.js';
import {createIdentityRuntime,parseIdentityStore,durableIdentityIO,serializeIdentityStore,type IdentityRuntimeOptions,type IdentityIO,type IdentityTicket} from './identity.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {selectIdentityWriteVersion} from './identityFormat.js';
export async function registeredFoundation(t:Parameters<typeof fullFixture>[0],io?:IdentityIO,beforeOpen?:(root:string)=>Promise<void>,options:Partial<IdentityRuntimeOptions>={}){
 const cleanup:Array<()=>unknown>=[],retire:Array<()=>Promise<unknown>>=[];
 const f=await fullFixture({after:(fn:()=>unknown)=>cleanup.push(fn)} as unknown as Parameters<typeof fullFixture>[0]);
 t.after(async()=>{for(const close of retire.reverse())await close();for(const done of cleanup)await done();});f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 await beforeOpen?.(f.root);
 const runtime=createIdentityRuntime({...options,directory:path.join(f.root,'identity'),io,listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},hostEntryAuthority:{authorize:async()=>({admin:true,valid:()=>true})}});
 await runtime.open();const session=await runtime.issueHostSession({description:'synthetic registered provisioning'}),ticket=runtime.admit(session.token,'admin')!;
 retire.push(async()=>{ticket.release();await runtime.close({timeoutMs:2000});});
 const store=async()=>parseIdentityStore(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));
 return {...f,runtime,ticket,store,retire};
}

/** Explicit synthetic approved-account state. Passkey/approval admission belongs to03/04.
 * Call the existing private issuer only here; no authorization method is mocked. */
export async function admittedRegisteredFoundation(t:Parameters<typeof fullFixture>[0],prepare?:(store:ReturnType<typeof parseIdentityStore>)=>void){
 const f=await registeredFoundation(t);const accounts=[];
 for(const displayName of ['Synthetic A','Synthetic B'])accounts.push(await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName,expectedRevision:(await f.store()).revision}));
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 const canonical=await f.store();for(const a of canonical.accounts.slice(2))a.lifecycle='active';
 const prior=structuredClone(canonical);prepare?.(canonical);canonical.schemaVersion=selectIdentityWriteVersion(prior,canonical); // C08 L1: the write-version rule after prepare
 parseIdentityStore(JSON.stringify(canonical));await durableIdentityIO.write(path.join(f.root,'identity'),serializeIdentityStore(canonical),await fs.readFile(path.join(f.root,'identity/store.json'),'utf8')); // C08-Q18: product writer and encoding
 const options:IdentityRuntimeOptions={directory:path.join(f.root,'identity'),listenerAudience:'private-personal',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}}};
 const runtime=createIdentityRuntime(options);assert.equal(await runtime.open(),'ready');
 const tickets:IdentityTicket[]=[];
 for(const principal of [...(f.person?[f.person.id]:[]),...accounts.map(a=>a.id)] as ContentPrincipal[]){ // Owner ruling 21: the fixture's first registered person replaces the removed foundation-slot ticket
  const session=await (runtime as unknown as {issue(description:string,account:ContentPrincipal,admin:boolean,valid:()=>boolean):Promise<{token:string;sessionId:string}>}).issue('synthetic approved issuer fixture',principal,false,()=>true);
  const ticket=runtime.admitRemote(session.token)!;assert.ok(ticket);tickets.push(ticket);
 }
 f.retire.push(async()=>{for(const ticket of tickets)ticket.release();await runtime.close({timeoutMs:2000});});
 const captureIdentity=async(work:()=>Promise<void>)=>{const fence=await runtime.beginBackupCapture(f.root);try{await fence.wait(work());}finally{fence.release();}};
 return {...f,runtime,options,accounts,tickets,captureIdentity};
}
