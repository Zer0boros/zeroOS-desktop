/** Closed transport data, never caller-selected commands or a permission store. */
export const CONSEQUENCE_KINDS=['backup.restore','data-root.select','data-root.create','data-root.adopt','data-root.repair','data-root.move','purge-clock.confirm','coding.expiry','coding.expiry-retry','storage.eject','lifecycle.recover','identity.revoke-session','identity.remote'] as const;
export type ConsequenceKind=typeof CONSEQUENCE_KINDS[number];
export type ConsequentialEffect={kind:ConsequenceKind;target:string;details:string;fingerprint:string;ttlMs:number};
export function parseConsequentialEffect(value:unknown):Readonly<ConsequentialEffect>{
 const v=value as ConsequentialEffect;
 const text=(x:unknown,max:number)=>typeof x==='string'&&x.length>0&&new TextEncoder().encode(x).length<=max&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(x);
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='details,fingerprint,kind,target,ttlMs'||!CONSEQUENCE_KINDS.includes(v.kind)||!text(v.target,1024)||!text(v.details,2048)||(typeof v.fingerprint!=='string'||!(/^[a-f0-9]{64}$/).test(v.fingerprint))||!Number.isInteger(v.ttlMs)||v.ttlMs<1||v.ttlMs>120000)throw Error('NATIVE_EFFECT_INVALID');
 if(new TextEncoder().encode(JSON.stringify(v)).length>3200)throw Error('NATIVE_EFFECT_INVALID');
 return Object.freeze({...v});
}
export function consequenceBytes(effect:ConsequentialEffect):string {const v=parseConsequentialEffect(effect);return JSON.stringify([v.kind,v.target,v.details,v.fingerprint,v.ttlMs]);}
export type EffectPermit={consume(current:ConsequentialEffect):void};
