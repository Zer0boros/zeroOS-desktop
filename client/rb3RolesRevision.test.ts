// A 08:07 / Helper1 08:08: every Mac role/feature switch sends the person's rolesRevision (server/identity.ts:1531 set-feature
// keys, :1568 hostSetRole keys for set-super/set-power). Exact key sets, no extras, no `version`. Fake names only.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {HostUsersAccessView} from '../shared/contracts/hostUsersAccess';
import type {ManagedPerson} from '../shared/contracts/personalManagement';
import {createUsersAccessClient,toBoardPerson} from '../src/lib/zeroos/usersAccessClient';
const NOW=1_800_000_000_000,ID='person_'+'d'.repeat(32);
const row={id:ID,name:'Eve Example',accountRevision:3,remoteRevision:4,rolesRevision:9,status:'approved',signedIn:false,invitations:[],pending:[],super:true,canPower:false,canInvite:false} as unknown as ManagedPerson;
const view:HostUsersAccessView={version:1,serverNow:NOW,reviewMs:900_000,revision:1,origin:'https://mac.example.ts.net',owner:{blocked:false,revision:1,credentials:[],invitations:[]},people:[row]};
async function sent(run:(c:ReturnType<typeof createUsersAccessClient>,p:ReturnType<typeof toBoardPerson>)=>Promise<unknown>){
 const calls:Record<string,unknown>[]=[];
 const c=createUsersAccessClient({view:async()=>structuredClone(view),act:async(b:Record<string,unknown>)=>{calls.push(b);return {status:'confirmed' as const,targetId:b.targetId};}} as never,{loadActivity:async()=>({status:'ready',events:[]})} as never,()=>NOW);
 await run(c,toBoardPerson(row));assert.equal(calls.length,1);return calls[0];
}
const BASE={targetId:ID,accountRevision:3,remoteRevision:4,rolesRevision:9};
test('set-super sends exactly {action,targetId,accountRevision,remoteRevision,rolesRevision,super}',async()=>{
 assert.deepEqual(await sent((c,p)=>c.setSuper(p,true)),{action:'set-super',...BASE,super:true});
 assert.deepEqual(await sent((c,p)=>c.setSuper(p,false)),{action:'set-super',...BASE,super:false});
});
test('set-power sends exactly {…,rolesRevision,canPower} (not `power`)',async()=>{
 assert.deepEqual(await sent((c,p)=>c.setPower(p,true)),{action:'set-power',...BASE,canPower:true});
});
test('set-feature sends exactly {…,rolesRevision,feature,on}',async()=>{
 assert.deepEqual(await sent((c,p)=>c.setFeature(p,'memory',true)),{action:'set-feature',...BASE,feature:'memory',on:true});
});
test('set-invite sends exactly {…,rolesRevision,canInvite}',async()=>{
 assert.deepEqual(await sent((c,p)=>(c as unknown as {setInvite(p:unknown,on:boolean):Promise<void>}).setInvite(p,true)),{action:'set-invite',...BASE,canInvite:true});
});
