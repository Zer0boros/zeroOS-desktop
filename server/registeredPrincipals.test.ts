import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {authenticatorFixture} from './webauthn.fixture.js';
import {parseIdentityStore} from './identity.js';
import {readContentLayout,inspectPersonalStores} from './contentLayout.js';

import {registeredFoundation as foundation} from './registeredPrincipals.fixture.js';
test('registered provisioning publishes independently bound empty stores without changing protected content',async t=>{
 const f=await foundation(t),before=await f.store();const own=path.relative(f.root,f.personal),preserved=['conversations/user.json',own+'/conversations/user.json',own+'/projects/index.json']; // ruling 21: no foundation slot
 const bytes=await Promise.all(preserved.map(n=>fs.readFile(path.join(f.root,n))));
 assert.equal(typeof f.runtime.provisionRegisteredAccount,'function','Identity must own explicit registered provisioning');
 const first=await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Same display name',expectedRevision:before.revision});
 const second=await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Same display name',expectedRevision:(await f.store()).revision});
 assert.notEqual(first.id,second.id);assert.notEqual(first.partitionId,second.partitionId);assert.notEqual(first.id,first.partitionId);
 const after=await f.store();assert.equal(after.schemaVersion,before.schemaVersion);assert.equal(after.accounts.length,4);assert.deepEqual(after.accounts.slice(0,2),before.accounts);assert.equal(after.activity.at(-1)?.kind,'account-provisioned');assert.equal(after.activity.at(-1)?.target,second.id);
 for(let n=0;n<preserved.length;n++)assert.deepEqual(await fs.readFile(path.join(f.root,preserved[n])),bytes[n]);
 const layout=readContentLayout(f.root,2);assert.equal(layout.partitions?.length,3);assert.equal((await inspectPersonalStores(layout))?.length,3);
 for(const account of [first,second]){assert.equal(account.lifecycle,'pending-confirmation');const folder=path.join(f.root,'personal',account.partitionId);assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder,'conversations/user.json'),'utf8')).conversations,[]);assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder,'projects/index.json'),'utf8')).projects,[]);}
 assert.equal(f.runtime.admitRemote('invented-token'),null,'registry bytes alone must never admit a session');
});
test('registered parser rejects duplicate identities and independent partition collisions',async t=>{
 const f=await foundation(t);assert.equal(typeof f.runtime.provisionRegisteredAccount,'function');
 await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Synthetic',expectedRevision:(await f.store()).revision});
 const value=await f.store();assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(value)));
 const duplicate=structuredClone(value);duplicate.accounts.push(structuredClone(duplicate.accounts[2]));assert.throws(()=>parseIdentityStore(JSON.stringify(duplicate)),/account|duplicate/i);
 const pathAttack=structuredClone(value);pathAttack.accounts[2].id='../studio' as never;assert.throws(()=>parseIdentityStore(JSON.stringify(pathAttack)));
});
