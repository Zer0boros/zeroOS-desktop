import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {coding,permissions,fixture,fs,path,home} from './codingBuild.fixture.js';
const phase=process.argv[2],f=await fixture(),parent=await fs.mkdtemp(path.join(home,'faults-'));
const area=(await coding.managedAreaControl({version:1,operationId:'fault',op:'allow',expectedPeRevision:0,parent:{path:parent}})).area;
const before=await fs.readdir(area.path),original=fs.rename.bind(fs);let injected=false;
const rename=mock.method(fs,'rename',async(from:any,to:any)=>{
 if(phase!=='binding'&&!injected&&String(to).endsWith(phase==='grant'?'/permissions/store.json':'/coding/store.json')){
  const value=JSON.parse(await fs.readFile(from,'utf8'));
  if(phase==='grant'?value.grants.some((g:any)=>g.path.startsWith(area.path+'/')):value.projects.some((p:any)=>p.buildCreated?.version===2)){
   injected=true;throw new Error('injected '+phase+' write failure');
  }
 }return original(from,to);
});
try{await assert.rejects(coding.allocateManagedLocation({area,access:'user',conversationId:'fault'},async p=>{if(phase==='binding'){injected=true;throw new Error('injected binding failure');}return p;}),phase==='binding'?/conversation-binding/:phase==='grant'?/injected grant/:/registered/);assert.ok(injected);assert.equal((await fs.readdir(area.path)).length,before.length+1);const code=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'));assert.equal(code.tasks.length,0);assert.equal(code.projects.filter((p:any)=>p.realPath.startsWith(area.path+'/')).length,1);
 console.log(JSON.stringify({phase,home,root:f.root,area,projects:code.projects.map((p:any)=>({id:p.id,path:p.realPath,buildCreated:p.buildCreated})),retained:true}));
}finally{rename.mock.restore();}
// Intentionally preserve the failed root and its existing finalization latch.
