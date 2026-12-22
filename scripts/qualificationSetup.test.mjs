import {readPublicGuardFiles} from './repository-privacy.mjs';
// U28 fresh setup from the installed release. Each case uses its own temporary
// HOME (mkdtemp) and a disposable release folder whose scripts/ holds a copy of
// qualification-setup.mjs. Only the packaged Python account owner is substituted
// (prepare/finish emulate scripts/qualification.py:74-93); the real dataRoot,
// Identity and runtime preflight owners run. The pinned Recall model weights cannot be
// fabricated, so the semantic manifest owner is substituted with a synthetic pin
// except in the case that proves the real pin refuses synthetic weights.
import {test,mock,after,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import * as childProcess from 'node:child_process';
import * as realSemantic from '../server/semanticExecution.ts';
import * as realPreflight from '../server/runtimePreflight.ts';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const packaged=await readPublicGuardFiles(repo);
const guideOnly=packaged?{skip:'Private setup guide requires the engineering checkout.'}:{};
if(packaged)assert.ok(!packaged.some(([name])=>/^docs\/U28-FRESH-SETUP/i.test(name)));
const top=await fs.mkdtemp(path.join(os.tmpdir(),'qualification-setup-'));
after(async()=>{await fs.rm(top,{recursive:true,force:true});});
const releaseDir=path.join(top,'release');
await fs.mkdir(path.join(releaseDir,'scripts'),{recursive:true});
await fs.copyFile(path.join(repo,'scripts/qualification-setup.mjs'),path.join(releaseDir,'scripts/qualification-setup.mjs'));
for(const name of ['server','shared','node_modules','package.json'])await fs.symlink(path.join(repo,name),path.join(releaseDir,name));
await fs.writeFile(path.join(releaseDir,'qualification-build.json'),JSON.stringify({schema:2,account:'synthetic',uid:1,home:'/synthetic'}));
const script=pathToFileURL(path.join(releaseDir,'scripts/qualification-setup.mjs')).href;
const basePython=path.join(top,'base-python');await fs.mkdir(basePython);
const REV=realSemantic.SEMANTIC_MODEL_METADATA.revision;
const MODEL_DIR=realSemantic.SEMANTIC_MODEL_DIRECTORY;
const MODEL_REL='models/recall/'+MODEL_DIR;
const SECRETS=['SECRET-PERSON-7f3a','SECRET-TOKEN-9c1e','SECRET-KEY-2b8d'];
const WEIGHTS='synthetic-weights';
// Exact refusal for an existing target, empty or not (Coordinator ruling on Q4).
const EXISTS='~/zeroos-qualification already exists. Move it aside first (mv -n). Nothing was changed.';
let plantApproval=false;
const LEXICAL='Recall falls back to lexical search until it is admitted.';
const sha=text=>createHash('sha256').update(text).digest('hex');

// Fault-injection hooks for single cases; all are cleared after every case.
const hooks={};
afterEach(()=>{for(const key of Object.keys(hooks))delete hooks[key];});

// prepare/finish as scripts/qualification.py schema 2, against the current HOME.
mock.module('node:child_process',{namedExports:{...childProcess,execFileSync:(_program,args)=>{
 const home=process.env.HOME,parent=path.join(home,'zeroos-qualification'),config=path.join(parent,'.zeroos');
 if(args.at(-1)==='prepare'){
  if(existsSync(parent)||existsSync(config))throw new Error('Setup requires new synthetic root and new configuration; nothing reset');
  mkdirSync(parent,{mode:0o700});mkdirSync(path.join(parent,'data'),{mode:0o700});mkdirSync(config,{mode:0o700});
  return JSON.stringify(hooks.prepareRoot?hooks.prepareRoot(parent):path.join(parent,'data'));
 }
 if(args.at(-1)==='finish'){
  writeFileSync(path.join(config,'config.json'),JSON.stringify({dataRoot:path.join(parent,'data'),layoutVersion:1}),{flag:'wx',mode:0o600});
  writeFileSync(path.join(config,'qualification.json'),JSON.stringify({schema:1,root:path.join(parent,'data')}),{flag:'wx',mode:0o600});
  if(plantApproval)writeFileSync(path.join(config,'semantic-recall-approval.json'),'planted',{flag:'wx',mode:0o600});
  hooks.afterFinish?.(parent);
  return '{}';
 }
 throw new Error('Unexpected account provisioning call');
}}});

// The account database home (pw_dir) equals the temporary HOME unless a case overrides it.
const osWrap={...os,userInfo:(...a)=>hooks.userInfo?hooks.userInfo():{...os.userInfo(...a),homedir:process.env.HOME}};
mock.module('node:os',{defaultExport:osWrap,namedExports:osWrap});
// Filesystem calls go to the real implementation unless a case installs a hook.
const fsWrap={...fs};
for(const name of ['lstat','stat','rename','open'])fsWrap[name]=(...a)=>hooks[name]?hooks[name](fs[name],...a):fs[name](...a);
mock.module('node:fs/promises',{defaultExport:fsWrap,namedExports:fsWrap});
// The real runtime preflight runs; a case may alter its result to model a late change.
const preflightUrl=pathToFileURL(path.join(repo,'server/runtimePreflight.ts')).href;
mock.module(preflightUrl,{namedExports:{...realPreflight,runRuntimePreflight:async(input,deps)=>{
 const result=await realPreflight.runRuntimePreflight(input,deps);return hooks.preflight?hooks.preflight(input,result):result;}}});

// Synthetic manifest owner: same contract as server/semanticExecution.ts, synthetic pin.
const syntheticMeta={...realSemantic.SEMANTIC_MODEL_METADATA,weightsSha256:sha(WEIGHTS)};
function parseSynthetic(value){
 if(!value||value.schemaVersion!==1||value.modelId!==syntheticMeta.modelId||value.revision!==REV||!value.files)throw new Error('Incompatible');
 if(value.files['model.safetensors']!==syntheticMeta.weightsSha256)throw new Error('pin');
 return {schemaVersion:1,modelId:syntheticMeta.modelId,revision:REV,files:Object.fromEntries(Object.entries(value.files).sort())};
}
async function captureSynthetic(dir){
 const files={};
 async function walk(rel){for(const name of (await fs.readdir(path.join(dir,rel))).sort()){const r=rel?rel+'/'+name:name,info=await fs.lstat(path.join(dir,r));
  if(info.isSymbolicLink())throw new Error('link');if(info.isDirectory())await walk(r);else if(!/^(README|LICENSE)/i.test(name))files[r]=sha(await fs.readFile(path.join(dir,r)));}}
 await walk('');return parseSynthetic({schemaVersion:1,modelId:syntheticMeta.modelId,revision:REV,files});
}
const semanticUrl=pathToFileURL(path.join(repo,'server/semanticExecution.ts')).href;
// Mocked once; each case chooses the synthetic pin or the real owner.
let realPin=false;
mock.module(semanticUrl,{namedExports:{...realSemantic,SEMANTIC_MODEL_METADATA:syntheticMeta,
 parseExecutionManifest:v=>realPin?realSemantic.parseExecutionManifest(v):parseSynthetic(v),
 captureExecutionManifest:d=>hooks.capture?hooks.capture(d):realPin?realSemantic.captureExecutionManifest(d):captureSynthetic(d),
 executionIdentity:m=>realPin?realSemantic.executionIdentity(m):sha(JSON.stringify(parseSynthetic(m)))}});
function useSyntheticPin(){realPin=false;}
function useRealPin(){realPin=true;}

let run=0;
async function newHome(){const home=await fs.mkdtemp(path.join(top,'home-'));process.env.HOME=home;return home;}
async function write(file,text,mode=0o600){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text,{mode});}
// An old root as RB3 step 6.3d leaves it: person data, config, keys, plus runtime and model.
async function makeAside(home,stamp,{model=true,runtime=true,approval=true,venvFor,venvCommand}={}){
 const aside=path.join(home,'zeroos-qualification.pre-rb3-'+stamp),data=path.join(aside,'data');
 await write(path.join(data,'conversations/c1.json'),JSON.stringify({text:SECRETS[0]}));
 await write(path.join(data,'identity/store.json'),JSON.stringify({passkey:SECRETS[2]}));
 await write(path.join(data,'library/doc.txt'),SECRETS[0]);
 await write(path.join(data,'runtime/session.json'),JSON.stringify({session:SECRETS[1]}));
 await write(path.join(data,'.zeroos-root'),'');
 await write(path.join(aside,'.zeroos/config.json'),JSON.stringify({dataRoot:path.join(home,'zeroos-qualification/data'),token:SECRETS[1]}));
 await write(path.join(aside,'.zeroos-private-connection/key.pem'),SECRETS[2]);
 const files={};
 if(model){
  const dir=path.join(data,MODEL_REL);
  for(const [name,text] of [['model.safetensors',WEIGHTS],['config.json','{"hidden":384}'],['tokenizer.json','{"t":1}'],['README.md','readme']]){await write(path.join(dir,name),text,0o644);if(name!=='README.md')files[name]=sha(text);}
  if(approval)await write(path.join(aside,'.zeroos/semantic-recall-approval.json'),JSON.stringify({schemaVersion:1,modelId:syntheticMeta.modelId,revision:REV,files}));
 }
 if(runtime){
  const venv=path.join(data,'runtime/mlx');
  await write(path.join(venv,'bin/python3.12'),'#!/bin/sh\nprintf \'%s\\n\' \'{"v":[3,12],"venv":true,"missing":[]}\'\n',0o755);
  await fs.symlink('python3.12',path.join(venv,'bin/python'));
  const command=venvCommand===null?'':`command = ${venvCommand??`${basePython}/python3.12 -m venv ${venvFor??path.join(home,'zeroos-qualification/data/runtime/mlx')}`}\n`;
  await write(path.join(venv,'pyvenv.cfg'),`home = ${basePython}\nversion_info = 3.12.4\n${command}`,0o644);
  await write(path.join(venv,'lib/python3.12/site-packages/mlx/__init__.py'),'',0o644);
 }
 return aside;
}
async function tree(dir){const out={};async function walk(rel){for(const name of (await fs.readdir(path.join(dir,rel))).sort()){const r=rel?rel+'/'+name:name,info=await fs.lstat(path.join(dir,r));out[r]=[info.ino,info.isFile()?await fs.readFile(path.join(dir,r),'utf8'):info.isSymbolicLink()?'link':'dir'];if(info.isDirectory())await walk(r);}}await walk('');return out;}
async function setup(args){
 const lines=[];const log=mock.method(console,'log',(...a)=>lines.push(a.join(' ')));const err=mock.method(console,'error',(...a)=>lines.push(a.join(' ')));
 const saved=process.argv;process.argv=[saved[0],path.join(top,'test-runner'),...args];
 // argv[1] is not the script, so the module runs in import mode and refusals reject.
 try{await import(script+'?run='+(++run));return {ok:true,out:lines.join('\n')};}
 catch(error){lines.push(String(error.message));return {ok:false,out:lines.join('\n'),error};}
 finally{process.argv=saved;process.exitCode=undefined;log.mock.restore();err.mock.restore();}
}
function noLeaks(out,home){for(const s of SECRETS)assert.ok(!out.includes(s),'secret printed');assert.ok(!out.includes(home),'home path printed');}

test('fresh setup with no aside folder creates a fresh root and says models will be downloaded',async()=>{
 useSyntheticPin();const home=await newHome();const r=await setup([]);
 assert.equal(r.ok,true,r.out);
 const data=path.join(home,'zeroos-qualification/data');
 assert.ok((await fs.stat(path.join(data,'.zeroos-root'))).isFile());
 assert.ok((await fs.stat(path.join(data,'identity/store.json'))).isFile());
 assert.ok((await fs.stat(path.join(home,'zeroos-qualification/.zeroos/qualification.json'))).isFile());
 assert.deepEqual(await fs.readdir(path.join(data,'models')),[]);
 assert.equal(existsSync(path.join(data,'runtime')),false);
 assert.match(r.out,/none found/);assert.match(r.out,/downloaded again/);assert.match(r.out,/Nothing to move back/);
 assert.ok(r.out.includes('Recall approval: not copied (no aside folder). '+LEXICAL));
 assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json')),false);
 noLeaks(r.out,home);
});

test('fresh setup moves the MLX runtime and Recall model back from the aside by rename, verified',async()=>{
 useSyntheticPin();const home=await newHome();
 const aside=await makeAside(home,'20261031-1400');
 const data=path.join(aside,'data');
 const before={model:await tree(path.join(data,MODEL_REL)),runtime:await tree(path.join(data,'runtime/mlx'))};
 const ino={model:(await fs.lstat(path.join(data,MODEL_REL))).ino,runtime:(await fs.lstat(path.join(data,'runtime/mlx'))).ino};
 const r=await setup([]);
 assert.equal(r.ok,true,r.out);
 const root=path.join(home,'zeroos-qualification/data');
 assert.deepEqual(await tree(path.join(root,MODEL_REL)),before.model);
 assert.deepEqual(await tree(path.join(root,'runtime/mlx')),before.runtime);
 assert.equal((await fs.lstat(path.join(root,MODEL_REL))).ino,ino.model);
 assert.equal((await fs.lstat(path.join(root,'runtime/mlx'))).ino,ino.runtime);
 assert.equal(existsSync(path.join(data,MODEL_REL)),false);assert.equal(existsSync(path.join(data,'runtime/mlx')),false);
 assert.match(r.out,/Aside: +~\/zeroos-qualification\.pre-rb3-20261031-1400\n/);
 assert.match(r.out,/Moved MLX runtime: .*runtime preflight OK \(Python 3\.12/);
 assert.match(r.out,/Moved Recall model: .*matches the factory pin/);
 assert.match(r.out,/Recall approval: copied to ~\/zeroos-qualification\/\.zeroos\/semantic-recall-approval\.json \(mode 0600; 3 file checksums/);
 assert.match(r.out,/Fresh setup complete\./);
 noLeaks(r.out,home);
});

test('person data, sessions, keys, configuration and approvals stay in the aside folder',async()=>{
 useSyntheticPin();const home=await newHome();const aside=await makeAside(home,'20261031-1400');
 const keep=['data/conversations/c1.json','data/identity/store.json','data/library/doc.txt','data/runtime/session.json','data/.zeroos-root','.zeroos/config.json','.zeroos/semantic-recall-approval.json','.zeroos-private-connection/key.pem'];
 const before=Object.fromEntries(await Promise.all(keep.map(async k=>[k,await fs.readFile(path.join(aside,k),'utf8')])));
 const r=await setup([]);assert.equal(r.ok,true,r.out);
 for(const k of keep)assert.equal(await fs.readFile(path.join(aside,k),'utf8'),before[k],k);
 const parent=path.join(home,'zeroos-qualification');
 assert.deepEqual(await fs.readdir(path.join(parent,'data/conversations')),[]);
 assert.deepEqual(await fs.readdir(path.join(parent,'data/library')),[]);
 assert.deepEqual(await fs.readdir(path.join(parent,'data/runtime')),['mlx']);
 assert.deepEqual((await fs.readdir(path.join(parent,'.zeroos'))).sort(),['config.json','qualification.json','semantic-recall-approval.json']);
 assert.equal(existsSync(path.join(parent,'.zeroos-private-connection')),false);
 const store=await fs.readFile(path.join(parent,'data/identity/store.json'),'utf8');for(const s of SECRETS)assert.ok(!store.includes(s));
 noLeaks(r.out,home);
});

test('refuses when ~/zeroos-qualification exists and is non-empty; nothing changes',async()=>{
 useSyntheticPin();const home=await newHome();const aside=await makeAside(home,'20261031-1400');
 await write(path.join(home,'zeroos-qualification/data/conversations/old.json'),SECRETS[0]);
 const beforeAside=await tree(aside),beforeTarget=await tree(path.join(home,'zeroos-qualification'));
 for(const args of [[],['--dry-run']]){
  const r=await setup(args);assert.equal(r.ok,false);assert.ok(r.out.includes(EXISTS),r.out);noLeaks(r.out,home);
 }
 assert.deepEqual(await tree(aside),beforeAside);assert.deepEqual(await tree(path.join(home,'zeroos-qualification')),beforeTarget);
 // An existing empty folder also refuses (prepare needs it absent); never removed.
 const home2=await newHome();await fs.mkdir(path.join(home2,'zeroos-qualification'));
 const r2=await setup([]);assert.equal(r2.ok,false);assert.ok(r2.out.includes(EXISTS),r2.out);
 assert.deepEqual(await fs.readdir(path.join(home2,'zeroos-qualification')),[]);
});

test('--dry-run changes nothing and reports the plan and checks',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400');
 const before=await tree(home);
 const r=await setup(['--dry-run']);assert.equal(r.ok,true,r.out);
 assert.deepEqual(await tree(home),before);
 assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);
 assert.match(r.out,/DRY RUN/);assert.match(r.out,/MLX runtime: ~\/zeroos-qualification\.pre-rb3-20261031-1400\/data\/runtime\/mlx -> ~\/zeroos-qualification\/data\/runtime\/mlx/);
 assert.match(r.out,/Recall approval: all 3 approved file checksums match; will be copied to ~\/zeroos-qualification\/\.zeroos\/semantic-recall-approval\.json \(mode 0600\)/);assert.match(r.out,/Dry run complete: nothing was created, moved or changed\./);
 noLeaks(r.out,home);
 const home2=await newHome();const r2=await setup(['--dry-run']);assert.equal(r2.ok,true,r2.out);assert.match(r2.out,/none found/);
 assert.deepEqual(await fs.readdir(home2),[]);
});

test('--from selects an explicit aside; a missing --from refuses; unknown options refuse',async()=>{
 useSyntheticPin();const home=await newHome();
 const older=await makeAside(home,'20261031-1100');await makeAside(home,'20261031-1400');
 const r=await setup(['--from','~/'+path.basename(older)]);assert.equal(r.ok,true,r.out);
 assert.equal(existsSync(path.join(older,'data',MODEL_REL)),false);
 assert.ok(existsSync(path.join(home,'zeroos-qualification.pre-rb3-20261031-1400/data',MODEL_REL)));
 const home2=await newHome();
 let x=await setup(['--from',path.join(home2,'zeroos-qualification.pre-rb3-20261031-0000')]);assert.equal(x.ok,false);assert.match(x.out,/does not exist/);noLeaks(x.out,home2);
 x=await setup(['--force']);assert.equal(x.ok,false);assert.match(x.out,/Unknown option/);
 assert.equal(existsSync(path.join(home2,'zeroos-qualification')),false);
});

test('verification refusals happen before anything is created',async()=>{
 // Real factory pin: synthetic weights are refused.
 useRealPin();let home=await newHome();let aside=await makeAside(home,'20261031-1400');let before=await tree(aside);
 let r=await setup([]);assert.equal(r.ok,false);assert.match(r.out,/is not the expected factory version: its model\.safetensors does not match the factory checksum/);
 assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);assert.deepEqual(await tree(aside),before);noLeaks(r.out,home);
 useSyntheticPin();
 // Venv created for another path (not relocatable).
 home=await newHome();await makeAside(home,'20261031-1400',{venvFor:'/elsewhere/runtime/mlx'});
 r=await setup([]);assert.equal(r.ok,false);assert.match(r.out,/created for a different path/);assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);
 // Base Python gone.
 home=await newHome();aside=await makeAside(home,'20261031-1400');
 await fs.writeFile(path.join(aside,'data/runtime/mlx/pyvenv.cfg'),`home = ${path.join(top,'gone')}\nversion_info = 3.12.4\n`);
 r=await setup([]);assert.equal(r.ok,false);assert.match(r.out,/base Python .* is missing/);assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);
 // A linked item is never followed or moved.
 home=await newHome();aside=await makeAside(home,'20261031-1400',{runtime:false});
 await fs.symlink(basePython,path.join(aside,'data/runtime/mlx'));
 r=await setup([]);assert.equal(r.ok,false);assert.match(r.out,/is a link or not a folder/);assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);
 // Without an old approval only the pin is checked; a missing runtime is reported as to be provisioned.
 home=await newHome();await makeAside(home,'20261031-1400',{runtime:false,approval:false});
 r=await setup([]);assert.equal(r.ok,true,r.out);assert.match(r.out,/MLX runtime: not in the aside folder/);assert.match(r.out,/Recall approval: written for the moved model \(Recall on by default; no old approval file;/);
 noLeaks(r.out,home);
});

test('the setup script uses rename only and never copies or deletes',async()=>{
 const source=await fs.readFile(path.join(repo,'scripts/qualification-setup.mjs'),'utf8');
 for(const banned of [/\bcp\(/,/copyFile/,/\.rm\(/,/rmdir/,/unlink/,/sudo/])assert.doesNotMatch(source,banned);
 assert.match(source,/fs\.rename\(item\.source,item\.target\)/);assert.match(source,/EXDEV/);
});

// Unmocked subprocess: a temporary HOME is never the account database home, so the
// real CLI refuses on the F8 check (also proving that check without any mock).
const HOME_MISMATCH="HOME is not this account's home folder (account database). Run as your normal user without changing HOME. Nothing was changed.";
test('command line: a refusal prints one clear line, exits 1 and prints no secrets or home path',async()=>{
 const home=await newHome();await makeAside(home,'20261031-1400');
 await write(path.join(home,'zeroos-qualification/data/x'),SECRETS[0]);
 const result=childProcess.spawnSync(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(releaseDir,'scripts/qualification-setup.mjs'),'--dry-run'],
  {cwd:releaseDir,env:{PATH:process.env.PATH,HOME:home,TMPDIR:os.tmpdir()},encoding:'utf8',timeout:60000});
 assert.equal(result.status,1,result.stderr);
 assert.equal(result.stderr,'Setup refused: '+HOME_MISMATCH+'\n');
 noLeaks(result.stdout+result.stderr,home);
});

test('Recall approval (0003 hardening): carried as the canonical re-serialisation of the parsed manifest, mode 0600, directory synced',async()=>{
 useSyntheticPin();const home=await newHome();const aside=await makeAside(home,'20261031-1400');
 const source=path.join(aside,'.zeroos/semantic-recall-approval.json');
 // An unknown extra field in the old file must not be carried along.
 const parsedOld=JSON.parse(await fs.readFile(source,'utf8'));await fs.writeFile(source,JSON.stringify({...parsedOld,extra:'not carried'}));
 const original=await fs.readFile(source);
 const configDir=path.join(home,'zeroos-qualification/.zeroos');let synced=false;
 hooks.open=async(real,p,...rest)=>{const handle=await real(p,...rest);if(p===configDir){const sync=handle.sync.bind(handle);handle.sync=async()=>{synced=true;return sync();};}return handle;};
 const savedMask=process.umask(0);
 let r;try{r=await setup([]);}finally{process.umask(savedMask);}
 assert.equal(r.ok,true,r.out);
 const target=path.join(configDir,'semantic-recall-approval.json'),info=await fs.lstat(target);
 assert.ok(info.isFile());assert.equal(info.mode&0o777,0o600);
 assert.equal(await fs.readFile(target,'utf8'),JSON.stringify(parseSynthetic(parsedOld),null,2)+'\n');
 assert.doesNotMatch(await fs.readFile(target,'utf8'),/not carried/);
 assert.deepEqual(await fs.readFile(source),original,'old approval stays in the aside folder (copy, not move)');
 assert.notEqual(info.ino,(await fs.lstat(source)).ino);
 assert.equal(synced,true,'the .zeroos directory is fsynced after the create');
 assert.match(r.out,/Recall approval: copied to ~\/zeroos-qualification\/\.zeroos\/semantic-recall-approval\.json/);
 assert.match(r.out,/Recall check: the approval verifies against the moved model/);
 noLeaks(r.out,home);
});

test('Recall approval (0003 hardening, kills A3/A3b): a linked old approval or linked aside .zeroos is never read through',async()=>{
 useSyntheticPin();
 for(const what of ['file','folder']){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  const zeroos=path.join(aside,'.zeroos'),outside=path.join(top,'outside-'+path.basename(home));
  await fs.cp(zeroos,outside,{recursive:true});
  if(what==='file'){await fs.rename(path.join(zeroos,'semantic-recall-approval.json'),path.join(outside,'moved-aside.json'));await fs.symlink(path.join(outside,'semantic-recall-approval.json'),path.join(zeroos,'semantic-recall-approval.json'));}
  else{await fs.rename(zeroos,path.join(aside,'.zeroos-real'));await fs.symlink(outside,zeroos);}
  const r=await setup([]);assert.equal(r.ok,true,r.out);
  assert.doesNotMatch(r.out,/Recall approval: copied/,what);
  assert.match(r.out,/old approval is not a small regular file owned by you|old approval folder is a link/,what);
  noLeaks(r.out,home);
 }
});

test('Recall approval (0003 hardening): the new .zeroos must be a private folder before anything is written',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400');
 hooks.afterFinish=parent=>{childProcess.execFileSync('chmod',['755',path.join(parent,'.zeroos')]);};
 const r=await setup([]);assert.equal(r.ok,false,r.out);
 assert.match(r.out,/~\/zeroos-qualification\/\.zeroos is not a private folder owned by you \(mode 0700\); the Recall approval was not written\. Everything else completed\./);
 assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json')),false);
 assert.ok(existsSync(path.join(home,'zeroos-qualification/data',MODEL_REL)));noLeaks(r.out,home);
});

test('R23: files that differ from a valid old approval are approved for Recall when model.safetensors matches the factory pin; Recall is on, the old approval stays in the aside folder',async()=>{
 useSyntheticPin();
 const home=await newHome();const aside=await makeAside(home,'20261031-1400');
 await fs.writeFile(path.join(aside,'data',MODEL_REL,'tokenizer.json'),'{"t":2}');
 const oldApproval=path.join(aside,'.zeroos/semantic-recall-approval.json'),oldBytes=await fs.readFile(oldApproval);
 const r=await setup([]);assert.equal(r.ok,true,r.out);
 assert.match(r.out,/Recall approval: written for the moved model \(Recall on by default; model files differ from the old approval; model\.safetensors matches the factory pin; 3 file checksums\) to ~\/zeroos-qualification\/\.zeroos\/semantic-recall-approval\.json \(mode 0600\)\./);
 assert.ok(r.out.split('\n').includes('Recall check: the approval verifies against the moved model (Recall is on after Start).'),r.out);
 assert.doesNotMatch(r.out,/lexical search/);
 const target=path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json');
 const written=JSON.parse(await fs.readFile(target,'utf8'));
 assert.equal(written.files['tokenizer.json'],sha('{"t":2}'),'approval is for the moved files, not the old approval');
 assert.equal(written.files['model.safetensors'],sha(WEIGHTS));
 assert.equal((await fs.stat(target)).mode&0o777,0o600);
 assert.ok((await fs.readFile(oldApproval)).equals(oldBytes),'old approval untouched in the aside folder');
 assert.ok(existsSync(path.join(home,'zeroos-qualification/data',MODEL_REL)),'model moved back');
 assert.match(r.out,/Fresh setup complete\./);noLeaks(r.out,home);
 const home2=await newHome();const aside2=await makeAside(home2,'20261031-1400');
 await fs.writeFile(path.join(aside2,'data',MODEL_REL,'tokenizer.json'),'{"t":2}');
 const d=await setup(['--dry-run']);assert.equal(d.ok,true,d.out);
 assert.ok(d.out.includes('Recall approval: will be written for the moved model (Recall on by default; model files differ from the old approval; model.safetensors matches the factory pin) to ~/zeroos-qualification/.zeroos/semantic-recall-approval.json (mode 0600)'),d.out);
});

test('R23: files that differ from a valid old approval with model.safetensors NOT matching the factory pin: never approved, Recall stays off, nothing moved',async()=>{
 useSyntheticPin();
 for(const args of [[],['--dry-run']]){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  await fs.writeFile(path.join(aside,'data',MODEL_REL,'model.safetensors'),'other-weights');
  const before=await tree(aside);
  const r=await setup(args);assert.equal(r.ok,false,r.out);
  assert.match(r.out,/is not the expected factory version: its model\.safetensors does not match the factory checksum, or the folder holds unexpected files\. Nothing was changed: nothing was created, moved or approved\./);
  assert.doesNotMatch(r.out,/Recall approval: (written|copied)|Recall check/);
  assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json')),false);
  assert.deepEqual(await tree(aside),before,'aside folder unchanged');noLeaks(r.out,home);
 }
});

test('R23: with no usable old approval, a moved model that matches the factory pin is approved so Recall is on by default',async()=>{
 useSyntheticPin();
 const cases=[
  ['no old approval file',null,{approval:false}],
  ['old approval is invalid or for another model',async aside=>fs.writeFile(path.join(aside,'.zeroos/semantic-recall-approval.json'),JSON.stringify({schemaVersion:1,modelId:'other/model',revision:REV,files:{}}))],
  ['old approval is not valid JSON',async aside=>fs.writeFile(path.join(aside,'.zeroos/semantic-recall-approval.json'),'{')],
 ];
 for(const [reason,change,options] of cases){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400',options);if(change)await change(aside);
  const d=await setup(['--dry-run']);assert.equal(d.ok,true,d.out);
  assert.ok(d.out.includes(`Recall approval: will be written for the moved model (Recall on by default; ${reason}; model.safetensors matches the factory pin) to ~/zeroos-qualification/.zeroos/semantic-recall-approval.json (mode 0600)`),d.out);
  const r=await setup([]);assert.equal(r.ok,true,r.out);
  assert.ok(r.out.includes(`Recall approval: written for the moved model (Recall on by default; ${reason}; model.safetensors matches the factory pin; 3 file checksums) to ~/zeroos-qualification/.zeroos/semantic-recall-approval.json (mode 0600).`),r.out);
  const target=path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json'),info=await fs.lstat(target);
  assert.equal(info.mode&0o777,0o600);
  const written=await fs.readFile(target,'utf8');
  assert.equal(written,JSON.stringify(await captureSynthetic(path.join(home,'zeroos-qualification/data',MODEL_REL)),null,2)+'\n');
  assert.match(r.out,/Recall check: the approval verifies against the moved model \(Recall is on after Start\)\./);
  assert.match(r.out,/Fresh setup complete\./);noLeaks(r.out,home);
 }
 // The real factory pin still gates it: nothing is approved (or moved) for unpinned weights.
 useRealPin();const home=await newHome();await makeAside(home,'20261031-1400',{approval:false});
 const r=await setup([]);assert.equal(r.ok,false);assert.match(r.out,/is not the expected factory version: its model\.safetensors does not match the factory checksum/);
 assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);useSyntheticPin();
});

test('Recall approval: an existing target is never overwritten; that step is refused',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400');
 plantApproval=true;let r;try{r=await setup([]);}finally{plantApproval=false;}
 assert.equal(r.ok,false);
 assert.match(r.out,/semantic-recall-approval\.json already exists and is never overwritten; the Recall approval was not copied\. Everything else completed\./);
 assert.equal(await fs.readFile(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json'),'utf8'),'planted');
 assert.ok(existsSync(path.join(home,'zeroos-qualification/data',MODEL_REL)));
 assert.ok(existsSync(path.join(home,'zeroos-qualification/data/runtime/mlx')));
 noLeaks(r.out,home);
});

test('F4: only YYYYMMDD-HHMM aside stamps are candidates; more than one candidate refuses and needs --from',async()=>{
 useSyntheticPin();let home=await newHome();
 await makeAside(home,'20261031-1400');
 await makeAside(home,'20261031-0900-copy',{model:false,runtime:false});
 const old=await makeAside(home,'old',{model:false,runtime:false});
 await fs.utimes(old,new Date('2026-10-01T00:00:00Z'),new Date('2026-10-01T00:00:00Z'));
 let r=await setup(['--dry-run']);assert.equal(r.ok,true,r.out);
 assert.match(r.out,/Aside: +~\/zeroos-qualification\.pre-rb3-20261031-1400 \(2 folder\(s\) named zeroos-qualification\.pre-rb3-\* ignored: stamp is not YYYYMMDD-HHMM\)/);
 noLeaks(r.out,home);
 home=await newHome();await makeAside(home,'20261031-1100');await makeAside(home,'20261031-1400');
 const before=await tree(home);
 for(const args of [[],['--dry-run']]){
  r=await setup(args);assert.equal(r.ok,false,r.out);
  assert.match(r.out,/More than one aside folder \(~\/zeroos-qualification\.pre-rb3-20261031-1100, ~\/zeroos-qualification\.pre-rb3-20261031-1400\)\. Choose one with --from; nothing changed\./);
  noLeaks(r.out,home);
 }
 assert.deepEqual(await tree(home),before);assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);
});

test('F5: --from only accepts a real ~/zeroos-qualification.pre-rb3-YYYYMMDD-HHMM folder directly in home',async()=>{
 useSyntheticPin();const home=await newHome();
 const elsewhere=path.join(top,'elsewhere-'+path.basename(home));await fs.mkdir(elsewhere);
 const foreign=await makeAside(elsewhere,'20261031-1400');
 const plain=path.join(home,'notaside');await fs.cp(foreign,plain,{recursive:true});
 const badStamp=await makeAside(home,'old');
 await fs.symlink(elsewhere,path.join(home,'link'));
 await fs.symlink(foreign,path.join(home,'zeroos-qualification.pre-rb3-20261031-1500'));
 const before={home:await tree(home),elsewhere:await tree(elsewhere)};
 for(const from of [foreign,'~/notaside',badStamp,'~/link/'+path.basename(foreign),home,'~/zeroos-qualification.pre-rb3-20261031-1500']){
  const r=await setup(['--dry-run','--from',from]);assert.equal(r.ok,false,from+'\n'+r.out);
  assert.match(r.out,/--from must be a real ~\/zeroos-qualification\.pre-rb3-YYYYMMDD-HHMM folder directly in your home folder\. Nothing changed\./,r.out);
  noLeaks(r.out,home);
 }
 assert.deepEqual(await tree(home),before.home);assert.deepEqual(await tree(elsewhere),before.elsewhere);
});

test('F6: a recorded venv command must name exactly the target path (spaces, relative, unparsable refuse); only a missing line is allowed',async()=>{
 useSyntheticPin();
 const refusing=[
  ['space in another path',{venvFor:'/elsewhere/other dir/mlx'}],
  ['space after the target path',home=>({venvFor:path.join(home,'zeroos-qualification/data/runtime/mlx')+' extra'})],
  ['relative path',{venvFor:'runtime/mlx'}],
  ['options then another path',{venvCommand:`${basePython}/python3.12 -m venv --copies --prompt mlx /elsewhere/mlx`}],
  ['no -m venv in command',{venvCommand:'/usr/local/bin/virtualenv /elsewhere/mlx'}],
 ];
 for(const [label,option] of refusing){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400',typeof option==='function'?option(home):option);const before=await tree(aside);
  const r=await setup([]);assert.equal(r.ok,false,label+'\n'+r.out);
  assert.match(r.out,/The MLX runtime was created for a different path than ~\/zeroos-qualification\/data\/runtime\/mlx, or its recorded creation command is not understood; it cannot be moved there\. Nothing changed\./,label);
  assert.equal(existsSync(path.join(home,'zeroos-qualification')),false,label);assert.deepEqual(await tree(aside),before,label);noLeaks(r.out,home);
 }
 // Accepted: options before the exact target path; a target path with a space in HOME.
 let home=await fs.mkdtemp(path.join(top,'home space-'));process.env.HOME=home;await makeAside(home,'20261031-1400',{venvCommand:`${basePython}/python3.12 -m venv --upgrade-deps ${path.join(home,'zeroos-qualification/data/runtime/mlx')}`});
 let r=await setup(['--dry-run']);assert.equal(r.ok,true,r.out);assert.match(r.out,/Check MLX runtime: created for this exact path/);
 // Missing command line: allowed with a warning.
 home=await newHome();await makeAside(home,'20261031-1400',{venvCommand:null});
 r=await setup(['--dry-run']);assert.equal(r.ok,true,r.out);assert.match(r.out,/Check MLX runtime: creation path not recorded \(warning: older Python\); base Python present/);
});

test('F7: an unexpected data root from prepare refuses before anything is created in it or moved',async()=>{
 useSyntheticPin();const home=await newHome();const aside=await makeAside(home,'20261031-1400');const before=await tree(aside);
 const other=path.join(home,'zeroos-qualification/other-data');
 hooks.prepareRoot=()=>{mkdirSync(other,{mode:0o700});return other;};
 const r=await setup([]);assert.equal(r.ok,false,r.out);
 assert.match(r.out,/The packaged qualification setup selected an unexpected data root; nothing was created in it and nothing was moved back\./);
 assert.doesNotMatch(r.out,/\bowner\b/i);
 assert.deepEqual(await fs.readdir(other),[],'dataRoot.create / Identity never ran on the unexpected root');
 assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/config.json')),false,'finish never ran');
 assert.deepEqual(await tree(aside),before);noLeaks(r.out,home);
});

test('F8: HOME must equal the account home from the account database, also for --dry-run',async()=>{
 useSyntheticPin();const home=await newHome();const aside=await makeAside(home,'20261031-1400');const before=await tree(home);
 hooks.userInfo=()=>({uid:process.getuid(),gid:process.getgid(),username:'synthetic',homedir:path.join(top,'account-home'),shell:null});
 for(const args of [['--dry-run'],[]]){
  const r=await setup(args);assert.equal(r.ok,false,r.out);
  assert.match(r.out,/HOME is not this account's home folder \(account database\)\. Run as your normal user without changing HOME\. Nothing was changed\./);
  assert.doesNotMatch(r.out,/Aside:|MLX runtime:|Recall model:/,'no plan for another home');
  noLeaks(r.out,home);assert.ok(!r.out.includes(path.join(top,'account-home')));
 }
 assert.deepEqual(await tree(home),before);void aside;
});

test('F9: run through a linked release path, a refusal is still one clean line (no stack trace)',async()=>{
 const home=await newHome();await makeAside(home,'20261031-1400');
 const linked=path.join(top,'release link');await fs.symlink(releaseDir,linked).catch(error=>{if(error.code!=='EEXIST')throw error;});
 const result=childProcess.spawnSync(process.execPath,['--import',path.join(repo,'node_modules/tsx/dist/loader.mjs'),path.join(linked,'scripts/qualification-setup.mjs'),'--dry-run'],
  {cwd:linked,env:{PATH:process.env.PATH,HOME:home,TMPDIR:os.tmpdir()},encoding:'utf8',timeout:60000});
 assert.equal(result.status,1,result.stderr);
 assert.equal(result.stderr,'Setup refused: '+HOME_MISMATCH+'\n');
 noLeaks(result.stdout+result.stderr,home);
});

test('F3: the target is re-checked as the last step before rename; an empty folder that appears is never replaced',async()=>{
 useSyntheticPin();const home=await newHome();const aside=await makeAside(home,'20261031-1400');
 const runtimeParent=path.join(home,'zeroos-qualification/data/runtime'),target=path.join(runtimeParent,'mlx');
 let planted=false;
 hooks.stat=async(real,p,...rest)=>{if(p===runtimeParent&&!planted){planted=true;await fs.mkdir(target);}return real(p,...rest);};
 const r=await setup([]);assert.equal(r.ok,false,r.out);assert.equal(planted,true,'hook reached');
 assert.match(r.out,/~\/zeroos-qualification\/data\/runtime\/mlx already exists in the new root; MLX runtime was not moved\. Nothing was moved\./);
 assert.deepEqual(await fs.readdir(target),[],'the planted empty folder is still there, not replaced');
 assert.ok(existsSync(path.join(aside,'data/runtime/mlx/pyvenv.cfg')),'runtime still in the aside folder');
 assert.ok(existsSync(path.join(aside,'data',MODEL_REL,'model.safetensors')),'model still in the aside folder');
 noLeaks(r.out,home);
});

test('F2: a refusal after the first rename reports exactly what moved and what did not, exit 1, nothing deleted',async()=>{
 useSyntheticPin();
 const cases=[
  ['target exists',parent=>{mkdirSync(path.join(parent,'data',MODEL_REL),{recursive:true});writeFileSync(path.join(parent,'data',MODEL_REL,'keep'),'x');},
   new RegExp(`Not moved: Recall model \\(~/zeroos-qualification/data/models/recall/${MODEL_DIR} already exists in the new root\\)`)],
  ['parent is not a folder',parent=>{writeFileSync(path.join(parent,'data/models/recall'),'x');},
   /Not moved: Recall model \(~\/zeroos-qualification\/data\/models\/recall is not a real folder\)/],
  ['rename error',null,/Not moved: Recall model \(rename failed: EACCES\)/],
 ];
 for(const [label,plant,notMoved] of cases){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  if(plant)hooks.afterFinish=plant;
  else hooks.rename=(real,from,to)=>to.includes(MODEL_DIR)?Promise.reject(Object.assign(new Error('denied'),{code:'EACCES'})):real(from,to);
  const r=await setup([]);delete hooks.afterFinish;delete hooks.rename;
  assert.equal(r.ok,false,label+'\n'+r.out);
  assert.match(r.out,/Partial move\. Moved: MLX runtime\. /,label);assert.match(r.out,notMoved,label);
  assert.match(r.out,/it is still in the aside folder\. Nothing was deleted\. Report this; each moved item can be moved back by hand\./,label);
  assert.doesNotMatch(r.out,/Fresh setup complete/);
  assert.ok(existsSync(path.join(home,'zeroos-qualification/data/runtime/mlx/pyvenv.cfg')),label+': runtime moved');
  assert.equal(existsSync(path.join(aside,'data/runtime/mlx')),false,label);
  assert.ok(existsSync(path.join(aside,'data',MODEL_REL,'model.safetensors')),label+': model still in aside');
  assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json')),false,label+': no approval written');
  noLeaks(r.out,home);
 }
});

const withIno=(stat,delta)=>Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{ino:stat.ino+delta});
test('F11/M4: a folder identity (inode) change at the final path fails verification; nothing deleted',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400');
 const target=path.join(home,'zeroos-qualification/data/runtime/mlx');let renamed=false;
 hooks.rename=async(real,from,to)=>{await real(from,to);if(to===target)renamed=true;};
 hooks.lstat=async(real,p,...rest)=>{const stat=await real(p,...rest);return renamed&&p===target?withIno(stat,1):stat;};
 const r=await setup([]);assert.equal(r.ok,false,r.out);assert.equal(renamed,true);
 assert.match(r.out,/Moved, but verification failed: MLX runtime: folder identity changed\. Nothing was deleted\. Report this; each moved item can be moved back by hand\./);
 assert.ok(existsSync(path.join(target,'pyvenv.cfg')));assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json')),false);
 noLeaks(r.out,home);
});

test('F11/M5: MLX_RUNTIME_RELOCATED from the post-move preflight fails verification',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400');
 const target=path.join(home,'zeroos-qualification/data/runtime/mlx');let seen=false;
 hooks.preflight=(input,result)=>{if(input.probe!==false&&input.pythonPath.startsWith(target+path.sep)){seen=true;return {...result,warnings:[...result.warnings,'MLX_RUNTIME_RELOCATED']};}return result;};
 const r=await setup([]);assert.equal(r.ok,false,r.out);assert.equal(seen,true,'post-move probe reached');
 assert.match(r.out,/Moved, but verification failed: MLX runtime: runtime preflight MLX_RUNTIME_RELOCATED\./);
 assert.doesNotMatch(r.out,/Fresh setup complete/);noLeaks(r.out,home);
});

test('F11/M2: EXDEV from rename is refused at run time and nothing is copied (first and second item)',async()=>{
 useSyntheticPin();
 for(const which of ['runtime/mlx',MODEL_DIR]){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  hooks.rename=(real,from,to)=>to.includes(which)?Promise.reject(Object.assign(new Error('cross-device'),{code:'EXDEV'})):real(from,to);
  const r=await setup([]);delete hooks.rename;assert.equal(r.ok,false,r.out);
  const data=path.join(home,'zeroos-qualification/data');
  if(which==='runtime/mlx'){
   assert.match(r.out,/MLX runtime is on a different volume; rename refused and nothing was copied\. It is still in the aside folder; MLX runtime was not moved\. Nothing was moved\./);
   assert.equal(existsSync(path.join(data,'runtime/mlx')),false);assert.ok(existsSync(path.join(aside,'data/runtime/mlx/pyvenv.cfg')));
  }else{
   assert.match(r.out,/Partial move\. Moved: MLX runtime\. Not moved: Recall model \(different volume; rename refused, nothing copied\)/);
  }
  assert.equal(existsSync(path.join(data,MODEL_REL)),false,'model never copied');assert.ok(existsSync(path.join(aside,'data',MODEL_REL,'model.safetensors')));
  noLeaks(r.out,home);
 }
});

test('F10: a link at ~/zeroos-qualification (to a folder or dangling) gets the one exact refusal and is left as it is',async()=>{
 useSyntheticPin();
 for(const dangling of [false,true]){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  const link=path.join(home,'zeroos-qualification');await fs.symlink(dangling?path.join(top,'missing-target'):aside,link);
  const before=await tree(home);
  for(const args of [['--dry-run'],[]]){const r=await setup(args);assert.equal(r.ok,false,r.out);assert.ok(r.out.includes(EXISTS),r.out);noLeaks(r.out,home);}
  assert.ok((await fs.lstat(link)).isSymbolicLink());assert.deepEqual(await tree(home),before);
 }
});

test('R23: the written approval is verified like the product does; a model that changes afterwards refuses that step',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400',{approval:false});
 let calls=0;
 hooks.capture=async dir=>{const manifest=await captureSynthetic(dir);return ++calls>=3?{...manifest,files:{...manifest.files,'tokenizer.json':sha('changed')}}:manifest;};
 const r=await setup([]);assert.equal(r.ok,false,r.out);assert.equal(calls,3);
 assert.match(r.out,/semantic-recall-approval\.json does not verify against the moved Recall model\. Nothing is deleted; report this\. Everything else completed\./);
 noLeaks(r.out,home);
});

// Runbook (docs/U28-FRESH-SETUP.md): the undo and failure guidance the script points to.
const runbook=packaged?'':await fs.readFile(path.join(repo,'docs/U28-FRESH-SETUP.md'),'utf8');
const undo=runbook.slice(runbook.indexOf('## 3. Undo'));
const shellLines=text=>[...text.matchAll(/```\n([\s\S]*?)```/g)].flatMap(m=>m[1].split('\n')).map(l=>l.trim()).filter(Boolean);
test('F1: the undo never restores the old root as ~/zeroos-qualification; it moves the fresh root aside and leaves the aside folder',guideOnly,()=>{
 assert.ok(undo.length>100);
 const moves=shellLines(undo).filter(l=>l.startsWith('mv '));
 for(const line of moves){
  assert.doesNotMatch(line,/^mv -n "\$A" /,line);
  assert.doesNotMatch(line,/ "(\$N|\$HOME\/zeroos-qualification)"$/,line);
 }
 assert.ok(moves.includes('mv -n "$N" "$HOME/zeroos-qualification.u28-undo-$T"'),moves.join('\n'));
 assert.match(undo,/Undo never puts the old root back as `~\/zeroos-qualification`: that would be a migration of old data \(Ruling 19\)\. Restoring it is a separate Owner decision\./);
});
test('release-exclude3: the shipped setup script never points the reader at a doc that is not shipped',async()=>{
 const source=await fs.readFile(path.join(repo,'scripts/qualification-setup.mjs'),'utf8');
 const strings=[...source.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)].map(m=>m[2]);
 assert.ok(source.includes('Partial move. Moved: ')&&source.includes(' Nothing was deleted. Report this; each moved item can be moved back by hand.'));
 assert.ok(strings.some(s=>s.includes('Partial move. Moved: ')),'scanned the refusal strings');
 const notShipped=/U28-FRESH-SETUP|PRIVATE-CONNECTION-SETUP|system-admin-clarity|architecture-decision-register|-contract\.md|fixtures\/apple-health|docs\/re[p]orts|ZEROOS-(STATE|DECISIONS)/i;
 for(const s of strings)assert.doesNotMatch(s,notShipped,s);
 // The quote scanner can pair quotes across a regex or template; the whole text (comments included) is checked too.
 const hit=source.match(notShipped);assert.equal(hit,null,hit?.[0]);
});
test('F2: the runbook has a partial-move row and a per-item undo with its own check before every move',guideOnly,()=>{
 assert.match(runbook,/\| `Setup refused: Partial move\. Moved: X\. Not moved: Y \(reason\); …` \|/);
 assert.match(undo,/Step 1, per item/);
 const lines=shellLines(undo);
 for(const [index,line] of lines.entries()){
  if(!line.startsWith('mv '))continue;
  const [,from,to]=/^mv -n (".*?") (".*?")$/.exec(line)??[];
  assert.ok(from&&to,line);
  const check=lines.slice(0,index).reverse().find(l=>l.startsWith('ls '));
  assert.ok(check&&check.includes(from)&&check.includes(to),'no ls check of both paths right before: '+line);
 }
 assert.equal(lines.filter(l=>l.startsWith('mv ')).length,3);
});
test('F10: the runbook states that mv -n moves a source inside an existing target folder, so every ls check comes first',guideOnly,()=>{
 assert.match(undo,/if the target is an existing folder, macOS `mv` moves the source INSIDE it\. So run every `ls` check first/);
});
test('runbook: the run commands are the installed-release commands the script expects',guideOnly,()=>{
 const runs=shellLines(runbook).filter(l=>l.includes('qualification-setup.mjs')&&l.startsWith('cd '));
 assert.ok(runs.includes('cd "$REL" && "$REL/runtime/node/bin/node" --import "$REL/node_modules/tsx/dist/loader.mjs" "$REL/scripts/qualification-setup.mjs" --dry-run'));
 assert.ok(runs.includes('cd "$REL" && "$REL/runtime/node/bin/node" --import "$REL/node_modules/tsx/dist/loader.mjs" "$REL/scripts/qualification-setup.mjs"'));
 assert.doesNotMatch(runbook,/sudo|\brm\b|Studio/);
});
test('the fresh-setup tests run in routine safe validation',async()=>{
 const manifest=JSON.parse(await fs.readFile(path.join(repo,'scripts/validate-safe-manifest.json'),'utf8'));
 assert.ok(manifest.routineSafeTests.includes('scripts/qualificationSetup.test.mjs'));
 assert.ok(manifest.routineSafeTests.includes('scripts/qualification-root.test.mjs'));
});

test('Recall approval (0003 hardening): an old approval that is a FIFO, too large or not a file is never read, never hangs, and a fresh approval is written',{timeout:20000},async()=>{
 useSyntheticPin();
 for(const what of ['fifo','large','folder']){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  const old=path.join(aside,'.zeroos/semantic-recall-approval.json');
  const valid=await fs.readFile(old,'utf8');
  await fs.rename(old,old+'.moved-aside');
  if(what==='fifo')childProcess.execFileSync('mkfifo',['-m','600',old]);
  else if(what==='large')await fs.writeFile(old,valid+' '.repeat(70000),{mode:0o600});
  else await fs.mkdir(old,{mode:0o700});
  const r=await setup([]);assert.equal(r.ok,true,what+'\n'+r.out);
  assert.doesNotMatch(r.out,/Recall approval: copied/,what);
  assert.match(r.out,/Recall approval: written for the moved model \(Recall on by default; old approval is not a small regular file owned by you;/,what);
  noLeaks(r.out,home);
 }
});

test('Recall approval (0003 hardening): a file that appears at the new approval path just before the write is never overwritten',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400');
 const target=path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json');
 hooks.open=async(real,file,...rest)=>{if(file===target&&!existsSync(target))await fs.writeFile(target,'planted-late',{mode:0o600});return real(file,...rest);};
 const r=await setup([]);assert.equal(r.ok,false,r.out);
 assert.match(r.out,/semantic-recall-approval\.json could not be created \(it is never overwritten\); the Recall approval was not copied\. Everything else completed\./);
 assert.equal(await fs.readFile(target,'utf8'),'planted-late');noLeaks(r.out,home);
});

test('R23: a model whose files change between the check before and after the move is not approved',async()=>{
 useSyntheticPin();const home=await newHome();await makeAside(home,'20261031-1400',{approval:false});
 let calls=0;
 hooks.capture=async dir=>{const manifest=await captureSynthetic(dir);return ++calls===2?{...manifest,files:{...manifest.files,'tokenizer.json':sha('changed')}}:manifest;};
 const r=await setup([]);assert.equal(r.ok,true,r.out);
 assert.ok(r.out.split('\n').includes('Recall approval: not written (model files changed during the move). '+LEXICAL),r.out);
 assert.equal(existsSync(path.join(home,'zeroos-qualification/.zeroos/semantic-recall-approval.json')),false);noLeaks(r.out,home);
});

test('a Recall model in the aside folder that is not the factory version refuses with a plain message saying what is wrong, that nothing changed, and how to proceed',async()=>{
 useSyntheticPin();
 for(const args of [[],['--dry-run']]){
  const home=await newHome();const aside=await makeAside(home,'20261031-1400');
  await fs.writeFile(path.join(aside,'data',MODEL_REL,'model.safetensors'),'other-weights');
  const before=await tree(aside);
  const r=await setup(args);assert.equal(r.ok,false,r.out);
  const expected='The Recall model in the aside folder (~/zeroos-qualification.pre-rb3-20261031-1400/data/'+MODEL_REL+') is not the expected factory version: its model.safetensors does not match the factory checksum, or the folder holds unexpected files. Nothing was changed: nothing was created, moved or approved. Report this. To continue without it, rename that model folder inside the aside folder so setup no longer finds it; the model is then downloaded again and Recall stays off until it is approved.';
  assert.ok(r.out.split('\n').includes(expected),r.out);
  assert.doesNotMatch(r.out,/Recall approval: (written|copied)|Recall check/);
  assert.equal(existsSync(path.join(home,'zeroos-qualification')),false,'no new root');
  assert.deepEqual(await tree(aside),before,'aside folder unchanged');noLeaks(r.out,home);
 }
});
test('runbook: the factory-version refusal has a failure row and a move-only way to continue, with an ls check before the move',guideOnly,()=>{
 assert.match(runbook,/\| `Setup refused: The Recall model in the aside folder \(…\) is not the expected factory version: …` \|/);
 const section=runbook.slice(runbook.indexOf('### Recall model is not the factory version'),runbook.indexOf('## 3. Undo'));
 assert.ok(section.length>100,'section present before the undo');
 const lines=shellLines(section);
 const move=lines.find(l=>l.startsWith('mv '));
 assert.equal(move,'mv -n "$A/data/models/recall/$M" "$A/data/models/recall/$M.not-factory-$T"');
 assert.ok(lines.slice(0,lines.indexOf(move)).some(l=>l.startsWith('ls ')&&l.includes('"$A/data/models/recall/$M"')&&l.includes('"$A/data/models/recall/$M.not-factory-$T"')));
});
test('runbook (R23): differing model files with a pin match turn Recall on; only a pin mismatch keeps it off',guideOnly,()=>{
 assert.match(runbook,/or the old approval is for different model files, a new one is written for the moved model, because its weights match the factory pin \(Ruling 23/);
 assert.match(runbook,/If `model\.safetensors` does not match the pin, the setup refuses before changing anything; the model is not moved and Recall stays off\./);
 assert.doesNotMatch(runbook,/not copied \(model files differ/);
});
