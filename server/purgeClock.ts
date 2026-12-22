import {nativeEffects,effectDescriptor,type EffectConfirmation} from './nativeEffects.js';
import { randomUUID } from 'node:crypto';
import { read, rootIdentity, durableWrite } from './lifecycleStoreIO.js';

export type ClockSample = { wall: number; mono: number; continuous: boolean };
export type ClockAuthority = { runtime: string; confirmation: string; anchor: number; elapsed: number; eligibleAt: number };
export type PurgeClockStatus = { eligibilityTime: number | null; fault: string | null; confirmationRequired: boolean };
const faultFile = 'projects/purge-clock.json';
const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0;
const TOLERANCE = 5_000;
const REVIEW_LIFETIME = 30_000;

/** Single-process authority; only fault state is durable, never a reusable anchor. */
export class PurgeClock {
  private runtime = randomUUID();
  private identity = '';
  private anchor?: { sample: ClockSample; confirmation: string };
  private last?: ClockSample;
  private pending?: { token: string; identity: string; runtime: string; sample: ClockSample };
  private fault: string | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private sample: () => ClockSample) {}
  beginSession() { this.runtime=randomUUID();this.identity='';this.fault=null;this.anchor=undefined;this.last=undefined;this.pending=undefined; }
  private serial<T>(work:()=>Promise<T>):Promise<T> {
    const run=this.tail.then(work,work);this.tail=run.catch(()=>undefined);return run;
  }
  private async bind(root:string) {
    const identity=JSON.stringify(await rootIdentity(root));
    if(identity!==this.identity){this.identity=identity;this.fault=null;this.anchor=undefined;this.last=undefined;this.pending=undefined;}
    const bytes=await read(root,faultFile);
    if(bytes===null)return null;
    const v=JSON.parse(bytes) as {schemaVersion?:unknown;fault?:unknown};
    if(!v || v.schemaVersion!==1 || Object.keys(v).sort().join(',')!=='fault,schemaVersion'
      || v.fault!==null && typeof v.fault!=='string')throw new Error('Clock fault record is malformed; review is required.');
    return v.fault as string|null;
  }
  private take():ClockSample {
    try{return this.sample();}catch{return {wall:NaN,mono:NaN,continuous:false};}
  }
  private invalid(s:ClockSample){return !validTime(s.wall)||!Number.isFinite(s.mono)||s.mono<0||!s.continuous;}
  private sampleAnomaly(s:ClockSample){
    const reference=this.anchor?.sample ?? this.pending?.sample;
    return this.invalid(s)?'Local clock or elapsed-time continuity is unavailable.'
      :this.last && (s.wall<this.last.wall || s.mono<this.last.mono)?'Clock moved backward.'
      :reference && Math.abs((s.wall-reference.wall)-(s.mono-reference.mono))>TOLERANCE?'Clock diverged from the confirmed monotonic anchor.':null;
  }
  /** Short-lived publication fence; no new clock authority or persisted anchor. */
  guardAuthority(expected:ClockAuthority){
    const identity=this.identity;
    return ()=>{
      const s=this.take(),anomaly=this.sampleAnomaly(s);
      if(anomaly){this.anchor=undefined;this.pending=undefined;this.fault=anomaly;}
      if(!this.invalid(s))this.last=s;
      if(this.fault||this.identity!==identity||this.runtime!==expected.runtime||this.anchor?.confirmation!==expected.confirmation||this.anchor.sample.wall!==expected.anchor||s.mono-this.anchor.sample.mono<expected.elapsed)throw Error('Clock authority changed before publication.');
      return this.anchor.sample.wall+Math.floor(s.mono-this.anchor.sample.mono);
    };
  }
  /** Every sampling entry point revokes first; durable I/O must never retain authority. */
  private async checkSample(root:string) {
    const durableFault=await this.bind(root);
    if(durableFault && !this.fault){
      this.fault=durableFault;this.anchor=undefined;this.pending=undefined;
    }
    const s=this.take();
    const anomaly=this.sampleAnomaly(s);
    if(anomaly){
      this.anchor=undefined;this.pending=undefined;this.fault=anomaly;
    }
    if(!this.invalid(s))this.last=s;
    // Retry a failed fault write without clearing the in-memory latch. Healthy
    // observations preserve a fresh recovery review, but cannot rearm the clock.
    if(this.fault && this.fault!==durableFault)
      await durableWrite(root,faultFile,JSON.stringify({schemaVersion:1,fault:this.fault})+'\n');
    return {sample:s,anomaly,fault:this.fault};
  }
  private async observe(root:string):Promise<{status:PurgeClockStatus;authority:ClockAuthority|null}> {
    const {sample:s,fault}=await this.checkSample(root);
    const a=this.anchor;
    const elapsed=a ? Math.floor(s.mono-a.sample.mono):0;
    const eligibleAt=a ? a.sample.wall+elapsed:0;
    const authority=!fault && a && validTime(eligibleAt) && elapsed>=0
      ?{runtime:this.runtime,confirmation:a.confirmation,anchor:a.sample.wall,elapsed,eligibleAt}:null;
    return {status:{eligibilityTime:authority?.eligibleAt??null,fault,confirmationRequired:!authority},authority};
  }
  status(root:string){return this.serial(async()=> (await this.observe(root)).status);}
  authority(root:string){return this.serial(async()=> (await this.observe(root)).authority);}
  async requireTime(root:string){const a=await this.authority(root);if(!a)throw new Error('Confirm the computer clock in Recently Deleted before deciding recovery expiry.');return a.eligibleAt;}
  review(root:string){return this.serial(async()=>{
    const {sample,anomaly}=await this.checkSample(root);
    if(anomaly)throw new Error('A valid local clock and elapsed-time continuity are required.');
    this.pending={token:randomUUID(),identity:this.identity,runtime:this.runtime,sample};
    return {token:this.pending.token,observedAt:sample.wall,lifetimeMs:REVIEW_LIFETIME,warning:'Confirming the date and time on this computer may authorize overdue permanent deletion of Projects and chats.'};
  });}
  async confirm(root:string,token:unknown,confirmEffect?:EffectConfirmation){
    const prepared=await this.serial(async()=>{
      const {sample,anomaly}=await this.checkSample(root),review=this.pending;
      if(anomaly||!review||review.token!==token)throw Error('Clock confirmation is stale.');
      const remaining=Math.floor(REVIEW_LIFETIME-(sample.mono-review.sample.mono));
      if(remaining<1||remaining>REVIEW_LIFETIME)throw Error('Clock confirmation is stale.');
      const effect=effectDescriptor('purge-clock.confirm',root,
        `Confirm the time on this computer, ${new Date(review.sample.wall).toISOString()} and allow automatic scheduled expiry deletion of Projects and chats.`,review,remaining);
      return {review,effect};
    });
    const permit=await nativeEffects.confirm(prepared.effect,confirmEffect);
    return this.serial(async()=>{
    const {sample:now,anomaly}=await this.checkSample(root);
    const review=this.pending;this.pending=undefined;
    if(anomaly||!review||review!==prepared.review||token!==review.token||review.identity!==this.identity||review.runtime!==this.runtime
      ||this.invalid(now)||now.wall<review.sample.wall||now.mono<review.sample.mono
      ||now.mono-review.sample.mono>REVIEW_LIFETIME
      ||Math.abs((now.wall-review.sample.wall)-(now.mono-review.sample.mono))>TOLERANCE)
      throw new Error('Clock confirmation is stale. Review the current date and time on this computer again.');
    permit.consume(prepared.effect);
    await durableWrite(root,faultFile,JSON.stringify({schemaVersion:1,fault:null})+'\n');
    // Anchor to the time actually shown, advancing solely by monotonic time.
    this.fault=null;
    this.anchor={sample:review.sample,confirmation:review.token};this.last=now;
    return (await this.observe(root)).status;
  });}
}

// hrtime is monotonic. A long unobserved scheduling interval cannot establish
// sleep/resume continuity: conservatively pause instead of crediting that gap.
let previousMono:number|undefined;
export const purgeClock=new PurgeClock(()=>{
  const mono=Number(process.hrtime.bigint())/1e6;
  const continuous=previousMono===undefined || mono>=previousMono && mono-previousMono<=TOLERANCE;
  previousMono=mono;
  return {wall:Date.now(),mono,continuous};
});
