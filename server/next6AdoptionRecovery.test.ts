import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import {readFileSync,existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {RouteContext} from './routes/types.js';
const home=await fs.mkdtemp(path.join(os.tmpdir(),'next6-resume-'));process.env.HOME=home;
const c=await import('./conversations.js'),memory=await import('./memory.js'),{projects}=await import('./projects.js');
const {readConfig}=await import('./config.js'),{validateLifecycleIntegrity}=await import('./lifecycleIntegrity.js');
const root=(await readConfig()).dataRoot,accesses=['user','advanced','admin'] as const;
const snapshot=async()=>{const result:Record<string,string>={};async function walk(dir:string){for(const entry of await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])){const p=path.join(dir,entry.name);if(entry.isDirectory())await walk(p);else result[path.relative(root,p)]=(await fs.readFile(p)).toString('hex');}}await walk(root);return result;};
async function seed(){await projects.create({id:'p',name:'Coding project'});const file=await c.workspacePath('user');await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify({schemaVersion:5,revision:4,access:'user',currentId:'code',savedAt:1,conversations:[{id:'code',title:'code',experience:'zer0',projectId:'p',createdAt:1,updatedAt:1,messages:[]}]}));return file;}
async function interrupt(count:number){await assert.rejects(c.adoptCodingWorkspace('user',()=>{const selected=accesses.filter(a=>{const f=path.join(root,'conversations',a+'.json');return existsSync(f)&&JSON.parse(readFileSync(f,'utf8')).schemaVersion===8;});if(selected.length===count)throw Error('injected partial selection');}),/injected partial/);}
const resume=()=>c.adoptCodingWorkspace('user',undefined,{resumeOnly:true,expectedRoot:root});
test.beforeEach(async()=>{await c.flushConversationWrites();await memory.flushMemoryWrites();await fs.rm(root,{recursive:true,force:true});});
test.after(async()=>{await c.flushConversationWrites();await memory.flushMemoryWrites();await fs.rm(home,{recursive:true,force:true});});

test('resume-only startup leaves untouched and copy-only staged legacy bytes unchanged',async()=>{
 await seed();const original=await snapshot();await resume();assert.deepEqual(await snapshot(),original);
 await fs.mkdir(path.join(root,'projects'),{recursive:true});await fs.copyFile(path.join(root,'projects/index.json'),path.join(root,'projects/legacy-index.json'));
 const staged=await snapshot();await resume();assert.deepEqual(await snapshot(),staged);
});
for(const count of [1,2,3])test(`normal explicit Coding route completes exactly ${count} interrupted primary markers`,async()=>{
 await seed();await interrupt(count);const originals=(await snapshot());const {handle}=await import('./routes/conversations.js');let status=0;
 await handle({req:{method:'GET'},res:{},url:new URL('http://synthetic/conversations?access=user&experience=zer0'),readJson:async()=>({}),sendJson:(_res:unknown,s:number)=>{status=s;}} as unknown as RouteContext);
 assert.equal(status,200);await validateLifecycleIntegrity(root);for(const [file,bytes] of Object.entries(originals))if(file.includes('/legacy-'))assert.equal((await snapshot())[file],bytes);
 const completed=await snapshot();await resume();assert.deepEqual(await snapshot(),completed);
});
for(const file of ['projects/legacy-index.json','projects/coding-index.json',...accesses.flatMap(a=>[`conversations/legacy-${a}.json`,`conversations/coding-${a}.json`])])test(`resume refuses missing staged ${file} before any write`,async()=>{
 await seed();await interrupt(1);await fs.unlink(path.join(root,file));const before=await snapshot();await assert.rejects(resume());assert.deepEqual(await snapshot(),before);
});
test('resume refuses tampered primary, malformed stage, unsettled journal and wrong root without writing',async()=>{
 for(const defect of ['primary','unknown','original','stage','journal','coding-journal','root']){
  await fs.rm(root,{recursive:true,force:true});const file=await seed();await interrupt(1);
  if(defect==='primary'){const row=JSON.parse(await fs.readFile(file,'utf8'));row.revision++;await fs.writeFile(file,JSON.stringify(row));}
  if(defect==='unknown'){const row=JSON.parse(await fs.readFile(file,'utf8'));row.schemaVersion=99;await fs.writeFile(file,JSON.stringify(row));}
  if(defect==='original')await fs.writeFile(path.join(root,'conversations/legacy-user.json'),'{}');
  if(defect==='coding-journal')await fs.writeFile(path.join(root,'projects/coding-archive-transition.json'),'{pending');
  if(defect==='stage')await fs.writeFile(path.join(root,'conversations/coding-admin.json'),'{malformed');
  if(defect==='journal')await fs.writeFile(path.join(root,'projects/archive-transition.json'),'{pending');
  const before=await snapshot();await assert.rejects(c.adoptCodingWorkspace('user',undefined,{resumeOnly:true,expectedRoot:defect==='root'?root+'-other':root}));assert.deepEqual(await snapshot(),before);
 }
});
test('ordinary Project references in every retained Memory status survive Coding-only chat adoption',async()=>{
 await seed();for(const status of ['active','candidate','superseded','archived'] as const){const record=await memory.createMemory({title:status,body:'kept',scope:'project',projectId:'p',status:status==='candidate'?'candidate':'active'});if(status==='archived')await memory.archiveMemory(record.id);if(status==='superseded')await memory.updateMemory(record.id,{status});}
 const original=await fs.readFile(path.join(root,'memory/memories.json'));await validateLifecycleIntegrity(root);await c.adoptCodingWorkspace('user');await validateLifecycleIntegrity(root);
 assert.deepEqual(await fs.readFile(path.join(root,'memory/memories.json')),original);assert.deepEqual((await projects.list()).projects.map(p=>p.id),['p']);assert.deepEqual((await c.withConversationSection('zer0',()=>projects.list())).projects.map(p=>p.id),['p']);
 await memory.createMemory({title:'selected valid',body:'kept',scope:'project',projectId:'p'});
});
test('malformed Memory refuses before staging and legacy unrelated Memory admission remains unchanged',async()=>{
 await seed();await memory.createMemory({title:'legacy',body:'kept',scope:'project',projectId:'unknown-legacy'});await fs.writeFile(path.join(root,'memory/memories.json'),'{bad');const before=await snapshot();await assert.rejects(c.adoptCodingWorkspace('user'));assert.deepEqual(await snapshot(),before);
});
test('existing Memory queue orders prior references and refuses stale queued references after adoption',async t=>{
 await seed();const prior=memory.createMemory({title:'prior',body:'kept',scope:'project',projectId:'p'});await c.adoptCodingWorkspace('user');await prior;await validateLifecycleIntegrity(root);
 await fs.rm(root,{recursive:true,force:true});await seed();let release!:()=>void,entered!:()=>void;const hold=new Promise<void>(r=>{release=r;}),inside=new Promise<void>(r=>{entered=r;});
 const original=fs.readFile.bind(fs);let intercepted=false;
 t.mock.method(fs,'readFile',async(...args:any[])=>{if(!intercepted&&String(args[0])===path.join(root,'projects/index.json')){intercepted=true;entered();await hold;}return (original as any)(...args);});
 const adoption=c.adoptCodingWorkspace('user');await inside;const stale=memory.createMemory({title:'stale',body:'refused',scope:'project',projectId:'p'});const refusal=assert.rejects(stale,/Project/);
 release();await adoption;await refusal;assert.equal(existsSync(path.join(root,'memory/memories.json')),false);await validateLifecycleIntegrity(root);
});
for(const mode of ['start','recover'])for(const count of [1,2,3])test(`fresh-process actual Supervisor ${mode} completes ${count} primary markers`,async()=>{
 await seed();await interrupt(count);const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 const result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/next6AdoptionStartup.fixture.ts',mode],{cwd:process.cwd(),env:{...process.env,HOME:home},timeout:20000});
 assert.match(result.stdout,/PASS actual Supervisor/);await validateLifecycleIntegrity(root);
});

for(const selected of [false,true])test(`actual startup preserves ${selected?'completed':'untouched legacy'} selection bytes`,async()=>{
 await seed();if(selected)await c.adoptCodingWorkspace('user');const original=await snapshot(),schema=JSON.parse(await fs.readFile(path.join(root,'projects/index.json'),'utf8')).schemaVersion;
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/next6AdoptionStartup.fixture.ts','start',String(schema)],{cwd:process.cwd(),env:{...process.env,HOME:home},timeout:20000});
 const after=await snapshot();for(const [file,bytes] of Object.entries(original))assert.equal(after[file],bytes,file);
 if(!selected)assert.ok(!Object.keys(after).some(f=>f.includes('/legacy-')||f.includes('/coding-')));
});
test('forward Memory mutations refuse malformed or unknown ordinary anchors without writes',async()=>{
 await seed();const record=await memory.createMemory({title:'kept',body:'kept',scope:'project',projectId:'p'});await c.adoptCodingWorkspace('user');
 const file=path.join(root,'projects/index.json'),original=await fs.readFile(file,'utf8');
 for(const bytes of ['{bad',JSON.stringify({...JSON.parse(original),schemaVersion:99})]){await fs.writeFile(file,bytes);const before=await snapshot();await assert.rejects(memory.updateMemory(record.id,{body:'must refuse'}));assert.deepEqual(await snapshot(),before);}
 await fs.writeFile(file,original);
});
