import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatShutdownConfirmation } from '../src/lib/zeroos/shutdownConfirmation.js';
for (const outcome of ['401', '403', 'network', 'timeout', 'malformed']) for (const choice of [false, true]) {
  test(`B2 unknown ${outcome}: explicit ${choice ? 'confirm' : 'cancel'}`, async () => {
    const choices: string[] = [], stops: unknown[] = [], failures: unknown[] = [];
    const action = createChatShutdownConfirmation({
      fetch: async () => {
        if (outcome === 'network') throw new TypeError('synthetic offline');
        if (outcome === 'timeout') return new Promise(() => {});
        return Response.json({}, { status: outcome === 'malformed' ? 200 : Number(outcome) });
      }, eligible: () => true, confirm: message => { choices.push(message); return choice; },
      beginStop: target => { stops.push(target); }, failure: error => { failures.push(error); },
    });
    await action();
    assert.equal(choices.length, 1, 'unknown observation must offer an honest choice');
    assert.match(choices[0], /cannot be verified.*stop zeroOS anyway/i);
    assert.deepEqual(stops, choice ? [undefined] : [], 'unknown must not fabricate an inactive (null) target');
    assert.deepEqual(failures, []);
  });
}

for (const body of [
  {ok:true,sessionId:'session',requests:[null]},
  {ok:true,sessionId:'session',requests:[{}]},
  {ok:true,sessionId:'',requests:[]},
  {ok:true,sessionId:'session',requests:[{origin:{id:'request',access:'user',conversationId:'conversation',userMessageId:'message',capability:'chat',mode:'chat'},status:'running'},null]},
]) test(`B2 malformed complete observation ${JSON.stringify(body)}`, async () => {
  const stops:unknown[]=[]; const choices:string[]=[]; const failures:unknown[]=[];
  await createChatShutdownConfirmation({fetch:async()=>Response.json(body),eligible:()=>true,
    confirm:message=>{choices.push(message);return true;},beginStop:value=>stops.push(value),failure:error=>failures.push(error)})();
  assert.equal(choices.length,1); assert.match(choices[0],/cannot be verified/);
  assert.deepEqual(stops,[undefined]); assert.deepEqual(failures,[]);
});
for(const patch of [{status:['running']},{origin:{id:'r',access:['user'],conversationId:'c',userMessageId:'m',mode:'chat',capability:'chat'}},{origin:{id:'r',access:'user',conversationId:'c',userMessageId:'m',mode:'image',capability:'chat'}}])test(`B2 exact classification types ${JSON.stringify(patch)}`,async()=>{
 const stops:unknown[]=[];let unknown=false;
 const row={status:'running',origin:{id:'r',access:'user',conversationId:'c',userMessageId:'m',mode:'chat',capability:'chat'},...patch};
 await createChatShutdownConfirmation({fetch:async()=>Response.json({ok:true,sessionId:'s',requests:[row]}),eligible:()=>true,confirm:message=>{unknown=/cannot be verified/.test(message);return true;},beginStop:value=>stops.push(value),failure:error=>{throw error;}})();
 assert.equal(unknown,true);assert.deepEqual(stops,[undefined]);
});
