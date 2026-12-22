// RB3 delta-p2 (Rulings 16/20): the server no longer issues the retired 'owner-personal' principal, so the web clients
// accept only a registered person (person_<32 hex>) in the phone /context view and the personal content browser scope.
// Fake ids only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parseContext} from '../personal/ui/capabilityView';
import {createContentBrowserScope,type BrowserContentIdentity} from '../src/lib/zeroos/contentBrowserScope';
const ROOT=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const src=(f:string)=>fs.readFileSync(path.join(ROOT,f),'utf8');
const RETIRED=['owner','personal'].join('-');
const PERSON='person_'+'c'.repeat(32);
const ctx=(principal:string)=>({principal,label:'P',sessionId:'s_abcdefghijkl',repliesAvailable:true});
const ident=(principal:string)=>({principal,storeId:'store',partitionId:'partition',epoch:1,accountRevision:1,sessionId:'session'}) as unknown as BrowserContentIdentity;

test('p2: the phone /context view rejects the retired principal and keeps a registered person',()=>{
 assert.deepEqual(parseContext(ctx(RETIRED)),{ok:false,reason:'unknown-principal'});
 const ok=parseContext(ctx(PERSON));assert.ok(ok.ok);assert.equal(ok.context.principal,PERSON);
});
test('p2: the personal content browser scope refuses the retired principal and opens for a registered person',()=>{
 assert.throws(()=>createContentBrowserScope(ident(RETIRED),()=>true),/Personal browser context unavailable/);
 for(const bad of ['studio','person_short','person_'+'C'.repeat(32),''])assert.throws(()=>createContentBrowserScope(ident(bad),()=>true),/unavailable/,bad);
 assert.match(createContentBrowserScope(ident(PERSON),()=>true).key,/^zeroos-personal-v1:/);
});
test('p2: the client types name only a registered person and the scope uses isRegisteredPrincipal',()=>{
 assert.match(src('personal/ui/capabilityView.ts'),/export type VerifiedContext = \{\n principal: RegisteredPrincipal;\n/);
 const scope=src('src/lib/zeroos/contentBrowserScope.ts');
 assert.match(scope,/principal:RegisteredPrincipal;/);
 assert.match(scope,/if\(!isRegisteredPrincipal\(identity\.principal\)\|\|/);
});
