import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProjectsService,parseProjectsStore} from './projects.js';
test('Projects v4 folderless creation, revision CAS and reload preserve legacy update behavior',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'p4a-projects-')),service=createProjectsService(async()=>root);
 const p=await service.create({name:'Optional'},0);let listed=await service.list();
 assert.equal(listed.revision,1);assert.deepEqual(p.sourceLinks,[]);assert.equal(p.primarySourceId,null);
 await assert.rejects(service.update(p.id,{note:'stale'},0),/revision/i);
 await service.update(p.id,{note:'main browser'});listed=await createProjectsService(async()=>root).list();assert.equal(listed.revision,2);assert.equal(listed.projects[0].note,'main browser');
 assert.equal(JSON.parse(await fs.readFile(listed.path,'utf8')).schemaVersion,4);
});
test('Projects v4 parser is closed, preserves deleted history and rejects invalid primary/source links',()=>{
 const p={id:'p',name:'P',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active',sourceLinks:[],primarySourceId:null};
 assert.equal(parseProjectsStore({schemaVersion:4,revision:0,projects:[p],savedAt:1}).schemaVersion,4);
 assert.throws(()=>parseProjectsStore({schemaVersion:4,revision:0,projects:[{...p,primarySourceId:'missing'}],savedAt:1}),/source/i);
 assert.throws(()=>parseProjectsStore({schemaVersion:3,projects:[p],savedAt:1}),/source/i);
});
test('sources support 0/1/8, exact duplicate, stale refusal and detach without grant effects',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'p4a-sources-')),service=createProjectsService(async()=>root),p=await service.create({name:'P'},0);
 for(let i=0;i<8;i++){const input={version:1,operationId:'attach'+i,projectId:p.id,expectedRevision:1+i,op:'attach',codingProjectId:'code'+i};await service.changeSources(input,async()=>({label:'Folder '+i}));if(i===0)await service.changeSources(input,async()=>({label:'Folder '+i}));}
 let list=await service.list();assert.equal(list.projects[0].sourceLinks?.length,8);
 await assert.rejects(service.changeSources({version:1,operationId:'ninth',projectId:p.id,expectedRevision:9,op:'attach',codingProjectId:'code8'},async()=>({label:'Ninth'})),/8/);
 const id=list.projects[0].sourceLinks![0].id;await service.changeSources({version:1,operationId:'primary',projectId:p.id,expectedRevision:9,op:'set-primary',sourceId:id},async()=>({label:'unused'}));
 await assert.rejects(service.changeSources({version:1,operationId:'stale',projectId:p.id,expectedRevision:9,op:'detach',sourceId:id},async()=>({label:'unused'})),/revision/);
 await service.changeSources({version:1,operationId:'detach',projectId:p.id,expectedRevision:10,op:'detach',sourceId:id},async()=>{throw Error('Detach must not touch grants');});list=await service.list();assert.equal(list.projects[0].sourceLinks?.length,7);assert.equal(list.projects[0].primarySourceId,null);
});
test('actual Run35 history reader refuses otherwise-valid mutations of forward Projects v4',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'p4a-old-reader-')),service=createProjectsService(async()=>root);await service.create({id:'p',name:'Forward'},0);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');const out=await promisify(execFile)(process.execPath,['--import','tsx','server/projectSourcesOldReader.worker.ts',(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run35') : '/private/tmp/zer0-run36-old-run35-20261013'),root],{cwd:path.resolve(import.meta.dirname,'..')});assert.match(out.stdout,/bytes unchanged/);
});
