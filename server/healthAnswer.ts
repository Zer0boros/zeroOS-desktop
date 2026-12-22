import {createHash, randomUUID} from 'node:crypto';
import {HEALTH_ADMISSION_COPY, HealthAdmissionCancelled, HealthAdmissionRefusal, HealthSourceError, type HealthAdmissionPermit} from './healthAdmission.js';
import type {HealthDailyPoint, HealthImport, HealthWorkout} from './appleHealth.js';

type VaultContext = {body:{heightCm:number|null;weightKg:number|null};bmi:number|null;
  measurements:{date:string;values:{kg:number}}[];documents:{title:string;source:string;importedAt:string}[]};
type HealthContext = {import: Pick<HealthImport,'fileName'|'importedAt'|'dateStart'|'dateEnd'|'recordCount'>|null;
  daily:HealthDailyPoint[];workouts:HealthWorkout[]};
type Source<T> = {sourceBytes:number;sourceFiles?:Record<string,number>;materialize():Promise<{data:T;identity:unknown;sourceBytes:number}>;confirm():Promise<void>};
export type HealthAnswerDependencies = {
  gate:{acquire(canContinue?:()=>boolean):HealthAdmissionPermit};
  vault:{preflightAnswer(permit:HealthAdmissionPermit):Promise<Source<VaultContext>>};
  health:{preflightAnswer(permit:HealthAdmissionPermit):Promise<Source<HealthContext>>};
  provider:{chat(messages:{role:string;content:string}[],maxTokens:number,mode:'chat',thinkingBudget?:number,
    requireContextAdmission?:boolean,signal?:AbortSignal,onPreview?:unknown,inspectHealthWire?:(wire:string)=>void,
    beforeHealthDispatch?:()=>Promise<void>):Promise<{text:string;[key:string]:unknown}>};
  begin():boolean;end():void;canAccept():boolean;
};

type Receipt = {
  policyRevision:string;requestId:string;selectionRule:'all supported structured scope or none';
  sources:{vault:string;health:{generationId:string|null;manifestSha256:string|null;files:Record<string,string>}};
  categories:Record<string,{eligible:number;selected:number;omitted:0;fidelity?:string}>;
  outOfScope:{documentContents:'not evaluated';medications:'not evaluated';notes:'not evaluated'};
  sourceBytes:number;sourceFiles:Record<string,number>;materializedBytes:number;renderedContextBytes:number;renderedContextSha256:string;
  envelopeBytes:number;promptTokens:number|null;contextWindowTokens:number|null;truncated:false;
};
export type HealthAnswerBody = {text?:string;error?:string;code?:string;stage?:string;healthContextReceipt?:Receipt;
  admissionRefusal?:{requestId:string;policyRevision:string|null;reason:string;eligibleCounts:'not enumerated';selected:0;accountedSourceBytes:number};[key:string]:unknown};
const sha256 = (text:string) => createHash('sha256').update(text,'utf8').digest('hex');

function render(vault:VaultContext, health:HealthContext, permit:HealthAdmissionPermit) {
  const chunks:string[]=[];
  const append=(part:string)=>{permit.appendContext(part);chunks.push(part);};
  const section=()=>{if(chunks.length)append('\n');};
  const prefix = [
    'You are the zeroOS BioVault assistant. Answer only from the authoritative records below.',
    'Cite the relevant date or date range for every health observation. Say when a value is unrecorded within the supported structured scope.',
    'Do not diagnose, prescribe, recommend treatment, or infer facts that are absent. Do not treat a normal value as proof of health.',
    'Do not expose hidden reasoning. End every health answer with exactly: Not medical advice.',
  ].join('\n\n')+'\n\n';
  permit.appendContext(prefix);
  append('AUTHORITATIVE zeroOS BioVault records. The full supported structured scope below was admitted; document contents, medications and notes were not evaluated.');
  section();append(`Body: ${JSON.stringify(vault.body)}; BMI: ${vault.bmi === null ? 'unavailable' : vault.bmi.toFixed(1) + ' kg/m² (calculated)'}.`);
  section();append('Manual body-mass records: ');
  if (!vault.measurements.length) append('none');
  for (let i=0;i<vault.measurements.length;i++) {if(i)append('; ');const m=vault.measurements[i];append(`${m.date}: ${m.values.kg} kg`);}
  append('.');
  section();append('Documents: ');
  if (!vault.documents.length) append('none');
  for (let i=0;i<vault.documents.length;i++) {if(i)append('; ');const d=vault.documents[i];append(`${d.title} (${d.source}, imported ${d.importedAt})`);}
  append('. Document contents are not extracted.');
  section();append(health.import ? `Apple Health import: ${health.import.fileName}, imported ${health.import.importedAt}, dates ${health.import.dateStart ?? 'unknown'} to ${health.import.dateEnd ?? 'unknown'}, ${health.import.recordCount} records.` : 'No Apple Health series is imported.');
  const weekKey=(date:string)=>{const value=new Date(`${date}T12:00:00`);const day=value.getDay()||7;value.setDate(value.getDate()-day+1);return value.toISOString().slice(0,10);};
  const weekly=new Map<string,Record<string,number>>();
  const older=Math.max(0,health.daily.length-45);
  for(let i=0;i<older;i++) {
    permit.check();const point=health.daily[i];const key=weekKey(point.date);const week=weekly.get(key)??{};
    for(const metric of ['sleepHours','hrAvg','hrResting','steps','standMinutes','activeKcal','basalKcal','exerciseMin','distanceKm','spo2Avg','hrvAvg','respiratoryAvg']) {
      const value=point[metric as keyof HealthDailyPoint];
      if(typeof value==='number'&&Number.isFinite(value)) {week[`${metric}Sum`]=(week[`${metric}Sum`]??0)+value;week[`${metric}Count`]=(week[`${metric}Count`]??0)+1;}
    }
    weekly.set(key,week);
  }
  section();append('Weekly series summaries for the older part of the import (weekOf + averages/sums):\n');
  if (!weekly.size) append('none');
  let first=true;
  for(const [date,values] of weekly) {
    if(!first)append('\n');first=false;
    const summary:Record<string,number|string>={weekOf:date};
    for(const [key,value] of Object.entries(values)) if(!key.endsWith('Count')) summary[key.replace(/Sum$/,'Avg')]=Number((value/(values[`${key.replace(/Sum$/,'')}Count`]||1)).toFixed(2));
    append(JSON.stringify(summary));
  }
  section();append('Daily series JSON for the most recent 45 recorded days (one record per line):\n');
  if (!health.daily.length) append('none');
  for(let i=older;i<health.daily.length;i++) {if(i>older)append('\n');append(JSON.stringify(health.daily[i]));}
  section();append('Workouts JSON (one record per line):\n');
  if (!health.workouts.length) append('none');
  for(let i=0;i<health.workouts.length;i++) {if(i)append('\n');append(JSON.stringify(health.workouts[i]));}
  const context=chunks.join('');
  return prefix+context;
}

function admissionCause(error:unknown):HealthAdmissionRefusal|undefined {
  let current:unknown=error;
  for(let i=0;i<4;i++) {
    if(current instanceof HealthAdmissionRefusal)return current;
    if(!current||typeof current!=='object'||!('cause' in current))break;
    current=current.cause;
  }
  return undefined;
}
function cancelled(error:unknown):boolean {
  let current:unknown=error;
  for(let i=0;i<4;i++) {
    if(current instanceof HealthAdmissionCancelled)return true;
    if(current&&typeof current==='object'&&'cancelled' in current&&current.cancelled===true)return true;
    if(!current||typeof current!=='object'||!('cause' in current))break;
    current=current.cause;
  }
  return false;
}

/** All authority and receipt construction stay on the server. */
export async function answerHealthQuestion(question:string,deps:HealthAnswerDependencies):Promise<{status:number;body:HealthAnswerBody}> {
  if(!deps.canAccept()||!deps.begin())return {status:409,body:{code:'CANCELLED',error:'zeroOS stopped accepting BioVault work.'}};
  const requestId=randomUUID();
  let permit:HealthAdmissionPermit|undefined;
  try {
    permit=deps.gate.acquire(deps.canAccept);
    const vaultSource=await deps.vault.preflightAnswer(permit);
    const healthSource=await deps.health.preflightAnswer(permit);
    const vault=await vaultSource.materialize();
    const health=await healthSource.materialize();
    permit.check();
    const system=render(vault.data,health.data,permit);
    const messages=[{role:'system',content:system},{role:'user',content:question}];
    if(!deps.canAccept())return {status:409,body:{code:'CANCELLED',error:'zeroOS stopped accepting BioVault work.'}};
    const result=await deps.provider.chat(messages,768,'chat',undefined,false,undefined,undefined,
      wire=>permit!.checkEnvelope(wire),async()=>{
        permit!.check();
        await vaultSource.confirm();
        await healthSource.confirm();
        permit!.check();
      });
    const text=result.text.trim().endsWith('Not medical advice.')?result.text.trim():`${result.text.trim()}\n\nNot medical advice.`;
    const categories={
      body:{eligible:2,selected:2,omitted:0 as const},
      manualBodyMass:{eligible:vault.data.measurements.length,selected:vault.data.measurements.length,omitted:0 as const},
      documentMetadata:{eligible:vault.data.documents.length,selected:vault.data.documents.length,omitted:0 as const},
      daily:{eligible:health.data.daily.length,selected:health.data.daily.length,omitted:0 as const,fidelity:'older weekly aggregate; newest 45 raw daily'},
      workouts:{eligible:health.data.workouts.length,selected:health.data.workouts.length,omitted:0 as const},
    };
    const receipt:Receipt={
      policyRevision:permit.policy.revision,requestId,selectionRule:'all supported structured scope or none',
      sources:{vault:String(vault.identity),health:health.identity as Receipt['sources']['health']},categories,
      outOfScope:{documentContents:'not evaluated',medications:'not evaluated',notes:'not evaluated'},
      sourceBytes:permit.used.sourceBytes,
      sourceFiles:Object.fromEntries([...Object.entries(vaultSource.sourceFiles??{}).map(([name,bytes])=>[`biovault/${name}`,bytes]),
        ...Object.entries(healthSource.sourceFiles??{}).map(([name,bytes])=>[`health/${name}`,bytes])]),
      materializedBytes:permit.used.materializedBytes,
      renderedContextBytes:Buffer.byteLength(system,'utf8'),renderedContextSha256:sha256(system),
      envelopeBytes:permit.used.envelopeBytes,
      promptTokens:typeof result.promptTokens==='number'?result.promptTokens:null,
      contextWindowTokens:typeof result.contextWindowTokens==='number'?result.contextWindowTokens:null,truncated:false,
    };
    // The worker may supply inference metrics, never Sources or provenance authority.
    const inference:Record<string,unknown>={};
    for(const key of ['ok','model','runtime','mode','thinkingHidden','generationSeconds','promptTokens','generationTokens',
      'promptTps','generationTps','peakMemoryGb','finishReason','contextWindowTokens']) {
      if(Object.hasOwn(result,key))inference[key]=result[key];
    }
    return {status:200,body:{...inference,text,healthContextReceipt:receipt}};
  } catch(error) {
    if(cancelled(error))return {status:409,body:{code:'CANCELLED',error:'zeroOS stopped accepting BioVault work.'}};
    const refusal=admissionCause(error);
    if(refusal)return {status:413,body:{code:refusal.code,stage:refusal.stage,error:HEALTH_ADMISSION_COPY,
      admissionRefusal:{requestId,policyRevision:permit?.policy.revision??null,reason:refusal.stage,
        eligibleCounts:'not enumerated',selected:0,accountedSourceBytes:permit?.used.sourceBytes??0}}};
    if(error instanceof HealthSourceError)return {status:409,body:{code:error.code,error:error.message}};
    throw error;
  } finally {permit?.release();deps.end();}
}
