// Native proof adapter only: no account/session/store owner. K arrives exclusively on
// the launcher-owned API pipe. Browser and native HTTP lanes never use safety stdio.
import {parseConsequentialEffect,consequenceBytes,type ConsequenceKind} from '../shared/contracts/nativeConfirmation.js';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {createReadStream} from 'node:fs';
import type {Readable} from 'node:stream';
import type {IncomingHttpHeaders} from 'node:http';
import type {HostEntryAuthority,HostEntryInput,HostPairApproval,NativeConfirmation,ConfirmationBinding,EffectConfirmationBinding} from './identity.js';
import {isRegisteredPrincipal,type ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {sessionCoveredEffect} from '../shared/contracts/freshAuth.js';
import {browserRegistrationMessage,IDENTITY_PROOF_WINDOW_MS} from '../shared/contracts/identityProof.js';
import {verifyBrowserSignature,parseBrowserProof,validBrowserProof} from './identityBrowserProof.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const secret=()=>randomBytes(32).toString('base64url');
const token=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
export type HostCeiling='admin'|'content';
export type PairRequest={reauthorize?:true;id:string;digest:string;kind:'identity.pair';publicKey:string;ceiling:HostCeiling;entryHash:string|null;intent:string|null;storeId:string;epoch:number;generation:number;expiresAt:number};
type Entry={kind:'entry'|'reservation';expires:number;epoch:number;generation:number;storeId:string;ceiling:HostCeiling;entryHash:string|null;intent?:{nonce:string;expiresAt:number};refused?:'unknown-key';pair?:{request:PairRequest;approval?:HostPairApproval;replaces?:string};resume?:string;reauthorize?:true;nonces?:Set<string>};
/** RB3 M2: `session` is sha256(browser key) of the requesting admin session ('' when not bindable); the controller binds its unlock to it. */
export type SystemConfirmationRequest={id:string;digest:string;kind:ConsequenceKind;target:string;details:string;fingerprint:string;revision:number;epoch:number;expiresAt:number;session:string};
export type ConfirmationRequest={id:string;digest:string;kind:'identity.review-hold';target:ContentPrincipal;revision:number;epoch:number;expiresAt:number};
type Pending={request:ConfirmationRequest|SystemConfirmationRequest;deadline?:number;generation:number;resolve:(value:{valid():boolean}|null)=>void;timer:ReturnType<typeof setTimeout>};
export class HostEntry implements HostEntryAuthority,NativeConfirmation {
  private key:Buffer|null=null;
  private attached=false;
  private stream:Readable|null=null;
  private ended=false;
  private generation=0;
  private pendingStops=0;
  private readonly entries=new Map<string,Entry>();
  private readonly spent=new Map<string,{expires:number;reservation:string}>();
  private contentIntent:{nonce:string;expiresAt:number;epoch:number;generation:number}|null=null;
  private readonly confirmations=new Map<string,Pending>();
  // Reply once on the authenticated request. No persistent ticket is created.
  private adminReceipt:{id:string; reservation:string; digest:string; entry:Entry; publishing:boolean; saved:boolean; finish(issued:boolean):void}|null=null;
  private replacement:{id:string;reservation:string;entry:Entry;publishing:boolean;finish(issued:boolean):void}|null=null;
  private picker:{id:string;expiresAt:number;live():boolean;finish(accepted:boolean):void}|null=null;
  /** Presentation only. The retained signed request owns current Admin/root checks, never a path or write permit. */
  async requestBackupFolderPicker(check:()=>void,signal:AbortSignal):Promise<boolean>{
    this.prunePicker();
    if(this.picker||this.ended||!this.key||this.pendingStops>0||this.options.epoch()===null||signal.aborted)return false;
    try{check();}catch{return false;}
    const generation=this.generation,epoch=this.options.epoch(),storeId=this.options.storeId(),expiresAt=this.now()+30000;
    return new Promise(resolve=>{
      const id=secret();
      const finish=(accepted:boolean)=>{if(this.picker?.id!==id)return;this.picker=null;clearTimeout(timer);signal.removeEventListener('abort',cancel);resolve(accepted);};
      const cancel=()=>finish(false),timer=setTimeout(cancel,30000);timer.unref();
      this.picker={id,expiresAt,finish,live:()=>{
        if(this.ended||!this.key||this.pendingStops>0||generation!==this.generation||epoch!==this.options.epoch()||storeId!==this.options.storeId()||signal.aborted||this.now()>=expiresAt)return false;
        try{check();return true;}catch{return false;}
      }};
      signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
    });
  }
  private prunePicker(){if(this.picker&&!this.picker.live())this.picker.finish(false);}
  backupFolderPicker(headers:IncomingHttpHeaders){
    this.prunePicker();if(!this.authentic(headers)||!this.picker)return null;
    return {id:this.picker.id,expiresAt:this.picker.expiresAt};
  }
  consumeBackupFolderPicker(headers:IncomingHttpHeaders,id:unknown):boolean{
    this.prunePicker();if(!this.authentic(headers)||!token(id)||this.picker?.id!==id)return false;
    this.picker.finish(true);return true;
  }
  private readonly now:()=>number;
  constructor(private readonly options:{epoch():number|null;storeId():string|null;onLoss():void;onMediaWorkspace?:(scope:readonly string[]|null)=>void;now?:()=>number}) {this.now=options.now??Date.now;}
  attach(stream:Readable) {
    if(this.attached||this.ended){this.close();stream.destroy();return;}
    this.attached=true;this.stream=stream;let frame=Buffer.alloc(0);let received=false;
    stream.on('data',(chunk:Buffer)=>{
      if(received||this.ended){this.close();return;}
      frame=Buffer.concat([frame,chunk]);if(frame.length>256){this.close();return;}
      if(!frame.includes(10))return;
      try {
        const text=frame.toString('utf8');
        const legacy=/^\{(?:"v":1,"key":"[A-Za-z0-9_-]{43}"|"key":"[A-Za-z0-9_-]{43}","v":1)\}\n$/;
        const media=/^\{"v":2,"key":"[A-Za-z0-9_-]{43}","mediaWorkspace":\["[1-9][0-9]{0,19}"(?:,"[1-9][0-9]{0,19}"){3}\]\}\n$/;
        if(frame[frame.length-1]!==10||!(legacy.test(text)||media.test(text)))throw Error('frame');
        const row=JSON.parse(text);
        if(!token(row.key))throw Error('key');
        const key=Buffer.from(row.key,'base64url');
        if(key.length!==32||key.toString('base64url')!==row.key)throw Error('key');
        this.key=key;received=true;
        if(row.v===2)this.options.onMediaWorkspace?.(Object.freeze(row.mediaWorkspace));
        frame.fill(0);frame=Buffer.alloc(0);
      }catch{this.close();}
    });
    stream.once('end',()=>this.close());stream.once('error',()=>this.close());stream.once('close',()=>this.close());
  }
  /** Only the fd number is inherited; delete it before any API child can copy env. */
  attachEnvironment(environment:NodeJS.ProcessEnv=process.env) {
    const raw=environment.ZEROOS_HOST_LANE_FD;delete environment.ZEROOS_HOST_LANE_FD;
    if(raw===undefined)return;
    if(!/^[0-9]{1,6}$/.test(raw)||Number(raw)<3){this.close();return;}
    this.attach(createReadStream('',{fd:Number(raw),autoClose:true}));
  }
  authentic(headers:IncomingHttpHeaders):boolean {
    if(this.ended||!this.key||headers.origin!==undefined||headers.cookie!==undefined||Object.keys(headers).some(k=>k.toLowerCase().startsWith('sec-fetch-')))return false;
    const raw=headers['x-zeroos-host-key'];if(!token(raw))return false;
    const supplied=Buffer.from(raw,'base64url');return supplied.length===this.key.length&&timingSafeEqual(supplied,this.key);
  }
  captureNativeOperation(headers:IncomingHttpHeaders):(()=>boolean)|null {
    if(!this.authentic(headers)||this.pendingStops>0||this.options.epoch()===null)return null;
    const generation=this.generation,epoch=this.options.epoch(),storeId=this.options.storeId();
    return () => !this.ended&&this.key!==null&&this.pendingStops===0&&this.generation===generation&&this.options.epoch()===epoch&&this.options.storeId()===storeId;
  }
  private valid(row:Entry){return !this.ended&&this.pendingStops===0&&this.key!==null&&row.generation===this.generation&&row.epoch===this.options.epoch()&&row.storeId===this.options.storeId()&&this.now()<row.expires;}
  private prune(){
    for(const [id,row]of this.entries)if(!this.valid(row))this.dropEntry(id,row);
    for(const [id,row]of this.spent)if(this.now()>=row.expires)this.spent.delete(id);
    for(const [id,p]of this.confirmations)if(!this.confirmationLive(p)){clearTimeout(p.timer);this.confirmations.delete(id);p.resolve(null);}
  }
  private dropEntry(id:string,row:Entry){
    this.entries.delete(id);
    if(row.pair) {
      this.settleAdminReceipt(row.pair.request.id,false);
      this.settlePairReplacement(row.pair.request.id,false);
    }
  }
  /** Only the native controller opens the automatic window for unknown content keys. */
  openContentPairing(headers:IncomingHttpHeaders){
    this.prune();if(!this.authentic(headers)||this.pendingStops>0||this.options.epoch()===null)return null;
    // 4a (the lead's call (AppArchitect)): the controller's automatic renew re-enters here. A claimed
    // (key-bound, pending or approved) content pair is kept so ZER0 can finish proving; prune() above
    // already dropped expired/stale rows and the 16-slot content cap still bounds what is kept.
    // 10:25 CET: an unclaimed reservation made under the immediately previous, still-live intent is kept
    // too (the controller accepts that one previous nonce until its own expiry); all others are dropped.
    const previous=this.liveIntent(); // generation/epoch/expiry-checked; a match shares its expiry
    for(const [id,row]of this.entries)if(row.ceiling==='content'&&!row.pair&&!(previous&&row.intent?.nonce===previous.nonce))this.entries.delete(id);
    this.contentIntent={nonce:secret(),expiresAt:this.now()+60000,epoch:this.options.epoch()!,generation:this.generation};
    return {nonce:this.contentIntent.nonce,expiresAt:this.contentIntent.expiresAt};
  }
  private liveIntent(){const i=this.contentIntent;return i&&i.generation===this.generation&&i.epoch===this.options.epoch()&&this.now()<i.expiresAt?i:null;}
  private count(ceiling:HostCeiling){return [...this.entries.values()].filter(r=>r.ceiling===ceiling).reduce((n,r)=>n+(r.kind==='entry'?2:1),0)+(ceiling==='admin'?this.spent.size:0);}
  private fresh(ceiling:HostCeiling,entryHash:string|null):Entry|null {
    const epoch=this.options.epoch(),storeId=this.options.storeId();
    if(this.ended||!this.key||this.pendingStops>0||epoch===null||!storeId||this.count(ceiling)>=(ceiling==='admin'?63:16))return null;
    return {kind:'reservation',expires:this.now()+60000,epoch,storeId,generation:this.generation,ceiling,entryHash};
  }
  mint(headers:IncomingHttpHeaders):string|null {
    this.prune();if(!this.authentic(headers))return null;
    const value=secret(),id=hash(value),row=this.fresh('admin',id);if(!row)return null;
    this.entries.set(id,{...row,kind:'entry'});return value;
  }
  prepare(value:unknown):string|null {
    this.prune();if(!token(value))return null;const id=hash(value),spent=this.spent.get(id);
    if(spent){const old=this.entries.get(spent.reservation);if(old)this.dropEntry(spent.reservation,old);return null;}
    const row=this.entries.get(id);if(!row||row.kind!=='entry'||!this.valid(row))return null;
    this.entries.delete(id);const reservation=secret(),reservationHash=hash(reservation);
    this.entries.set(reservationHash,{...row,kind:'reservation'});this.spent.set(id,{expires:row.expires,reservation:reservationHash});return reservation;
  }
  /** Generic surface pairing is always content-only; browser labels are never inputs. */
  prepareContent():string|null {return this.prepareContentReservation()?.reservation??null;}
  prepareContentReservation(){
    this.prune();const row=this.fresh('content',null);if(!row)return null;
    const intent=this.liveIntent();if(intent)row.intent={nonce:intent.nonce,expiresAt:intent.expiresAt};
    const reservation=secret();this.entries.set(hash(reservation),row);
    return {reservation,pairable:Boolean(row.intent),intent:row.intent?.nonce??null,intentExpiresAt:row.intent?.expiresAt??null,expiresAt:row.expires};
  }
  private possession(input:HostEntryInput,row?:Entry,record=false){
    if(input.resume)return input.signature===undefined&&this.resumed(input,row,record);
    return Boolean(input.entry&&input.browserKey&&input.signature&&verifyBrowserSignature(input.browserKey,input.signature,browserRegistrationMessage(input.entry,input.browserKey)));
  }
  /** Remembered ZER0: request-v1 proof by the claimed key over the exact resume body, which carries
   * reservation, key and helper-bound session id. Possession only; the controller still decides. */
  private resumed(input:HostEntryInput,row:Entry|undefined,record:boolean,cancel=false){
    const r=input.resume!,proof=parseBrowserProof(r.proof);
    if(!input.entry||!input.browserKey||!/^s_[A-Za-z0-9_-]{12}$/.test(r.sessionId)||!/^[0-9a-f]{64}$/.test(r.body)||!proof||proof.sessionId!==r.sessionId||proof.body!==r.body)return false;
    // A fresh claim must sign the exact mode, key, reservation and bound label together.
    if(r.reauthorize && r.body!==hash(JSON.stringify({reservation:input.entry,publicKey:input.browserKey,sessionId:r.sessionId,reauthorize:true,...(cancel?{cancel:true}:{})})))return false;
    if(Math.abs(this.now()-proof.at)>IDENTITY_PROOF_WINDOW_MS||!validBrowserProof(input.browserKey,proof,r.request))return false;
    if(row&&record){row.nonces??=new Set();if(row.nonces.has(proof.nonce)||row.nonces.size>=256)return false;row.nonces.add(proof.nonce);}
    return true;
  }
  beginPair(input:HostEntryInput,ceiling:HostCeiling):{status:'pending'|'approved';id:string;expiresAt:number}|{status:'refused';code:'unknown-key'}|null {
    this.prune();if(!token(input.entry))return null;const id=hash(input.entry),row=this.entries.get(id);
    if(!row||row.kind!=='reservation'||!this.valid(row))return null;
    const resume=input.resume?.sessionId,reauthorize=input.resume?.reauthorize;
    if(reauthorize){
      if(!resume||!row.intent||row.intent.expiresAt<=this.now()){this.dropEntry(id,row);return null;}
      row.expires=Math.min(row.expires,row.intent.expiresAt);
    }
    if(row.ceiling!==ceiling||(resume!==undefined&&ceiling!=='content')||(row.pair&&(row.resume!==resume||row.reauthorize!==reauthorize))||!this.possession(input,row,true)){this.dropEntry(id,row);return null;}
    // MAE-217: a confirmed unknown remembered key is reported once to the claimant that proved it, then consumed.
    if(row.pair&&row.refused){const own=row.pair.request.publicKey===input.browserKey;this.dropEntry(id,row);return own?{status:'refused',code:'unknown-key'}:null;}
    if(row.pair){if(row.pair.request.publicKey!==input.browserKey){this.dropEntry(id,row);return null;}return {status:row.pair.approval?'approved':'pending',id:row.pair.request.id,expiresAt:row.expires};}
    const request:PairRequest={...(reauthorize?{reauthorize:true}:{}),id:secret(),digest:'',kind:'identity.pair',publicKey:input.browserKey!,ceiling:row.ceiling,entryHash:row.entryHash,intent:row.ceiling==='content'&&(resume===undefined||reauthorize)?row.intent?.nonce??null:null,storeId:row.storeId,epoch:row.epoch,generation:row.generation,expiresAt:row.expires};
    request.digest=hash(JSON.stringify([request.kind,request.id,request.publicKey,request.ceiling,request.entryHash,request.intent,request.storeId,request.epoch,request.generation,request.expiresAt,id,...(reauthorize?['reauthorize',resume]:[])]));
    // An ordinary resume never carries intent. An explicit new enrollment requires fresh approval.
    row.reauthorize=reauthorize;
    row.resume=resume;row.pair={request};return {status:'pending',id:request.id,expiresAt:row.expires};
  }
  cancelBoundClaim(input:HostEntryInput){
    this.prune();
    const r=input.resume;
    if(!token(input.entry)||!r?.reauthorize||!input.browserKey)return false;
    const id=hash(input.entry);
    const row=this.entries.get(id)??(this.replacement?.reservation===id?this.replacement.entry:undefined);
    if(!row?.reauthorize||!this.valid(row)||row.resume!==r.sessionId||row.pair?.request.publicKey!==input.browserKey||
       (this.replacement?.entry===row&&this.replacement.publishing)||!this.resumed(input,row,true,true))return false;
    this.dropEntry(id,row);return true;
  }
  cancelClaim(input:HostEntryInput,expected?:HostCeiling){
    if(!token(input.entry)||input.resume||!this.possession(input))return false;
    const id=hash(input.entry);
    // Redeeming a confirmed replacement consumes the entry before the durable writer settles.
    const admin=this.adminReceipt?.reservation===id?this.adminReceipt:null;
    const row=this.entries.get(id)??admin?.entry??(this.replacement?.reservation===id?this.replacement.entry:undefined);
    if(!row || row.pair?.request.publicKey!==input.browserKey || (expected!==undefined && row.ceiling!==expected))return false;
    if(admin){
      if(expected!=='admin'||admin.entry!==row||row.ceiling!=='admin'||row.pair?.request.digest!==admin.digest||row.pair.request.id!==admin.id)return false;
      if(admin.publishing){this.interruptAdminReceipt(admin.id);return false;}
    }
    if(this.replacement?.entry===row&&this.replacement.publishing)return false;
    this.dropEntry(id,row);return true;
  }
  async authorize(input:HostEntryInput) {
    this.prune();if(!token(input.entry))return null;const id=hash(input.entry),row=this.entries.get(id);
    if(!row?.pair?.approval||!this.valid(row)||row.pair.request.publicKey!==input.browserKey||row.resume!==input.resume?.sessionId||row.reauthorize!==input.resume?.reauthorize||!this.possession(input,row))return null;
    this.entries.delete(id);
    const admin=this.adminReceipt?.entry===row?this.adminReceipt:null;
    const beginAdminPublication=admin?()=>{
      if(this.adminReceipt!==admin||admin.publishing||!this.valid(row)||row.ceiling!=='admin'||
         row.pair?.request.id!==admin.id||row.pair.request.digest!==admin.digest||admin.reservation!==id)return false;
      admin.publishing=true;
      return true;
    }:undefined;
    const approval=this.replacement;
    if(row.pair.replaces&&approval?.entry!==row)return null;
    const replacement=approval?.entry===row?{
      beginPublication:()=>{
        if(this.replacement!==approval||!this.valid(row))return false;
        approval.publishing=true;
        return true;
      },
      saved:()=>this.settlePairReplacement(approval.id,true),
    }:undefined;
    return {admin:row.ceiling==='admin',approval:row.pair.approval,...(beginAdminPublication && admin ? {beginAdminPublication,adminSaved:()=>{
      if(this.adminReceipt===admin && admin.publishing)admin.saved=true;
    }}:{}),...(replacement?{replaces:row.pair.replaces,replacement}:{}),valid:()=>this.valid(row)};
  }
  async confirm(binding:Readonly<ConfirmationBinding>,signal?:AbortSignal):Promise<{valid():boolean}|null> {
    this.prune();if(signal?.aborted)return null;const operation=binding.operation;
    if(this.ended||this.pendingStops>0||!this.key||this.options.epoch()!==binding.epoch||this.confirmations.size>=8||operation.kind!=='review-hold'||
      (operation.targetId!=='studio'&&!(isRegisteredPrincipal(operation.targetId)&&operation.targetId.length===39))||operation.expectedRevision!==binding.accountRevision)return null;
    const request:ConfirmationRequest={id:secret(),digest:hash(JSON.stringify([binding.operationId,binding.sessionId,operation.kind,operation.targetId,binding.accountRevision,binding.epoch])),kind:'identity.review-hold',target:operation.targetId,revision:binding.accountRevision,epoch:binding.epoch,expiresAt:this.now()+120000};
    return new Promise(resolve=>{
      const cancel=()=>{this.confirmations.delete(request.id);finish(null);};
      const finish=(proof:{valid():boolean}|null)=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);resolve(proof);};
      const timer=setTimeout(cancel,120000);timer.unref();
      this.confirmations.set(request.id,{request,generation:this.generation,resolve:finish,timer});
      signal?.addEventListener('abort',cancel,{once:true});
      if(signal?.aborted)cancel();
    });
  }
  async confirmEffect(binding:Readonly<EffectConfirmationBinding>,signal?:AbortSignal):Promise<{valid():boolean}|null> {
    this.prune();if(signal?.aborted)return null;const effect=parseConsequentialEffect(binding.effect);
    if(this.ended||this.pendingStops>0||!this.key||this.options.epoch()!==binding.epoch||this.options.storeId()!==binding.storeId||binding.context!=='admin'||this.confirmations.size>=8)return null;
    const id=secret(),expiresAt=this.now()+effect.ttlMs;
    // Owner t519u: blocking someone only removes access, so it needs no authentication at all.
    if(isBlockEffect(effect)){const generation=this.generation,deadline=performance.now()+effect.ttlMs;return {valid:()=>!this.ended&&this.pendingStops===0&&this.key!==null&&generation===this.generation&&binding.epoch===this.options.epoch()&&this.now()<expiresAt&&performance.now()<deadline};}
    const session=typeof binding.sessionKey==='string'&&binding.sessionKey.length>0?hash(binding.sessionKey):'';
    const request:SystemConfirmationRequest={id,digest:effectConfirmationDigest(id,binding,this.generation,expiresAt,effect,session),kind:effect.kind,target:effect.target,details:effect.details,fingerprint:effect.fingerprint,revision:binding.accountRevision,epoch:binding.epoch,expiresAt,session};
    return new Promise(resolve=>{
      const cancel=()=>{this.confirmations.delete(id);finish(null);};
      const finish=(proof:{valid():boolean}|null)=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);resolve(proof);};
      const timer=setTimeout(cancel,effect.ttlMs);timer.unref();
      this.confirmations.set(id,{request,generation:this.generation,deadline:performance.now()+effect.ttlMs,resolve:finish,timer});
      signal?.addEventListener('abort',cancel,{once:true});
      if(signal?.aborted)cancel();
    });
  }
  private confirmationLive(p:Pending){return !this.ended&&this.pendingStops===0&&this.key!==null&&p.generation===this.generation&&p.request.epoch===this.options.epoch()&&this.now()<p.request.expiresAt&&(p.deadline===undefined||performance.now()<p.deadline);}
  poll(headers:IncomingHttpHeaders):ConfirmationRequest|SystemConfirmationRequest|PairRequest|null {
    this.prune();if(!this.authentic(headers))return null;
    const pairs=[...this.entries.values()].filter(r=>r.pair&&!r.pair.approval&&!r.refused); // MAE-217: a refused row is never re-offered
    return pairs.find(r=>r.ceiling==='admin')?.pair?.request??this.confirmations.values().next().value?.request??pairs[0]?.pair?.request??null;
  }
  confirmAdmin(headers:IncomingHttpHeaders,id:unknown,digest:unknown,decision:unknown) {
    this.prune();
    if(this.adminReceipt || !this.authentic(headers) || !token(id) || typeof digest!=='string' ||
       (decision!=='approve-fresh' && decision!=='approve-known')) return null;
    const tuple=[...this.entries].find(([,v])=>v.pair?.request.id===id);
    if(!tuple) return null;
    const [key,row]=tuple, pair=row.pair;
    if(!pair || row.ceiling!=='admin' || pair.request.ceiling!=='admin' || pair.request.digest!==digest ||
       row.kind!=='reservation' || row.refused || row.resume || row.reauthorize || pair.approval || !this.valid(row))return null;
    const ms=row.expires-this.now();
    if(ms<=0 || !this.respond(headers,{id,digest,decision}))return null;
    const until=performance.now()+ms;
    return new Promise<{issued:boolean;interruption?:'saved'|'unconfirmed'}>(resolve=>{
      // A timeout or disconnect invalidates the login, never a completed disk write.
      const finish=(issued:boolean)=>{
        if(this.adminReceipt!==pending)return;
        this.adminReceipt=null;
        clearTimeout(timer);
        const ok=issued && performance.now()<until && this.valid(row) && pair.approval===decision &&
          pair.request.id===id && pair.request.digest===digest && pair.request.ceiling==='admin';
        if(!ok){
          row.expires=0;
          if(this.entries.get(key)===row)this.entries.delete(key);
        }
        if(!ok && pending.publishing){
          resolve({issued:false,interruption:pending.saved?'saved':'unconfirmed'});
        }else resolve({issued:ok});
      };
      const pending={id,reservation:key,digest,entry:row,publishing:false,saved:false,finish};
      let timer=setTimeout(()=>{
        if(this.adminReceipt!==pending)return;
        if(!pending.publishing){finish(false);return;}
        // Wait briefly for a truthful save status. No extra time to authorize.
        row.expires=0;
        timer=setTimeout(()=>finish(false),3000);
        timer.unref();
      },ms);
      timer.unref();
      this.adminReceipt=pending;
    });
  }
  interruptAdminReceipt(id:string){
    const pending=this.adminReceipt;
    if(!pending || pending.id!==id)return;
    if(pending.publishing)pending.entry.expires=0;
    else pending.finish(false);
  }
  settleAdminReceipt(id:string,issued:boolean){
    if(this.adminReceipt?.id===id)this.adminReceipt.finish(issued);
  }
  respond(headers:IncomingHttpHeaders,input:unknown):boolean {
    this.prune();if(!this.authentic(headers)||!input||typeof input!=='object'||Object.keys(input).sort().join(',')!=='decision,digest,id')return false;
    const row=input as {id:string;digest:string;decision:string};
    // RB3 M1: 'approve-fresh' = the controller ran a new local authentication for this exact request.
    // W-PAIR-FRESH-SERVER (X delta1): 'approve-known' = the controller recognised a remembered key; it is valid only for a pairing.
    if(!['approve','approve-fresh','approve-known','deny','deny-unknown','cancel'].includes(row.decision))return false;
    const approved=row.decision==='approve'||row.decision==='approve-fresh';
    const match=[...this.entries].find(([,e])=>e.pair?.request.id===row.id);const pair=match?.[1].pair;
    if(pair&&pair.request.id===row.id){if(pair.approval||match![1].refused||row.digest!==pair.request.digest)return false;
      // A pairing is approved only as 'approve-fresh' (new key) or 'approve-known' (remembered key); a plain 'approve' fails closed.
      if(match![1].reauthorize&&pairApproval(row.decision))return false;
      if(pairApproval(row.decision)){pair.approval=row.decision;return true;}
      // MAE-217: 'deny-unknown' = the controller read its saved pairings and this remembered key is not among them.
      // Valid only for a remembered resume (no Pair ZER0 intent). It never approves; it only names the refusal.
      if(row.decision==='deny-unknown'){if(match![1].resume!==undefined&&pair.request.intent===null){match![1].refused='unknown-key';return true;}
        // MAE-217 CR MED2: on a non-resume row, deny-unknown is only a plain deny: the entry is dropped exactly as for
        // 'deny' and the answer is accepted, so the controller gets no 409 and the claimant gets the codeless 403.
        if(match![1].resume===undefined){this.entries.delete(match![0]);return true;}
        this.entries.delete(match![0]);return false;}
      this.entries.delete(match![0]);return row.decision!=='approve';}
    const pending=this.confirmations.get(row.id);
    if(!pending||row.digest!==pending.request.digest||!this.confirmationLive(pending)||row.decision==='approve-known'||row.decision==='deny-unknown')return false;
    // Super and restart/shut-down grants are refused unless freshly authenticated (fail closed).
    const fresh=row.decision==='approve-fresh'||!requiresFreshAuthentication(pending.request);
    this.confirmations.delete(row.id);clearTimeout(pending.timer);pending.resolve(approved&&fresh?{valid:()=>this.confirmationLive(pending)}:null);return approved?fresh:true;
  }
  /** A replacement is an ordinary fresh approval, with a receipt deferred until that exact
   * browser reservation passes the Supervisor's durable issuance. The browser never supplies this decision.
   * 206 fix 6: `replaces` is the saved ZER0 key the native prompt named; the Supervisor removes exactly that row. */
  approvePairReplacement(headers:IncomingHttpHeaders,id:unknown,digest:unknown,replaces:unknown):Promise<boolean>|null{
    if(typeof replaces!=='string'||!/^[A-Za-z0-9_-]{87}$/.test(replaces))return null;
    return this.awaitEnrollment(headers,id,digest,replaces);
  }
  approveBoundPair(headers:IncomingHttpHeaders,id:unknown,digest:unknown){
    return this.awaitEnrollment(headers,id,digest);
  }
  private awaitEnrollment(headers:IncomingHttpHeaders,id:unknown,digest:unknown,replaces?:string):Promise<boolean>|null{
    this.prune();
    if(this.replacement||!this.authentic(headers)||!token(id))return null;
    const match=[...this.entries].find(([,row])=>row.pair?.request.id===id);
    if(!match)return null;
    const [reservation,entry]=match,pair=entry.pair,intent=entry.intent;
    if(!pair||!intent||entry.ceiling!=='content'||(replaces===undefined?!entry.reauthorize:entry.resume!==undefined)||entry.refused||replaces===pair.request.publicKey||
      pair.approval||pair.request.digest!==digest||pair.request.intent!==intent.nonce)return null;
    const deadline=Math.min(entry.expires,intent.expiresAt);
    if(this.now()>=deadline)return null;
    pair.approval='approve-fresh';
    if(replaces!==undefined)pair.replaces=hash(replaces);
    entry.expires=deadline;
    return new Promise(resolve=>{
      const finish=(issued:boolean)=>{
        this.replacement=null;
        clearTimeout(timer);
        const accepted=issued&&(pending.publishing||this.valid(entry));
        if(!accepted)entry.expires=0;
        resolve(accepted);
      };
      const timer=setTimeout(()=>this.cancelUnpublishedReplacement(),Math.max(1,deadline-this.now()));timer.unref();
      const pending={id,reservation,entry,publishing:false,finish};
      this.replacement=pending;
    });
  }
  settlePairReplacement(id:string,issued:boolean){
    if(this.replacement?.id===id)this.replacement.finish(issued);
  }
  private cancelUnpublishedReplacement(){
    if(this.replacement&&!this.replacement.publishing)this.replacement.finish(false);
  }
  duringLifecycleRequest<T>(method:string|undefined,pathname:string,action:()=>Promise<T>):Promise<T> {
    return method === 'POST' && (pathname === '/lifecycle/stop' || pathname === '/lifecycle/restart')
      ? this.duringSafetyStop(action) : action();
  }
  /** Explicit HTTP Stop only, inside duringSafetyStop. Acceptance is not success.
   * The Supervisor supplies its captured Stop promise and current clean-OFF check.
   * Observation failure must not cause a second response or fabricate lane loss. */
  async completeAcceptedStop(completion:Promise<void>, completed:()=>boolean):Promise<void> {
    try { await completion; if(completed())this.close(); } catch { /* no verified clean Stop */ }
  }
  /** Never waits on native work; the existing safety dispatcher remains the owner. */
  async duringSafetyStop<T>(action:()=>Promise<T>):Promise<T> {
    this.pendingStops++;this.generation++;this.adminReceipt?.finish(false);this.cancelUnpublishedReplacement();this.picker?.finish(false);this.entries.clear();this.contentIntent=null;
    for(const p of this.confirmations.values()){clearTimeout(p.timer);p.resolve(null);}this.confirmations.clear();
    try{return await action();}finally{this.pendingStops--;}
  }
  forget(){this.adminReceipt?.finish(false);this.cancelUnpublishedReplacement();this.picker?.finish(false);this.generation++;this.entries.clear();this.contentIntent=null;for(const p of this.confirmations.values()){clearTimeout(p.timer);p.resolve(null);}this.confirmations.clear();}
  close(){if(this.ended)return;this.adminReceipt?.finish(false);this.cancelUnpublishedReplacement();this.picker?.finish(false);this.ended=true;this.generation++;this.key?.fill(0);this.key=null;this.entries.clear();this.spent.clear();this.contentIntent=null;for(const p of this.confirmations.values()){clearTimeout(p.timer);p.resolve(null);}this.confirmations.clear();this.options.onMediaWorkspace?.(null);this.options.onLoss();this.stream?.destroy();}
}
/** Owner t519u: removing access (block) never needs authentication; unblock and everything else does. */
export function isBlockEffect(effect:{kind:string;target:string}){return effect.kind==='identity.remote'&&/: (block remote access|block)$/.test(effect.target);}
/** Owner t519u 15:55 / RB3: granting Super to a person always needs a fresh local authentication on the Mac. Anchored to one account id (Auditor L2). */
export function isSuperGrantEffect(effect:{kind:string;target:string}){return effect.kind==='identity.remote'&&/^[A-Za-z0-9_-]{1,80}: grant super$/.test(effect.target);}
/** RB3 (ROLES-ACCESS-MATRIX): turning ON "Can restart / shut down zeroOS" always needs a fresh local authentication. */
export function isPowerGrantEffect(effect:{kind:string;target:string}){return effect.kind==='identity.remote'&&/^[A-Za-z0-9_-]{1,80}: grant power$/.test(effect.target);}
/** rb3-r4 (Owner ruling 6): turning a person's "Can invite" ON always needs a fresh local authentication (Touch ID). OFF is session-covered. */
export function isInviteGrantEffect(effect:{kind:string;target:string}){return effect.kind==='identity.remote'&&/^[A-Za-z0-9_-]{1,80}: allow invite$/.test(effect.target);}
/** W-PAIR-FRESH-SERVER (X delta1): the only pairing decisions that approve. Plain 'approve' (an old controller) is refused. */
export function pairApproval(decision:string):decision is HostPairApproval{return decision==='approve-fresh'||decision==='approve-known';}
/** RB3 M1 (X review M-1): server-side freshness is default-deny. A session-unlock approval ('approve') is
 *  accepted only for the shared covered list; Super and power grants are never covered. */
export function requiresFreshAuthentication(effect:{kind:string;target:string}){return isSuperGrantEffect(effect)||isPowerGrantEffect(effect)||isInviteGrantEffect(effect)||!sessionCoveredEffect(effect);}
/** The confirmation digest binds the requesting admin session tag (RB3 M2). Exported for tests. */
export function effectConfirmationDigest(id:string,binding:Readonly<EffectConfirmationBinding>,generation:number,expiresAt:number,effect:Parameters<typeof consequenceBytes>[0],session:string){return hash(JSON.stringify([id,binding.operationId,binding.sessionId,binding.actor,binding.context,binding.accountRevision,binding.storeId,binding.epoch,generation,expiresAt,consequenceBytes(effect),session]));}
