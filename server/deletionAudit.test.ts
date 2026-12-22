/** 69169 deletion audit log (Owner rulings t2076u, t2077u). Safe: disposable roots and configuration directories,
 *  synthetic display names only; no sockets, providers, tailnet or live data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {cancelFixturePerson,privateListenerFixture} from './privateListener.fixture.js';
import type {IdentityRuntimeOptions,RegisteredAccount} from './identity.js';
import {InvitationKeyCleanup} from './identityMobileInvitations.js';
import {OrdinaryOperations} from './ordinaryOperations.js';
import {DELETION_AUDIT_FILE,DELETION_AUDIT_KEYS,AUDIT_COUNT_KINDS,SYSTEM_PURGE_REASONS,auditDisplayName,appendDeletionAudit,deletionAuditRecord} from './deletionAudit.js';

async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const lines:string[]=[];
 t.mock.method(console,'error',(...a:unknown[])=>{lines.push(a.map(String).join(' '));});
 const ordinaryOperations=new OrdinaryOperations();ordinaryOperations.open('running');
 const f=await privateListenerFixture(t,{ordinaryOperations,...extra});
 const config=f.binding.selection.configurationDirectory,audit=path.join(config,DELETION_AUDIT_FILE);
 const add=async(name:string)=>f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision});
 const addCancelled=async(name:string)=>{const p=await add(name);await cancelFixturePerson(f,p.id);return p;};
 const row=(id:string)=>f.identity.snapshot()!.accounts.find(a=>a.id===id) as RegisteredAccount|undefined;
 const del=(id:string)=>{const r=row(id)!;return f.identity.hostManage(f.admin,{action:'delete-user',targetId:id,accountRevision:r.revision,remoteRevision:r.remote.revision},f.binding);};
 const tick=()=>new InvitationKeyCleanup({candidates:()=>[],acquire:async()=>()=>{},sweep:{pending:()=>f.identity.hiddenAccountPurgeCandidates(),run:()=>f.identity.sweepHiddenAccounts()}}).runOnce();
 const records=async()=>(await fs.readFile(audit,'utf8')).split('\n').filter(Boolean).map(l=>JSON.parse(l));
 return {f,lines,config,audit,add,addCancelled,row,del,tick,records};
}
const NO_ACTOR=/actor|admin|owner|operator|session|by$|^by|who|user$/i;
function assertRecord(r:Record<string,unknown>,id:string,kind:string){
 assert.equal(r.accountId,id);assert.equal(r.kind,kind);assert.equal(r.version,1);
 assert.match(String(r.at),/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,'UTC ISO');
 assert.ok(Object.keys(r).every(k=>(DELETION_AUDIT_KEYS as readonly string[]).includes(k)),'closed key set');
 assert.ok(!Object.keys(r).some(k=>NO_ACTOR.test(k)),'no actor or admin field');
 assert.deepEqual(Object.keys(r.removed as object).sort(),[...AUDIT_COUNT_KINDS].sort());
 assert.ok(Object.values(r.removed as object).every(v=>Number.isSafeInteger(v)&&v>=0));
 if(kind==='system-purge')assert.ok((SYSTEM_PURGE_REASONS as readonly string[]).includes(String(r.reason)));else assert.equal('reason' in r,false);
}

test('audit: a manual Delete writes exactly one record, 0600, with its fields and no actor, before the commit',async t=>{
 const {f,audit,add,del,records,tick,row}=await setup(t);
 const p=await add('Synthetic Delete');
 await del(p.id);
 const rs=await records();assert.equal(rs.length,1);assertRecord(rs[0],p.id,'manual-delete');
 assert.equal(rs[0].displayName,'Synthetic Delete');assert.equal(rs[0].removed.folders,1);
 assert.equal((await fs.stat(audit)).mode&0o777,0o600);
 const text=await fs.readFile(audit,'utf8');
 assert.ok(!text.includes('studio'),'the acting Owner is never recorded');assert.ok(!text.includes(p.partitionId),'no partition or path');
 assert.ok(!/@|tskey|secret|token|key"/i.test(text.replace(/"inviteKeys"/g,'')),'no secrets');
 await tick();
 assert.equal(row(p.id),undefined,'the Delete shell is purged');assert.equal((await records()).length,1,'the purge of the Delete shell adds no second record');
});
test('audit: a purge writes one system-purge record per person; earlier lines stay byte-identical and the log survives restarts',async t=>{
 const {f,audit,add,addCancelled,del,records,row}=await setup(t);
 const a=await add('Synthetic First');await del(a.id);
 const pending=await add('Synthetic Pending');
 const p=await addCancelled('Synthetic Cancel One'),q=await addCancelled('Synthetic Cancel Two');
 const first=await fs.readFile(audit);assert.equal((await records()).length,1);
 await f.restart(); // open() runs the startup purge
 assert.equal(row(pending.id)?.lifecycle,'pending-confirmation');
 assert.equal(row(p.id),undefined);assert.equal(row(q.id),undefined);assert.equal(row(a.id),undefined);
 const after=await fs.readFile(audit);assert.deepEqual(after.subarray(0,first.length),first,'append only');
 const rs=await records();assert.equal(rs.length,3,'one per person, the Delete shell not again');
 const byId=new Map(rs.map(r=>[r.accountId,r]));
 assertRecord(byId.get(p.id),p.id,'system-purge');assert.equal(byId.get(p.id).reason,'cancelled');assert.equal(byId.get(p.id).displayName,'Synthetic Cancel One');
 assertRecord(byId.get(q.id),q.id,'system-purge');assert.equal(byId.get(q.id).reason,'cancelled');
 assert.equal((await f.reopen()).state,'ready');assert.deepEqual(await fs.readFile(audit),after,'survives a second restart');
});
test('audit: a pre-existing torn last line is kept byte-identical and the next record starts on its own line',async t=>{
 const {audit,addCancelled,records,tick}=await setup(t);
 const torn='{"version":1,"accountId":"person_torn';await fs.writeFile(audit,torn,{mode:0o600});
 const p=await addCancelled('Synthetic Cancel');await tick();
 const bytes=await fs.readFile(audit,'utf8');assert.ok(bytes.startsWith(torn+'\n'));
 assert.equal((await records().catch(()=>null)),null,'the torn line is not valid JSON (kept as is)');
 const parsed=bytes.split('\n').slice(1).filter(Boolean).map(l=>JSON.parse(l));assert.equal(parsed.length,1);assertRecord(parsed[0],p.id,'system-purge');
});
test('audit: a write failure refuses a manual Delete (nothing retired) and a purge (reason=audit-write, backed off)',async t=>{
 const {lines,audit,add,addCancelled,del,row,tick}=await setup(t);
 await fs.writeFile(audit,'',{mode:0o644});await fs.chmod(audit,0o644); // unsafe mode: every append is refused
 const p=await add('Synthetic Delete'),before=structuredClone(row(p.id));
 await assert.rejects(del(p.id),/^Error: Delete user isn't working\. Contact your Admin\.$|Delete user isn't working\. Contact your Admin\./);
 assert.deepEqual(row(p.id),before,'not retired');assert.equal(lines.filter(l=>l.includes('account-delete')&&l.endsWith('result=refused reason=audit-write')).length,1);
 const cancelled=await addCancelled('Synthetic Cancel');
 for(let i=0;i<3;i++)await tick();
 const failed=lines.filter(l=>l.includes('hidden-account-purge')&&l.includes('result=failed'));
 assert.equal(failed.length,1,'one attempt, then backed off');assert.match(failed[0],/ reason=audit-write$/);
 assert.deepEqual(row(p.id),before,'pending account kept');assert.ok(row(cancelled.id),'cancelled account kept');assert.equal(lines.some(l=>l.includes('writer-latched')),false);
 assert.equal((await fs.readFile(audit,'utf8')),'','nothing written');
 await fs.chmod(audit,0o600);
});
test('audit: a symlinked log or a missing directory is a failure, never a redirect',async t=>{
 const {config,audit}=await setup(t);
 const elsewhere=path.join(config,'elsewhere.jsonl');await fs.writeFile(elsewhere,'',{mode:0o600});await fs.symlink(elsewhere,audit);
 const r=deletionAuditRecord({accountId:'person_'+'a'.repeat(32),displayName:'Synthetic',kind:'manual-delete',removed:{roles:0,inviteKeys:0,receipts:0,devices:0,credentials:0,sessions:0,folders:0}});
 await assert.rejects(appendDeletionAudit(config,[r],[]));assert.equal(await fs.readFile(elsewhere,'utf8'),'');
 await assert.rejects(appendDeletionAudit(null,[r],[]));await assert.rejects(appendDeletionAudit(path.join(config,'missing'),[r],[]));
});
test('audit: display names are kept, but anything that could be an email, key, invite code or token is withheld',()=>{
 assert.equal(auditDisplayName('Synthetic Person'),'Synthetic Person');assert.equal(auditDisplayName('  Synthetic\n Two '),'Synthetic Two');
 for(const v of ['someone@example.invalid','tskey-auth-synthetic','ABCDEFGHIJKLMNOPQRSTUVWX','code 123456'])assert.equal(auditDisplayName(v),'(name withheld)');
 assert.throws(()=>deletionAuditRecord({accountId:'x',displayName:'S',kind:'system-purge',reason:'other' as never,removed:{} as never}));
 const r=deletionAuditRecord({accountId:'x',displayName:'S',kind:'manual-delete',removed:{roles:1} as never});
 assert.deepEqual(Object.keys(r),['version','accountId','displayName','at','kind','removed']);assert.ok(!Object.keys(r).some(k=>NO_ACTOR.test(k)));
});
test('audit: no purge, replay, restore-promotion or cleanup code names the log (only deletionAudit.ts opens it, append-only)',async()=>{
 const repo=path.resolve(import.meta.dirname,'..'),hits:string[]=[];
 for(const dir of ['server','server/routes','scripts']){
  for(const name of await fs.readdir(path.join(repo,dir))){
   if(!/\.(ts|mjs|py|sh)$/.test(name)||/\.test\.|\.fixture\./.test(name))continue;
   const text=await fs.readFile(path.join(repo,dir,name),'utf8');if(text.includes('deletion-audit')||text.includes('DELETION_AUDIT_FILE'))hits.push(dir+'/'+name);
  }
 }
 assert.deepEqual(hits,['server/applicationIdentity.ts','server/deletionAudit.ts'],'composition names the directory only (comment); nothing else');
 const source=await fs.readFile(path.join(repo,'server/deletionAudit.ts'),'utf8');
 assert.ok(!/unlink|rename|truncate|rm\(|O_TRUNC|writeFile/.test(source.replace(/\/\*\*[\s\S]*?\*\//g,'')),'append-only: no unlink, rename or truncate');
});
