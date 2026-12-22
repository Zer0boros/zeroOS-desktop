/**
 * c05t L-2: the full remote scope check (selected content layout) must run on anonymous remote sign-in begin. Synthetic fixture only.
 * RB3 r6 B2: the first-enable management-setup cases (R2/R3) are removed with the setup operation itself; B2b restores the R3 re-check
 * for prepareRemoteInvitation without the setup operation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {privateListenerFixture} from './privateListener.fixture.js';
import {assertSelectedContentLayout} from './contentLayout.js';

const FENCE='.zeroos-layout-incomplete.json';
/** Scope double: counts calls, records whether the fence file exists at each call, then runs the real full layout check. */
async function fixture(t:test.TestContext){
 let root='',failAt=0,calls=0,poison=false;const log:{n:number;fenced:boolean}[]=[];
 const scope=()=>{
  if(!root)return;calls++;const fenced=fs.existsSync(`${root}/${FENCE}`);log.push({n:calls,fenced});
  if(poison||calls===failAt)throw Error('c05t synthetic scope refused');
  assertSelectedContentLayout(root,2);
 };
 const f=await privateListenerFixture(t,{assertRemoteScope:scope,previewSessionControls:()=>{}});root=f.root;
 return {f,log,reset(){calls=0;log.length=0;},failAt(n:number){failAt=n;},poison(v:boolean){poison=v;},get calls(){return calls;}};
}
test('c05t L-2 (R5): anonymous remote sign-in begin runs the full scope check',async t=>{
 const h=await fixture(t),f=h.f;await f.enroll();
 const ok=await f.request('POST','/login/begin',{browserKey:f.browserKey});assert.equal(ok.status,200);
 h.poison(true);h.reset();const r=await f.request('POST','/login/begin',{browserKey:f.browserKey});
 assert.notEqual(r.status,200,'scope refusal must refuse anonymous sign-in begin');assert.ok(h.calls>=1,'scope check ran');
});
test('c05t L-2 (R3, rb3-r6): a poisoned scope makes prepareRemoteInvitation refuse with no state change, and the check re-runs every time',async t=>{
 const h=await fixture(t),f=h.f;
 const person=(await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic Phone',expectedRevision:f.identity.snapshot()!.revision})).id;
 h.poison(true);const before=structuredClone(f.identity.snapshot());
 for(let i=0;i<2;i++){h.reset();await assert.rejects(Promise.resolve().then(()=>f.identity.prepareRemoteInvitation(f.admin,undefined,person)),/c05t synthetic scope refused/,'invitation re-checks scope');assert.ok(h.calls>=1,'scope check ran');}
 assert.deepEqual(f.identity.snapshot(),before,'no state change while scope refuses');
 h.poison(false);h.reset();const invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,person);assert.ok(invite.secret,'a clean scope admits the invitation again');assert.ok(h.calls>=1);
});
