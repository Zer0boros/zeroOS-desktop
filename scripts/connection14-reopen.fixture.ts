/** Test-only fresh process; never emits synthetic tokens or credentials. */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createIdentityRuntime} from '../server/identity.js';
const [root,sessions]=process.argv.slice(2);
for(const value of [root,sessions])assert.ok(value?.startsWith('/private/tmp/')&&path.resolve(value)===value);
const old=JSON.parse(await fs.readFile(sessions,'utf8')) as {tokens:string[];browserKey:string};
const runtime=createIdentityRuntime({directory:path.join(root,'identity'),listenerAudience:'host-local',remotePreview:true,lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}}});
let proof:Record<string,unknown>|undefined,closed:string|undefined;
try{
 assert.equal(await runtime.open(),'ready');const state=runtime.snapshot()!;
 assert.ok(state.accounts.every(a=>a.hold!==null),'fresh restored owner must impose the recovery hold');
 for(const token of old.tokens)assert.equal(runtime.admitRemote(token),null,'old remote sessions never resume after restore');
 assert.throws(()=>runtime.beginRemoteAuthentication(state.remote!.credentials[0].id,old.browserKey),'hold never silently releases for fresh sign-in');
 proof={state:runtime.state,epoch:state.epoch,held:true,oldSessionsRefused:old.tokens.length,freshSignInHeld:true};
}finally{closed=await runtime.close({timeoutMs:1000});}
// No new auth generation was issued while held: do not invent a clean-close receipt.
assert.equal(closed,'left-open');console.log(JSON.stringify({...proof,closeResult:closed}));
