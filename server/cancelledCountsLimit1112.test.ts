/** ios1112 CR LOW-5 (box, disposable identity): a retired invite-cancelled-v1 row still counts toward
 *  REGISTERED_LIMITS.accounts. The limit is made small with a module mock so the budget can be reached cheaply. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
const actual=await import('../shared/contracts/registeredPrincipals.js');
let accountsLimit:number=actual.REGISTERED_LIMITS.accounts;
const limits={...actual.REGISTERED_LIMITS,get accounts(){return accountsLimit;}};
mock.module('../shared/contracts/registeredPrincipals.js',{namedExports:{...actual,REGISTERED_LIMITS:limits}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {INVITE_CANCELLED}=await import('./accountDeletion.js');

test('ios1112 CR LOW-5: a retired invite-cancelled-v1 row still counts toward REGISTERED_LIMITS.accounts',async t=>{
 const f=await privateListenerFixture(t);
 const account=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic cancelled person',expectedRevision:f.identity.snapshot()!.revision});
 const view=()=>f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===account.id)!;
 let row=view();
 const created=(await f.identity.hostManage(f.admin,{action:'invite',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding)).invitation!;
 row=view();
 await f.identity.hostManage(f.admin,{action:'cancel',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,invitationId:created.id},f.binding);
 const snap=f.identity.snapshot()!,retired=snap.accounts.find(a=>a.id===account.id)!;
 assert.equal(retired.lifecycle,'retired');assert.equal(retired.reason,INVITE_CANCELLED);
 assert.equal(f.identity.hostUsersView(f.admin,f.binding).people.some(p=>p.id===account.id),false,'hidden from People');
 // Budget = exactly the stored rows, retired row included: one more person must be refused.
 accountsLimit=snap.accounts.length;
 await assert.rejects(f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic over budget',expectedRevision:snap.revision}),/budget/i);
 assert.equal(f.identity.snapshot()!.accounts.length,snap.accounts.length,'nothing was added');
 // Control: one slot more and the same request succeeds, so the refusal above was the budget counting the retired row.
 accountsLimit=snap.accounts.length+1;
 await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic within budget',expectedRevision:f.identity.snapshot()!.revision});
 assert.equal(f.identity.snapshot()!.accounts.length,snap.accounts.length+1);
 f.admin.release();
});
