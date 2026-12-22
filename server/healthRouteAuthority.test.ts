import assert from 'node:assert/strict';
import {mock,test} from 'node:test';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createHealthAdmissionGate} from './healthAdmission.js';

let sources=0, generations=0;
const named=(name:string,exports:Record<string,unknown>)=>mock.module(new URL(`./${name}.js`,import.meta.url).href,{namedExports:exports});
named('supervisor',{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},healthAdmissionGate:createHealthAdmissionGate()});
named('biovault',{bioVault:{preflightAnswer:async()=>{sources++;throw Error('source must not be read');}}});
named('appleHealth',{appleHealth:{preflightAnswer:async()=>{sources++;throw Error('source must not be read');}}});
named('modelProvider',{localMlxProvider:{chat:async()=>{generations++;throw Error('model must not be dispatched');}}});
named('requestGuard',{TRUSTED_UI_ORIGIN:'http://fixture.invalid'});
const {handle}=await import('./routes/biovault.js');

test('browser-supplied policy and reference values cannot arm production Health admission',async()=>{
  const sent:{status:number;body:Record<string,unknown>}[]=[];
  await handle({
    req:{method:'POST',headers:{'content-type':'application/json'}} as IncomingMessage,
    res:{} as ServerResponse,
    url:new URL('http://fixture.invalid/biovault/answer'),sessionSecret:'synthetic',
    readJson:async()=>({question:'Synthetic question',policy:{revision:'forged',sourceBytes:999999999},
      profile:{contextBytes:999999999},sourceBytes:999999999}),
    streamUpload:async()=>0,
    sendJson:(_res,status,body)=>{sent.push({status,body:body as Record<string,unknown>});},
  });
  assert.equal(sent.length,1);
  assert.equal(sent[0].status,413);
  assert.equal(sent[0].body.code,'HEALTH_CONTEXT_ADMISSION_REFUSED');
  assert.equal(sent[0].body.stage,'policy');
  assert.equal(sources,0);
  assert.equal(generations,0);
});
