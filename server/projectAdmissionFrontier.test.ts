import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {fixture,coding,responses} from './codingBuild.fixture.js';
const c=await import('./conversations.js'),{projects}=await import('./projects.js'),adapter=await import('./conversationCodingAdapter.js');
after(async()=>coding.prepareForShutdown());
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return {promise,resolve};};
test('an already-entered Coding admission protects its member before durable task publication',async()=>{
 const results:boolean[]=[];
 for(const action of ['archived','remove'] as const){
  const f=await fixture(),p=await projects.create({name:'Admission'},0),chat=await c.createConversation({version:1,operationId:action,access:'user',experience:'zer0',projectId:p.id,expectedRevision:0});
  let w=(await c.loadWorkspace('user')).workspace;w.conversations[0].messages.push({id:'build',role:'user',content:'Build a small page',createdAt:1});w=await c.saveWorkspace('user',w.conversations,chat.conversationId,w.revision);
  const input={access:'user' as const,conversationId:chat.conversationId,userMessageId:'build',requestId:action,expectedRevision:w.revision};w=await c.associateConversationCodingProject(input,f.project.id);
  const entered=deferred(),release=deferred();let first=true;
  const issued=await c.publishConversationCodingWork({...input,expectedRevision:w.revision},undefined,{check:async()=>{if(first){first=false;entered.resolve();await release.promise;}},admitted:()=>true});
  responses.push({action:'FINAL',summary:'No changes'});const work=coding.submitConversationCodingTask(issued.reservation,false);const settled=work.catch(()=>null);await entered.promise;
  try{
   assert.equal((await coding.listStatus()).tasks.length,0,'admission held before task publication');
   const current=(await c.loadWorkspace('user')).workspace;let refused=false;
   try{if(action==='archived')await adapter.transitionCodingConversation('user',chat.conversationId,'archived',current.revision,p.id);else await adapter.organizeCodingConversation({version:1,operationId:'remove',access:'user',expectedOrganizationRevision:0,op:'remove-member',conversationId:chat.conversationId,expectedRevision:current.revision,expectedProjectId:p.id,projectId:null});}catch{refused=true;}
   results.push(refused);
  }finally{release.resolve();await settled;await coding.prepareForShutdown();}
 }
 assert.deepEqual(results,[true,true],'both archive and removal must refuse the already-owned admission');
});
