import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { prepareProjectChecks, runPreparedProjectChecks, PROJECT_CHECK_PROFILE, PROJECT_CHECK_PROFILE_DARWIN_27_2, type ProjectCheckRequest } from './codingProjectChecks.ts';
import { inspectDependencySource } from './codingDependencySnapshot.ts';
import { assertCodingClean, captureCodingCandidate, codingCandidateContentDigest, codingRepositoryIdentity } from './codingCandidate.ts';
import { fileHash } from './codingCheckRunner.ts';

const exec=promisify(execFile),here=path.dirname(fileURLToPath(import.meta.url));
const evidence=process.env.ZEROOS_CHECK_TEST_EVIDENCE;
const nodeSource=process.env.ZEROOS_CHECK_TEST_NODE!;
const compilerRoot=process.env.ZEROOS_CHECK_TEST_TYPESCRIPT!;
const native={skip:process.platform!=='darwin',concurrency:false,timeout:120_000};
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const goodTest=`import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {answer} from 'tiny';
test('private package and inherited denials',()=>{assert.equal(answer,42);const resolved=import.meta.resolve('tiny');console.log('PRIVATE_RESOLUTION='+resolved);assert.match(resolved,/\\/job\\/node_modules\\/tiny\\/index.js$/);assert.equal(process.env.NODE_PATH,undefined);assert.throws(()=>fs.readFileSync('__PRIMARY__'));assert.throws(()=>fs.writeFileSync(new URL(resolved),'bad'));assert.throws(()=>fs.readFileSync(new URL('../../unapproved/sentinel',import.meta.url)));});`;
async function fixture(code=goodTest,semanticError=false,extra:Record<string,Buffer|string>={}) {
  assert.ok(nodeSource&&compilerRoot,'Supply explicitly inspected existing Node/TypeScript paths');
  const root=await fs.mkdtemp('/private/tmp/zeroos-run7-project-'),primary=path.join(root,'primary'),worktreesRoot=path.join(root,'worktrees'),taskId='task_synthetic',install=path.join(root,'installation'),work=path.join(root,'work');
  let checkout=primary;
  for(const d of [checkout,install,work,path.join(root,'unapproved')])await fs.mkdir(d,{mode:0o700});
  await fs.writeFile(path.join(root,'unapproved/sentinel'),'unapproved synthetic sentinel');
  const manifest=JSON.stringify({name:'synthetic-check',version:'1.0.0',type:'module',dependencies:{tiny:'1.0.0'}})+'\n';
  const lock=JSON.stringify({name:'synthetic-check',version:'1.0.0',lockfileVersion:3,packages:{'':{dependencies:{tiny:'1.0.0'}},'node_modules/tiny':{version:'1.0.0'}}})+'\n';
  for(const d of [checkout,install]){await fs.writeFile(path.join(d,'package.json'),manifest);await fs.writeFile(path.join(d,'package-lock.json'),lock);}
  await fs.writeFile(path.join(checkout,'.gitignore'),'node_modules/\ndist/\n');
  await fs.writeFile(path.join(checkout,'test.test.mjs'),code.replace('__PRIMARY__',path.join(install,'node_modules/tiny/index.js')));
  await fs.writeFile(path.join(checkout,'main.ts'),`import {answer} from 'tiny';const value: number=answer;void value;\n`);
  await fs.writeFile(path.join(checkout,'tsconfig.json'),JSON.stringify({compilerOptions:{target:'ES2022',module:'NodeNext',moduleResolution:'NodeNext',strict:true,types:[],lib:['ES2022']},files:['main.ts']})+'\n');
  for(const [name,body] of Object.entries(extra)){await fs.mkdir(path.dirname(path.join(primary,name)),{recursive:true});await fs.writeFile(path.join(primary,name),body);}
  await fs.writeFile(path.join(primary,'app.mjs'),'export const result=42;\n');
  const packageRoot=path.join(install,'node_modules/tiny');await fs.mkdir(packageRoot,{recursive:true});
  await fs.writeFile(path.join(packageRoot,'package.json'),JSON.stringify({name:'tiny',version:'1.0.0',type:'module',main:'index.js',types:'index.d.ts'})+'\n');
  await fs.writeFile(path.join(packageRoot,'index.js'),'export const answer=42;\n');await fs.writeFile(path.join(packageRoot,'index.d.ts'),'export declare const answer: number;\n');
  await exec('/usr/bin/git',['init','-q',checkout]);
  const git=async(args:string[])=>exec('/usr/bin/git',['-c','core.hooksPath=/dev/null','-C',checkout,...args]);
  await git(['add','--','.gitignore','package.json','package-lock.json','test.test.mjs','main.ts','tsconfig.json','app.mjs',...Object.keys(extra)]);
  await git(['-c','user.name=Synthetic Fixture','-c','user.email=fixture@example.invalid','commit','-qm','synthetic base']);
  const base=(await git(['rev-parse','HEAD'])).stdout.trim();await fs.mkdir(worktreesRoot,{mode:0o700});
  const draft=path.join(worktreesRoot,taskId);await git(['worktree','add','--detach',draft,base]);checkout=draft;
  if(semanticError)await fs.writeFile(path.join(checkout,'main.ts'),"import {answer} from 'tiny';const value:string=answer;void value;\n");
  const helper=path.join(root,'helper');await exec('/usr/bin/clang',['-Wall','-Wextra','-Werror','-O2',path.join(here,'native/coding-check-helper.c'),'-o',helper]);
  const notes:unknown[]=[];
  async function request():Promise<ProjectCheckRequest> {
    return {version:1,jobId:path.basename(root)+'-'+notes.length,profileId:os.release()==='27.2.0'?PROJECT_CHECK_PROFILE_DARWIN_27_2:PROJECT_CHECK_PROFILE,primary:{root:primary,base,repository:await codingRepositoryIdentity(primary)},
      draft:{root:checkout,base,worktreesRoot,taskId,expectedDigest:codingCandidateContentDigest(await captureCodingCandidate(checkout,base)),repository:await codingRepositoryIdentity(checkout),identity:await inspectDependencySource(checkout,[checkout],{excludeGit:true}),manifestSha256:await fileHash(path.join(checkout,'package.json')),lockSha256:await fileHash(path.join(checkout,'package-lock.json'))},
      installation:{root:install,manifestSha256:await fileHash(path.join(install,'package.json')),lockSha256:await fileHash(path.join(install,'package-lock.json')),sources:[{root:packageRoot,identity:await inspectDependencySource(packageRoot)}],packages:[{name:'tiny',root:packageRoot}]},
      runtime:{source:nodeSource,sha256:await fileHash(nodeSource),version:'24.19.0'},compiler:{root:compilerRoot,identity:await inspectDependencySource(compilerRoot),version:'5.9.3'},
      helper:{path:helper,sha256:await fileHash(helper)},workParent:work,platform:{os:process.platform,arch:os.arch(),release:os.release()},
      effects:{read:'private-inputs',write:'scratch-output',network:false,extraExecutables:[]},testArgv:['--test','--test-concurrency=1','test.test.mjs'],typescript:{config:'tsconfig.json',traceResolution:true},limits:{wallMs:8000,graceMs:150,drainMs:700}};
  }
  return {root,primary,checkout,base,worktreesRoot,install,work,packageRoot,request,git,notes,
    invariant:async()=>{await assertCodingClean(primary,base);assert.equal((await git(['rev-parse','HEAD'])).stdout.trim(),base);assert.equal((await exec('/usr/bin/git',['-C',primary,'rev-parse','HEAD'])).stdout.trim(),base);},
    save:async(note:unknown)=>{notes.push(note);if(evidence){await fs.mkdir(evidence,{recursive:true});await fs.writeFile(path.join(evidence,path.basename(root)+'.json'),JSON.stringify({root,notes},null,2)+'\n');}},
    close:async()=>{
      // Every launched identity is audited independently before deletion.
      const identities=new Map<string,any>();const collect=(x:any)=>{if(!x||typeof x!=='object')return;if(x.pid&&x.sec&&typeof x.usec==='number')identities.set(`${x.pid}:${x.sec}:${x.usec}`,x);for(const v of Object.values(x))collect(v);};notes.forEach(collect);
      for(const entry of await fs.readdir(work)){for(const control of ['control-ts','control-tests']){const receipt=await fs.readFile(path.join(work,entry,control,'receipt.json'),'utf8').catch(()=>null);if(receipt)collect(JSON.parse(receipt));}}
      const live=async()=>{const out:any[]=[];for(const p of identities.values()){const got=JSON.parse((await exec(helper,['observe',String(p.pid),String(p.pid)])).stdout);out.push(...got.filter((a:any)=>a.pid===p.pid&&a.sec===p.sec&&a.usec===p.usec&&a.status!==5));}return out;};
      let remaining=await live();for(let i=0;remaining.length&&i<100;i++){await pause(25);remaining=await live();}
      const cleanup=[];for(const p of remaining){await exec(helper,['signal',String(p.pid),String(p.sec),String(p.usec),'9']);cleanup.push(p);}
      for(let i=0;remaining.length&&i<100;i++){await pause(25);remaining=await live();}assert.equal(remaining.length,0,'retain positively owned unresolved fixture');
      await fs.writeFile(path.join(evidence??root,path.basename(root)+'-cleanup.json'),JSON.stringify({root,identities:[...identities.values()],harnessCleanup:cleanup,remaining})+'\n');
      await fs.rm(root,{recursive:true,force:true});
    }};
}
test('Q2 native: a request for a different Darwin profile refuses before staging',native,async()=>{
  const f=await fixture();try {
    const request=await f.request();
    const unknownField = await prepareProjectChecks({...request,platform:Object.assign({}, request.platform, {extra:'unrecognized'})});
    assert.equal(unknownField.status,'unavailable');
    assert.match(unknownField.reason,/OS\/architecture profile/);
    assert.equal(unknownField.artifactRoot,undefined);
    request.profileId=os.release()==='27.2.0'?PROJECT_CHECK_PROFILE:PROJECT_CHECK_PROFILE_DARWIN_27_2;
    const result=await prepareProjectChecks(request);
    assert.equal(result.status,'unavailable');
    await f.save({unknownField, wrongHost:result});
    assert.match(result.reason,/OS\/architecture profile/);
    assert.equal(result.artifactRoot,undefined);
    assert.deepEqual(await fs.readdir(f.work),[]);
  }finally{await f.close();}
});
test('Q2 native: semantic error fails, correction and real package tests pass using private resolution',native,async()=>{
  const f=await fixture(goodTest,true);try {
    const input=await f.request(),before=await inspectDependencySource(f.packageRoot);
    input.typescript.traceResolution=false;
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);assert.ok(p.prepared);
    await fs.mkdir(path.join(p.artifactRoot!,'unapproved'));await fs.writeFile(path.join(p.artifactRoot!,'unapproved/sentinel'),'existing unapproved synthetic sibling');
    const r=await runPreparedProjectChecks(p.prepared!);await f.save(r);
    assert.equal(r.typescript.receipt?.binding.profileId,input.profileId);
    assert.equal(r.tests.receipt?.binding.profileId,input.profileId);
    assert.equal(r.static.status,'passed');assert.equal(r.typescript.status,'failed');assert.match(r.typescript.receipt!.stdout.text,/TS2322/);
    assert.equal(r.tests.status,'passed');assert.match(r.tests.receipt!.stdout.text,/PRIVATE_RESOLUTION=file:.*job\/node_modules\/tiny\/index.js/);
    const dependencyAfter=await inspectDependencySource(f.packageRoot),candidateAfter=await inspectDependencySource(f.checkout,[f.checkout],{excludeGit:true});assert.equal(dependencyAfter.digest,before.digest);assert.equal(candidateAfter.digest,input.draft.identity.digest);
    await f.save({immutability:{dependencyBefore:before.digest,dependencyAfter:dependencyAfter.digest,candidateBefore:input.draft.identity.digest,candidateAfter:candidateAfter.digest,runtimeSha256:await fileHash(nodeSource),compilerDigest:(await inspectDependencySource(compilerRoot)).digest},unapprovedSiblingExisted:true});
    await fs.writeFile(path.join(f.checkout,'main.ts'),"import {answer} from 'tiny';const value:number=answer;void value;\n");
    const corrected=await prepareProjectChecks(await f.request());await f.save(corrected);assert.equal(corrected.status,'ready',corrected.reason);
    const green=await runPreparedProjectChecks(corrected.prepared!);await f.save(green);assert.equal(green.typescript.status,'passed');assert.equal(green.tests.status,'passed');assert.match(green.typescript.receipt!.stdout.text,/job\/node_modules\/tiny\/index.d.ts/);assert.ok(green.typescript.receipt!.stdout.omittedBytes>0,'trace omissions stay explicit');assert.notEqual(green.binding,p.prepared!.binding);await f.invariant();
  }finally{await f.close();}
});
test('Q2 native: real assertion failure is a failed settled test, never skipped PASS',native,async()=>{
  const f=await fixture("import test from 'node:test';import assert from 'node:assert/strict';import {result} from './app.mjs';test('real failure',()=>assert.equal(result,42));");try {
    await fs.writeFile(path.join(f.checkout,'app.mjs'),'export const result=41;\n');
    const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'ready',p.reason);const r=await runPreparedProjectChecks(p.prepared!);await f.save(r);
    assert.equal(r.typescript.status,'passed');assert.equal(r.tests.status,'failed');assert.equal(r.tests.receipt!.settlement,'confirmed_foreground');assert.notEqual(r.tests.receipt!.exitCode,0);assert.equal(r.tests.receipt!.exitSignal,null);assert.match(r.tests.receipt!.stdout.text,/41 !== 42/);
    await fs.writeFile(path.join(f.checkout,'app.mjs'),'export const result=6*7;\n');
    const fixed=await prepareProjectChecks(await f.request());await f.save(fixed);assert.equal(fixed.status,'ready',fixed.reason);const green=await runPreparedProjectChecks(fixed.prepared!);await f.save(green);assert.equal(green.tests.status,'passed');assert.equal(green.typescript.status,'passed');assert.notEqual(green.binding,r.binding);await f.invariant();
  }finally{await f.close();}
});
test('Q2 admission: missing, mismatched, changed, unapproved or ineligible inputs never launch',native,async()=>{
  const f=await fixture();try {
    const original=await f.request();
    for(const change of [(a:ProjectCheckRequest)=>{a.installation.manifestSha256='0'.repeat(64);},(a:ProjectCheckRequest)=>{a.installation.packages=[];},(a:ProjectCheckRequest)=>{a.compiler.version='0.0.0';},(a:ProjectCheckRequest)=>{a.effects.extraExecutables=['/bin/sh'];},(a:ProjectCheckRequest)=>{a.installation.sources=[];}]) {
      const input=structuredClone(original);change(input);const r=await prepareProjectChecks(input);await f.save(r);assert.equal(r.status,'unavailable');
    }
    const manifestFile=path.join(f.install,'package.json'),manifestBytes=await fs.readFile(manifestFile);await fs.writeFile(manifestFile,JSON.stringify({name:'different installation'}));const mismatch=structuredClone(original);mismatch.installation.manifestSha256=await fileHash(manifestFile);const manifestRefused=await prepareProjectChecks(mismatch);await f.save(manifestRefused);assert.equal(manifestRefused.status,'unavailable');assert.match(manifestRefused.reason,/match.*manifest|manifest.*match/i);await fs.writeFile(manifestFile,manifestBytes);
    await fs.writeFile(path.join(f.packageRoot,'index.js'),'changed');const changed=await prepareProjectChecks(original);await f.save(changed);assert.equal(changed.status,'unavailable');
    await fs.rm(path.join(f.packageRoot,'index.js'));const missing=await prepareProjectChecks(original);await f.save(missing);assert.equal(missing.status,'unavailable');
    await fs.mkdir(path.join(f.checkout,'node_modules'));await fs.writeFile(path.join(f.checkout,'node_modules/ignored.js'),'installed');const dirty=await prepareProjectChecks(original);await f.save(dirty);assert.equal(dirty.status,'unavailable');assert.match(dirty.reason,/clean|candidate|draft/i);assert.equal(await fs.readFile(path.join(f.checkout,'node_modules/ignored.js'),'utf8'),'installed');
    for(const note of f.notes as any[])if(note.artifactRoot){assert.equal(await fs.stat(path.join(note.artifactRoot,'control-tests/started.json')).then(()=>true,()=>false),false);}
  }finally{await f.close();}
});
test('Q2 native: stale private inputs refuse launch; pre-preparation cancellation creates no job',native,async()=>{
  const f=await fixture();try {
    const input=await f.request(),abort=new AbortController();abort.abort();const stopped=await prepareProjectChecks(input,abort.signal);await f.save(stopped);assert.equal(stopped.status,'cancelled');assert.equal(stopped.artifactRoot,undefined);
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);
    await fs.writeFile(path.join(p.prepared!.jobs.tests.dependencies,'tiny/index.js'),'changed private input');
    const r=await runPreparedProjectChecks(p.prepared!);await f.save(r);assert.equal(r.typescript.status,'unavailable');assert.equal(r.tests.status,'unavailable');assert.equal(r.tests.receipt,undefined);
    assert.equal(await fs.stat(path.join(p.artifactRoot!,'control-tests/started.json')).then(()=>true,()=>false),false);
  }finally{await f.close();}
});
test('Q2 native: cancellation after launch uses existing runner and blocks further dispatch',native,async()=>{
  const f=await fixture("import test from 'node:test';test('bounded foreground wait',async()=>{await new Promise(r=>setTimeout(r,12000));});");try {
    const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'ready',p.reason);const controller=new AbortController(),pending=runPreparedProjectChecks(p.prepared!,controller.signal);
    const started=path.join(p.artifactRoot!,'control-tests/started.json');for(let i=0;i<400&&!await fs.stat(started).then(()=>true,()=>false);i++)await pause(25);
    assert.ok(await fs.stat(started));controller.abort();const r=await pending;await f.save(r);assert.equal(r.typescript.status,'passed');assert.equal(r.tests.status,'cancelled');assert.equal(r.tests.receipt!.reason,'stop');assert.equal(r.tests.receipt!.settlement,'confirmed_foreground');
  }finally{await f.close();}
});
test('Q2 native: internal aliases and explicitly included external declarations resolve privately',native,async()=>{
  const f=await fixture();try {
    await fs.rename(path.join(f.packageRoot,'index.js'),path.join(f.packageRoot,'implementation.js'));await fs.symlink('implementation.js',path.join(f.packageRoot,'index.js'));
    const external=path.join(f.root,'approved-types');await fs.mkdir(external);await fs.writeFile(path.join(external,'index.d.ts'),'export declare const answer: number;\n');
    const input=await f.request();await fs.rm(path.join(f.packageRoot,'index.d.ts'));await fs.symlink(path.join(external,'index.d.ts'),path.join(f.packageRoot,'index.d.ts'));
    const unavailable=await prepareProjectChecks(input);await f.save(unavailable);assert.equal(unavailable.status,'unavailable');assert.match(unavailable.reason,/unapproved/i);
    const roots=[f.packageRoot,external];input.installation.sources=[];for(const root of roots)input.installation.sources.push({root,identity:await inspectDependencySource(root,roots)});
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);
    const privateRoot=path.join(p.prepared!.jobs.tests.dependencies,'tiny');for(const name of ['index.js','index.d.ts'])assert.equal((await fs.lstat(path.join(privateRoot,name))).isSymbolicLink(),false);
    const r=await runPreparedProjectChecks(p.prepared!);await f.save(r);assert.equal(r.typescript.status,'passed');assert.equal(r.tests.status,'passed');
  }finally{await f.close();}
});
test('Q2 preparation cancellation during copy returns owned artifacts and never starts a check',native,async()=>{
  const f=await fixture();try {
    const input=await f.request(),controller=new AbortController();let triggered=false;
    const timer=setInterval(()=>{void fs.readdir(f.work).then(names=>{if(names.some(n=>n.startsWith('check-'))){triggered=true;controller.abort();}});},1);
    try {
      const r=await prepareProjectChecks(input,controller.signal);await f.save(r);assert.equal(triggered,true);assert.equal(r.status,'cancelled');assert.ok(r.artifactRoot);
      assert.equal(await fs.stat(path.join(r.artifactRoot!,'control-tests/started.json')).then(()=>true,()=>false),false);
      assert.equal(await fs.stat(path.join(r.artifactRoot!,'control-ts/started.json')).then(()=>true,()=>false),false);
    }finally{clearInterval(timer);}
  }finally{await f.close();}
});
test('Q2 native: monitoring loss preserves UNKNOWN and owned artifacts without retry',native,async()=>{
  const f=await fixture("import test from 'node:test';test('self-expiring foreground fixture',async()=>{await new Promise(r=>setTimeout(r,12000));});");try {
    const input=await f.request();input.typescript.traceResolution=false;
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);
    const pending=runPreparedProjectChecks(p.prepared!),started=path.join(p.artifactRoot!,'control-tests/started.json');
    for(let i=0;i<400&&!await fs.stat(started).then(()=>true,()=>false);i++)await pause(25);
    const rootPid=JSON.parse(await fs.readFile(started,'utf8')).pid;let acknowledged:any[]=[];
    for(let i=0;i<100;i++){acknowledged=JSON.parse((await exec(input.helper.path,['observe',String(rootPid),String(rootPid)])).stdout).filter((p:any)=>p.status!==5);if(new Set(acknowledged.map(p=>p.pid)).size>=2)break;await pause(25);}
    assert.ok(new Set(acknowledged.map(p=>p.pid)).size>=2);await pause(100);
    const backup=input.helper.path+'-owned-backup';await fs.rename(input.helper.path,backup);
    let r;try {r=await pending;await f.save({acknowledged,result:r});}finally{await fs.rename(backup,input.helper.path);}
    assert.equal(r.tests.status,'unknown');assert.equal(r.tests.receipt!.settlement,'unknown');assert.equal(r.tests.receipt!.cleanup.monitoringLost,true);assert.equal(r.retainArtifacts,true);assert.ok(await fs.stat(r.artifactRoot));
    assert.ok(r.tests.receipt!.observed.some(p=>p.pid===rootPid),'watchdog had observed owned work');
    assert.equal((await fs.readdir(path.join(r.artifactRoot,'control-tests'))).filter(n=>n==='job.json').length,1);
  }finally{await f.close();}
});
test('Q2 static/tool admission: tracked secret/whitespace findings and unqualified compiler bytes do not execute',native,async()=>{
  const f=await fixture();try {
    await fs.writeFile(path.join(f.checkout,'main.ts'),"const api_key='synthetic-not-a-real-secret';   \nvoid api_key;\n");
    const r=await prepareProjectChecks(await f.request());await f.save(r);assert.equal(r.status,'unavailable');assert.equal(r.static.status,'failed');assert.match(r.reason,/static/i);
    await fs.writeFile(path.join(f.checkout,'main.ts'),"const api_key='synthetic-not-a-real-secret';\nvoid api_key;\n");
    const secret=await prepareProjectChecks(await f.request());await f.save(secret);assert.equal(secret.static.status,'failed');assert.match(secret.reason,/secret/i);
    const input=await f.request(),fake=path.join(f.root,'fake-compiler');await fs.mkdir(fake);await fs.writeFile(path.join(fake,'package.json'),JSON.stringify({name:'typescript',version:'5.9.3'}));
    input.compiler.root=fake;input.compiler.identity=await inspectDependencySource(fake);
    const rejected=await prepareProjectChecks(input);await f.save(rejected);assert.equal(rejected.status,'unavailable');assert.match(rejected.reason,/compiler.*identity|unqualified compiler/i);
  }finally{await f.close();}
});

const baseAssets={'assets/logo.png':Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0]),'notes.txt':'a\r\nb\r\n','README.md':'Line one  \nLine two\n','data.txt':('x'.repeat(99)+'\n').repeat(3072)};
test('R6-01: valid uncommitted draft binds private bytes and native receipts with both HEADs unchanged',native,async()=>{
  const f=await fixture();try {
    const edited="import {answer} from 'tiny';export const doubled:number=answer*2;\n";await fs.writeFile(path.join(f.checkout,'main.ts'),edited);
    const input=await f.request(),p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);
    assert.equal(await fs.readFile(path.join(p.prepared!.jobs.tests.candidate,'main.ts'),'utf8'),edited);
    const r=await runPreparedProjectChecks(p.prepared!);await f.save(r);assert.equal(r.typescript.status,'passed');assert.equal(r.tests.status,'passed');
    for(const kind of ['typescript','tests'] as const){assert.equal(r[kind].receipt!.binding.draftDigest,input.draft.expectedDigest);assert.equal(r[kind].receipt!.binding.jobSha256,p.prepared!.jobs[kind].jobSha256);assert.equal(r[kind].receipt!.inputs!.candidate,p.prepared!.candidateInventory);}
    assert.equal(p.prepared!.copiedInventory,input.draft.identity.digest);assert.equal(codingCandidateContentDigest(p.prepared!.captured),input.draft.expectedDigest);
    await f.invariant();await f.save({headsUnchanged:f.base,primaryClean:true,privateBytes:edited,digest:input.draft.expectedDigest});
  }finally{await f.close();}
});
test('R6-01: arbitrary digest on an empty draft is rejected before preparation',native,async()=>{
  const f=await fixture();try {const input=await f.request();input.draft.expectedDigest='a'.repeat(64);const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'unavailable');assert.match(p.reason,/digest/i);assert.equal(p.artifactRoot,undefined);}finally{await f.close();}
});
for(const edited of [false,true])test(`R6-02: unchanged binary CRLF hard breaks and large text survive; edited=${edited}`,native,async()=>{
  const f=await fixture(goodTest,false,baseAssets);try {
    if(edited)await fs.writeFile(path.join(f.checkout,'main.ts'),"import {answer} from 'tiny';export const value:number=answer;\n");
    const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'ready',p.reason);assert.equal(p.static.status,'passed');
    for(const [name,bytes] of Object.entries(baseAssets))assert.deepEqual(await fs.readFile(path.join(p.prepared!.jobs.tests.candidate,name)),Buffer.from(bytes));
    if(edited){const r=await runPreparedProjectChecks(p.prepared!);await f.save(r);assert.equal(r.typescript.status,'passed');assert.equal(r.tests.status,'passed');}
    await f.invariant();await f.save({unchangedAssetsByteIdentical:Object.keys(baseAssets),primaryClean:true,headsUnchanged:f.base});
  }finally{await f.close();}
});
test('R6-01: stale draft, ignored addition, wrong identities/base/worktree and dirty primary never launch',native,async()=>{
  const f=await fixture();try {
    const original=await f.request();
    for(const mutate of [(a:ProjectCheckRequest)=>{a.draft.repository.inode++;},(a:ProjectCheckRequest)=>{a.primary.repository.commonInode++;},(a:ProjectCheckRequest)=>{a.draft.base='0'.repeat(40);},(a:ProjectCheckRequest)=>{a.draft.taskId='task_other';},(a:ProjectCheckRequest)=>{a.draft.root=f.primary;a.draft.repository=a.primary.repository;},(a:ProjectCheckRequest)=>{a.primary.base='0'.repeat(40);}]){
      const input=structuredClone(original);mutate(input);const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'unavailable');assert.equal(p.artifactRoot,undefined);
    }
    const p=await prepareProjectChecks(original);await f.save(p);assert.equal(p.status,'ready',p.reason);
    await fs.writeFile(path.join(f.checkout,'main.ts'),'export const changed=1;\n');
    const stale=await runPreparedProjectChecks(p.prepared!);await f.save(stale);assert.equal(stale.typescript.status,'unavailable');assert.equal(stale.typescript.receipt,undefined);assert.equal(stale.tests.receipt,undefined);
    const current=await f.request();await fs.mkdir(path.join(f.checkout,'dist'));await fs.writeFile(path.join(f.checkout,'dist/ignored.js'),'ignored addition');
    const ignored=await prepareProjectChecks(current);await f.save(ignored);assert.equal(ignored.status,'unavailable');assert.match(ignored.reason,/digest|changed/i);assert.equal(ignored.artifactRoot,undefined);
    await fs.rm(path.join(f.checkout,'dist'),{recursive:true});await fs.writeFile(path.join(f.primary,'main.ts'),'dirty primary');
    const dirty=await prepareProjectChecks(await f.request());await f.save(dirty);assert.equal(dirty.status,'unavailable');assert.match(dirty.reason,/Primary.*clean/);assert.equal(dirty.artifactRoot,undefined);
    await fs.writeFile(path.join(f.primary,'main.ts'),"import {answer} from 'tiny';const value: number=answer;void value;\n");await f.invariant();
    await fs.writeFile(path.join(f.checkout,'package.json'),JSON.stringify({name:'changed',type:'module',dependencies:{tiny:'1.0.0'}})+'\n');
    const mismatch=await prepareProjectChecks(await f.request());await f.save(mismatch);assert.equal(mismatch.status,'unavailable');assert.match(mismatch.reason,/installation.*manifest/i);assert.equal(mismatch.artifactRoot,undefined);
    assert.equal(await fs.stat(path.join(p.artifactRoot!,'control-ts/started.json')).then(()=>true,()=>false),false);
  }finally{await f.close();}
});
test('R6-02: add delete and executable mode changes copied; before-image secrets retained',native,async()=>{
  const f=await fixture(goodTest,false,{'remove.txt':'remove me\n','mode.txt':'mode only\n','old-secret.txt':"const password='synthetic-old-secret';\n"});try {
    await fs.writeFile(path.join(f.checkout,'added.txt'),'added\n');await fs.rm(path.join(f.checkout,'remove.txt'));await fs.chmod(path.join(f.checkout,'mode.txt'),0o755);
    const input=await f.request(),captured=await captureCodingCandidate(f.checkout,f.base);assert.deepEqual(captured.entries.map(e=>e.path),['added.txt','mode.txt','remove.txt']);
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);const copy=p.prepared!.jobs.tests.candidate;
    assert.equal(await fs.readFile(path.join(copy,'added.txt'),'utf8'),'added\n');assert.equal(await fs.stat(path.join(copy,'remove.txt')).then(()=>true,()=>false),false);assert.ok((await fs.stat(path.join(copy,'mode.txt'))).mode&0o111);
    await fs.rm(path.join(f.checkout,'old-secret.txt'));const secret=await prepareProjectChecks(await f.request());await f.save(secret);assert.equal(secret.static.status,'failed');assert.match(secret.reason,/secret/i);await f.invariant();
  }finally{await f.close();}
});
test('R6-02: changed binary and oversized text retain core capture refusal',native,async()=>{
  const f=await fixture(goodTest,false,baseAssets);try {
    await fs.writeFile(path.join(f.checkout,'assets/logo.png'),Buffer.from([0,1,2]));await assert.rejects(f.request(),/text|UTF|binary/i);
    await fs.writeFile(path.join(f.checkout,'assets/logo.png'),baseAssets['assets/logo.png']);await fs.writeFile(path.join(f.checkout,'data.txt'),'changed\n');await assert.rejects(f.request(),/scan limit/);
    await f.save({changedBinaryAndOversizeRefusedByCapture:true});await f.invariant();
  }finally{await f.close();}
});

test('R6-01: actual linked draft from a different repository is refused despite a valid digest',native,async()=>{
  const f=await fixture(),other=await fixture();try {
    const input=await f.request();input.draft=(await other.request()).draft;input.primary.base=input.draft.base; // Same supplied base label cannot substitute for shared repository identity.
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'unavailable');assert.match(p.reason,/different repository/);assert.equal(p.artifactRoot,undefined);await f.invariant();await other.invariant();
  }finally{await other.close();await f.close();}
});
test('N-1: changed CRLF bytes are eligible but legacy space-before-tab still fails',native,async()=>{
  const f=await fixture(goodTest,false,{'notes.txt':'a\r\nb\r\n'});try{
    await fs.writeFile(path.join(f.checkout,'notes.txt'),'changed\r\ntext\r\n');
    const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'ready',p.reason);assert.deepEqual(await fs.readFile(path.join(p.prepared!.jobs.tests.candidate,'notes.txt')),Buffer.from('changed\r\ntext\r\n'));
    await fs.writeFile(path.join(f.checkout,'notes.txt'),' \tindented\r\n');
    const bad=await prepareProjectChecks(await f.request());await f.save(bad);assert.equal(bad.static.status,'failed');assert.match(bad.reason,/whitespace/);await f.invariant();
  }finally{await f.close();}
});

test('Q2 native: pinned Node checks and tests the same React component before and after repair', native, async () => {
  const packages = ['react', '@types/react', 'csstype'];
  const dependencies = { react: '19.2.8' };
  const devDependencies = { '@types/react': '19.2.18' };
  const manifest = { name: 'greeting', type: 'module', dependencies, devDependencies };
  const lock = { lockfileVersion: 3, packages: {
    '': { dependencies, devDependencies },
    'node_modules/react': { version: '19.2.8' },
    'node_modules/@types/react': { version: '19.2.18', dependencies: { csstype: '^3.2.2' } },
    'node_modules/csstype': { version: '3.2.3' },
  } };
  const broken = [
    "import { createElement } from 'react';",
    'export function Greeting({name}: {name:string}) {',
    '  const greeting: string = name.length;',
    "  return createElement('h1', null, greeting);",
    '}', '',
  ].join('\n');
  const behaviorTest = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {isValidElement} from 'react';",
    "import {Greeting} from './Greeting.ts';",
    "test('greets the requested person', () => {",
    "  const heading = Greeting({name:'Ada'});",
    '  assert.ok(isValidElement(heading));',
    "  assert.equal(heading.type, 'h1');",
    "  assert.equal(heading.props.children, 'Hello, Ada');",
    '});', '',
  ].join('\n');
  const f = await fixture(behaviorTest, false, {
    'package.json': JSON.stringify(manifest),
    'package-lock.json': JSON.stringify(lock),
    'Greeting.ts': broken,
    'tsconfig.json': JSON.stringify({compilerOptions:{
      module:'NodeNext', moduleResolution:'NodeNext', strict:true, noEmit:true, types:[],
      target:'ES2022', lib:['ES2022','DOM'],
    }, files:['Greeting.ts']}),
  });
  try {
    for (const file of ['package.json', 'package-lock.json']) {
      await fs.copyFile(path.join(f.primary, file), path.join(f.install, file));
    }
    const installed: ProjectCheckRequest['installation']['packages'] = [];
    const sources: ProjectCheckRequest['installation']['sources'] = [];
    for (const name of packages) {
      const from = await fs.realpath(path.join(here, '../node_modules', name));
      const root = path.join(f.install, 'node_modules', name);
      await fs.mkdir(path.dirname(root), { recursive: true });
      await fs.cp(from, root, { recursive: true });
      installed.push({ name, root });
      sources.push({ root, identity: await inspectDependencySource(root) });
    }
    async function run() {
      const request = await f.request();
      request.installation.packages = installed;
      request.installation.sources = sources;
      request.typescript.traceResolution = false;
      const prepared = await prepareProjectChecks(request);
      await f.save(prepared);
      assert.equal(prepared.status, 'ready', prepared.reason);
      assert.ok(prepared.prepared);
      const result = await runPreparedProjectChecks(prepared.prepared);
      await f.save(result);
      assert.equal(result.typescript.receipt?.binding.draftDigest, request.draft.expectedDigest);
      assert.equal(result.tests.receipt?.binding.draftDigest, request.draft.expectedDigest);
      assert.equal(result.typescript.receipt?.settlement, 'confirmed_foreground');
      assert.equal(result.tests.receipt?.settlement, 'confirmed_foreground');
      return result;
    }
    const testPath = path.join(f.checkout, 'test.test.mjs'), testHash = await fileHash(testPath);
    const red = await run();
    assert.equal(red.typescript.status, 'failed');
    assert.match(red.typescript.receipt!.stdout.text, /Greeting\.ts.*TS2322/);
    assert.equal(red.tests.status, 'failed');
    assert.match(red.tests.receipt!.stdout.text, /greets the requested person/);
    assert.match(red.tests.receipt!.stdout.text, /Hello, Ada/);

    await fs.writeFile(path.join(f.checkout, 'Greeting.ts'), broken.replace('name.length', "'Hello, ' + name"));
    const green = await run();
    assert.equal(green.typescript.status, 'passed', green.typescript.reason);
    assert.equal(green.tests.status, 'passed', green.tests.reason);
    assert.match(green.tests.receipt!.stdout.text, /greets the requested person/);
    assert.notEqual(green.tests.receipt!.binding.draftDigest, red.tests.receipt!.binding.draftDigest);
    assert.equal(await fileHash(testPath), testHash);
    await f.invariant();
  } finally {
    await f.close();
  }
});
