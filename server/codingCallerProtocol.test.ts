import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCallerResponse } from './codingCallerProtocol.js';
const base={kind:'zer0.caller-response',version:1};
test('closed protocol accepts only current-generation CALL and selected evidence',()=>{
 const request={family:'READ',op:'file',scopeId:'source',relativePath:'src/a.ts',cursor:null,maxBytes:16};
 assert.equal(decodeCallerResponse(JSON.stringify({...base,type:'CALL',token:'current',request}),'current',[]).type,'CALL');
 assert.throws(()=>decodeCallerResponse(JSON.stringify({...base,type:'CALL',token:'old',request}),'current',[]));
 assert.throws(()=>decodeCallerResponse(JSON.stringify({...base,type:'FINAL',text:'ok',evidenceIds:['invented']}),'current',[]));
 assert.equal(decodeCallerResponse(JSON.stringify({...base,type:'FINAL',text:'ok',evidenceIds:['known']}),'current',['known']).type,'FINAL');
});
test('malformed, duplicate, extra authority, version, shell, concat and final-only CALL refuse',()=>{
 for(const raw of ['{}','{"kind":"zer0.caller-response","version":1,"version":1,"type":"FINAL","text":"ok","evidenceIds":[]}',JSON.stringify({...base,version:2,type:'FINAL',text:'ok',evidenceIds:[]}),JSON.stringify({...base,type:'CALL',token:'current',request:{family:'SHELL',argv:['rm']}}),JSON.stringify({...base,type:'FINAL',text:'ok',evidenceIds:[],authority:'all'}),'{}{}','```json\n{}\n```'])assert.throws(()=>decodeCallerResponse(raw,'current',[]));
 assert.throws(()=>decodeCallerResponse(JSON.stringify({...base,type:'CALL',token:'current',request:{family:'READ',op:'list',scopeId:'s',relativeDirectory:'',cursor:null,maxEntries:1}}),'current',[],true));
});
test('prepared wire binds messages/config and refuses substitution or private thinking option',async()=>{
 const {verifyCallerWire}=await import('./modelProvider.js');const messages=[{role:'user',content:'owner'}],selection={provider:'local-mlx',model:'synthetic',runtime:'mlx-lm',mode:'coding' as const,maxTokens:256,temperature:.35};const wire={op:'chat',messages,maxTokens:256,mode:'coding',requireContextAdmission:true,callerResponseFormat:'json-object',temperature:.35,protocol:1,id:'fixture:1'};
 verifyCallerWire(JSON.stringify(wire),messages,selection);for(const v of [{...wire,maxTokens:4096},{...wire,temperature:.9},{...wire,messages:[]},{...wire,thinkingBudget:100}])assert.throws(()=>verifyCallerWire(JSON.stringify(v),messages,selection));
});
