import type { EngineHealthReading } from '../../shared/contracts/codingEngineOverview.js';
import {MAX_OMLX_MEMORY_GIB} from './memoryLimit.js';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {Agent,request as httpRequest,type ClientRequest,type IncomingMessage,type RequestOptions} from 'node:http';
import type {Socket} from 'node:net';
import type {AIRuntimeMessage} from '../mlxRuntime.js';

const LIMITS={requestBytes:147456, responseBytes:65536, frameBytes:98304, streamBytes:2*1024*1024,
  observationBytes:65536, tokenizationBytes:1024*1024, probeMs:2500, tokenizationMs:30000} as const;
const OMLX_VERSION='0.8.2';
const PEER_ENDPOINT='/zeroos/local-peer';
const PEER_HEADER='x-zeroos-omlx-proof';
const RESIDENT_ONLY_HEADER='x-zeroos-omlx-resident-only';
const NO_START_RESPONSES=new Set([400,413,422]);

type Endpoint='/health'|'/v1/models'|'/v1/tokenize'|'/v1/chat/completions';
export type OmlxHttpRequest={
  port:number; path:Endpoint; method:'GET'|'POST'; authorization:string; accept:string; body?:string; signal:AbortSignal;
  beforeDispatch?:()=>Promise<void>; onDispatch?:()=>void; residentOnly?:true;
};
export type OmlxHttpResponse={
  status:number; contentType?:string; body:AsyncIterable<Uint8Array>; warning?:boolean; close():void;
  version?:string; admission?:string; allocatedBytes?:string; residentOnly?:string;
};
export type OmlxRequest=(request:OmlxHttpRequest)=>Promise<OmlxHttpResponse>;

export type OmlxTransportFailure='unhealthy'|'authentication'|'missing-model'|'connection'|'refused'|'protocol'|'timeout'|'cancelled';
type OmlxGenerationStage='awaiting-headers'|'http-status'|'content-type'|'structured-format'|'sse'|'json-result'|'complete';
export type OmlxGenerationDiagnostics={
  stage:OmlxGenerationStage;
  elapsedMs:number; headersMs:number|null; firstTokenMs:number|null; lastDeltaMs:number|null;
  contentBytes:number; reasoningBytes:number; dataFrames:number;
  gotFinish:boolean; gotDone:boolean; usageReceived:boolean; completionReason:'stop'|'length'|null;
};
export class OmlxTransportError extends Error {
  readonly notStarted:boolean;

  constructor(
    readonly kind:OmlxTransportFailure,
    readonly dispatched=false,
    readonly emitted=false,
    readonly settled=!dispatched,
    readonly diagnostics?:OmlxGenerationDiagnostics,
    admissionRefused=false,
  ){
    super({
      unhealthy:'The local oMLX server is not ready.',
      authentication:'The local oMLX identity could not be verified.',
      'missing-model':'The selected model is not available in oMLX.',
      connection:'The local oMLX connection ended.',
      refused:'The local oMLX server refused the request.',
      protocol:'The local oMLX response could not be verified.',
      timeout:'The local oMLX request timed out.',
      cancelled:'The local oMLX request was cancelled.',
    }[kind]);
    this.name='OmlxTransportError';
    this.notStarted=!dispatched||admissionRefused&&!emitted;
  }
}

class AuthorityRefusal {
  constructor(readonly reason:unknown){}
}

export type OmlxGeneration={
  model:string; messages:readonly AIRuntimeMessage[]; maxTokens:number; temperature:number;
  responseSchema?:Record<string,unknown>; seed?:number; signal?:AbortSignal; deadlineMs:number;
  inspectWire?:(wire:string)=>void; beforeDispatch?:()=>Promise<void>; onDispatch?:()=>void;
};
export type OmlxGenerationReply={
  text:string; completionReason:'stop'|'length'; firstTokenMs:number|null;
  promptTokens?:number; completionTokens?:number; cachedTokens?:number; promptTps?:number; generationTps?:number;
  diagnostics:OmlxGenerationDiagnostics;
};

type OpenHttp=(options:RequestOptions,receive:(message:IncomingMessage)=>void)=>ClientRequest;

async function verifyPeer(open:OpenHttp,options:RequestOptions,port:number,key:string):Promise<Socket>{
  const nonce=randomBytes(32).toString('hex');
  const expected=createHmac('sha256',Buffer.from(key,'hex'))
    .update(`zeroos-omlx-peer-v1\n${OMLX_VERSION}\n${port}\n${nonce}`,'ascii').digest();
  const response=await new Promise<IncomingMessage>((resolve,reject)=>{
    const request=open({...options,path:PEER_ENDPOINT,method:'GET',headers:{'x-zeroos-omlx-nonce':nonce}},resolve);
    request.once('error',()=>reject(new OmlxTransportError('connection')));
    request.end();
  });
  const peer=response.socket;
  const proof=response.headers[PEER_HEADER];
  if(response.statusCode!==204||!peer||typeof proof!=='string'||!/^[0-9a-f]{64}$/.test(proof)
    ||!timingSafeEqual(Buffer.from(proof,'hex'),expected)){
    response.destroy();
    throw new OmlxTransportError('authentication');
  }
  try{
    for await(const data of response)if(data.byteLength!==0)throw new OmlxTransportError('authentication');
  }catch{
    response.destroy();
    throw new OmlxTransportError('authentication');
  }
  return peer;
}

function usablePeer(request:ClientRequest,peer:Socket){
  return request.socket===peer&&!request.destroyed&&!peer.destroyed&&peer.readyState==='open';
}

/** Owns one pair of requests on one private socket. The first request carries only a nonce. */
export function createOmlxLocalRequest(open:OpenHttp=httpRequest):OmlxRequest{
  return async ({port,path,method,authorization,accept,body,signal,beforeDispatch,onDispatch,residentOnly})=>{
    // A private Agent prevents pooling a socket across attempts. Node HTTP has no
    // proxy, redirect, ambient cookie, or automatic credential retry here.
    const agent=new Agent({keepAlive:true,maxSockets:1,maxFreeSockets:1});
    const options:RequestOptions={hostname:'127.0.0.1',port,agent,signal,maxHeaderSize:8192};
    try{
      const peer=await verifyPeer(open,options,port,authorization.slice('Bearer '.length));
      if(signal.aborted)throw new OmlxTransportError('cancelled');
      return await new Promise<OmlxHttpResponse>((resolve,reject)=>{
        const request=open({...options,path,method},response=>{
          const version=response.headers['x-zeroos-omlx-version'];
          const admission=response.headers['x-zeroos-omlx-admission'];
          const allocatedBytes=response.headers['x-zeroos-omlx-allocated-bytes'];
          const residentMode=response.headers[RESIDENT_ONLY_HEADER];
          resolve({status:response.statusCode??0,contentType:response.headers['content-type'],body:response,
            warning:response.headers.warning!==undefined,version:typeof version==='string'?version:undefined,
            admission:typeof admission==='string'?admission:undefined,
            allocatedBytes:typeof allocatedBytes==='string'?allocatedBytes:undefined,
            residentOnly:typeof residentMode==='string'?residentMode:undefined,
            close:()=>{response.destroy();agent.destroy();}});
        });
        request.once('error',()=>reject(new OmlxTransportError('connection')));
        request.once('socket',async socket=>{
          try{
            if(socket!==peer||!usablePeer(request,peer))throw new OmlxTransportError('authentication');
            await beforeDispatch?.();
            if(signal.aborted)throw new OmlxTransportError('cancelled');
            if(!usablePeer(request,peer))throw new OmlxTransportError('authentication');
            request.setHeader('authorization',authorization);
            request.setHeader('accept',accept);
            if(body!==undefined){
              if(residentOnly)request.setHeader(RESIDENT_ONLY_HEADER,'1');
              request.setHeader('content-type','application/json');
              request.setHeader('content-length',Buffer.byteLength(body));
            }
            onDispatch?.();
            request.end(body);
          }catch(error){
            reject(error);
            request.destroy();
          }
        });
      });
    }catch(error){
      agent.destroy();
      throw error;
    }
  };
}

const localRequest=createOmlxLocalRequest();

function record(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new OmlxTransportError('protocol');
  return value as Record<string,unknown>;
}
function integer(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
}
function positiveMetric(value:unknown):number|undefined{
  return typeof value==='number'&&Number.isFinite(value)&&value>0?value:undefined;
}
function safeModel(value:string):string {
  if(typeof value!=='string'||!value.length||value.length>1024||value.trim()!==value
    ||/\p{Cc}/u.test(value)||Buffer.from(value).toString()!==value)throw new OmlxTransportError('protocol');
  return value;
}
function requestMessages(messages:readonly AIRuntimeMessage[]){
  if(!Array.isArray(messages)||!messages.length||messages.length>1024)throw new OmlxTransportError('protocol');
  return messages.map(({role,content})=>{
    if(!['system','user','assistant'].includes(role)||typeof content!=='string'
      ||Buffer.from(content).toString('utf8')!==content)throw new OmlxTransportError('protocol');
    return {role,content};
  });
}
function bodyFor(data:object):string {
  let body:string;
  try{body=JSON.stringify(data);}catch{throw new OmlxTransportError('protocol');}
  if(Buffer.byteLength(body)>LIMITS.requestBytes)throw new OmlxTransportError('protocol');
  return body;
}
function mime(response:OmlxHttpResponse):string|undefined {
  return response.contentType?.split(';',1)[0].trim().toLowerCase();
}
function checkHttp(response:OmlxHttpResponse):void{
  if(response.status===401||response.status===403)throw new OmlxTransportError('authentication');
  if(response.status!==200)throw new OmlxTransportError(response.status===503?'unhealthy':'refused');
}
function operationDeadline(parent:AbortSignal|undefined,ms:number){
  if(!integer(ms,1,2147483647))throw new OmlxTransportError('protocol');
  const local=new AbortController();
  const timer=setTimeout(()=>local.abort(),ms);
  return {signal:parent?AbortSignal.any([parent,local.signal]):local.signal,
    close:()=>clearTimeout(timer),kind:(fallback:OmlxTransportFailure):OmlxTransportFailure=>
      parent?.aborted?'cancelled':local.signal.aborted?'timeout':fallback};
}

async function jsonBody(response:OmlxHttpResponse,limit:number):Promise<Record<string,unknown>>{
  checkHttp(response);
  if(mime(response)!=='application/json')throw new OmlxTransportError('protocol');
  const chunks:Uint8Array[]=[];
  let size=0;
  for await(const data of response.body){
    size+=data.byteLength;
    if(size>limit)throw new OmlxTransportError('protocol');
    chunks.push(data);
  }
  try{return record(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size))));}
  catch{throw new OmlxTransportError('protocol');}
}

async function healthyBody(response: OmlxHttpResponse) {
  if (response.status === 200 && response.version !== OMLX_VERSION) throw new OmlxTransportError('authentication');
  const health = await jsonBody(response, LIMITS.observationBytes);
  if (health.status !== 'healthy') throw new OmlxTransportError('unhealthy');
  return health;
}

/** One owned loopback endpoint, built from its port and per-launch secret only. */
export class OmlxClient {
  readonly #port:number;
  readonly #authorization:string;
  readonly #request:OmlxRequest;
  readonly #residentOnly:boolean;

  constructor({port,apiKey,request=localRequest,residentOnly=false}:
    {port:number;apiKey:string;request?:OmlxRequest;residentOnly?:boolean}){
    if(!integer(port,1,65535)||!/^[a-f0-9]{64}$/.test(apiKey))throw new OmlxTransportError('protocol');
    this.#port=port;
    this.#authorization='Bearer '+apiKey;
    this.#request=request;
    this.#residentOnly=residentOnly;
  }

  async #send(path:Endpoint,signal:AbortSignal,accept:string,body?:string,
    hooks?:Pick<OmlxHttpRequest,'beforeDispatch'|'onDispatch'>):Promise<OmlxHttpResponse>{
    if(signal.aborted)throw new OmlxTransportError('cancelled');
    const check=hooks?.beforeDispatch;
    const beforeDispatch=check&&(async()=>{
      try{await check();}catch(error){throw new AuthorityRefusal(error);}
    });
    return this.#request({port:this.#port,path,method:body===undefined?'GET':'POST',authorization:this.#authorization,
      accept,body,signal,beforeDispatch,onDispatch:hooks?.onDispatch,
      ...(this.#residentOnly&&body!==undefined?{residentOnly:true as const}:{})});
  }

  async #observeHealth(signal:AbortSignal){
    const response=await this.#send('/health',signal,'application/json');
    try{
      const health=await healthyBody(response);
      return {health,allocatedBytes:response.allocatedBytes,residentOnly:response.residentOnly};
    }finally{response.close();}
  }

  /** Display projection of the authenticated health response. Admission uses its own resident proof below. */
  async engineHealth(signal: AbortSignal): Promise<EngineHealthReading> {
    const response = await this.#send('/health', signal, 'application/json');
    try {
      if (response.status === 503) return {state: 'loading'};
      const health = await healthyBody(response);
      const pool = health.engine_pool;
      const values = pool && typeof pool === 'object' && !Array.isArray(pool) ? record(pool) : {};
      const bound = MAX_OMLX_MEMORY_GIB * 1024 ** 3;
      return {
        state: 'observed',
        weightsBytes: integer(values.current_model_memory, 0, bound) ? values.current_model_memory : null,
        ceilingBytes: integer(values.final_ceiling, 1, bound) ? values.final_ceiling : null,
      };
    } finally { response.close(); }
  }

  async residentBytes(model:string,signal?:AbortSignal):Promise<number|undefined>{
    const expected=safeModel(model),deadline=operationDeadline(signal,LIMITS.probeMs);
    try{
      const {health,allocatedBytes,residentOnly}=await this.#observeHealth(deadline.signal);
      deadline.signal.throwIfAborted();
      if(residentOnly!=='1'||health.default_model!==expected||!allocatedBytes||!/^\d{1,13}$/.test(allocatedBytes))return;
      const pool=health.engine_pool;
      if(!pool||typeof pool!=='object'||Array.isArray(pool))return;
      const {model_count,loaded_count,current_model_memory}=record(pool);
      const allocated=Number(allocatedBytes);
      if(model_count!==1||loaded_count!==1||!integer(current_model_memory,1)||!integer(allocated,1,MAX_OMLX_MEMORY_GIB*1024**3))return;
      return Math.min(current_model_memory,allocated);
    }catch(error){
      throw new OmlxTransportError(deadline.kind(error instanceof OmlxTransportError?error.kind:'connection'));
    }finally{deadline.close();}
  }

  async health(signal?:AbortSignal):Promise<void>{
    const deadline=operationDeadline(signal,LIMITS.probeMs);
    try{
      await this.#observeHealth(deadline.signal);
      deadline.signal.throwIfAborted();
    }catch(error){
      throw new OmlxTransportError(deadline.kind(error instanceof OmlxTransportError?error.kind:'connection'));
    }finally{deadline.close();}
  }

  async #json(path:Endpoint,signal:AbortSignal,limit:number,body?:string,
    beforeDispatch?:()=>Promise<void>):Promise<Record<string,unknown>>{
    const response=await this.#send(path,signal,'application/json',body,{beforeDispatch});
    try{
      return await jsonBody(response,limit);
    }
    finally{response.close();}
  }

  async ready(model:string,signal?:AbortSignal):Promise<void>{
    const expected=safeModel(model),deadline=operationDeadline(signal,LIMITS.probeMs);
    try{
      await this.#observeHealth(deadline.signal);
      const models=await this.#json('/v1/models',deadline.signal,LIMITS.observationBytes);
      if(!Array.isArray(models.data)||models.data.length>512)throw new OmlxTransportError('protocol');
      if(models.data.filter(entry=>record(entry).id===expected).length!==1)throw new OmlxTransportError('missing-model');
      deadline.signal.throwIfAborted();
    }catch(error){
      throw new OmlxTransportError(deadline.kind(error instanceof OmlxTransportError?error.kind:'connection'));
    }finally{deadline.close();}
  }

  async count(model:string,messages:readonly AIRuntimeMessage[],signal?:AbortSignal,timeoutMs:number=LIMITS.tokenizationMs,
    beforeDispatch?:()=>Promise<void>):Promise<{promptTokens:number;contextWindowTokens:number}>{
    const body=bodyFor({model:safeModel(model),messages:requestMessages(messages),return_token_strs:false});
    const deadline=operationDeadline(signal,timeoutMs);
    try{
      const result=await this.#json('/v1/tokenize',deadline.signal,LIMITS.tokenizationBytes,body,beforeDispatch);
      deadline.signal.throwIfAborted();
      if(!integer(result.count,0)||!integer(result.max_model_len,1)||!Array.isArray(result.tokens)
        ||result.tokens.length!==result.count||!result.tokens.every(token=>integer(token,0)))throw new OmlxTransportError('protocol');
      return {promptTokens:result.count,contextWindowTokens:result.max_model_len};
    }catch(error){
      if(error instanceof AuthorityRefusal)throw error.reason;
      throw new OmlxTransportError(deadline.kind(error instanceof OmlxTransportError?error.kind:'connection'));
    }finally{deadline.close();}
  }

  async generate(input:OmlxGeneration):Promise<OmlxGenerationReply>{
    const model=safeModel(input.model);
    if(!integer(input.maxTokens,1,4096)||!Number.isFinite(input.temperature)||input.temperature<0||input.temperature>2
      ||input.seed!==undefined&&!integer(input.seed,0,0xffffffff))throw new OmlxTransportError('protocol');
    const format=input.responseSchema
      ? {type:'json_schema',json_schema:{name:'zeroos_coding',strict:true,schema:input.responseSchema}}
      : {type:'json_object'};
    const body=bodyFor({model,messages:requestMessages(input.messages),stream:true,stream_options:{include_usage:true},
      max_tokens:input.maxTokens,temperature:input.temperature,response_format:format,
      ...(input.seed!==undefined?{seed:input.seed}:{})});
    const deadline=operationDeadline(input.signal,input.deadlineMs);
    let dispatched=false,response:OmlxHttpResponse|undefined, stream:CompletionStream|undefined;
    let admissionRefused=false;
    let stage:OmlxGenerationStage='awaiting-headers';
    try{
      if(deadline.signal.aborted)throw new OmlxTransportError(deadline.kind('cancelled'));
      input.inspectWire?.(body);
      stream=new CompletionStream(model,input.maxTokens);
      response=await this.#send('/v1/chat/completions',deadline.signal,'text/event-stream',body,{
        beforeDispatch:input.beforeDispatch,
        onDispatch:()=>{
          // Only the protected request, on the proven peer socket, can reach inference.
          dispatched=true;
          try{input.onDispatch?.();}catch{/* A diagnostic observer cannot change the request result. */}
        },
      });
      stream.observeHeaders();
      stage='http-status';
      if(NO_START_RESPONSES.has(response.status)&&response.admission==='not-started'){
        // The owned bootstrap terminates this response itself, before inference.
        // Require empty body and EOF before allowing the caller to reuse authority.
        for await(const data of response.body){
          if(data.byteLength>0){
            stream.observeUnverifiedOutput();
            throw new OmlxTransportError('protocol');
          }
        }
        deadline.signal.throwIfAborted();
        admissionRefused=true;
      }
      if(response.status!==200&&!admissionRefused)stream.observeUnverifiedOutput();
      checkHttp(response);
      stage='content-type';
      if(mime(response)!=='text/event-stream'){
        stream.observeUnverifiedOutput();
        throw new OmlxTransportError('protocol');
      }
      stage='structured-format';
      if(response.warning){
        stream.observeUnverifiedOutput();
        throw new OmlxTransportError('protocol');
      }
      stage='sse';
      await stream.read(response.body);
      deadline.signal.throwIfAborted();
      stage='json-result';
      return stream.result();
    }catch(error){
      // A failed authority check must remain a failed authority check.
      if(error instanceof AuthorityRefusal)throw error.reason;
      if(!dispatched&&!(error instanceof OmlxTransportError))throw error;
      throw new OmlxTransportError(deadline.kind(error instanceof OmlxTransportError?error.kind:'connection'),
        dispatched,stream?.possiblyEmitted??false,!dispatched||admissionRefused||!!stream?.settled,
        stream?.diagnostics(stage),admissionRefused);
    }finally{response?.close();deadline.close();}
  }
}

class CompletionStream {
  #decoder=new TextDecoder('utf-8',{fatal:true});
  #line='';
  #data:string[]=[];
  #frameBytes=0;
  #streamBytes=0;
  #text='';
  #textBytes=0;
  #reasoningBytes=0;
  #dataFrames=0;
  #completionId:string|undefined;
  #finish:'stop'|'length'|undefined;
  #gotFinish=false;
  #done=false;
  #eof=false;
  #emitted=false;
  #headersMs:number|null=null;
  #firstTokenMs:number|null=null;
  #lastDeltaMs:number|null=null;
  #usageReceived=false;
  #usage:Pick<OmlxGenerationReply,'promptTokens'|'completionTokens'|'cachedTokens'|'promptTps'|'generationTps'>={};
  #started=performance.now();

  constructor(readonly model:string,readonly maxTokens:number){}

  get possiblyEmitted(){return this.#emitted||this.#data.length>0||this.#line.length>0;}
  get settled(){return this.#done&&this.#eof&&this.#finish!==undefined;}

  #elapsed(){return Math.min(2147483647,Math.max(0,performance.now()-this.#started));}

  observeHeaders(){this.#headersMs=this.#elapsed();}
  observeUnverifiedOutput(){this.#emitted=true;}

  diagnostics(stage:OmlxGenerationStage):OmlxGenerationDiagnostics{
    return {
      stage,elapsedMs:this.#elapsed(),headersMs:this.#headersMs,firstTokenMs:this.#firstTokenMs,lastDeltaMs:this.#lastDeltaMs,
      contentBytes:this.#textBytes,reasoningBytes:this.#reasoningBytes,dataFrames:this.#dataFrames,
      gotFinish:this.#gotFinish,gotDone:this.#done,usageReceived:this.#usageReceived,completionReason:this.#finish??null,
    };
  }

  async read(body:AsyncIterable<Uint8Array>):Promise<void>{
    for await(const bytes of body){
      this.#streamBytes+=bytes.byteLength;
      if(this.#streamBytes>LIMITS.streamBytes){
        this.#emitted=true; // An unparsed oversize frame is not evidence of no output.
        throw new OmlxTransportError('protocol');
      }
      this.#lines(this.#decode(bytes));
    }
    this.#lines(this.#decode());
    if(this.#line.length||this.#data.length||!this.#done||!this.#finish)throw new OmlxTransportError('protocol');
    this.#eof=true;
  }

  result():OmlxGenerationReply{
    let decoded:unknown;
    try{decoded=JSON.parse(this.#text);}catch{throw new OmlxTransportError('protocol');}
    record(decoded);
    if(!this.#finish)throw new OmlxTransportError('protocol');
    return {text:this.#text,completionReason:this.#finish,firstTokenMs:this.#firstTokenMs,...this.#usage,
      diagnostics:this.diagnostics('complete')};
  }

  #decode(bytes?:Uint8Array):string{
    try{return this.#decoder.decode(bytes,{stream:bytes!==undefined});}
    catch{this.#emitted=true;throw new OmlxTransportError('protocol');}
  }

  #lines(text:string){
    for(const line of text.split('\n').slice(0,-1)){
      this.#line+=line;
      this.#consumeLine(this.#line.replace(/\r$/,''));
      this.#line='';
    }
    this.#line+=text.slice(text.lastIndexOf('\n')+1);
    if(this.#line.length>LIMITS.frameBytes)throw new OmlxTransportError('protocol');
  }

  #consumeLine(line:string){
    if(!line){
      if(this.#data.length){
        const event=this.#data.join('\n');
        this.#chunk(event);
        this.#data=[];
        this.#frameBytes=0;
      }
      return;
    }
    if(line.startsWith(':'))return;
    if(!line.startsWith('data:')||this.#done)throw new OmlxTransportError('protocol');
    this.#frameBytes+=Buffer.byteLength(line)+1;
    if(this.#frameBytes>LIMITS.frameBytes)throw new OmlxTransportError('protocol');
    this.#data.push(line.slice(5).replace(/^ /,''));
  }

  #chunk(event:string){
    this.#dataFrames++;
    if(event==='[DONE]'){
      this.#done=true;
      if(!this.#finish)throw new OmlxTransportError('protocol');
      return;
    }
    let chunk:Record<string,unknown>;
    try{chunk=record(JSON.parse(event));}catch{throw new OmlxTransportError('protocol');}
    if(chunk.object!=='chat.completion.chunk'||chunk.model!==this.model||typeof chunk.id!=='string'
      ||!/^chatcmpl-[a-zA-Z0-9_-]{1,128}$/.test(chunk.id)||this.#completionId!==undefined&&chunk.id!==this.#completionId
      ||!Array.isArray(chunk.choices)||chunk.choices.length>1)throw new OmlxTransportError('protocol');
    this.#completionId=chunk.id;
    if(chunk.choices.length===0){this.#readUsage(chunk);return;}
    const choice=record(chunk.choices[0]);
    if(choice.index!==0||this.#finish!==undefined)throw new OmlxTransportError('protocol');
    const delta=record(choice.delta);
    if(Object.keys(delta).some(key=>key!=='role'&&key!=='content'&&key!=='reasoning_content')
      ||delta.role!==undefined&&delta.role!=='assistant')throw new OmlxTransportError('protocol');
    const content=delta.content??'',reasoning=delta.reasoning_content??'';
    if(typeof content!=='string'||typeof reasoning!=='string')throw new OmlxTransportError('protocol');
    if(content||reasoning){
      this.#emitted=true;
      this.#lastDeltaMs=this.#elapsed();
      this.#firstTokenMs??=this.#lastDeltaMs;
      this.#textBytes+=Buffer.byteLength(content);
      this.#reasoningBytes+=Buffer.byteLength(reasoning);
      if(this.#textBytes>LIMITS.responseBytes)throw new OmlxTransportError('protocol');
      this.#text+=content;
    }
    if(choice.finish_reason!==undefined&&choice.finish_reason!==null){
      this.#gotFinish=true;
      if(choice.finish_reason!=='stop'&&choice.finish_reason!=='length')throw new OmlxTransportError('protocol');
      this.#finish=choice.finish_reason;
    }
  }

  #readUsage(chunk:Record<string,unknown>){
    this.#usageReceived||=Object.hasOwn(chunk,'usage');
    const usage=record(chunk.usage);
    if(!this.#finish||this.#usage.completionTokens!==undefined||!integer(usage.prompt_tokens)
      ||!integer(usage.completion_tokens,0,this.maxTokens))throw new OmlxTransportError('protocol');
    if(usage.completion_tokens>0)this.#emitted=true;
    const details=usage.prompt_tokens_details===undefined?undefined:record(usage.prompt_tokens_details);
    const cached=details?.cached_tokens;
    if(cached!==undefined&&!integer(cached,0,usage.prompt_tokens))throw new OmlxTransportError('protocol');
    this.#usage={promptTokens:usage.prompt_tokens,completionTokens:usage.completion_tokens,
      ...(cached!==undefined?{cachedTokens:cached}:{}),promptTps:positiveMetric(usage.prompt_tokens_per_second),
      generationTps:positiveMetric(usage.generation_tokens_per_second)};
  }
}
