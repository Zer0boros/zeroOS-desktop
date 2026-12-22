// RB3 delta-clean A5 (Owner Ruling 11): video is not a grant, a capability or a phone action anywhere in the client.
// Text pins (the type unions cannot be observed at run time); fake data only.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const block=(text:string,start:string)=>{const i=text.indexOf(start);assert.ok(i>=0,start);return text.slice(i,text.indexOf(';',i));};
test('A5: GrantId and Capability unions carry no video',()=>{
 const types=src('src/lib/zeroos/types.ts');
 assert.doesNotMatch(block(types,'export type GrantId ='),/video/);
 assert.doesNotMatch(block(types,'export type Capability ='),/video/);
});
test('A5: grant metadata, Users & Access rules and the phone capability model never name video',()=>{
 for(const f of ['src/lib/zeroos/access.ts','src/lib/zeroos/usersAccess.ts','personal/ui/capabilityView.ts','src/components/zeroos/ChatPane.tsx'])
  assert.doesNotMatch(src(f),/video/i,f);
});
test('A5: a stale video grant from an old record is never named',async()=>{
 const {accessSummary}=await import('../src/lib/zeroos/access');
 const user=(grants:string[])=>({status:'active',grants}) as never;
 assert.equal(accessSummary(user(['chat','video'])),'Baseline');
 assert.equal(accessSummary(user(['chat','video','system_view'])),'+ System View');
});
test('A5: a direct video action on the phone is not offered',async()=>{
 const {decideAction}=await import('../personal/ui/capabilityView');
 assert.deepEqual(decideAction('video.generate' as never,[{id:'chat-replies',status:'available'}] as never),{allowed:false,status:'not-offered',message:'This action is not offered here.'});
});
