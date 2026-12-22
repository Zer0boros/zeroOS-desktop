import assert from 'node:assert/strict';
import {coding,permissions,fixture,fs,path,git,responses,home,controls} from './codingBuild.fixture.js';
export async function setup(){const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'scope-save-')),repo=path.join(parent,'app');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.html'),'<p>before</p>\n');await git(repo,'init','-b','main');await git(repo,'add','index.html');await git(repo,'commit','-m','initial');const location=await coding.scopedAccessControl({version:1,op:'allow',operationId:'allow',expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:parent,kind:'recursive-parent',confirm:true});const project=await coding.enrollScopedProject({version:1,path:repo,locationId:location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});return {...f,parent,repo,location,project};}
export async function enable(f:Awaited<ReturnType<typeof setup>>){assert.equal(typeof coding.scopedSaveControl,'function');return coding.scopedSaveControl({version:1,op:'enable',operationId:'save',locationId:f.location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,confirmLocalVersions:true});}
export function script(text:string){responses.push({action:'WRITE',path:'index.html',text},{action:'FINAL',summary:'Updated'});}
/**
 * zer0a-gates CR RQ1 (17 Nov): live scoped saving is removed (d33ee3d), so no new Build writes a v5 save intent or attempt.
 * This rewrites a finished review_ready v5 task into the exact durable form a pre-removal build left behind
 * (version-2 scoped intent bound to the task's own scopedBinding, version-2 attempt in `phase`), like legacyV4() does for v4.
 */
export async function legacyV5(f:Awaited<ReturnType<typeof setup>>,taskId:string,phase:'claimed'|'applying'|'versioning'|'saved'){
 const consent=(await permissions.scopedSaveStatus()).consents.find(c=>c.revokedAt===null&&c.locationId===f.location.id);assert.ok(consent,'stored legacy scoped consent');
 const file=path.join(f.root,'coding/store.json'),raw=JSON.parse(await fs.readFile(file,'utf8')),row=raw.tasks.find((t:{id:string})=>t.id===taskId);
 assert.equal(row.status,'review_ready');assert.equal(row.build.version,5);assert.equal(row.build.saveIntent,null);assert.equal(row.build.saveAttempt,null);
 const hex='a'.repeat(64),now=Date.now(),head=await git(f.repo,'rev-parse','HEAD'),tree=await git(f.repo,'rev-parse','HEAD^{tree}'),saved=phase==='saved'?{commit:head,parent:head,tree}:null;
 row.build.saveIntent={version:2,consent,consentDigest:hex,projectId:f.project.id,binding:row.build.scopedBinding,grantDigest:hex,peRevision:consent.issuedAtRevision};
 row.build.saveAttempt={version:2,id:'asa_00000000-0000-4000-8000-000000000005',authorization:{kind:'scoped-standing-consent',consentId:consent.id,consentDigest:hex,peRevision:consent.issuedAtRevision,authorizedAt:now},
  candidateDigest:row.binding.digest,claimedAt:now,finishedAt:saved?now:null,phase,effects:phase==='claimed'?'none':'possible',savedVersion:saved,reason:null,detail:null};
 if(phase==='claimed')row.status='review_ready';else if(phase==='saved'){row.status='merged';row.savedVersion=saved;row.mergedAt=now;}else row.status='applying';
 coding.parseCodingStore(raw);await fs.writeFile(file,JSON.stringify(raw));
 return {file,row};
}
