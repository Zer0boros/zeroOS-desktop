// Builder RB3 delta4 (1): the phone's Super comes ONLY from `capabilities.super` on GET /context (and ?activity=user),
// the name agreed with Helper1 for rb3-r3 (not landed yet, so these are fixtures). Missing or non-boolean = false.
// Never inferred from principal, owner-personal, the device or management. Fake names only; no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import type {ManagementContext} from '../shared/contracts/personalManagement';
import * as cap from '../personal/ui/capabilityView';
import {placeAllowed,roleOf} from '../personal/ui/phoneShell';

const MGMT:ManagementContext={version:1,grantRevision:1,actions:['users.list','users.invite','users.approve','users.decline','users.block','users.revoke-sessions','users.cancel']};
const OWNER='person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',PERSON='person_'+'d'.repeat(32);
/** A Helper1 rb3-r3 style /context `data` (fixture). */
const ctx=(principal:string,extra:Record<string,unknown>={})=>({principal,label:'Ada Example',sessionId:'s_'+'B'.repeat(12),repliesAvailable:true,features:{chat:true,projects:true},canPower:false,powerAvailable:false,...extra});
const view=(data:unknown)=>{const r=cap.parseContext(data);assert.ok(r.ok,'parses');const c=r.context;
 return {role:roleOf(c),usersAccess:placeAllowed(c,'users'),telemetry:placeAllowed(c,'telemetry'),listed:cap.deriveCapabilities(c).some(e=>e.id==='management'),management:'management' in c,ignored:r.ignoredFields};};
const SUPER={role:'super',usersAccess:true,telemetry:true,listed:true,management:true},USER={role:'user',usersAccess:false,telemetry:false,listed:false,management:false};
const pick=(v:ReturnType<typeof view>)=>({role:v.role,usersAccess:v.usersAccess,telemetry:v.telemetry,listed:v.listed,management:v.management});

test('rb3 delta4 (1): SUPER_FLAG is exactly capabilities.super (agreed with Helper1 for rb3-r3)',()=>{
 assert.deepEqual(cap.SUPER_FLAG,['capabilities','super']);
 assert.ok(Object.isFrozen(cap.SUPER_FLAG),'not changeable at run time');
});
test('rb3 delta4 (1): capabilities.super true shows Users & Access on any device, the owner-personal context included',()=>{
 for(const principal of [OWNER,PERSON]){
  const v=view(ctx(principal,{management:MGMT,capabilities:{super:true}}));
  assert.deepEqual(pick(v),SUPER,principal);assert.deepEqual(v.ignored,[],principal+': capabilities is a known field');
 }
 // Super is per person: every device of that person gets the same /context, so the same answer on each.
 for(let device=0;device<3;device++)assert.equal(view(ctx(PERSON,{management:MGMT,capabilities:{super:true},sessionId:'s_dev'+device+'xxxxxxxx'})).role,'super');
 // GET /context?activity=user carries the same fields; parseContext is the one reader for both.
 const src=readFileSync(new URL('../personal/main.ts',import.meta.url),'utf8');
 assert.match(src,/client\.read\(userAction\?'\/context\?activity=user':'\/context'\)/);assert.doesNotMatch(src,/parseContext\([^)]*,/,'main.ts uses the default (capabilities.super) reader');
});
test('rb3 delta4 (1): capabilities.super false, missing or not a boolean hides Users & Access, even with management or owner-personal',()=>{
 const cases:[string,Record<string,unknown>][]=[['false',{capabilities:{super:false}}],['capabilities missing',{}],['super missing',{capabilities:{}}],
  ...(['true',1,0,'yes',null,{},[true]] as unknown[]).map(v=>['super='+JSON.stringify(v),{capabilities:{super:v}}] as [string,Record<string,unknown>]),
  ...([true,'super',['super'],null,1] as unknown[]).map(v=>['capabilities='+JSON.stringify(v),{capabilities:v}] as [string,Record<string,unknown>]),
  // Only a plain object counts: an array carrying a `super` key (not JSON, but the parser must not care) grants nothing.
  ['capabilities=array with super key',{capabilities:Object.assign([],{super:true})}]];
 for(const principal of [OWNER,PERSON])for(const [name,extra] of cases)for(const management of [MGMT,undefined]){
  const v=view(ctx(principal,{...extra,...(management?{management}:{})}));
  assert.deepEqual(pick(v),USER,`${principal} ${name} management=${!!management}`);
 }
});
test('rb3 delta4 (1): a stray top-level super field is ignored and grants nothing',()=>{
 for(const principal of [OWNER,PERSON])for(const capabilities of [undefined,{super:false},{}]){
  const v=view(ctx(principal,{management:MGMT,super:true,...(capabilities?{capabilities}:{})}));
  assert.deepEqual(pick(v),USER,`${principal} super:true capabilities=${JSON.stringify(capabilities)}`);assert.ok(v.ignored.includes('super'),'reported as ignored');
 }
 // Other look-alikes grant nothing either.
 for(const extra of [{capabilities:{isSuper:true}},{capabilities:{Super:true}},{management:{...MGMT,super:true}},{role:'super'},{capabilities:{management:true}}]){
  assert.equal(view(ctx(PERSON,{management:MGMT,...extra})).role,'user',JSON.stringify(extra));
 }
});
test('rb3 delta4 (1): the phone shell keeps the verified Super answer when it re-checks the projection',()=>{
 const r=cap.parseContext(ctx(PERSON,{management:MGMT,capabilities:{super:true}}));assert.ok(r.ok);assert.equal(r.context.super,true);
 assert.equal('capabilities' in r.context,false,'only the verified projection is kept');
 const again=cap.parseContext(r.context,'super');assert.ok(again.ok);assert.equal(roleOf(again.context),'super');
 const plain=cap.parseContext(ctx(PERSON,{management:MGMT,capabilities:{super:false}}));assert.ok(plain.ok);
 const re=cap.parseContext(plain.context,'super');assert.ok(re.ok);assert.equal(roleOf(re.context),'user');
});
