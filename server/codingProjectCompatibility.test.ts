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
const native={skip:process.platform!=='darwin',concurrency:false,timeout:120_000};
const evidence=process.env.ZEROOS_CHECK_TEST_EVIDENCE;
const nodeSource=process.env.ZEROOS_CHECK_TEST_NODE!,compilerRoot=process.env.ZEROOS_CHECK_TEST_TYPESCRIPT!;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
type Options={outerRange?:string;remove?:string;peerRange?:string;missingPeer?:boolean};
async function fixture(options:Options={}) {
  assert.ok(nodeSource&&compilerRoot);
  const root=await fs.mkdtemp('/private/tmp/zeroos-run8-project-'),primary=path.join(root,'primary'),worktreesRoot=path.join(root,'worktrees'),taskId='task_compat',install=path.join(root,'installation'),work=path.join(root,'work');
  for(const d of [primary,install,work,worktreesRoot])await fs.mkdir(d,{mode:0o700});
  const manifest={name:'compat',version:'1.0.0',type:'module',dependencies:{'@acme/outer':options.outerRange??'^2.0.0',tiny:'^1.0.0','peer-user':'~1.0.0'},devDependencies:{'@types/fixture':'^1.0.0'},optionalDependencies:{'@acme/linux-only':'^1.0.0'}};
  const lock={name:'compat',version:'1.0.0',lockfileVersion:3,packages:{'':{dependencies:manifest.dependencies,devDependencies:manifest.devDependencies,optionalDependencies:manifest.optionalDependencies},
    'node_modules/@acme/outer':{version:'2.1.0',integrity:'sha512-synthetic-artifact-digest',resolved:'https://registry.invalid/synthetic.tgz',dependencies:{tiny:'^2.0.0'}},
    'node_modules/@acme/outer/node_modules/tiny':{version:'2.2.0'},
    'node_modules/tiny':{version:'1.1.0'},
    'node_modules/peer-user':{version:'1.0.2',peerDependencies:{tiny:options.peerRange??'^1.0.0','missing-peer':'^3.0.0'},peerDependenciesMeta:{'missing-peer':{optional:!options.missingPeer}}},
    'node_modules/@types/fixture':{version:'1.0.1'},
    'node_modules/@acme/linux-only':{version:'1.0.0',optional:true,os:['linux']}}};
  for(const d of [primary,install]){await fs.writeFile(path.join(d,'package.json'),JSON.stringify(manifest)+'\n');await fs.writeFile(path.join(d,'package-lock.json'),JSON.stringify(lock)+'\n');}
  const files:Record<string,string>={'.gitignore':'node_modules/\n',
    'config/tsconfig.base.json':`{ // local JSONC base\n "compilerOptions": {"target":"ES2022","lib":["ES2022","DOM","DOM.Iterable"],"module":"ESNext","moduleResolution":"bundler","jsx":"react-jsx","strict":true,"noEmit":true,"types":["fixture"],"baseUrl":"..","paths":{"@/*":["./src/*"]},},\n}`,
    'tsconfig.json':`{ "extends":"./config/tsconfig.base.json", "include":["src","server/**/*.ts"], "exclude":["src/ignored.ts"], }`,
    'src/value.ts':'export const value=40;\n',
    'src/main.ts':"import {value} from '@/value';import {answer} from '@acme/outer';const checked: string=value+answer+ambientReady;void checked;\n",
    'src/ignored.ts':"const ignored:string=42;void ignored;\n",
    'server/entry.ts':"import {value} from '../src/value';const serverValue:number=value;void serverValue;\n",
    'test.test.mjs':`import test from 'node:test';import assert from 'node:assert/strict';import {answer} from '@acme/outer';import {value} from 'tiny';import {peer} from 'peer-user';test('nested private resolution',()=>{assert.equal(answer,42);assert.equal(value,7);assert.equal(peer,7);console.log('PRIVATE_ROOT='+import.meta.resolve('tiny'));});\n`,
    'assets/pixel.png':'PNG\0synthetic unchanged binary', 'notes.txt':'unchanged  \r\n'};
  for(const [name,body] of Object.entries(files)){await fs.mkdir(path.dirname(path.join(primary,name)),{recursive:true});await fs.writeFile(path.join(primary,name),body);}
  const packages=[
    {name:'@acme/outer',location:'node_modules/@acme/outer',version:'2.1.0',files:{'index.js':"import {value} from 'tiny';export const answer=value+40;\n",'index.d.ts':"import {value} from 'tiny';export declare const answer:number;\n"},extra:{dependencies:{tiny:'^2.0.0'}}},
    {name:'tiny',location:'node_modules/@acme/outer/node_modules/tiny',version:'2.2.0',files:{'index.js':'export const value=2;\n','index.d.ts':'export declare const value:number;\n'},extra:{}},
    {name:'tiny',location:'node_modules/tiny',version:'1.1.0',files:{'index.js':'export const value=7;\n','index.d.ts':'export declare const value:number;\n'},extra:{}},
    {name:'peer-user',location:'node_modules/peer-user',version:'1.0.2',files:{'index.js':"import {value} from 'tiny';export const peer=value;\n",'index.d.ts':'export declare const peer:number;\n'},extra:{peerDependencies:{tiny:options.peerRange??'^1.0.0','missing-peer':'^3.0.0'},peerDependenciesMeta:{'missing-peer':{optional:!options.missingPeer}}}},
    {name:'@types/fixture',location:'node_modules/@types/fixture',version:'1.0.1',files:{'index.d.ts':'declare const ambientReady:number;\n'},extra:{types:'index.d.ts'}}
  ];
  const installed=[] as {name:string;location:string;root:string}[];
  for(const p of packages){if(p.location===options.remove)continue;const at=path.join(install,p.location);await fs.mkdir(at,{recursive:true});await fs.writeFile(path.join(at,'package.json'),JSON.stringify({name:p.name,version:p.version,type:'module',main:'index.js',types:'index.d.ts',...p.extra})+'\n');for(const [name,body] of Object.entries(p.files))await fs.writeFile(path.join(at,name),body);installed.push({name:p.name,location:p.location,root:at});}
  await exec('/usr/bin/git',['init','-q',primary]);const git=async(rootPath:string,args:string[])=>exec('/usr/bin/git',['-c','core.hooksPath=/dev/null','-C',rootPath,...args]);
  await git(primary,['add','--',...Object.keys(files),'package.json','package-lock.json']);await git(primary,['-c','user.name=Synthetic','-c','user.email=fixture@example.invalid','commit','-qm','synthetic base']);
  const base=(await git(primary,['rev-parse','HEAD'])).stdout.trim(),draft=path.join(worktreesRoot,taskId);await git(primary,['worktree','add','--detach',draft,base]);
  const helper=path.join(root,'helper');await exec('/usr/bin/clang',['-Wall','-Wextra','-Werror','-O2',path.join(here,'native/coding-check-helper.c'),'-o',helper]);
  const notes:unknown[]=[];
  async function request():Promise<ProjectCheckRequest>{return {version:1,jobId:path.basename(root)+'-'+notes.length,profileId:os.release()==='27.2.0'?PROJECT_CHECK_PROFILE_DARWIN_27_2:PROJECT_CHECK_PROFILE,
    primary:{root:primary,base,repository:await codingRepositoryIdentity(primary)},
    draft:{root:draft,base,worktreesRoot,taskId,expectedDigest:codingCandidateContentDigest(await captureCodingCandidate(draft,base)),repository:await codingRepositoryIdentity(draft),identity:await inspectDependencySource(draft,[draft],{excludeGit:true}),manifestSha256:await fileHash(path.join(draft,'package.json')),lockSha256:await fileHash(path.join(draft,'package-lock.json'))},
    installation:{root:install,manifestSha256:await fileHash(path.join(install,'package.json')),lockSha256:await fileHash(path.join(install,'package-lock.json')),sources:await Promise.all(installed.map(async p=>({root:p.root,identity:await inspectDependencySource(p.root,[p.root],{excludeNestedNodeModules:true}),excludeNestedNodeModules:true}))),packages:installed},
    runtime:{source:nodeSource,sha256:await fileHash(nodeSource),version:'24.19.0'},compiler:{root:compilerRoot,identity:await inspectDependencySource(compilerRoot),version:'5.9.3'},
    helper:{path:helper,sha256:await fileHash(helper)},workParent:work,platform:{os:process.platform,arch:os.arch(),release:os.release()},effects:{read:'private-inputs',write:'scratch-output',network:false,extraExecutables:[]},testArgv:['--test','--test-concurrency=1','test.test.mjs'],typescript:{config:'tsconfig.json'},limits:{wallMs:8000,graceMs:150,drainMs:700}};}
  const save=async(note:unknown)=>{notes.push(note);if(evidence){await fs.mkdir(evidence,{recursive:true});await fs.writeFile(path.join(evidence,path.basename(root)+'.json'),JSON.stringify({root,notes},null,2)+'\n');}};
  const started=async()=>{const out=[] as string[];for(const n of await fs.readdir(work))for(const kind of ['control-ts','control-tests'])if(await fs.stat(path.join(work,n,kind,'started.json')).then(()=>true,()=>false))out.push(n+'/'+kind);return out;};
  const invariant=async()=>{await assertCodingClean(primary,base);assert.equal((await git(primary,['rev-parse','HEAD'])).stdout.trim(),base);assert.equal((await git(draft,['rev-parse','HEAD'])).stdout.trim(),base);};
  const close=async()=>{const ids=new Map<string,any>();const collect=(x:any)=>{if(!x||typeof x!=='object')return;if(x.pid&&x.sec&&typeof x.usec==='number')ids.set(`${x.pid}:${x.sec}:${x.usec}`,x);for(const v of Object.values(x))collect(v);};notes.forEach(collect);
    for(const n of await fs.readdir(work))for(const kind of ['control-ts','control-tests']){const r=await fs.readFile(path.join(work,n,kind,'receipt.json'),'utf8').catch(()=>null);if(r)collect(JSON.parse(r));}
    const live=async()=>{const out:any[]=[];for(const p of ids.values()){const got=JSON.parse((await exec(helper,['observe',String(p.pid),String(p.pid)])).stdout);out.push(...got.filter((a:any)=>a.pid===p.pid&&a.sec===p.sec&&a.usec===p.usec&&a.status!==5));}return out;};
    let remaining=await live();for(let i=0;remaining.length&&i<100;i++){await pause(25);remaining=await live();}assert.equal(remaining.length,0,'Unsettled exact identity retained');
    if(evidence)await fs.writeFile(path.join(evidence,path.basename(root)+'-cleanup.json'),JSON.stringify({root,identities:[...ids.values()],remaining})+'\n');await fs.rm(root,{recursive:true,force:true});};
  return {root,primary,draft,install,work,base,request,save,started,invariant,close};
}

test('O-3 native: ranged nested/scoped packages and JSONC config fail then pass after uncommitted repair',native,async()=>{
  const f=await fixture();try{
    const input=await f.request();const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'ready',p.reason);assert.ok(p.prepared);assert.equal(p.prepared.typescriptParserSha256,await fileHash(path.join(compilerRoot,'lib/typescript.js')));assert.equal(p.prepared.semverSha256,'d89ed53251e85463bf4300ae9a3e258dc75eb73eb2820d524bd05f4451bed3d4');
    const selected=(p.prepared as any).configSelection as {files:{path:string;sha256:string}[];chain:{path:string;sha256:string}[]};assert.ok(selected.files.some(x=>x.path.endsWith('/src/main.ts')));assert.ok(selected.files.some(x=>x.path.endsWith('/server/entry.ts')));assert.ok(selected.chain.some(x=>x.path.endsWith('/config/tsconfig.base.json')));assert.ok(!selected.files.some(x=>x.path.endsWith('/src/ignored.ts')));
    const nested=path.join(p.prepared.jobs.tests.dependencies,'@acme/outer/node_modules/tiny/index.js');assert.match(await fs.readFile(nested,'utf8'),/value=2/);assert.equal(await fs.stat(path.join(p.prepared.jobs.tests.dependencies,'@acme/linux-only')).then(()=>true,()=>false),false);
    const bad=await runPreparedProjectChecks(p.prepared);await f.save(bad);assert.equal(bad.typescript.status,'failed');assert.match(bad.typescript.receipt!.stdout.text,/TS2322/);assert.equal(bad.tests.status,'passed');assert.match(bad.tests.receipt!.stdout.text,/PRIVATE_ROOT=file:.*job\/node_modules\/tiny\/index.js/);
    await fs.writeFile(path.join(f.draft,'src/main.ts'),"import {value} from '@/value';import {answer} from '@acme/outer';const checked:number=value+answer+ambientReady;void checked;\n");
    const corrected=await prepareProjectChecks(await f.request());await f.save(corrected);assert.equal(corrected.status,'ready',corrected.reason);const green=await runPreparedProjectChecks(corrected.prepared!);await f.save(green);assert.equal(green.typescript.status,'passed');assert.equal(green.tests.status,'passed');assert.notEqual(green.binding,bad.binding);await f.invariant();
  }finally{await f.close();}
});
test('O-3: missing required, mismatched range and required peer refuse before launch',native,async()=>{
  for(const options of [{remove:'node_modules/@acme/outer/node_modules/tiny'},{outerRange:'^3.0.0'},{peerRange:'^2.0.0'},{missingPeer:true}]){
    const f=await fixture(options);try{const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'unavailable');assert.equal(p.artifactRoot,undefined);assert.deepEqual(await f.started(),[]);await f.invariant();}finally{await f.close();}
  }
});
test('O-3: config chain missing, circular and outside approved view; zero files refuse',native,async()=>{
  const f=await fixture();try{
    for(const content of ['{"extends":"./missing.json"}','{"extends":"./tsconfig.json"}','{"extends":"../outside.json"}','{"files":[],"include":[]}']){
      await fs.writeFile(path.join(f.draft,'tsconfig.json'),content);const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'unavailable',content);assert.deepEqual(await f.started(),[]);
    }await f.invariant();
  }finally{await f.close();}
});
test('N-1: a changed CRLF file keeps bytes and legacy indentation rules',native,async()=>{
  const f=await fixture();try{await fs.writeFile(path.join(f.draft,'notes.txt'),'changed\r\ntext\r\n');const p=await prepareProjectChecks(await f.request());await f.save(p);assert.equal(p.status,'ready',p.reason);assert.deepEqual(await fs.readFile(path.join(p.prepared!.jobs.tests.candidate,'notes.txt')),Buffer.from('changed\r\ntext\r\n'));
    await fs.writeFile(path.join(f.draft,'notes.txt'),' \tindented\r\n');const bad=await prepareProjectChecks(await f.request());await f.save(bad);assert.equal(bad.static.status,'failed');assert.match(bad.reason,/whitespace/);await f.invariant();
  }finally{await f.close();}
});

test('O-3: an unapproved nested source and an installed version unlike its lock refuse dispatch',native,async()=>{
  const f=await fixture();try{
    const original=await f.request(),unapproved=structuredClone(original);
    unapproved.installation.sources=unapproved.installation.sources.filter(a=>!a.root.endsWith('/@acme/outer/node_modules/tiny'));
    const missing=await prepareProjectChecks(unapproved);await f.save(missing);assert.equal(missing.status,'unavailable');assert.equal(missing.artifactRoot,undefined);
    const source=path.join(f.install,'node_modules/@acme/outer/package.json');const pkg=JSON.parse(await fs.readFile(source,'utf8'));pkg.version='2.9.9';await fs.writeFile(source,JSON.stringify(pkg)+'\n');
    const changed=await f.request();changed.installation.sources=await Promise.all(changed.installation.sources.map(async a=>a.root===path.dirname(source)?{...a,identity:await inspectDependencySource(a.root,[a.root],{excludeNestedNodeModules:true})}:a));
    const mismatch=await prepareProjectChecks(changed);await f.save(mismatch);assert.equal(mismatch.status,'unavailable');assert.match(mismatch.reason,/identity differs from lock/i);assert.equal(mismatch.artifactRoot,undefined);
    assert.deepEqual(await f.started(),[]);await f.invariant();
  }finally{await f.close();}
});
test('O-3: a selected optional package cannot contradict its locked platform',native,async()=>{
  const f=await fixture();try{
    const root=path.join(f.install,'node_modules/@acme/linux-only');await fs.mkdir(root,{recursive:true});
    await fs.writeFile(path.join(root,'package.json'),JSON.stringify({name:'@acme/linux-only',version:'1.0.0',os:['darwin'],type:'module'})+'\n');
    const input=await f.request();input.installation.sources.push({root,identity:await inspectDependencySource(root,[root],{excludeNestedNodeModules:true}),excludeNestedNodeModules:true});
    input.installation.packages.push({name:'@acme/linux-only',location:'node_modules/@acme/linux-only',root});
    const p=await prepareProjectChecks(input);await f.save(p);assert.equal(p.status,'unavailable');assert.match(p.reason,/platform|metadata/i);assert.equal(p.artifactRoot,undefined);assert.deepEqual(await f.started(),[]);
  }finally{await f.close();}
});
