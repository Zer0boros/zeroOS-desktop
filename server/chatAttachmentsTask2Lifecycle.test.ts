import {zipFixture} from './fixtures/chatZipFixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import test,{mock} from 'node:test';
const top=await fs.mkdtemp(path.join(os.tmpdir(),'attachments-lifecycle-'));
mock.method(os,'homedir',()=>top);syncBuiltinESMExports();
const c=await import('./conversations.js');const {projects}=await import('./projects.js');const lifecycle=await import('./projectArchiveTransition.js');const {purgeClock,PurgeClock}=await import('./purgeClock.js');
const root=path.join(top,'ZeroOS');const execute=promisify(execFile);
const attachments=[{id:'file_zip',name:'archive.zip',kind:'file' as const,dataUrl:'data:application/zip;base64,'+zipFixture([{name:'exact.txt',bytes:Buffer.from('EXACT_ZIP_LIFECYCLE_PAYLOAD')}]).toString('base64')}];
const chat=(id:string,projectId?:string)=>({id,title:id,createdAt:1,updatedAt:1,projectId,messages:[{id:'m_'+id,role:'user' as const,content:'Read',createdAt:1,attachments}]});
test.after(()=>fs.rm(top,{recursive:true,force:true}));
test('Task2 ZIP Archive, Recently Deleted, Restore and Project transitions retain exact inline bytes/reference IDs',async()=>{
 mock.method(purgeClock,'requireTime',async()=>Date.now());
 try{let w=await c.saveWorkspace('user',[chat('ordinary')],'ordinary',0);
 for(const state of ['archived','deleted','active','active'] as const){w=await c.transitionConversation('user','ordinary',state,w.revision);assert.deepEqual(w.conversations[0].messages[0].attachments,attachments);}
 await projects.create({id:'p',name:'P'});w=await c.saveWorkspace('user',[...w.conversations,chat('member','p')],'member',w.revision);
 const r=await lifecycle.reviewProjectArchive(root,'p');await lifecycle.commitProjectArchive(root,'p',r.token,[{access:'user',id:'member'}]);
 for(const kind of ['project-delete','project-restore'] as const){const review=await lifecycle.reviewProjectLifecycle(root,'p',kind);await lifecycle.commitProjectLifecycle(root,'p',kind,review.token,[{access:'user',id:'member'}]);const member=(await c.loadWorkspace('user')).workspace.conversations.find(x=>x.id==='member')!;assert.deepEqual(member.messages[0].attachments,attachments);}
 }finally{mock.restoreAll();}
});
test('Task2 ZIP synthetic expiry purge removes payload only with its conversation record',async()=>{
 const temp=await fs.mkdtemp(path.join(top,'purge-'));for(const dir of ['conversations','projects','memory'])await fs.mkdir(path.join(temp,dir));
 const deadline=1000+30*24*60*60*1000;await fs.writeFile(path.join(temp,'projects/index.json'),JSON.stringify({schemaVersion:3,projects:[],savedAt:1}));
 const due={...chat('due'),state:'deleted',deletedAt:1000,purgeAfter:deadline,beforeDeleteState:'active'};
 await fs.writeFile(path.join(temp,'conversations/user.json'),JSON.stringify({schemaVersion:3,revision:1,access:'user',savedAt:1,currentId:'keep',conversations:[due,chat('keep')]}));
 const clock=new PurgeClock(()=>({wall:deadline,mono:0,continuous:true}));const review=await clock.review(temp);await clock.confirm(temp,review.token);await lifecycle.commitExpiryPurge(temp,clock);
 const w=JSON.parse(await fs.readFile(path.join(temp,'conversations/user.json'),'utf8'));assert.deepEqual(w.conversations.map((x:{id:string})=>x.id),['keep']);assert.deepEqual(w.conversations[0].messages[0].attachments,attachments);
});
test('Task2 ZIP real disposable Backup/Restore preserves inline data and references without copying sources',async()=>{
 const {captureDataRoot}=await import('./backupCapture.js');const source=path.join(top,'backup-source');
 for(const dir of ['assets','biovault','coding','continuity','conversations','deployment','knowledge','library','memory','permissions','projects'])await fs.mkdir(path.join(source,dir),{recursive:true});
 await fs.writeFile(path.join(source,'.zeroos-root'),'');await fs.writeFile(path.join(source,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-09-29T00:00:00Z'}));
 await fs.writeFile(path.join(source,'memory/memories.json'),JSON.stringify({schemaVersion:1,memories:[],savedAt:1}));
 const workspace={schemaVersion:3,revision:1,access:'admin',currentId:'backup',savedAt:1,conversations:[chat('backup')]};await fs.writeFile(path.join(source,'conversations/admin.json'),JSON.stringify(workspace));
 const capture=await captureDataRoot(source,{temporaryRoot:top});try{const home=path.join(top,'backup-home');await fs.mkdir(path.join(home,'Desktop'),{recursive:true});const env={...process.env,HOME:home,TMPDIR:top,ZEROOS_DATA_ROOT:capture.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:source,ZEROOS_BACKUP_STAGING_ROOT:capture.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:'2026-09-29T00:00:00Z',ZEROOS_RECALL_EMBEDDING_MODEL_DIR:path.join(top,'no-models')};const backup=path.join(top,'attachment-backup');
 await execute('./scripts/backup-zeroos-data.sh',['--output',backup],{env});await execute('./scripts/verify-zeroos-data-backup.sh',[backup],{env});const {stdout}=await execute('./scripts/restore-zeroos-data.sh',[backup],{env});const restored=stdout.match(/^Temporary restore: (.+)$/m)?.[1];assert.ok(restored,stdout);const saved=JSON.parse(await fs.readFile(path.join(restored,'ZeroOS/conversations/admin.json'),'utf8'));assert.deepEqual(saved,JSON.parse(JSON.stringify(workspace)));assert.deepEqual(saved.conversations[0].messages[0].attachments,attachments);
 }finally{await capture.cleanup();}
});
