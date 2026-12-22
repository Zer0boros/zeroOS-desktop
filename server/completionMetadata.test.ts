// Canonical completion metadata: synthetic owners and fresh read-only processes.
import type {StoredMessage,ConversationWorkspace} from './conversations.js';
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const top=await fs.mkdtemp(path.join(os.tmpdir(),'completion-metadata-'));
mock.method(os,'homedir',()=>top);syncBuiltinESMExports();
const c=await import('./conversations.js');
const {partitionFixture}=await import('./contentPartition.fixture.js');
const {resolveContentPartition}=await import('./contentPartition.js');
const run=promisify(execFile);
test.after(async()=>{await c.flushConversationWrites();mock.restoreAll();syncBuiltinESMExports();await fs.rm(top,{recursive:true,force:true});});
const row=()=>({id:'same-conversation',title:'Before',createdAt:1,updatedAt:1,messages:[{id:'same-question',role:'user' as const,content:'Question',createdAt:1}]});
const reply=(completionReason:unknown='length')=>({id:'same-reply',role:'assistant' as const,content:'Public answer',createdAt:2,completionReason} as unknown as StoredMessage);
async function personal(t:Parameters<typeof partitionFixture>[0]){const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=c.createConversationOwner(scope);await owner.saveWorkspace('user',[row()],'same-conversation',0);return {f,owner};}
const claim=(w:ConversationWorkspace)=> (w.conversations[0].messages[1] as {completionReason?:string})?.completionReason;
async function fresh(source:string,file:string,personal=false){const code=`import fs from 'node:fs'; const c=await import(${JSON.stringify(path.join(source,'server/conversations.ts'))});const raw=JSON.parse(fs.readFileSync(${JSON.stringify(file)},'utf8'));const w=c.${personal?'validatePersonalWorkspace(raw)':"parseStoredWorkspace('user',raw)"};console.log(JSON.stringify(w));`;
 return JSON.parse((await run(process.execPath,['--import',path.join(source,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',code],{cwd:source,timeout:15000})).stdout);}

test('typed metadata readers preserve unknown legacy and refuse invalid or unversioned claims',()=>{
 const legacy={schemaVersion:1,access:'user',revision:0,currentId:'same-conversation',savedAt:1,conversations:[row()]};assert.equal(claim(c.parseStoredWorkspace('user',legacy)),undefined);
 const forward=structuredClone(legacy);forward.schemaVersion=7;forward.conversations[0].messages.push(reply() as never);
 assert.equal(claim(c.parseStoredWorkspace('user',forward)),'length');assert.equal(claim(c.validatePersonalWorkspace(forward)),'length');
 for(const value of ['bad','cancelled',null,1]){const invalid=structuredClone(forward);Object.assign(invalid.conversations[0].messages[1],{completionReason:value});assert.throws(()=>c.parseStoredWorkspace('user',invalid));}
 const wrongRole=structuredClone(forward);wrongRole.conversations[0].messages[1].role='user';assert.throws(()=>c.validatePersonalWorkspace(wrongRole));
 const failed=structuredClone(forward);Object.assign(failed.conversations[0].messages[1],{error:'failed'});assert.throws(()=>c.parseStoredWorkspace('user',failed));
 forward.schemaVersion=6;assert.throws(()=>c.parseStoredWorkspace('user',forward));
});

test('Personal issuer preserves title/send metadata and rejects forgery, stale revision, foreign same IDs and plain-text expansion',async t=>{
 const {f,owner}=await personal(t);let current=(await owner.loadWorkspace('user')).workspace;
 const forged=structuredClone(current.conversations);forged[0].messages.push(reply());await assert.rejects(owner.saveWorkspace('user',forged,current.currentId,current.revision));
 const reservation=await owner.reserveTextReply('same-conversation','same-question');assert.deepEqual(reservation.messages,[{role:'user',content:'Question'}]);await reservation.publish(reply());reservation.release();
 current=(await owner.loadWorkspace('user')).workspace;assert.equal(current.schemaVersion,7);assert.equal(claim(current),'length');
 const title=structuredClone(current.conversations);title[0].title='Edited';delete (title[0].messages[1] as {completionReason?:string}).completionReason;
 const edited=await owner.saveWorkspace('user',title,current.currentId,current.revision);assert.equal(claim(edited),'length','older title editor cannot erase issued metadata');
 await assert.rejects(owner.saveWorkspace('user',title,current.currentId,current.revision));
 for(const patch of [{completionReason:'eos'},{content:'different'},{role:'user'},{reasoning:'private'}]){const changed=structuredClone(edited.conversations);Object.assign(changed[0].messages[1],patch);await assert.rejects(owner.saveWorkspace('user',changed,edited.currentId,edited.revision));}
 const foreign=await personal(t);await assert.rejects(foreign.owner.saveWorkspace('user',edited.conversations,edited.currentId,1),'same IDs in another principal/root do not authorize metadata');
 const appended=structuredClone(edited.conversations);appended[0].messages.push({id:'next',role:'user',content:'Next',createdAt:3});const sent=await owner.saveWorkspace('user',appended,edited.currentId,edited.revision);assert.equal(claim(sent),'length');
 const next=await owner.reserveTextReply('same-conversation','next');assert.deepEqual(next.messages,[{role:'user',content:'Question'},{role:'assistant',content:'Public answer'},{role:'user',content:'Next'}]);next.release();
 assert.equal(claim(await fresh(process.cwd(),path.join(f.personal,'conversations/user.json'),true)),'length');
});

test('Personal interrupted publication leaves exact old bytes and no metadata',async t=>{
 const {f,owner}=await personal(t),file=path.join(f.personal,'conversations/user.json'),before=await fs.readFile(file),reservation=await owner.reserveTextReply('same-conversation','same-question'),rename=fs.rename.bind(fs);
 const fault=t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{if(String(args[1])===file)throw Error('synthetic publication interruption');return rename(...args);});
 try{await assert.rejects(reservation.publish(reply()));}finally{fault.mock.restore();reservation.release();}
 assert.deepEqual(await fs.readFile(file),before);assert.equal(claim((await owner.loadWorkspace('user')).workspace),undefined);
});

test('local issuance rejects forging and retains metadata on omitted title edit and fresh process',async()=>{
 const current=(await c.loadWorkspace('user')).workspace,conversations=[row()];await c.saveWorkspace('user',conversations,'same-conversation',current.revision);
 let w=(await c.loadWorkspace('user')).workspace;const forged=structuredClone(w.conversations);forged[0].messages.push(reply());await assert.rejects(c.saveWorkspace('user',forged,w.currentId,w.revision));
 const origin={id:'metadata-local',access:'user' as const,conversationId:'same-conversation',userMessageId:'same-question',capability:'chat' as const,mode:'chat' as const};const reservation=c.protectGenerationTurn(origin,w.conversations[0].messages[0],0);await reservation.publish(reply());reservation.release();
 w=(await c.loadWorkspace('user')).workspace;assert.equal(claim(w),'length');const edit=structuredClone(w.conversations);edit[0].title='Title';delete (edit[0].messages[1] as {completionReason?:string}).completionReason;await c.saveWorkspace('user',edit,w.currentId,w.revision);
 const loaded=await c.loadWorkspace('user');assert.equal(claim(await fresh(process.cwd(),loaded.path)),'length');
});

test('actual predecessor readers accept unchanged old fixture and refuse schema 7 without stripping',async t=>{
 const predecessor=process.env.ZEROOS_PREDECESSOR_SOURCE;if(!predecessor){t.skip('exact predecessor checkout supplied only by source-compatibility qualification');return;}
 const oldBytes=await fs.readFile(new URL('./fixtures/completion-workspace-v1.json',import.meta.url)),old=JSON.parse(oldBytes.toString()),file=path.join(top,'old.json');await fs.writeFile(file,oldBytes);const bytes=await fs.readFile(file);
 assert.deepEqual(await fresh(predecessor,file),await fresh(process.cwd(),file));assert.deepEqual(await fs.readFile(file),bytes);
 const forward={...old,schemaVersion:7,conversations:[{...row(),messages:[...row().messages,reply()]}]},next=path.join(top,'forward.json');await fs.writeFile(next,JSON.stringify(forward));
 for(const personal of [false,true]){assert.equal(claim(await fresh(process.cwd(),next,personal)),'length');await assert.rejects(fresh(predecessor,next,personal));}
});

test('same IDs in another principal root cannot echo another root completion claim',async t=>{
 const first=await personal(t),reservation=await first.owner.reserveTextReply('same-conversation','same-question');await reservation.publish(reply());reservation.release();
 const issued=(await first.owner.loadWorkspace('user')).workspace,second=await personal(t);
 await assert.rejects(second.owner.saveWorkspace('user',issued.conversations,issued.currentId,1));
 assert.equal((await second.owner.loadWorkspace('user')).workspace.conversations[0].messages.length,1);
});
