/** B20: read-only "Check my folder" after an unknown Apply. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test,after} from 'node:test';
import {coding,fixture,fs,path,home,responses,git} from './codingBuild.fixture.js';
import {captureCodingPrimary,type CodingCandidate} from './codingCandidate.js';
import {checkCodingFolder,classifyFolder} from './codingFolderCheck.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

/** Every file, directory and symlink under each root with its bytes digest, mode, size and mtime. */
async function snapshot(...roots:string[]){
 const out:Record<string,string>={};
 const walk=async(dir:string)=>{for(const e of await fs.readdir(dir,{withFileTypes:true})){const full=path.join(dir,e.name),s=await fs.lstat(full);
  if(s.isSymbolicLink())out[full]='link:'+await fs.readlink(full);
  else if(s.isDirectory()){out[full]=`dir:${s.mode}:${s.mtimeMs}`;await walk(full);}
  else out[full]=`file:${s.mode}:${s.size}:${s.mtimeMs}:${createHash('sha256').update(await fs.readFile(full)).digest('hex')}`;}};
 for(const r of roots)await walk(r);return out;
}
async function repoWithCandidate(){
 const repo=await fs.realpath(await fs.mkdtemp(path.join(home,'folder-')));await fs.mkdir(path.join(repo,'src'));
 for(const [n,t] of [['base.txt','base\n'],['keep.txt','keep\n'],['mod.txt','one\n']])await fs.writeFile(path.join(repo,'src',n),t);
 await git(repo,'init','-b','main');await git(repo,'add','.');await git(repo,'commit','-m','base');const base=await git(repo,'rev-parse','HEAD');
 await fs.writeFile(path.join(repo,'src/mod.txt'),'two\n');await fs.writeFile(path.join(repo,'src/new.txt'),'new\n');await fs.rm(path.join(repo,'src/base.txt'));
 const candidate=await captureCodingPrimary(repo,base);
 const restore=async()=>{for(const e of candidate.entries){const f=path.join(repo,e.path);await fs.rm(f,{force:true});if(e.before)await fs.writeFile(f,e.before.text);}};
 const apply=async(only?:string[])=>{for(const e of candidate.entries){if(only&&!only.includes(e.path))continue;const f=path.join(repo,e.path);await fs.rm(f,{force:true});if(e.after)await fs.writeFile(f,e.after.text);}};
 await restore();return {repo,base,candidate,apply,restore};
}
const states=(r:{files:{path:string;folder:string}[]})=>Object.fromEntries(r.files.map(f=>[f.path,f.folder]));

test('classification: applied-confirmed, not-applied, partly-applied (with files), changed-outside; deletions count',async()=>{
 const {repo,base,candidate,apply,restore}=await repoWithCandidate();
 assert.deepEqual(candidate.entries.map(e=>[e.path,!e.before?'create':!e.after?'delete':'modify']),[['src/base.txt','delete'],['src/mod.txt','modify'],['src/new.txt','create']]);
 const none=await checkCodingFolder(repo,base,candidate);assert.equal(none.state,'not-applied');assert.equal(none.notApplied,3);assert.equal(none.outside.checked,true);assert.deepEqual(none.outside.paths,[]);
 await apply();const all=await checkCodingFolder(repo,base,candidate);assert.equal(all.state,'applied-confirmed');assert.equal(all.applied,3);
 assert.deepEqual(states(all),{'src/base.txt':'approved','src/mod.txt':'approved','src/new.txt':'approved'},'a deleted target is approved when absent');
 await restore();await apply(['src/base.txt']);const part=await checkCodingFolder(repo,base,candidate);
 assert.equal(part.state,'partly-applied');assert.deepEqual(states(part),{'src/base.txt':'approved','src/mod.txt':'base','src/new.txt':'base'});assert.equal(part.applied,1);assert.equal(part.notApplied,2);
 await restore();await apply();await fs.writeFile(path.join(repo,'src/mod.txt'),'someone else\n');
 const edited=await checkCodingFolder(repo,base,candidate);assert.equal(edited.state,'changed-outside');assert.equal(states(edited)['src/mod.txt'],'other');assert.equal(edited.files.find(f=>f.path==='src/mod.txt')!.reason,'content');
 await restore();await fs.writeFile(path.join(repo,'src/keep.txt'),'changed outside\n');
 const outside=await checkCodingFolder(repo,base,candidate);assert.equal(outside.state,'changed-outside');assert.deepEqual(outside.outside.paths,['src/keep.txt']);
 await fs.writeFile(path.join(repo,'src/keep.txt'),'keep\n');await fs.chmod(path.join(repo,'src/mod.txt'),0o755);
 const moded=await checkCodingFolder(repo,base,candidate);assert.equal(states(moded)['src/mod.txt'],'other','mode is part of the image');
 await fs.chmod(path.join(repo,'src/mod.txt'),0o644);await fs.writeFile(path.join(repo,'src/base.txt'),'');
 assert.equal(states(await checkCodingFolder(repo,base,candidate))['src/base.txt'],'other','an emptied file is not a deletion');
});

test('classifyFolder is total and outside changes dominate',()=>{
 const f=(folder:'approved'|'base'|'other')=>({path:'a',change:'modify' as const,folder});
 assert.equal(classifyFolder([f('approved')],{checked:true,paths:['x']}),'changed-outside');
 assert.equal(classifyFolder([f('approved'),f('base')],{checked:false,paths:[]}),'partly-applied');
 assert.equal(classifyFolder([f('base'),f('other')],{checked:true,paths:[]}),'changed-outside');
});

test('path safety: symlinked file or directory is never followed; size cap; HEAD moved; missing folder',async()=>{
 const {repo,base,candidate,apply,restore}=await repoWithCandidate();
 const outsideDir=await fs.realpath(await fs.mkdtemp(path.join(home,'escape-')));await fs.writeFile(path.join(outsideDir,'mod.txt'),'two\n');await fs.writeFile(path.join(outsideDir,'new.txt'),'new\n');
 await apply();await fs.rm(path.join(repo,'src/mod.txt'));await fs.symlink(path.join(outsideDir,'mod.txt'),path.join(repo,'src/mod.txt'));
 const link=await checkCodingFolder(repo,base,candidate);assert.equal(link.state,'changed-outside');
 assert.deepEqual(link.files.find(f=>f.path==='src/mod.txt'),{path:'src/mod.txt',change:'modify',folder:'other',reason:'symlink'},'approved bytes behind a symlink are not accepted');
 await fs.rm(path.join(repo,'src'),{recursive:true});await fs.symlink(outsideDir,path.join(repo,'src'));
 const dir=await checkCodingFolder(repo,base,candidate);assert.ok(dir.files.every(f=>f.folder==='other'&&f.reason==='symlink'),JSON.stringify(dir.files));assert.equal(dir.state,'changed-outside');
 await fs.rm(path.join(repo,'src'));await fs.mkdir(path.join(repo,'src'));await fs.writeFile(path.join(repo,'src/keep.txt'),'keep\n');await restore();
 await fs.writeFile(path.join(repo,'src/new.txt'),'x'.repeat(300*1024));
 const big=await checkCodingFolder(repo,base,candidate);assert.equal(big.files.find(f=>f.path==='src/new.txt')!.reason,'too-large');
 await fs.rm(path.join(repo,'src/new.txt'));
 await fs.mkdir(path.join(repo,'src/new.txt'));
 assert.deepEqual((await checkCodingFolder(repo,base,candidate)).files.find(f=>f.path==='src/new.txt'),{path:'src/new.txt',change:'create',folder:'other',reason:'not-a-file'},'a directory at a target is reported');
 await fs.rmdir(path.join(repo,'src/new.txt'));
 await fs.rename(path.join(repo,'src'),path.join(repo,'src-aside'));await fs.writeFile(path.join(repo,'src'),'not a folder\n');
 const parentFile=await checkCodingFolder(repo,base,candidate);assert.ok(parentFile.files.every(f=>f.folder==='other'&&f.reason==='not-a-file'),'a file in place of a parent folder is never read as a deletion');assert.equal(parentFile.state,'changed-outside');
 await fs.rm(path.join(repo,'src'));await fs.rename(path.join(repo,'src-aside'),path.join(repo,'src'));
 const moved=await checkCodingFolder(repo,'0'.repeat(40),candidate);assert.equal(moved.outside.checked,false);assert.match(moved.outside.reason!,/different version/);
 await assert.rejects(checkCodingFolder(repo,'not-a-commit',candidate),/full task base/);
 const gone=repo+'-moved';await fs.rename(repo,gone);await assert.rejects(checkCodingFolder(repo,base,candidate),/missing or was moved; nothing was checked/);
 await fs.symlink(gone,repo);await assert.rejects(checkCodingFolder(repo,base,candidate),/not the same folder/);
});

async function unknownApply(){
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'WRITE',path:'src/base.txt',text:'changed\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build folder check'});assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 // An Apply that persisted its intent and then lost its owner: the outcome is unknown.
 const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const row=store.tasks.find((t:{id:string})=>t.id===task.id);row.status='applying';coding.parseCodingStore(store);await fs.writeFile(file,JSON.stringify(store));
 return {...f,task:approved,digest:approved.binding!.digest,file,store};
}

test('agent: no writes anywhere (fs snapshot and write traps); the approval is not restored and nothing is retried',async t=>{
 const f=await unknownApply();
 const candidate=(f.store.tasks.find((x:{id:string})=>x.id===f.task.id).binding.candidate) as CodingCandidate;
 for(const e of candidate.entries)if(e.after)await fs.writeFile(path.join(f.repo,e.path),e.after.text);
 const before=await snapshot(f.root,f.repo);
 const traps=(['writeFile','appendFile','rename','rm','unlink','mkdir','copyFile','chmod','symlink','truncate'] as const).map(m=>t.mock.method(fs,m,async()=>{throw new Error('Folder check write forbidden: '+m);}));
 const open=fs.open;const noWrite=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const flags=args[1];if(typeof flags==='string'&&/[wa+]/.test(flags)||typeof flags==='number'&&(flags&3)!==0)throw new Error('Folder check write open forbidden');return open(...args);});
 const result=await coding.checkCodingTaskFolder(f.task.id,f.digest);
 traps.forEach(m=>m.mock.restore());noWrite.mock.restore();
 assert.equal(result.state,'applied-confirmed',JSON.stringify(result));assert.equal(result.taskId,f.task.id);assert.equal(result.candidateDigest,f.digest);
 assert.deepEqual(await snapshot(f.root,f.repo),before,'store, sidecars, audit, index and folder are byte-identical');
 const after=JSON.parse(await fs.readFile(f.file,'utf8')).tasks.find((x:{id:string})=>x.id===f.task.id);assert.equal(after.status,'applying','status unchanged; approval not restored');
 await assert.rejects(coding.mergeTask(f.task.id,f.digest),/approval/i,'Apply stays refused after a check');
});

test('agent and route: merge permission, digest binding, eligible states, missing folder; route maps refusals',async()=>{
 const f=await unknownApply();const {handle}=await import('./routes/coding.js');let code=0,body:{ok:boolean;data?:{state:string};error?:{message:string}}={ok:false};
 const get=async(q:string)=>{await handle({req:{method:'GET'},res:{},url:new URL('http://localhost/coding/build/folder-check?'+q),sendJson:(_r:unknown,s:number,b:typeof body)=>{code=s;body=b;},readJson:async()=>({})} as unknown as import('./routes/types.js').RouteContext);return code;};
 assert.equal(await get(`id=${f.task.id}&candidateDigest=${f.digest}`),200);assert.equal(body.data!.state,'not-applied');
 assert.equal(await get(`id=${f.task.id}`),400);
 assert.equal(await get(`id=${f.task.id}&candidateDigest=${'0'.repeat(64)}`),409);assert.match(body.error!.message,/stale/);
 assert.equal(await get(`id=task_missing&candidateDigest=${f.digest}`),404);
 assert.equal(await get(`id=${f.task.id}&candidateDigest=${f.digest}&x=1`),200,'extra parameters are ignored');
 const store=JSON.parse(await fs.readFile(f.file,'utf8'));const row=store.tasks.find((t:{id:string})=>t.id===f.task.id);
 for(const status of ['review_ready','approved','merged']){row.status=status;await fs.writeFile(f.file,JSON.stringify(store));assert.equal(await get(`id=${f.task.id}&candidateDigest=${f.digest}`),409,status);assert.match(body.error!.message,/unknown/);}
 row.status='failed';await fs.writeFile(f.file,JSON.stringify(store));assert.equal(await get(`id=${f.task.id}&candidateDigest=${f.digest}`),200);
 const moved=f.repo+'-gone';await fs.rename(f.repo,moved);
 const snap=await snapshot(f.root);assert.equal(await get(`id=${f.task.id}&candidateDigest=${f.digest}`),409);assert.match(body.error!.message,/nothing was checked/);assert.deepEqual(await snapshot(f.root),snap);
 await fs.rename(moved,f.repo);
 const permissions=await import('./permissions.js');await permissions.revokeProject(f.project.id);
 assert.equal(await get(`id=${f.task.id}&candidateDigest=${f.digest}`),403);assert.match(body.error!.message,/Apply permission/);
});

test('CR MED-1: a live operation on the task refuses (function and route) and writes nothing; after it ends the call proceeds',async()=>{
 const {controls}=await import('./codingBuild.fixture.js');
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'done'});
 let open!:()=>void,held=0;const gate=new Promise<void>(r=>{open=r;});controls.hold=async()=>{held++;await gate;};
 const run=coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build folder check live'});
 const {handle}=await import('./routes/coding.js');let code=0,body:{ok:boolean;error?:{message:string}}={ok:false};
 const get=async(q:string)=>{await handle({req:{method:'GET'},res:{},url:new URL('http://localhost/coding/build/folder-check?'+q),sendJson:(_r:unknown,s:number,b:typeof body)=>{code=s;body=b;},readJson:async()=>({})} as unknown as import('./routes/types.js').RouteContext);return code;};
 try{
  for(let i=0;i<500&&held<1;i++)await new Promise(r=>setTimeout(r,10));assert.equal(held,1,'the Build operation is live and held');
  const id=(await coding.getCodingBuildCatalog()).tasks.find(t=>t.title==='Build folder check live')!.id,digest='a'.repeat(64);
  const before=await snapshot(f.root,f.repo);
  await assert.rejects(coding.checkCodingTaskFolder(id,digest),(e:Error&{status?:number})=>e.status===409&&/still running/.test(e.message));
  assert.equal(await get(`id=${id}&candidateDigest=${digest}`),409);assert.match(body.error!.message,/still running/);
  assert.deepEqual(await snapshot(f.root,f.repo),before,'nothing written by the refused checks');
  open();const task=await run;assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  // The same call now passes the live-operation gate and reaches the next one (status), not "still running".
  await assert.rejects(coding.checkCodingTaskFolder(id,digest),(e:Error)=>/unknown/.test(e.message)&&!/still running/.test(e.message));
  assert.equal(await get(`id=${id}&candidateDigest=${digest}`),409);assert.match(body.error!.message,/unknown/);
 }finally{open();controls.hold=undefined;await run.catch(()=>undefined);}
});

test('CR L-2: a component that cannot be inspected marks that file unreadable; the check continues',{skip:process.getuid?.()===0?'root ignores directory permissions':false},async()=>{
 const {repo,base,candidate}=await repoWithCandidate();const src=path.join(repo,'src');
 await fs.chmod(src,0o000);
 try{
  const r=await checkCodingFolder(repo,base,candidate);
  assert.ok(r.files.length===3&&r.files.every(f=>f.folder==='other'&&f.reason==='unreadable'),JSON.stringify(r.files));
  assert.equal(r.state,'changed-outside');assert.equal(r.outside.checked,false);
 }finally{await fs.chmod(src,0o755);}
 assert.equal((await checkCodingFolder(repo,base,candidate)).state,'not-applied');
});
