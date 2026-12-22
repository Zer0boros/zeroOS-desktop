import assert from 'node:assert/strict';
import {test} from 'node:test';
import {newConversationBuildProgress,parseBuildProgress,newBuildProgress} from './codingBuild.js';
const origin={access:'user' as const,conversationId:'seed_chat',userMessageId:'seed_turn',requestId:'seed_request',userTextSha256:'a'.repeat(64)};
const draft='draft_11111111-1111-4111-8111-111111111111';
const seed={version:1,operationId:'save_1',filesDigest:'b'.repeat(64),source:{kind:'task',taskId:'task_22222222-2222-4222-8222-222222222222',submission:'c'.repeat(64),candidateDigest:'d'.repeat(64)}};
test('closed Build3 seed preserves complete provenance and rejects unversioned or forged fields',()=>{
 const value={...newConversationBuildProgress(origin,draft),version:3,seed};assert.deepEqual(parseBuildProgress(value),value);assert.deepEqual(parseBuildProgress({...value,seed:null}),{...value,seed:null});
 for(const bad of [{...value,version:4},{...value,seed:{...seed,approval:true}},{...value,seed:{...seed,filesDigest:'wrong'}},{...value,seed:{...seed,source:{...seed.source,revisionFrom:'invented'}}}])assert.throws(()=>parseBuildProgress(bad));
});
test('Build1 and Build2 retain exact forms and reject seed fields',()=>{
 for(const value of [newBuildProgress(),newConversationBuildProgress(origin,draft)]){assert.deepEqual(parseBuildProgress(value),value);assert.throws(()=>parseBuildProgress({...value,seed}));}
});
