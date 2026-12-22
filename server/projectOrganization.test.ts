import assert from 'node:assert/strict';import {after,test} from 'node:test';
import {fixture,coding} from './codingBuild.fixture.js';
const c=await import('./conversations.js'),{projects}=await import('./projects.js');after(async()=>coding.prepareForShutdown());
test('Project pin/section use Conversations organization CAS and survive generic saves',async()=>{
 await fixture();const p=await projects.create({name:'Organized'},0);
 const op=(await import('./conversations.js') as any).organizeConversationWorkspace;assert.equal(typeof op,'function');
 let w=await op({version:1,operationId:'s',access:'user',expectedOrganizationRevision:0,op:'create-section',name:'Work'});
 const sectionId=w.organization.sections[0].id;
 w=await op({version:1,operationId:'p',access:'user',expectedOrganizationRevision:1,op:'pin',projectId:p.id,pinned:true});
 w=await op({version:1,operationId:'m',access:'user',expectedOrganizationRevision:2,op:'move',projectId:p.id,sectionId});
 const saved=await c.saveWorkspace('user',w.conversations,w.currentId,w.revision);assert.deepEqual(saved.organization,w.organization);
 await assert.rejects(op({version:1,operationId:'stale',access:'user',expectedOrganizationRevision:1,op:'pin',projectId:p.id,pinned:false}),/revision/i);
 assert.equal((await projects.list()).projects[0].name,'Organized');
});
test('explicit member detachment retains archived state and archive-empty refuses fresh members',async()=>{
 await fixture();const p=await projects.create({name:'Remove'},0);const chat=await c.createConversation({version:1,operationId:'member',access:'user',experience:'zeroos',projectId:p.id,expectedRevision:0});let w=(await c.loadWorkspace('user')).workspace;
 await assert.rejects(projects.archive(p.id,1),/member/i);
 w=await c.transitionConversation('user',chat.conversationId,'archived',w.revision);
 const op=(await import('./conversations.js') as any).organizeConversationWorkspace;assert.equal(typeof op,'function');
 w=await op({version:1,operationId:'detach',access:'user',expectedOrganizationRevision:0,op:'remove-member',conversationId:chat.conversationId,expectedRevision:w.revision,expectedProjectId:p.id,projectId:null});
 assert.equal(w.conversations[0].projectId,undefined);assert.equal(w.conversations[0].state,'archived');assert.deepEqual(w.conversations[0].archiveCause,{kind:'individual'});
 assert.equal((await projects.archive(p.id,1)).state,'archived');
});
