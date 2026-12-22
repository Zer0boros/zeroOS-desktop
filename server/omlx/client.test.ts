import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Agent,type ClientRequest,type IncomingMessage,type RequestOptions} from 'node:http';
import {Socket} from 'node:net';
import test from 'node:test';
import {createOmlxLocalRequest,OmlxClient,OmlxTransportError,type OmlxHttpResponse,type OmlxRequest} from './client.js';

const model='synthetic-model';
const apiKey='a'.repeat(64);
const messages=[{role:'user',content:'synthetic private input'}] as const;
const generation={model,messages,maxTokens:32,temperature:0.2,deadlineMs:1000};

function client(request:OmlxRequest,residentOnly=false){
  return new OmlxClient({port:32100,apiKey,residentOnly,request:async input=>{
    await input.beforeDispatch?.();
    if(input.signal.aborted)throw new OmlxTransportError('cancelled');
    input.onDispatch?.();
    return request(input);
  }});
}

function fixtureBody(...pieces:(string|Uint8Array)[]):AsyncIterable<Uint8Array>{
  return {async *[Symbol.asyncIterator](){
    for(const piece of pieces)yield typeof piece==='string'?Buffer.from(piece):piece;
  }};
}

function response(body:AsyncIterable<Uint8Array>,fields:Partial<OmlxHttpResponse>={}):OmlxHttpResponse{
  return {status:200,contentType:'text/event-stream; charset=utf-8',close:()=>{},body,...fields};
}

function event(choices:object[],usage?:object){
  return 'data: '+JSON.stringify({id:'chatcmpl-fixture',object:'chat.completion.chunk',model,choices,...(usage?{usage}:{})})+'\n\n';
}

function delta(delta:object,finish_reason?:string){
  return event([{index:0,delta,finish_reason}]);
}

const done='data: [DONE]\n\n';
const usage={prompt_tokens:16,completion_tokens:7,prompt_tokens_details:{cached_tokens:12}};

function checkedFailure(e:unknown,expected:Partial<OmlxTransportError>){
  assert.ok(e instanceof OmlxTransportError);
  for(const [key,value] of Object.entries(expected))assert.equal(Reflect.get(e,key),value,key);
  return e;
}

function waitForAbort(signal:AbortSignal):Promise<never>{
  return new Promise((_resolve,reject)=>{
    const abort=()=>reject(new Error('private upstream abort details'));
    if(signal.aborted)abort();
    else signal.addEventListener('abort',abort,{once:true});
  });
}

test('authenticates the fixed local routes and verifies package, selected model and tokenizer observations',async()=>{
  const seen:string[]=[];
  const owned=client(async request=>{
    seen.push(request.path);
    assert.equal(request.authorization,'Bearer '+apiKey);
    assert.equal(request.port,32100);
    assert.equal(request.accept,'application/json');
    if(request.path==='/health'){
      assert.equal(request.method,'GET');
      return response(fixtureBody('{"status":"healthy"}'),{contentType:'application/json',version:'0.8.2'});
    }
    if(request.path==='/v1/models')return response(fixtureBody(JSON.stringify({data:[{id:model}]})),{contentType:'application/json'});
    assert.equal(request.path,'/v1/tokenize');
    assert.equal(request.method,'POST');
    assert.deepEqual(JSON.parse(request.body!),{model,messages,return_token_strs:false});
    return response(fixtureBody('{"count":3,"max_model_len":2048,"tokens":[0,3,10],"token_strs":null}'),{contentType:'application/json'});
  });
  await owned.ready(model);
  await owned.health();
  assert.deepEqual(await owned.count(model,messages),{promptTokens:3,contextWindowTokens:2048});
  assert.deepEqual(seen,['/health','/v1/models','/health','/v1/tokenize']);
  await assert.rejects(client(async()=>response(fixtureBody('{"status":"healthy"}'),{contentType:'application/json',version:'0.8.1'})).ready(model),
    e=>!!checkedFailure(e,{kind:'authentication',notStarted:true}));
  await assert.rejects(client(async request=>response(fixtureBody(request.path==='/health'?'{"status":"healthy"}':'{"data":[]}'),
    {contentType:'application/json',version:'0.8.2'})).ready(model),e=>!!checkedFailure(e,{kind:'missing-model',notStarted:true}));
});

function simulatedPeer(scenario:'verified'|'wrong-proof'|'replacement'|'close-before-send',residentOnly=false){
  const peer=new Socket(),replacement=new Socket();
  for(const socket of [peer,replacement])Object.defineProperty(socket,'readyState',{value:'open'});
  const seen:{path?:string;headers:Record<string,string|number>;write:boolean;body?:string;destroyed:boolean}[]=[];
  let destroyedAgents=0,authorityChecks=0;
  const open=(options:RequestOptions,receive:(message:IncomingMessage)=>void)=>{
    const isPeer=options.path==='/zeroos/local-peer';
    const socket=scenario==='replacement'&&!isPeer?replacement:peer;
    const row={path:options.path??undefined,headers:{...options.headers} as Record<string,string|number>,
      write:false,body:undefined as string|undefined,destroyed:false};
    seen.push(row);
    assert.equal(options.hostname,'127.0.0.1');
    assert.equal(options.port,32100);
    assert.ok(options.agent instanceof Agent);
    if(isPeer){
      const close=options.agent.destroy.bind(options.agent);
      options.agent.destroy=()=>{destroyedAgents++;close();};
    }
    const request=Object.assign(new EventEmitter(),{
      socket,destroyed:false,
      setHeader(name:string,value:string|number){row.headers[name]=value;},
      end(body?:string){
        row.write=true;row.body=body;
        const nonce=row.headers['x-zeroos-omlx-nonce'];
        if(isPeer)assert.match(String(nonce),/^[0-9a-f]{64}$/);
        const proof=createHmac('sha256',Buffer.from(apiKey,'hex'))
          .update(`zeroos-omlx-peer-v1\n0.8.2\n32100\n${nonce}`,'ascii').digest('hex');
        const headers=isPeer?{'x-zeroos-omlx-proof':scenario==='wrong-proof'?'1'.repeat(64):proof}
          :{'content-type':'text/event-stream'};
        const chunks=isPeer?fixtureBody():fixtureBody(delta({content:'{"ok":true}'}),delta({},'stop'),event([],usage),done);
        queueMicrotask(()=>receive(Object.assign(chunks,{socket,headers,statusCode:isPeer?204:200,destroy(){} }) as unknown as IncomingMessage));
      },
      destroy(){row.destroyed=true;request.destroyed=true;},
    });
    queueMicrotask(()=>request.emit('socket',socket));
    return request as unknown as ClientRequest;
  };
  const owned=new OmlxClient({port:32100,apiKey,residentOnly,request:createOmlxLocalRequest(open)});
  const input={...generation,beforeDispatch:async()=>{
    authorityChecks++;
    if(scenario==='close-before-send')peer.destroy();
  }};
  return {owned,input,seen,destroyedAgents:()=>destroyedAgents,authorityChecks:()=>authorityChecks};
}

test('authenticates a fresh challenge and sends protected bytes only on that same live socket',async()=>{
  const fixture=simulatedPeer('verified');
  const result=await fixture.owned.generate(fixture.input);
  assert.equal(result.text,'{"ok":true}');
  assert.deepEqual(fixture.seen.map(row=>row.path),['/zeroos/local-peer','/v1/chat/completions']);
  const [challenge,protectedRequest]=fixture.seen;
  assert.deepEqual(Object.keys(challenge.headers),['x-zeroos-omlx-nonce']);
  assert.equal(challenge.body,undefined);
  assert.equal(protectedRequest.headers.authorization,'Bearer '+apiKey);
  assert.equal(protectedRequest.headers['x-zeroos-omlx-resident-only'],undefined);
  assert.equal(JSON.parse(protectedRequest.body!).messages[0].content,messages[0].content);
  assert.equal(fixture.authorityChecks(),1);
  assert.equal(fixture.destroyedAgents(),1);
});

test('the resident-only request header is present only after same-socket peer authentication',async()=>{
  for(const scenario of ['verified','wrong-proof'] as const){
    const fixture=simulatedPeer(scenario,true);
    if(scenario==='verified')await fixture.owned.generate(fixture.input);
    else await assert.rejects(fixture.owned.generate(fixture.input),{kind:'authentication'});
    assert.deepEqual(Object.keys(fixture.seen[0].headers),['x-zeroos-omlx-nonce']);
    assert.equal(fixture.seen[1]?.headers['x-zeroos-omlx-resident-only'],scenario==='verified'?'1':undefined);
  }
});

test('wrong proof, substituted socket, or a peer dying during authority check leaks neither bearer nor body',async()=>{
  for(const scenario of ['wrong-proof','replacement','close-before-send'] as const){
    const fixture=simulatedPeer(scenario);
    await assert.rejects(fixture.owned.generate(fixture.input),e=>!!checkedFailure(e,
      {kind:'authentication',dispatched:false,emitted:false,settled:true,notStarted:true}));
    assert.equal(fixture.seen[0].headers.authorization,undefined);
    assert.equal(fixture.seen[0].body,undefined);
    assert.equal(fixture.destroyedAgents(),1);
    if(scenario==='wrong-proof')assert.equal(fixture.seen.length,1);
    else{
      assert.deepEqual(fixture.seen[1].headers,{});
      assert.equal(fixture.seen[1].write,false);
      assert.equal(fixture.seen[1].destroyed,true);
    }
    assert.equal(fixture.authorityChecks(),scenario==='close-before-send'?1:0);
  }
});

test('token counting rechecks authority on the verified socket and preserves the exact refusal',async()=>{
  const fixture=simulatedPeer('verified');
  const refusal=new Error('source authority changed');
  await assert.rejects(fixture.owned.count(model,messages,undefined,undefined,async()=>{
    assert.deepEqual(fixture.seen.map(row=>row.path),['/zeroos/local-peer','/v1/tokenize']);
    throw refusal;
  }),error=>error===refusal);
  assert.deepEqual(fixture.seen[1].headers,{});
  assert.equal(fixture.seen[1].write,false);
  assert.equal(fixture.seen[1].destroyed,true);
});

test('sends only closed JSON fields and reads streamed structure and usage with private diagnostics',async()=>{
  const output='{"ok":"万"}';
  const reasoning='private thinking';
  const received=Buffer.from(': heartbeat\r\n\r\n'+delta({role:'assistant'})+delta({reasoning_content:reasoning})
    +delta({content:output})+delta({},'stop')+event([],usage)+done);
  let inspected=false,authorized=false,dispatched=false;
  const schema={type:'object',properties:{ok:{type:'string'}}};
  const owned=client(async request=>{
    assert.ok(inspected&&authorized);
    assert.equal(request.path,'/v1/chat/completions');
    assert.equal(request.method,'POST');
    assert.equal(request.accept,'text/event-stream');
    assert.deepEqual(JSON.parse(request.body!),{model,messages,stream:true,stream_options:{include_usage:true},max_tokens:32,
      temperature:0.2,response_format:{type:'json_schema',json_schema:{name:'zeroos_coding',strict:true,schema}},seed:11});
    return response(fixtureBody(...Array.from(received,byte=>Uint8Array.of(byte))));
  });
  const result=await owned.generate({...generation,responseSchema:schema,seed:11,inspectWire:()=>{inspected=true;},
    beforeDispatch:async()=>{authorized=true;},onDispatch:()=>{dispatched=true;throw new Error('observer only');}});
  assert.ok(dispatched);
  assert.equal(result.text,output);
  assert.equal(result.completionReason,'stop');
  assert.equal(result.promptTokens,16);
  assert.equal(result.completionTokens,7);
  assert.equal(result.cachedTokens,12);
  assert.equal(result.diagnostics.contentBytes,Buffer.byteLength(output));
  assert.equal(result.diagnostics.reasoningBytes,Buffer.byteLength(reasoning));
  assert.equal(result.diagnostics.dataFrames,6);
  assert.ok(result.diagnostics.gotFinish&&result.diagnostics.gotDone&&result.diagnostics.usageReceived);
  assert.ok(result.diagnostics.headersMs!==null&&result.diagnostics.firstTokenMs!==null
    &&result.diagnostics.lastDeltaMs!==null&&result.diagnostics.headersMs<=result.diagnostics.firstTokenMs
    &&result.diagnostics.firstTokenMs<=result.diagnostics.lastDeltaMs);
  assert.doesNotMatch(JSON.stringify(result.diagnostics),/private|synthetic|chatcmpl/);
});

test('requires exact empty authenticated refusal before allowing a dispatched call to be marked not started',async()=>{
  for(const status of [400,413,422]){
    await assert.rejects(client(async()=>response(fixtureBody(),{status,admission:'not-started'})).generate(generation),
      e=>!!checkedFailure(e,{kind:'refused',dispatched:true,emitted:false,settled:true,notStarted:true}));
  }
  await assert.rejects(client(async()=>response(fixtureBody('unverified'),{status:422,admission:'not-started'})).generate(generation),
    e=>!!checkedFailure(e,{kind:'protocol',dispatched:true,emitted:true,settled:false,notStarted:false}));
  await assert.rejects(client(async()=>response(fixtureBody(),{status:422,admission:'not-started, not-started'})).generate(generation),
    e=>!!checkedFailure(e,{kind:'refused',dispatched:true,emitted:true,settled:false,notStarted:false}));
  await assert.rejects(client(async()=>response(fixtureBody(),{status:302,admission:'not-started'})).generate(generation),
    e=>!!checkedFailure(e,{kind:'refused',dispatched:true,emitted:true,settled:false,notStarted:false}));
});

test('opaque errors, oversized frames, wrong models and truncated JSON cannot produce fallback evidence',async()=>{
  const cases=[
    {body:fixtureBody(event([])),stage:'sse'},
    {body:fixtureBody(event([{index:0,delta:{}}]).replace(model,'different')),stage:'sse'},
    {body:fixtureBody(new Uint8Array((2*1024*1024)+1)),stage:'sse'},
    {body:fixtureBody(delta({content:'{"partial":'}),delta({},'length'),event([],usage),done),stage:'json-result'},
  ];
  for(const item of cases){
    await assert.rejects(client(async()=>response(item.body)).generate(generation),e=>{
      const refusal=checkedFailure(e,{kind:'protocol',dispatched:true,emitted:true,notStarted:false});
      assert.equal(refusal.diagnostics?.stage,item.stage);
      assert.equal(refusal.settled,item.stage==='json-result');
      return true;
    });
  }
  await assert.rejects(client(async()=>response(fixtureBody(),{warning:true})).generate(generation),e=>{
    const refusal=checkedFailure(e,{kind:'protocol',dispatched:true,emitted:true,settled:false,notStarted:false});
    assert.equal(refusal.diagnostics?.stage,'structured-format');
    return true;
  });
});

test('preserves missed dispatch, abort-before-headers and midstream timeout as separate evidence',async()=>{
  const authority=new Error('coding authority changed');
  let started=0;
  const never=client(async({signal})=>{started++;return waitForAbort(signal);});
  await assert.rejects(never.generate({...generation,beforeDispatch:async()=>{throw authority;}}),e=>e===authority);
  assert.equal(started,0);
  const abort=new AbortController();
  const pending=never.generate({...generation,signal:abort.signal,onDispatch:()=>abort.abort()});
  await assert.rejects(pending,e=>{
    const refusal=checkedFailure(e,{kind:'cancelled',dispatched:true,emitted:false,settled:false,notStarted:false});
    assert.equal(refusal.diagnostics?.stage,'awaiting-headers');
    assert.equal(refusal.diagnostics?.headersMs,null);
    return true;
  });
  const unfinished='{"unfinished":';
  await assert.rejects(client(async({signal})=>response({async *[Symbol.asyncIterator](){
    yield Buffer.from(delta({content:unfinished}));
    await waitForAbort(signal);
  }})).generate({...generation,deadlineMs:25}),e=>{
    const refusal=checkedFailure(e,{kind:'timeout',dispatched:true,emitted:true,settled:false,notStarted:false});
    assert.equal(refusal.diagnostics?.stage,'sse');
    assert.equal(refusal.diagnostics?.contentBytes,Buffer.byteLength(unfinished));
    assert.doesNotMatch(JSON.stringify(refusal),/unfinished|private upstream/);
    return true;
  });
});

test('only authenticated single-model health with an allocation receipt reports resident bytes', async () => {
  const health = {status:'healthy',default_model:model,engine_pool:{model_count:1,loaded_count:1,current_model_memory:1500}};
  const observe = (body: object, allocatedBytes?: string, version = '0.8.2', residentOnly: string | null = '1') => client(async request => {
    assert.equal(request.path,'/health');
    return response(fixtureBody(JSON.stringify(body)),{contentType:'application/json',version,allocatedBytes,
      residentOnly:residentOnly ?? undefined});
  }).residentBytes(model);
  assert.equal(await observe(health,'1200'),1200);
  assert.equal(await observe(health,'1600'),1500);
  assert.equal(await observe(health,'1200','0.8.2',null),undefined);
  assert.equal(await observe(health,'1200','0.8.2','1, 1'),undefined);
  assert.equal(await observe(health),undefined);
  assert.equal(await observe(health,'1200, 1600'),undefined);
  assert.equal(await observe(health,String(1025 * 1024 ** 3)),undefined);
  assert.equal(await observe({...health,default_model:'different-model'},'1200'),undefined);
  assert.equal(await observe({...health,engine_pool:{...health.engine_pool,loaded_count:0}},'1200'),undefined);
  assert.equal(await observe({...health,engine_pool:{...health.engine_pool,model_count:2}},'1200'),undefined);
  await assert.rejects(observe(health,'1200','0.8.1'),{kind:'authentication'});
});


test('a warm lease restricts both tokenization and generation and preserves exact no-start proof',async()=>{
  const seen: [string, true | undefined][]=[];
  const owned=client(async request=>{
    seen.push([request.path,request.residentOnly]);
    if(request.path==='/health')return response(fixtureBody('{"status":"healthy"}'),{contentType:'application/json',version:'0.8.2'});
    if(request.path==='/v1/tokenize')return response(fixtureBody('{"count":1,"max_model_len":2048,"tokens":[0]}'),{contentType:'application/json'});
    return response(fixtureBody(),{status:422,admission:'not-started'});
  },true);
  await owned.health();
  assert.equal((await owned.count(model,messages)).promptTokens,1);
  await assert.rejects(owned.generate(generation),{kind:'refused',dispatched:true,emitted:false,settled:true,notStarted:true});
  assert.deepEqual(seen,[['/health',undefined],['/v1/tokenize',true],['/v1/chat/completions',true]]);
});

test('dashboard health projects only verified engine-wide bytes and handles missing limits', async () => {
  async function read(pool: unknown, status = 200, version = '0.8.2') {
    return client(async request => {
      assert.equal(request.path, '/health');
      assert.equal(request.method, 'GET');
      const data = {status: 'healthy', default_model: 'private', engine_pool: pool, request_id: 'secret'};
      return response(fixtureBody(JSON.stringify(data)), {status, version, contentType: 'application/json'});
    }).engineHealth(new AbortController().signal);
  }
  for (const gib of [8, 24, 48, 256, 512]) {
    assert.deepEqual(await read({current_model_memory: 0, final_ceiling: gib * 2 ** 30, path: 'private'}), {
      state: 'observed', weightsBytes: 0, ceilingBytes: gib * 2 ** 30,
    });
  }
  for (const pool of [undefined, [], {current_model_memory: -1, final_ceiling: 0},
    {current_model_memory: '4', final_ceiling: 1.1}, {current_model_memory: 2 ** 51, final_ceiling: 2 ** 51}]) {
    assert.deepEqual(await read(pool), {state: 'observed', weightsBytes: null, ceilingBytes: null});
  }
  assert.deepEqual(await read({}, 503), {state: 'loading'});
  await assert.rejects(read({}, 401), {kind: 'authentication'});
  await assert.rejects(read({}, 200, 'wrong'), {kind: 'authentication'});
});
