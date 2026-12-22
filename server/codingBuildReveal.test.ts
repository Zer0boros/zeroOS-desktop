import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
const dispatches:string[]=[];let before:(()=>Promise<void>)|undefined;
mock.module(new URL('./codingDirectoryReveal.ts',import.meta.url).href,{namedExports:{dispatchCodingDirectoryReveal:async(repository:{path:string},guard:()=>void)=>{await before?.();guard();dispatches.push(repository.path);return {revealed:true};}}});
const {coding,fixture,home,responses,fs,permissions}=await import('./codingBuild.fixture.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function ready(){await fixture();const p=await coding.createCodingBuildProject({destination:home,name:'reveal-'+Date.now()});responses.push({action:'WRITE',path:'app/index.html',text:'SYNTHETIC Reveal only\n'},{action:'FINAL',summary:'done'});const t=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build synthetic'});return {p,t};}
test('exact applied standalone result reveals only server-resolved directory; unapproved/stale/client paths refuse',async()=>{
 const {p,t}=await ready();let result=await coding.getCodingBuildResult(t.id);const input={version:1,id:t.id,revision:result.revision,confirm:true};
 await assert.rejects(coding.revealCodingBuildResult(input),/Apply|current draft/i);assert.equal(dispatches.length,0);
 await coding.reviewTask(t.id,'approve','',t.binding!.digest);await coding.mergeTask(t.id,t.binding!.digest);result=await coding.getCodingBuildResult(t.id);
 await assert.rejects(coding.revealCodingBuildResult(input),/Apply|current draft/i);await assert.rejects(coding.revealCodingBuildResult({...input,revision:result.revision,path:'/arbitrary'}),/Closed/);
 const receipt=await coding.revealCodingBuildResult({...input,revision:result.revision});assert.equal(receipt.directory,p.realPath);assert.deepEqual(dispatches,[p.realPath]);
 before=()=>permissions.revokeProject(p.id).then(()=>{});await assert.rejects(coding.revealCodingBuildResult({...input,revision:result.revision}),/revoked|aborted/i);assert.deepEqual(dispatches,[p.realPath]);before=undefined;
});
test('primary drift and symlink substitution never dispatch Reveal',async()=>{
 const {p,t}=await ready();await coding.reviewTask(t.id,'approve','',t.binding!.digest);await coding.mergeTask(t.id,t.binding!.digest);const result=await coding.getCodingBuildResult(t.id);const n=dispatches.length;
 await fs.writeFile(p.realPath+'/app/index.html','drifted');await assert.rejects(coding.revealCodingBuildResult({version:1,id:t.id,revision:result.revision,confirm:true}),/changed|differs|clean/i);assert.equal(dispatches.length,n);
 await fs.rm(p.realPath+'/app/index.html');await fs.symlink('/private/tmp/not-read',p.realPath+'/app/index.html');await assert.rejects(coding.getCodingBuildResult(t.id),/unsafe|symlink|mode|symbolic/i);assert.equal(dispatches.length,n);
});
