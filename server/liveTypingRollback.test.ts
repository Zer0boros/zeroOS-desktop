// live-typing-1 (9) R-1, owner requirement (16 Nov 2026): rollback must stay safe. A store written by this build
// with kept replies of all four kinds is read by the OLD build's own code (d994e46 = 69182, extracted with git archive):
// its Personal workspace validator, the layout check every account delete / add-user / backup runs
// (contentLayout.ts inspectPersonalStores, called at identity.ts:3037, registeredProvisioning.ts:23,
// backupCapture.ts:165/:223) and the backup content inventory. All accept it and change no byte. The same store with an
// `endedEarly` field written into a message is refused by the old code (the mutant this guards against).
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
const {PersonalReplyFailure,ENDED_EARLY}=await import('../shared/contracts/personalReply.js');
const {validatePersonalWorkspace}=await import('./conversations.js');
const exec=promisify(execFile),repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),OLD='d994e46';
type Provider=import('./privateListener.js').PersonalReplyProvider;
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
const CODE={'timed-out':'PERSONAL_TIMED_OUT',stalled:'PERSONAL_STALLED',restarted:'PERSONAL_RUNTIME_RESTARTED'} as const;
const OLD_READER=`
const [root,mutatedFile]=process.argv.slice(2);
const fs=await import('node:fs');const path=await import('node:path');
const {validatePersonalWorkspace}=await import('./server/conversations.ts');
const {readContentLayout,inspectPersonalStores,createContentInventory}=await import('./server/contentLayout.ts');
// The listener fixture has no Mac-side stores; the backup inventory requires two. Create placeholders first
// (root level, outside every Personal partition) so only the Personal content decides the result.
const placed=[];for(const name of ['conversations/admin.json','memory/memories.json']){const file=path.join(root,name);if(!fs.existsSync(file)){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({schemaVersion:1}));placed.push(name);}}
const layout=readContentLayout(root,2);const out={placed,partitions:[],inspect:false,inspectStages:false,inventory:false,mutantRefused:''};
for(const p of layout.partitions){const ws=validatePersonalWorkspace(JSON.parse(fs.readFileSync(path.join(root,p.relativePath,'conversations/user.json'),'utf8')));out.partitions.push({schemaVersion:ws.schemaVersion,messages:ws.conversations.flatMap(c=>c.messages.map(m=>Object.keys(m).sort().join(',')))});}
out.inspect=Array.isArray(await inspectPersonalStores(layout));out.inspectStages=Array.isArray(await inspectPersonalStores(layout,true));
out.inventory=(await createContentInventory(layout)).kind==='zeroos-content-inventory';
try{validatePersonalWorkspace(JSON.parse(fs.readFileSync(mutatedFile,'utf8')));}catch(e){out.mutantRefused=e.message;}
console.log('OLD-READER '+JSON.stringify(out));
`;
async function oldCheckout(t:test.TestContext){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lt1-old-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const {stdout}=await exec('git',['-C',repo,'rev-parse','--verify',OLD+'^{commit}']);assert.match(stdout.trim(),/^d994e46/);
 await exec('bash',['-c','git -C "$1" archive "$2" server shared src | tar -x -C "$3"','_',repo,OLD,dir],{maxBuffer:64*1024*1024});
 await fs.symlink(path.join(repo,'node_modules'),path.join(dir,'node_modules'));
 await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({type:'module',private:true}));
 await fs.writeFile(path.join(dir,'old-reader.mts'),OLD_READER);return dir;
}

test('R-1: kept replies of all four kinds are stored with only old-build keys, keep their marker after a reload, and the d994e46 code accepts the store',async t=>{
 // (12) BA 94fce31 note 4: the old build's code comes from git; without git, a repository or d994e46 (an archive
 // checkout), skip with the reason instead of failing.
 try{await exec('git',['-C',repo,'rev-parse','--verify','--quiet',OLD+'^{commit}']);await exec('tar',['--version']);}
 catch{t.skip(`git, a repository with ${OLD} or tar is not available here (archive checkout): the old build's code cannot be extracted`);return;}
 assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(4*0.65*1024**3)),4);t.after(()=>configurePersonalReplyConcurrency(undefined));
 const open=new Map<string,{type:(s:string)=>void;fail:(e:unknown)=>void}>(),waiters:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{const key=String(requests.checkPersonalChatContext(context).at(-1)!.content),sink=context.publicPreview!;let n=0;
  return new Promise((finish,fail)=>{open.set(key,{type:text=>sink({sequence:++n,text}),fail});signal.addEventListener('abort',()=>finish({ok:false,text:'',cancelled:true}),{once:true});waiters.splice(0).forEach(w=>w());});};
 const until=async(n:number)=>{while(open.size<n)await new Promise<void>(r=>waiters.push(r));};
 const f=await registeredAdmissionFixture(t,provider,{},ENDED_EARLY.map(k=>'Synthetic '+k));
 const clients=f.accounts.map(a=>f.client(a.id));
 for(const [n,c]of clients.entries()){await c.enroll();await c.login();assert.equal((await c.request('POST','/conversations/save',{access:'user',conversations:[row('Account '+n)],currentId:'same',expectedRevision:0})).status,200);}
 for(const [n,kind]of ENDED_EARLY.entries()){
  const c=clients[n],id='rb_'+n,p=c.request('POST','/chat',{requestId:id,conversationId:'same',userMessageId:'question'});await until(n+1);
  open.get('Account '+n)!.type('Kept '+kind+' text');
  for(let i=0;i<200&&(await c.request('GET','/chat/requests?requestId='+id)).value.data.preview!=='Kept '+kind+' text';i++)await new Promise(r=>setTimeout(r,5));
  if(kind==='stopped')assert.equal((await c.request('POST','/chat/cancel',{requestId:id})).status,200);
  else open.get('Account '+n)!.fail(new Error('w',{cause:new PersonalReplyFailure(CODE[kind])}));
  const r=(await p).value.data;assert.equal(r.assistant.endedEarly,kind);assert.equal(r.result.endedEarly,kind);
  // The API still carries the marker (joined from the id on read).
  const api=(await c.request('GET','/conversations?access=user')).value.data.workspace.conversations[0].messages.at(-1);
  assert.equal(api.endedEarly,kind);assert.equal(api.content,'Kept '+kind+' text');assert.deepEqual((await c.request('GET','/chat/requests?requestId='+id)).value.data.assistant,api);
 }
 // On disk: only id/role/content/createdAt; the marker is the id suffix; a fresh parse (a reload) gives it back.
 const files=f.accounts.map(a=>path.join(f.root,'personal',(f.identity.snapshot()!.accounts.find(x=>x.id===a.id) as any).partitionId,'conversations/user.json'));
 const found=await fs.readdir(path.join(f.root,'personal'));assert.equal(found.length,ENDED_EARLY.length);
 const before=new Map<string,Buffer>();
 for(const dir of found){const file=path.join(f.root,'personal',dir,'conversations/user.json'),bytes=await fs.readFile(file);before.set(file,bytes);
  const raw=JSON.parse(bytes.toString()),kept=raw.conversations[0].messages.at(-1);
  assert.equal(bytes.toString().includes('endedEarly'),false,'endedEarly is never written');
  assert.deepEqual(Object.keys(kept).sort(),['content','createdAt','id','role']);
  const kind=/_(stopped|timed-out|stalled|restarted)$/.exec(kept.id)![1];assert.match(kept.id,/^reply_[0-9a-f]{64}_/);
  assert.equal(validatePersonalWorkspace(raw).conversations[0].messages.at(-1)!.endedEarly,kind,'marker survives a reload');
 }
 assert.equal(files.length,4);
 // Mutant store: the same file with endedEarly written into the kept message.
 const [firstFile]=[...before.keys()],mutated=JSON.parse(before.get(firstFile)!.toString());
 const m=mutated.conversations[0].messages.at(-1);m.endedEarly=/_([a-z-]+)$/.exec(m.id)![1];
 const mutatedFile=path.join(await fs.mkdtemp(path.join(os.tmpdir(),'lt1-mut-')),'user.json');await fs.writeFile(mutatedFile,JSON.stringify(mutated));
 // The OLD build's own code over this build's store.
 const old=await oldCheckout(t);
 const {stdout}=await exec(process.execPath,['--import','tsx','old-reader.mts',f.root,mutatedFile],{cwd:old,maxBuffer:16*1024*1024,env:{...process.env,TSX_DISABLE_CACHE:'1'}});
 const result=JSON.parse(/OLD-READER (.*)/.exec(stdout)![1]);
 t.diagnostic('old reader: '+JSON.stringify(result));
 assert.equal(result.partitions.length,4);
 for(const p of result.partitions){assert.equal(p.schemaVersion,7);assert.deepEqual(p.messages,['content,createdAt,id,role','content,createdAt,id,role']);}
 assert.equal(result.inspect,true,'inspectPersonalStores (account delete, add user, backup gate) accepts');
 assert.equal(result.inspectStages,true);assert.equal(result.inventory,true,'backup content inventory builds');
 assert.equal(result.mutantRefused,'Personal feature unavailable: plain text messages only.','a stored endedEarly field is what the old build refuses');
 for(const [file,bytes]of before)assert.deepEqual(await fs.readFile(file),bytes,'the old reader changed nothing');
});
