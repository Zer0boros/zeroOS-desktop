/** Fresh process: persisted UNKNOWN is not ordinary revision authority. */
import assert from 'node:assert/strict';
import {coding,config,fs,path,responses,calls,sessions} from './codingBuild.fixture.js';
const conversations=await import('./conversations.js'),adapter=await import('./conversationCodingAdapter.js');
const [root,taskId,mode]=process.argv.slice(2);assert.equal((await config.readConfig()).dataRoot,root);
const files=[path.join(root,'coding/store.json'),path.join(root,sessions.agentSessionFile)],before=await Promise.all(files.map(f=>fs.readFile(f)));
const current=(await conversations.loadWorkspace('user')).workspace,chats=structuredClone(current.conversations);
chats[0].messages.push({id:'restart-revision',role:'user',content:'Edit the counter app to repair it',createdAt:Date.now()});
const saved=await conversations.saveWorkspace('user',chats,chats[0].id,current.revision);
const request={version:1 as const,access:'user' as const,conversationId:chats[0].id,userMessageId:'restart-revision',requestId:'restart-revision-request',expectedRevision:saved.revision};
if(mode==='allowed'){
 responses.push({action:'READ',path:'src/draft.js'},{action:'EDIT',path:'src/draft.js',search:(await fs.readFile(path.join((await coding.listStatus()).tasks[0].worktreePath!,'src/draft.js'),'utf8')).trim(),replace:'const answer = 9;'},{action:'FINAL',summary:'done'});
 const result=await adapter.routeConversationTurn(request);
 while(coding.codingActualOperationPending())await new Promise(r=>setTimeout(r,10));
 const child=(await coding.listStatus()).tasks.find(t=>t.id===result.task!.id)!;
 assert.equal(child.status,'review_ready',JSON.stringify(child.error));assert.equal(child.build?.version===2&&child.build.draft.revision,2);
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===taskId),JSON.parse(before[0].toString()).tasks[0]);
 const old=JSON.parse(before[1].toString()),after=JSON.parse(await fs.readFile(files[1],'utf8'));for(const session of old.sessions)assert.deepEqual(after.sessions.find((s:{id:string})=>s.id===session.id),session);
 assert.equal(calls.length,3);console.log('Fresh process admits positively settled retained revision without changing source.');
}else{
 responses.push({action:'FINAL',summary:'No dispatch permitted'});
 await assert.rejects(adapter.routeConversationTurn(request),/settled|unconfirmed|live/);
 assert.equal(calls.length,0);assert.equal((await coding.listStatus()).tasks.length,1);assert.equal((await coding.listStatus()).tasks[0].id,taskId);
 for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]),before[i]);
 console.log('Fresh process refuses UNKNOWN ordinary revision with source Coding and Runtime bytes unchanged.');
}
