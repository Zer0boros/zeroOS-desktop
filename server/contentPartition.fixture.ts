// TEST ONLY: no production importer. Real Identity owner on disposable layout2 data.
// Ruling 16: the 'private-personal' content principal is a registered person provisioned by the product provisioner
// (the second Owner account and its passwordless issueSession entry are removed). Its session is minted through the
// runtime's internal issue() here only, standing in for the passkey login the privateListener fixtures exercise.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,generateKeyPairSync} from 'node:crypto';
import {authenticatorFixture} from './webauthn.fixture.js';
import {syntheticNativeConfirmation} from './identity.fixture.js';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
import type {TestContext} from 'node:test';
import {initializeIdentityStore,createIdentityRuntime} from './identity.js';
import {RequiredRootBinding} from './identitySelection.js';
import type {RegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
export async function partitionFixture(t:TestContext,audience:'host-local'|'private-personal'='private-personal') {
 const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-partition-'));
 const root=path.join(top,'root'),config=path.join(top,'config'),foundation=path.join(root,'personal'); // Owner ruling 21: no foundation slot
 await fs.mkdir(foundation,{recursive:true,mode:0o700});await fs.mkdir(config,{mode:0o700});
 await fs.writeFile(path.join(config,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:audience==='host-local'?1:2}),{mode:0o600});
 await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:audience==='host-local'?1:2,createdAt:new Date().toISOString()}),{mode:0o600});
 const identityDirectory=path.join(root,'identity');const store=await initializeIdentityStore(identityDirectory);
 // Test-only shape for the host-local case (no partition exists there).
 const foundationManifest={version:2,kind:'zeroos-content-partition',principal:'',storeId:store.storeId,partitionId:''};
 if(audience==='private-personal'){await fs.writeFile(path.join(root,'.zeroos-root'),'');await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));}
 if(audience==='host-local')await fs.rm(path.join(root,'personal'),{recursive:true});
 // Explicit fixture initialization; shipped code never initializes a partition.
  const stat=await fs.lstat(root);
 const binding=new RequiredRootBinding({mode:'production-required',scope:'preview',home:top,root,configurationDirectory:config,workspaceParent:top,rootIdentity:[stat.dev,stat.ino]});
 const options=(listenerAudience:'host-local'|'private-personal')=>({directory:identityDirectory,listenerAudience,lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},hostEntryAuthority:{authorize:async()=>({admin:true,valid:()=>true})}});
 let personal=foundation,manifest:{version:number;kind:string;principal:string;storeId:string;partitionId:string}=foundationManifest,person:{id:RegisteredPrincipal;partitionId:string}|undefined;
 if(audience==='private-personal'){
  const host=createIdentityRuntime({...options('host-local'),remotePreview:true,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})}});await host.open();const admin=host.admit((await host.issueHostSession({description:'provision'})).token,'admin')!;
  try{
   person=await host.provisionRegisteredAccount(admin,binding,{displayName:'Synthetic Person',expectedRevision:host.snapshot()!.revision}) as {id:RegisteredPrincipal;partitionId:string};
   // Activate the person through its first approved passkey, as the product does (no lifecycle shortcut).
   const k=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=k.publicKey.export({format:'jwk'}),browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');
   const invite=await host.prepareRemoteInvitation(admin,undefined,person.id),c=await host.beginRemoteEnrollment(invite.secret,browserKey);
   const done=await host.finishRemoteEnrollment(c.id,authenticatorFixture(c.userHandle,LEGACY_PRIVATE_AUTHORITY).registration(c.challenge) as never);
   await host.approveRemoteCredential(admin,done.id,done.readBack,undefined,person.id);
  }finally{admin.release();await host.close({timeoutMs:2000});}
  personal=path.join(root,'personal',person.partitionId);
  // Same starting shape as before: text store only; tests that need Projects initialize them explicitly.
  await fs.rm(path.join(personal,'projects'),{recursive:true});manifest=JSON.parse(await fs.readFile(path.join(personal,'partition.json'),'utf8'));
 }
 const runtime=createIdentityRuntime(options(audience));
 await runtime.open();
 const internal=runtime as unknown as {issue(description:string,account:string,admin:boolean,proofValid:()=>boolean):Promise<{token:string;sessionId:string}>};
 const issue=()=>person?internal.issue('synthetic',person.id,false,()=>true):runtime.issueHostSession({description:'synthetic'});
 const session=await issue();const ticket=runtime.admit(session.token)!;
 t.after(async()=>{ticket.release();const closed=await runtime.close({timeoutMs:2000});if(closed==='clean')await fs.rm(top,{recursive:true,force:true});});
 return {top,root,config,personal,manifest,store,binding,runtime,session,ticket,issue,person};
}
