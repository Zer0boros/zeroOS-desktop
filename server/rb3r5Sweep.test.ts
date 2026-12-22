// RB3 r5 sweep (AUDITOR-RULINGS-SWEEP A3/A12/A6/A7/A5): server and shared side.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
/** Code only: comment lines (// and block-comment lines) may name the removed path when explaining its removal. */
const code=(p:string)=>src(p).split('\n').filter(l=>!/^\s*(\/\/|\/\*|\*)/.test(l)).map(l=>l.replace(/\/\/.*$/,'')).join('\n');
test('A3: no Owner-phone exclusion remains in the phone device routes or device details',()=>{
  assert.doesNotMatch(code('server/routes/helper2Rb3.ts'),/owner-personal|ownerPhone/);
  assert.doesNotMatch(code('server/deviceDetails.ts').split('function stillKnown')[1]!.split('\n}')[0]!,/owner-personal|store\.remote/);
});
test('A12: stale owner refusal copy and pending-confirmation comments are gone',()=>{
  const s=src('server/identity.ts');
  assert.doesNotMatch(code('server/identity.ts'),/Owner Personal cannot be blocked/);assert.doesNotMatch(s,/PENDING OWNER CONFIRMATION/);
});
test('A6: launchOnStartup is not a Super-editable ordinary setting',async()=>{
  const {ORDINARY_DEFAULTS,MAC_ADMIN_ONLY_SETTINGS,parseChange}=await import('./ordinarySettings.js');
  assert.equal(Object.hasOwn(ORDINARY_DEFAULTS,'launchOnStartup'),false);
  assert.ok((MAC_ADMIN_ONLY_SETTINGS as readonly string[]).includes('launchOnStartup'));
  assert.throws(()=>parseChange({expectedRevision:0,changes:{launchOnStartup:true}}),(e:{status?:number})=>e.status===403);
});
test('A7: the legacy permission status names no Owner/reviewer/operator roles',()=>{
  assert.doesNotMatch(src('server/permissions.ts'),/roles: \["owner"/);assert.match(src('server/permissions.ts'),/roles: \["mac-admin"\]/);
});
test('A5: the model provider has no video capability',()=>{
  assert.doesNotMatch(src('server/modelProvider.ts'),/"video"/);
});
