/** Existing Identity authority adapter. No credential, permission or persistent state. */
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {consequenceBytes,parseConsequentialEffect,type ConsequentialEffect,type ConsequenceKind,type EffectPermit} from '../shared/contracts/nativeConfirmation.js';
export type EffectConfirmation=(effect:ConsequentialEffect)=>Promise<EffectPermit>;
export function effectDescriptor(kind:ConsequenceKind,target:string,details:string,binding:unknown,ttlMs=120000):ConsequentialEffect {
 return parseConsequentialEffect({kind,target,details,fingerprint:createHash('sha256').update(JSON.stringify(binding)).digest('hex'),ttlMs});
}
/** Standalone legacy owners are explicitly disabled; application composition binds once before use.
 * An enabled/unreadable/closed Identity never falls back to this legacy state. */
export class NativeEffectGate {
 private authority:{readonly state:string}={state:'disabled'};
 private bound=false;private used=false;
 bind(authority:{readonly state:string}){if(this.bound||this.used)throw Error('Native effect authority must bind once before use.');this.authority=authority;this.bound=true;}
 get enabled(){return this.authority.state!=='disabled';}
 async confirm(effect:ConsequentialEffect,confirm?:EffectConfirmation):Promise<EffectPermit>{
  this.used=true;const exact=consequenceBytes(effect);
  if(this.enabled&&!confirm)throw Error('Native effect authority is required.');
  const proof=confirm?await confirm(effect):null;let used=false;
  return Object.freeze({consume:(current:ConsequentialEffect)=>{
   if(used)throw Error('Native effect approval was already consumed.');used=true;
   if(consequenceBytes(current)!==exact)throw Error('Native effect target changed.');
   if(this.enabled&&!proof)throw Error('Native effect authority ended.');
   proof?.consume(current);
  }});
 }
}
export const nativeEffects=new NativeEffectGate();
/** Bind a real path or the nearest existing parent plus missing suffix; never create it. */
export async function effectPathIdentity(input:string):Promise<unknown>{
 const selected=path.resolve(input);let current=selected;const missing:string[]=[];
 for(;;){
  try {const stat=await fs.lstat(current),real=await fs.realpath(current),target=await fs.stat(real);
   return {selected,existing:current,real,missing,link:stat.isSymbolicLink(),dev:target.dev,ino:target.ino,mode:target.mode};
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;const parent=path.dirname(current);if(parent===current)throw error;missing.unshift(path.basename(current));current=parent;}
 }
}
