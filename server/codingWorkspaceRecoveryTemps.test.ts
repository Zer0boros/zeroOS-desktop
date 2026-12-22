import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { emptyWorkspaceFields, recoveryFact, recoverySourceObjects, parseWorkspaceRecoveryFields, workspaceHash, workspaceRecoveryRetainedBytes, type WorkspaceFields, type WorkspaceRecoveryFields } from './codingWorkspaceForms.js';
const uuid1='11111111-1111-4111-8111-111111111111',uuid2='22222222-2222-4222-8222-222222222222';
const id=(prefix:string)=>prefix+'_'+randomUUID();
function fields(rows:string[]):WorkspaceFields & WorkspaceRecoveryFields {
 const turnId=id('wu'),workspaceId=id('ws'),root={path:'/synthetic/workspace',dev:1,ino:2};
 const store:WorkspaceFields & WorkspaceRecoveryFields={...emptyWorkspaceFields(),workspaces:[{id:workspaceId,root,registeredAt:1}],threads:[{id:id('wt'),workspaceId,revision:1,turns:[{id:turnId,requestText:'read',requestSha:workspaceHash('read'),idempotencyId:'read',sessionId:null,state:'running'}]}],reservations:[{workspaceId,turnId,writeIds:[],state:'active'}],artifacts:[{sha256:'a'.repeat(64),bytes:7,relative:'coding/tasks/workspace-artifacts/'+'a'.repeat(64),kind:'read',allocation:{turnId,state:'reserved'}}],recoverySlots:[{turnId,producer:{pid:200,sec:1,usec:2,pgid:200,incarnation:id('ai')},observer:{path:'/synthetic/observer',sha256:'b'.repeat(64)},helper:{path:'/synthetic/helper',sha256:'c'.repeat(64)},allowance:65536,claims:[],fulfilments:[]}],resolutions:[]};
 const facts=[JSON.stringify(['group',200,'empty']),JSON.stringify(['producer',0,'absent',200,1,2]),JSON.stringify(['artifact',0,'absent']),...rows];
 store.resolutions=[{turnId,idempotencyId:'decision',action:'keep_workspace_isolated',principal:'local-owner',at:2,reason:'Owner kept workspace isolated',publisher:{pid:201,sec:2,usec:3,pgid:201,incarnation:id('ai')},sources:recoverySourceObjects(store,turnId,workspaceHash('null')),facts,evidenceSha:workspaceHash(JSON.stringify(facts)),retainedBytes:rows.reduce((n,r)=>{const f=JSON.parse(r);return n+Number(f[f[0]==='temp'?5:4]);},0)}];return store;
}
const storeTemp=(suffix:string,hash='d'.repeat(64))=>JSON.stringify(['store-temp',suffix,1,20,9,hash]);
const parsed=(store:WorkspaceFields & WorkspaceRecoveryFields)=>({...store,...parseWorkspaceRecoveryFields({recoverySlots:store.recoverySlots,resolutions:store.resolutions},store)});
for(const [label,rows,want] of [['zero',[],0],['one',[storeTemp(uuid1)],9],['two distinct, identical bytes/hash',[storeTemp(uuid1),storeTemp(uuid2)],18]] as const)test('store-temp identity: '+label,()=>{const f=parsed(fields([...rows]));assert.equal(f.resolutions[0].facts.filter(r=>JSON.parse(r)[0]==='store-temp').length,rows.length);assert.equal(workspaceRecoveryRetainedBytes(f),want);});
for(const [label,row] of [['duplicate',storeTemp(uuid1)],['conflicting same file',storeTemp(uuid1,'e'.repeat(64))]])test('store-temp refuses '+label,()=>assert.throws(()=>parsed(fields([storeTemp(uuid1),row])),/closed workspace/));
test('artifact-temp and distinct store-temp names stay separate even with the same UUID/content',()=>{
 const f=parsed(fields([JSON.stringify(['temp',0,uuid1,1,30,7,'d'.repeat(64)]),storeTemp(uuid1),storeTemp(uuid2)]));assert.equal(workspaceRecoveryRetainedBytes(f),25);assert.equal(f.resolutions[0].retainedBytes,25);
});
test('bounded legacy PID-timestamp and UUID store-temp facts retain literal identities and charges',()=>{
 const f=parsed(fields([storeTemp('12345-1791189705588'),storeTemp(uuid1)]));assert.equal(workspaceRecoveryRetainedBytes(f),18);assert.deepEqual(f.resolutions[0].facts.slice(-2).map(r=>JSON.parse(r)[1]),['12345-1791189705588',uuid1]);
 for(const suffix of ['1-1','2147483647-9007199254740991',uuid1])assert.equal(recoveryFact(storeTemp(suffix))[1],suffix);
});
for(const suffix of ['','abc','../123-123','/123-123','0-123','01-123','123-0','123-0123','-123-123','123--123','123-1e12','123-123-extra','2147483648-123','123-9007199254740992','1'.repeat(100)+'-123','-'.repeat(36),'a'.repeat(36),'ABCDEFAB-CDEF-4ABC-8ABC-ABCDEFABCDEF'])test('store-temp refuses malformed/arbitrary suffix '+JSON.stringify(suffix),()=>assert.throws(()=>recoveryFact(storeTemp(suffix)),/closed workspace/));

test('physical accounting uses only the fixed Coding namespace and the same UUID/legacy suffix checks',async()=>{
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
 const { workspaceCanonicalExtraBytes }=await import('./codingWorkspaceRecovery.js');
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'r18-physical-')));await fs.mkdir(path.join(root,'coding'));
 await fs.writeFile(path.join(root,'coding/store.json.tmp-'+uuid1),'same');await fs.writeFile(path.join(root,'coding/store.json.tmp-123-1791189705588'),'same');
 await fs.writeFile(path.join(root,'store.json.tmp-arbitrary-outside-coding'),'outside namespace');
 assert.equal(await workspaceCanonicalExtraBytes(root,emptyWorkspaceFields()),8,'same content in different retained files is charged twice');
 const invalid=path.join(root,'coding/store.json.tmp-123-1e12');await fs.writeFile(invalid,'negative synthetic fixture');await assert.rejects(workspaceCanonicalExtraBytes(root,emptyWorkspaceFields()),/RECOVERY_TEMP_UNVERIFIED/);
 // All supplemental negative fixtures are retained. No removal of failed-save evidence.
});
