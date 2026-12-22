import assert from 'node:assert/strict';import {test} from 'node:test';
import {coding,fixture,fs,path,git,responses,home,controls} from './codingBuild.fixture.js';
async function setup(){
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'approved-'));
 const repo=path.join(parent,'calculator');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.html'),'<p>before</p>\n');
 await git(repo,'init','-b','main');await git(repo,'add','index.html');await git(repo,'commit','-m','initial');
 assert.equal(typeof coding.scopedAccessControl,'function','scoped control must exist');
 const view=await coding.scopedAccessStatus();
 const location=await coding.scopedAccessControl({version:1,op:'allow',operationId:'allow',expectedPeRevision:view.peRevision,path:parent,kind:'recursive-parent',confirm:true});
 return {...f,parent,selected:repo,location};
}
async function enroll(f:Awaited<ReturnType<typeof setup>>,extra:Record<string,unknown>={}){
 const view=await coding.scopedAccessStatus();
 return coding.enrollScopedProject({version:1,path:f.selected,locationId:f.location.id,expectedPeRevision:view.peRevision,...extra});
}
test('parent revocation promptly aborts a held provider without waiting for a response',async()=>{
 const f=await setup(),p=await enroll(f);let entered=false,aborted=false,release!:()=>void;
 controls.hold=signal=>new Promise<void>(resolve=>{entered=true;release=resolve;signal.addEventListener('abort',()=>{aborted=true;resolve();},{once:true});});responses.push({action:'FINAL',summary:'late'});
 const pending=coding.createCodingBuildTask({projectId:p.id,prompt:'Update'}).then(value=>({value}),error=>({error}));while(!entered)await new Promise(r=>setTimeout(r,5));
 await coding.scopedAccessControl({version:1,op:'revoke',locationId:f.location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
 try{const deadline=Date.now()+3000;while(!aborted&&Date.now()<deadline)await new Promise(r=>setTimeout(r,5));assert.equal(aborted,true,'parent revocation must reach existing Runtime cancellation signal');}finally{release();await pending;controls.hold=undefined;}
});
