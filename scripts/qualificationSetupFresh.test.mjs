// FIX-B1 (lead binding spec 22:05 CET): qualification-setup.mjs on a schema-3 PRODUCTION release creates the personal data
// FRESH at layout 2 in its create step. Unlike qualificationSetup.test.mjs, the packaged Python owners are NOT emulated: the
// real scripts/qualification.py and scripts/identity_selection.py run (python3), with only the passwd account injected
// (the temporary HOME, this uid). Real dataRoot, Identity, contentLayout readers. Synthetic homes and release only;
// never ~/.zeroos (a sentinel there must stay untouched). The semantic pin is synthetic (the Recall model weights cannot be made).
import {test,mock,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {readFileSync,existsSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import * as childProcess from 'node:child_process';
import * as realSemantic from '../server/semanticExecution.ts';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const top=await fs.mkdtemp(path.join(os.tmpdir(),'qualification-fresh-'));
after(async()=>{await fs.rm(top,{recursive:true,force:true});});
const sha=text=>createHash('sha256').update(text).digest('hex');
const ACCOUNT='synthetic';
// The CLI contract of both owners (qualification.py / identity_selection.py __main__), account injected for the test HOME only.
const OWNER_PY=`import json,os,sys
sys.path.insert(0,sys.argv[1]);import qualification as q,identity_selection as ids
a={'uid':os.getuid(),'username':sys.argv[5],'home':os.environ['HOME']};q.actual_account=lambda:a;ids.actual_account=lambda:a
from login_binding import create,expected_record
from native_installation import installation_lock
if sys.argv[4]=='bind':
    with installation_lock(a['home'],a['uid']):
        create(expected_record(a,json.load(open(os.path.join(sys.argv[2],'identity-build.json')))['workspace']))
    print('null')
    sys.exit(0)
script,action,release=sys.argv[3],sys.argv[4],sys.argv[2]
prefix='Identity selection refused: ' if script=='identity_selection.py' else 'Qualification refused: '
try:
    fn=ids.select if script=='identity_selection.py' else {'check':q.select,'prepare':q.prepare,'finish':q.finish,'plan':q.plan}[action]
    print(json.dumps(fn(release)))
except (OSError,ValueError,KeyError,TypeError) as e:
    print(prefix+str(e),file=sys.stderr);sys.exit(1)`;
const calls=[];
// Fault injection for the read-back proofs only: before/after hooks per 'script action'.
const fault={before:{},after:{}};
mock.module('node:child_process',{namedExports:{...childProcess,execFileSync:(program,args,options)=>{
 const script=path.basename(args.at(-2)),action=args.at(-1),release=path.resolve(path.dirname(args.at(-2)),'..');
 if(!['qualification.py','identity_selection.py'].includes(script))throw new Error('Unexpected account provisioning call');
 assert.deepEqual(args.slice(0,3),['-E','-s','-B']);const key=script+' '+action;calls.push(key);fault.before[key]?.(release);
 const out=childProcess.execFileSync('python3',['-B','-c',OWNER_PY,path.join(repo,'scripts'),release,script,action,ACCOUNT],{...options,encoding:'utf8',stdio:['ignore','pipe','pipe']});
 return fault.after[key]?fault.after[key](out):out;
}}});
const osWrap={...os,userInfo:(...a)=>({...os.userInfo(...a),homedir:process.env.HOME})};
mock.module('node:os',{defaultExport:osWrap,namedExports:osWrap});
const REV=realSemantic.SEMANTIC_MODEL_METADATA.revision,MODEL_REL='models/recall/'+realSemantic.SEMANTIC_MODEL_DIRECTORY,WEIGHTS='synthetic-weights';
const syntheticMeta={...realSemantic.SEMANTIC_MODEL_METADATA,weightsSha256:sha(WEIGHTS)};
function parseSynthetic(value){
 if(!value||value.schemaVersion!==1||value.modelId!==syntheticMeta.modelId||value.revision!==REV||!value.files)throw new Error('Incompatible');
 if(value.files['model.safetensors']!==syntheticMeta.weightsSha256)throw new Error('pin');
 return {schemaVersion:1,modelId:syntheticMeta.modelId,revision:REV,files:Object.fromEntries(Object.entries(value.files).sort())};
}
async function captureSynthetic(dir){
 const files={};
 async function walk(rel){for(const name of (await fs.readdir(path.join(dir,rel))).sort()){const r=rel?rel+'/'+name:name,info=await fs.lstat(path.join(dir,r));
  if(info.isDirectory())await walk(r);else if(!/^(README|LICENSE)/i.test(name))files[r]=sha(await fs.readFile(path.join(dir,r)));}}
 await walk('');return parseSynthetic({schemaVersion:1,modelId:syntheticMeta.modelId,revision:REV,files});
}
mock.module(pathToFileURL(path.join(repo,'server/semanticExecution.ts')).href,{namedExports:{...realSemantic,SEMANTIC_MODEL_METADATA:syntheticMeta,
 parseExecutionManifest:parseSynthetic,captureExecutionManifest:captureSynthetic,executionIdentity:m=>sha(JSON.stringify(parseSynthetic(m)))}});

let run=0;
async function release(home,{workspace='zeroos-qualification',schema2=false,strayIdentity=false,personalAccess=false}={}){
 const dir=await fs.mkdtemp(path.join(top,'release-'));await fs.mkdir(path.join(dir,'scripts'));
 await fs.copyFile(path.join(repo,'scripts/qualification-setup.mjs'),path.join(dir,'scripts/qualification-setup.mjs'));
 for(const name of ['server','shared','node_modules','package.json'])await fs.symlink(path.join(repo,name),path.join(dir,name));
 if(schema2){await fs.writeFile(path.join(dir,'qualification-build.json'),JSON.stringify({schema:2,account:ACCOUNT,uid:os.userInfo().uid,home}));
  if(strayIdentity)await fs.writeFile(path.join(dir,'identity-build.json'),'{}');return dir;}
 const raw=JSON.stringify({schema:2,mode:'production-required',scope:'production',binding:'login-record-v1',namespace:null,workspace});
 // 205 S8-a D1: a release that carries a Personal package marker, bound in backend-release.json as the packaged owner demands
 // (personal_preview.select_access refuses an unbound or changed marker before the store is made). Synthetic assets only.
 let access={};
 if(personalAccess){
  const inventory={'server/index.ts':'a'.repeat(64)},assets={};await fs.mkdir(path.join(dir,'personal-dist'));
  for(const name of ['index.html','personal.js','personal.css']){const bytes='synthetic '+name;await fs.writeFile(path.join(dir,'personal-dist',name),bytes);assets[name]=sha(bytes);}
  await fs.writeFile(path.join(dir,'product-source-inventory.json'),JSON.stringify(inventory));
  const marker=JSON.stringify({schema:1,address:'127.0.0.1',productCommit:'a'.repeat(40),productTree:'b'.repeat(40),productInventorySha256:sha(JSON.stringify(inventory)),assets});
  await fs.writeFile(path.join(dir,'personal-access.json'),marker);access={personalAccessSha256:sha(marker)};
 }
 await fs.writeFile(path.join(dir,'identity-build.json'),raw);await fs.writeFile(path.join(dir,'backend-release.json'),JSON.stringify({identityPolicySha256:sha(raw),...access}));
 owner(home,dir,'qualification.py','bind');
 return dir;
}
async function newHome(){
 const home=await fs.realpath(await fs.mkdtemp(path.join(top,'home-')));process.env.HOME=home;
 await fs.mkdir(path.join(home,'.zeroos'));await fs.writeFile(path.join(home,'.zeroos/config.json'),'canonical sentinel');return home;
}
async function setup(dir,args){
 const lines=[];const log=mock.method(console,'log',(...a)=>lines.push(a.join(' ')));const err=mock.method(console,'error',(...a)=>lines.push(a.join(' ')));
 const saved=process.argv;process.argv=[saved[0],path.join(top,'test-runner'),...args];
 try{await import(pathToFileURL(path.join(dir,'scripts/qualification-setup.mjs')).href+'?run='+(++run));return {ok:true,out:lines.join('\n')};}
 catch(error){lines.push(String(error.message));return {ok:false,out:lines.join('\n'),error};}
 finally{process.argv=saved;process.exitCode=undefined;log.mock.restore();err.mock.restore();}
}
async function tree(dir){const out={};async function walk(rel){for(const name of (await fs.readdir(path.join(dir,rel))).sort()){const r=rel?rel+'/'+name:name,info=await fs.lstat(path.join(dir,r));
 out[r]=[info.mode,info.isFile()?sha(await fs.readFile(path.join(dir,r))):null];if(info.isDirectory())await walk(r);}}await walk('');return out;}
const canonical=home=>assert.equal(readFileSync(path.join(home,'.zeroos/config.json'),'utf8'),'canonical sentinel');
const owner=(home,dir,script,action)=>JSON.parse(childProcess.execFileSync('python3',['-B','-c',OWNER_PY,path.join(repo,'scripts'),dir,script,action,ACCOUNT],{encoding:'utf8',env:{...process.env,HOME:home},stdio:['ignore','pipe','pipe']}));

const FRESH_DRY=['zeroOS fresh setup: DRY RUN (nothing will be created, moved or changed)',
 'New root:   ~/zeroos-qualification (data ~/zeroos-qualification/data, config ~/zeroos-qualification/.zeroos)',
 'Layout:     2, created fresh for the schema-3 production profile (workspace from identity.workspace; no transition, no migration)',
 'Aside:      none found (~/zeroos-qualification.pre-rb3-*). A fresh root is created; the MLX runtime and models must be provisioned and downloaded again.',
 'Not moved:  everything else in the aside folder stays there (people, Identity, sessions, conversations, keys, configuration).',
 'Recall approval: not copied (no aside folder). Recall falls back to lexical search until it is admitted.',
 'Dry run complete: nothing was created, moved or changed.'];
const LAYOUT2_LINE='Layout 2:   content-layout.json, .zeroos-root.json and config.json created fresh and bound to the new Identity store (read back: contentLayout.ts and identity_selection.py).';
const EXISTS3='Setup refused: ~/zeroos-qualification already exists. A fresh layout-2 setup never reuses or converts an existing workspace or data root (no migration). Move it aside first (mv -n). Nothing was changed.';

test('(a) schema-3 dry run plans layout 2 from identity.workspace and changes nothing; the real run creates layout 2 bound to the new Identity store',async()=>{
 const home=await newHome(),dir=await release(home),before=await tree(home);calls.length=0;
 const dry=await setup(dir,['--dry-run']);assert.equal(dry.ok,true,dry.out);assert.equal(dry.out,FRESH_DRY.join('\n'));
 assert.deepEqual(await tree(home),before);assert.deepEqual(calls,['qualification.py plan']);
 calls.length=0;const r=await setup(dir,[]);assert.equal(r.ok,true,r.out);
 assert.equal(r.out,[FRESH_DRY[0].replace(': DRY RUN (nothing will be created, moved or changed)',''),...FRESH_DRY.slice(1,5),LAYOUT2_LINE,'Synthetic Identity initialized. No service or app started.',FRESH_DRY[5],'Fresh setup complete. Nothing to move back; the MLX runtime and models will need to be provisioned/downloaded.'].join('\n'));
 assert.deepEqual(calls,['qualification.py plan','qualification.py prepare','qualification.py finish','identity_selection.py check']);
 const root=path.join(home,'zeroos-qualification/data'),store=JSON.parse(readFileSync(path.join(root,'identity/store.json'),'utf8'));
 const {readContentLayout}=await import('../server/contentLayout.ts');const layout=readContentLayout(root,2);
 assert.deepEqual([layout.layoutVersion,layout.storeId,layout.epoch,layout.partitions],[2,store.storeId,store.epoch,[]]);
 assert.equal(readFileSync(path.join(root,'content-layout.json'),'utf8'),JSON.stringify({kind:'zeroos-content-layout',layoutVersion:2,partitions:[],revision:1,storeId:store.storeId,version:1}).replace(/,/g,',')+'\n');
 assert.deepEqual(JSON.parse(readFileSync(path.join(home,'zeroos-qualification/.zeroos/config.json'),'utf8')),{dataRoot:root,layoutVersion:2});
 assert.equal(store.schemaVersion,2,'205 S8-a D1: no personal-access.json in this release, so no remote section');assert.equal(Object.hasOwn(store,'remote'),false);
 assert.equal(owner(home,dir,'identity_selection.py','check').root,root);canonical(home);
 assert.ok(!r.out.includes(home)&&!r.out.includes(store.storeId),'no home path or store id printed');
});

test('(b) the same script on a schema-2 package still makes layout 1 (no plan call, unchanged lines)',async()=>{
 // A stray identity-build.json next to qualification-build.json: the qualification binding wins, no plan call.
 const home=await newHome(),dir=await release(home,{schema2:true,strayIdentity:true});calls.length=0;
 const r=await setup(dir,[]);assert.equal(r.ok,true,r.out);assert.deepEqual(calls,['qualification.py prepare','qualification.py finish']);
 assert.ok(!r.out.includes('Layout'),r.out);
 const root=path.join(home,'zeroos-qualification/data');
 assert.equal(readFileSync(path.join(home,'zeroos-qualification/.zeroos/config.json'),'utf8'),`{"dataRoot": ${JSON.stringify(root)}, "layoutVersion": 1}`);
 const {readContentLayout}=await import('../server/contentLayout.ts');assert.equal(readContentLayout(root,1).layoutVersion,1);
 assert.equal(existsSync(path.join(root,'content-layout.json')),false);assert.equal(existsSync(path.join(root,'personal')),false);canonical(home);
});

test('Finder fresh-only Setup never inspects or moves historical aside assets',async()=>{
 const home=await newHome(),dir=await release(home);
 const aside=path.join(home,'zeroos-qualification.pre-rb3-20261130-0900');
 await fs.mkdir(path.join(aside,'data/runtime/mlx'),{recursive:true});
 await fs.writeFile(path.join(aside,'data/runtime/mlx/preserve'),'historical runtime');
 await fs.mkdir(path.join(aside,'data',MODEL_REL),{recursive:true});
 await fs.writeFile(path.join(aside,'data',MODEL_REL,'model.safetensors'),'not the factory pin');
 const before=await tree(aside);
 const dry=await setup(dir,['--fresh-only','--dry-run']);assert.equal(dry.ok,true,dry.out);
 assert.match(dry.out,/not inspected \(fresh-only Setup\)/);
 assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);
 const result=await setup(dir,['--fresh-only']);assert.equal(result.ok,true,result.out);
 assert.deepEqual(await tree(aside),before);
 const selected=owner(home,dir,'identity_selection.py','check');
 assert.equal(existsSync(path.join(selected.root,'runtime/mlx')),false);
 assert.equal(existsSync(path.join(selected.root,MODEL_REL)),false);
 assert.equal(existsSync(path.join(selected.configurationDirectory,'semantic-recall-approval.json')),false);
 canonical(home);
});

test('fresh-only and an explicit aside folder are refused before any mutation',async()=>{
 const home=await newHome(),dir=await release(home),before=await tree(home);
 const result=await setup(dir,['--fresh-only','--from',path.join(home,'zeroos-qualification.pre-rb3-20261130-0900')]);
 assert.equal(result.ok,false);assert.match(result.out,/cannot import an aside folder/);
 assert.deepEqual(await tree(home),before);
});

test('(c) an existing workspace (a layout-1 root) is refused before any change, by the script and by the owner',async()=>{
 const home=await newHome(),dir=await release(home);
 const old=path.join(home,'zeroos-qualification');await fs.mkdir(path.join(old,'.zeroos'),{recursive:true});
 const {create}=await import('../server/dataRoot.ts');assert.equal((await create(path.join(old,'data'))).ok,true);
 await fs.writeFile(path.join(old,'.zeroos/config.json'),JSON.stringify({dataRoot:path.join(old,'data'),layoutVersion:1}));
 const before=await tree(home);
 for(const args of [['--dry-run'],[]]){const r=await setup(dir,args);assert.equal(r.ok,false);assert.equal(r.out.split('\n').at(-1),EXISTS3.replace('Setup refused: ',''));}
 assert.throws(()=>owner(home,dir,'qualification.py','prepare'),/Qualification refused: The workspace ~\/zeroos-qualification already exists; a fresh layout-2 setup never reuses or converts/);
 assert.deepEqual(await tree(home),before);
 const {readContentLayout}=await import('../server/contentLayout.ts');assert.equal(readContentLayout(path.join(old,'data'),1).layoutVersion,1,'still layout 1, not converted');
});

test('(c) another identity.workspace is refused by this setup before any change (the owner itself supports it)',async()=>{
 const home=await newHome(),dir=await release(home,{workspace:'lab-fresh'}),before=await tree(home);
 const r=await setup(dir,[]);assert.equal(r.ok,false);
 assert.equal(r.out.split('\n').at(-1),'The installed profile names ~/lab-fresh as its workspace (identity.workspace); this setup creates ~/zeroos-qualification only. Nothing was changed.');
 assert.deepEqual(await tree(home),before);
});

// 206 fix 8 (gate 2026-12-08-206-data-folder-name): the Finder installer's fresh-only Setup creates the release's ~/ZeroOS.
test('206 fix 8: fresh-only Setup on a ZeroOS release creates ~/ZeroOS/data and ~/ZeroOS/.zeroos and nothing else',async()=>{
 const home=await newHome(),dir=await release(home,{workspace:'ZeroOS'}),before=new Set(readdirSync(home));calls.length=0;
 const r=await setup(dir,['--fresh-only']);assert.equal(r.ok,true,r.out);
 assert.match(r.out,/^New root: {3}~\/ZeroOS \(data ~\/ZeroOS\/data, config ~\/ZeroOS\/\.zeroos\)$/m);
 assert.deepEqual(calls,['qualification.py plan','qualification.py prepare','qualification.py finish','identity_selection.py check']);
 assert.deepEqual(readdirSync(home).filter(name=>!before.has(name)),['ZeroOS']);
 assert.deepEqual(readdirSync(path.join(home,'ZeroOS')).sort(),['.zeroos','data']);
 const selected=owner(home,dir,'identity_selection.py','check');
 assert.deepEqual([selected.root,selected.configurationDirectory,selected.workspace],[path.join(home,'ZeroOS/data'),path.join(home,'ZeroOS/.zeroos'),'ZeroOS']);
 assert.equal(existsSync(path.join(home,'zeroos-qualification')),false);canonical(home);
});

test('206 fix 8: an existing ZeroOS or zeroos is never written into; other runs keep their old name',async()=>{
 for(const name of ['ZeroOS','zeroos']){
  const home=await newHome(),dir=await release(home,{workspace:'ZeroOS'});
  await fs.mkdir(path.join(home,name));await fs.writeFile(path.join(home,name,'notes.txt'),'earlier zeroOS data');
  const before=await tree(home);
  for(const args of [['--fresh-only','--dry-run'],['--fresh-only']]){
   const r=await setup(dir,args);assert.equal(r.ok,false,name+' '+r.out);
   assert.equal(r.out.split('\n').at(-1),'~/ZeroOS already exists. A fresh layout-2 setup never reuses or converts an existing workspace or data root (no migration). Move it aside first (mv -n). Nothing was changed.');
  }
  assert.deepEqual(await tree(home),before,name);
 }
 const home=await newHome(),dir=await release(home,{workspace:'ZeroOS'}),before=await tree(home);
 const r=await setup(dir,[]);assert.equal(r.ok,false);
 assert.equal(r.out.split('\n').at(-1),'The installed profile names ~/ZeroOS as its workspace (identity.workspace); this setup creates ~/zeroos-qualification only. Nothing was changed.');
 assert.deepEqual(await tree(home),before);
});

test('(e) Recall stays ON: the moved, pinned model gets its approval in the bound configuration of the layout-2 workspace',async()=>{
 const home=await newHome(),dir=await release(home);
 const aside=path.join(home,'zeroos-qualification.pre-rb3-20261031-2100'),model=path.join(aside,'data',MODEL_REL);await fs.mkdir(model,{recursive:true});
 const files={};for(const [n,t] of [['model.safetensors',WEIGHTS],['config.json','{"hidden":384}']]){await fs.writeFile(path.join(model,n),t);files[n]=sha(t);}
 await fs.mkdir(path.join(aside,'.zeroos'));await fs.writeFile(path.join(aside,'.zeroos/semantic-recall-approval.json'),JSON.stringify({schemaVersion:1,modelId:syntheticMeta.modelId,revision:REV,files}));
 const r=await setup(dir,[]);assert.equal(r.ok,true,r.out);
 assert.match(r.out,/^Recall approval: copied to ~\/zeroos-qualification\/\.zeroos\/semantic-recall-approval\.json \(mode 0600; 2 file checksums/m);
 const selected=owner(home,dir,'identity_selection.py','check');
 const approval=path.join(selected.configurationDirectory,'semantic-recall-approval.json');
 assert.deepEqual(parseSynthetic(JSON.parse(readFileSync(approval,'utf8'))).files,files);
 const {readContentLayout}=await import('../server/contentLayout.ts');assert.equal(readContentLayout(selected.root,2).layoutVersion,2);
 assert.ok(existsSync(path.join(selected.root,MODEL_REL,'model.safetensors')));canonical(home);
});

test('read-back proofs: the setup refuses a layout or selection that does not read back bound, and surfaces the owner refusal line',async()=>{
 try{
  // 1. The descriptor no longer names the new store (changed after the owner's own check): refused by the TS read-back (contentLayout.ts).
  let home=await newHome(),dir=await release(home);
  fault.after['qualification.py finish']=out=>{const root=JSON.parse(out).root,file=path.join(root,'content-layout.json');
   const d=JSON.parse(readFileSync(file,'utf8'));d.storeId=d.storeId.replace(/^./,c=>c==='0'?'1':'0');writeFileSync(file,JSON.stringify(Object.fromEntries(Object.entries(d).sort()))+'\n');return out;};
  let r=await setup(dir,[]);assert.equal(r.ok,false,r.out);assert.match(r.out,/does not read back bound to the new Identity store|Content registry correspondence differs/,r.out);
  assert.ok(!r.out.includes('Fresh setup complete'),r.out);fault.after={};
  // 2. identity_selection selects another root: refused.
  home=await newHome();dir=await release(home);
  fault.after['identity_selection.py check']=out=>JSON.stringify({...JSON.parse(out),root:'/elsewhere'});
  r=await setup(dir,[]);assert.equal(r.ok,false,r.out);assert.match(r.out,/Identity selection did not select the fresh layout-2 root/,r.out);fault.after={};
  // 3. The workspace appears between the plan and the create step: the packaged owner's own refusal line is shown.
  home=await newHome();dir=await release(home);
  fault.before['qualification.py prepare']=()=>mkdirSync(path.join(home,'zeroos-qualification'));
  r=await setup(dir,[]);assert.equal(r.ok,false,r.out);
  assert.equal(r.error.message,'The workspace ~/zeroos-qualification already exists; a fresh layout-2 setup never reuses or converts an existing workspace or data root (move it aside first)',r.out);
  assert.deepEqual(readdirSync(path.join(home,'zeroos-qualification')),[]);canonical(home);
 }finally{fault.before={};fault.after={};}
});

// 205 S8-a D1 (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8): the installer births the Identity store WITH
// the remote section on a release that carries personal-access.json, and never writes the private connection profile.
test('fresh setup on a personal-access release births schemaVersion 3 with an empty remote',async()=>{
 const home=await newHome(),dir=await release(home,{personalAccess:true});
 const r=await setup(dir,['--fresh-only']);assert.equal(r.ok,true,r.out);
 const selected=owner(home,dir,'identity_selection.py','check'),store=JSON.parse(readFileSync(path.join(selected.root,'identity/store.json'),'utf8'));
 assert.equal(store.schemaVersion,3);
 const {userHandle,...remote}=store.remote;assert.deepEqual(remote,{version:1,revision:1,blocked:false,credentials:[],invitations:[]});assert.match(userHandle,/^[A-Za-z0-9_-]{43}$/);
 assert.deepEqual(JSON.parse(readFileSync(path.join(selected.configurationDirectory,'config.json'),'utf8')),{dataRoot:selected.root,layoutVersion:2},'no privateConnection profile at install');
 const {parseIdentityStore}=await import('../server/identity.ts');assert.equal(parseIdentityStore(readFileSync(path.join(selected.root,'identity/store.json'),'utf8')).storeId,store.storeId);
 assert.ok(!r.out.includes(userHandle),'the user handle is not printed');canonical(home);
});
test('without personal-access.json the store stays schemaVersion 2',async()=>{
 const home=await newHome(),dir=await release(home);
 const r=await setup(dir,['--fresh-only']);assert.equal(r.ok,true,r.out);
 const selected=owner(home,dir,'identity_selection.py','check'),store=JSON.parse(readFileSync(path.join(selected.root,'identity/store.json'),'utf8'));
 assert.equal(store.schemaVersion,2);assert.equal(Object.hasOwn(store,'remote'),false);canonical(home);
});
test('a personal-access.json that is a link is not taken as a Personal package (the setup is refused; any store made has no remote section)',async()=>{
 // The packaged owner refuses the linked marker at its read-back (after the create step); the installer itself only takes a
 // regular file, like the Supervisor's reader (personalPreview.ts regular()).
 const home=await newHome(),dir=await release(home,{personalAccess:true}),file=path.join(dir,'personal-access.json'),target=path.join(top,'linked-marker-'+path.basename(dir));
 await fs.rename(file,target);await fs.symlink(target,file);
 const r=await setup(dir,['--fresh-only']);assert.equal(r.ok,false,r.out);assert.match(r.out,/Missing or invalid package metadata/);
 const store=path.join(home,'zeroos-qualification/data/identity/store.json');
 if(existsSync(store))assert.equal(Object.hasOwn(JSON.parse(readFileSync(store,'utf8')),'remote'),false);canonical(home);
});
