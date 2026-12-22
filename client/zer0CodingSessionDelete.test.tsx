import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
 CODING_SESSION_DELETE_COPY,CodingDeleteRefusal,CodingSessionDeleteBody,CodingSessionDeleteClient,codingDeleteBlockedReason,effectiveCodingDeleteChoice,runCodingSessionDelete,usesCodingSessionDelete,
 type CodingDeletePreview,
} from '../src/zer0/navigation/codingSessionDelete';

/** 69202 Coding session Delete: one dialog, one confirmation, the server decides what happens to files. */
const base:CodingDeletePreview={version:1,conversationId:'chat-1',title:'Hello World page',working:false,saving:false,pending:null,
 folder:{name:'zer0-abc123def456',path:'/Users/x/zeroOS Workspaces/zer0-abc123def456'},trash:{available:true},confirmation:'a'.repeat(64)};
const noop=()=>{};
const body=(preview:CodingDeletePreview|null,extra:Partial<Parameters<typeof CodingSessionDeleteBody>[0]>={})=>renderToStaticMarkup(
 <CodingSessionDeleteBody preview={preview} choice="keep" onChoice={noop} busy={false} error={null} unsavedReply={false} onConfirm={noop} onCancel={noop} {...extra}/>);

test('Owner-facing copy is exact and plain',()=>{
 assert.equal(CODING_SESSION_DELETE_COPY.title('Hello World page'),'Delete “Hello World page”?');
 assert.equal(CODING_SESSION_DELETE_COPY.body,'This removes the session and its unsaved drafts from ZER0. You can’t restore it in ZER0.');
 assert.equal(CODING_SESSION_DELETE_COPY.keep,'Keep its files');
 assert.equal(CODING_SESSION_DELETE_COPY.trash,'Move its files to the Trash');
 assert.equal(CODING_SESSION_DELETE_COPY.trashDetail,'Only the folder ZER0 made for this session.');
 assert.doesNotMatch(Object.values(CODING_SESSION_DELETE_COPY).filter(v=>typeof v==='string').join(' '),/Recently Deleted|Put Back|permanent/i);
});

test('only ZER0 Coding sessions in ZER0 Coding use the new dialog',()=>{
 assert.equal(usesCodingSessionDelete({experience:'zer0'},'zer0'),true);
 assert.equal(usesCodingSessionDelete({experience:'zeroos'},'zer0'),false);
 assert.equal(usesCodingSessionDelete({},'zer0'),false);
 assert.equal(usesCodingSessionDelete({experience:'zer0'},'zeroos'),false);
});

test('one dialog: Keep is the default, one Delete button and Cancel',()=>{
 const html=body(base);
 assert.equal((html.match(/type="radio"/g)??[]).length,2);
 const input=(value:string)=>html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0]??'';
 assert.match(input('keep'),/checked=""/);
 assert.doesNotMatch(input('trash'),/checked|disabled/);
 assert.match(html,/The folder “zer0-abc123def456” stays where it is\./);
 assert.match(html,/Only the folder ZER0 made for this session\./);
 assert.deepEqual([...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(m=>m[1]),['Delete','Cancel']);
});

test('an ineligible folder shows the Trash choice disabled with its one reason',()=>{
 const html=body({...base,trash:{available:false,reason:'picked',message:'You chose this folder yourself, so its files stay.'}});
 assert.match(html.match(/<input[^>]*value="trash"[^>]*>/)?.[0]??'',/disabled=""/);
 assert.match(html,/You chose this folder yourself, so its files stay\./);
 assert.doesNotMatch(html,/<button disabled="">Delete<\/button>/);
});

test('no folder: no files choice; working, saving and an unsaved reply block Delete with plain text',()=>{
 assert.doesNotMatch(body({...base,folder:null,trash:{available:false,reason:'no-folder',message:'x'}}),/type="radio"/);
 for(const [preview,unsaved,text] of [[{...base,working:true},false,CODING_SESSION_DELETE_COPY.working],[{...base,saving:true},false,CODING_SESSION_DELETE_COPY.saving],[base,true,CODING_SESSION_DELETE_COPY.unsavedReply]] as const){
  assert.equal(codingDeleteBlockedReason(preview,unsaved),text);
  const html=body(preview,{unsavedReply:unsaved});
  assert.match(html,/<button disabled="">Delete<\/button>/);assert.ok(html.includes(text));
 }
});

test('an unfinished delete offers Finish deleting with no new choice',()=>{
 const html=body({...base,pending:{files:'trash',phase:'trash-started'},working:true});
 assert.doesNotMatch(html,/type="radio"/);
 assert.match(html,/>Finish deleting<\/button>/);
 assert.ok(html.includes(CODING_SESSION_DELETE_COPY.pending));
 assert.match(body(null),/Checking this session…/);
});

test('exactly one request per click; a refusal changed nothing; a lost reply is uncertain',async()=>{
 const sent:unknown[]=[];
 const ok={remove:async(b:unknown)=>{sent.push(b);return {version:1 as const,conversationId:'chat-1',workspace:{} as never,outcome:{files:'trashed' as const,message:'Session deleted.'}};}};
 const done=await runCodingSessionDelete(ok,'user',base,'trash','op-1');
 assert.equal(done.kind,'deleted');assert.deepEqual(sent,[{access:'user',conversationId:'chat-1',files:'trash',confirmation:base.confirmation,operationId:'op-1'}]);
 await runCodingSessionDelete(ok,'user',{...base,pending:{files:'trash',phase:'trashed'}},'keep','op-2');
 assert.equal((sent[1] as {files:string}).files,'trash');
 const refused=await runCodingSessionDelete({remove:async()=>{throw new CodingDeleteRefusal('Couldn’t move the files to the Trash, so nothing was deleted. Try again, or choose Keep its files.',409);}},'user',base,'trash','op-3');
 assert.deepEqual(refused,{kind:'refused',message:'Couldn’t move the files to the Trash, so nothing was deleted. Try again, or choose Keep its files.'});
 const lost=await runCodingSessionDelete({remove:async()=>{throw new TypeError('network');}},'user',base,'keep','op-4');
 assert.deepEqual(lost,{kind:'uncertain',message:CODING_SESSION_DELETE_COPY.uncertain});
});

test('the client posts only to the ZER0 Delete routes',async()=>{
 const seen:{url:string;body:unknown;method?:string}[]=[];
 const fetcher=(async(url:RequestInfo|URL,init:RequestInit={})=>{seen.push({url:String(url),body:JSON.parse(String(init.body)),method:init.method});return new Response(JSON.stringify({ok:true,data:base}),{status:200,headers:{'Content-Type':'application/json'}});}) as typeof fetch;
 const client=new CodingSessionDeleteClient(fetcher);
 await client.preview('user','chat-1');
 await client.remove({access:'user',conversationId:'chat-1',files:'keep',confirmation:base.confirmation,operationId:'op'});
 assert.deepEqual(seen.map(s=>new URL(s.url).pathname+new URL(s.url).search),['/conversations/coding-delete/preview?experience=zer0','/conversations/coding-delete?experience=zer0']);
 assert.deepEqual(seen.map(s=>s.method),['POST','POST']);
 assert.deepEqual(seen[1].body,{version:1,access:'user',conversationId:'chat-1',files:'keep',confirmation:base.confirmation,operationId:'op'});
 const refusing=new CodingSessionDeleteClient((async()=>new Response(JSON.stringify({ok:false,error:{message:'This session changed. Look at the Delete choice again.'}}),{status:409,headers:{'Content-Type':'application/json'}})) as typeof fetch);
 await assert.rejects(refusing.preview('user','chat-1'),(e:Error)=>e instanceof CodingDeleteRefusal&&e.status===409&&e.message==='This session changed. Look at the Delete choice again.');
});

test('a Trash choice that is no longer offered after a refusal falls back to Keep, shown and sent',async()=>{
 const refreshed:CodingDeletePreview={...base,trash:{available:false,reason:'dirty',message:'This folder has changes ZER0 didn’t make, so its files stay.'}};
 assert.equal(effectiveCodingDeleteChoice(refreshed,'trash'),'keep');
 assert.equal(effectiveCodingDeleteChoice({...base,folder:null},'trash'),'keep');
 assert.equal(effectiveCodingDeleteChoice(base,'trash'),'trash');
 assert.equal(effectiveCodingDeleteChoice({...refreshed,pending:{files:'trash',phase:'trashed'}},'keep'),'trash');
 const html=body(refreshed,{choice:'trash'});
 const input=(value:string)=>html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0]??'';
 assert.match(input('keep'),/checked=""/);assert.doesNotMatch(input('trash'),/checked/);assert.match(input('trash'),/disabled=""/);
 const sent:{files:string}[]=[];
 await runCodingSessionDelete({remove:async(b:{files:string})=>{sent.push(b);return {version:1 as const,conversationId:'chat-1',workspace:{} as never,outcome:{files:'kept' as const,message:'Session deleted.'}};}},'user',refreshed,'trash','op-5');
 assert.equal(sent[0].files,'keep');
});

test('stopped observation shows the reason and Close before the file choices or confirmation',()=>{
 const blockedReason='ZER0 can’t verify that this stopped draft is safe to remove. The session and its files are kept.';
 const html=body({...base,blockedReason});
 assert.match(html,/role="status"/);assert.ok(html.includes(blockedReason));assert.match(html,/>Close<\/button>/);
 assert.doesNotMatch(html,/type="radio"|>Delete<\/button>|>Finish deleting<\/button>/);
});
