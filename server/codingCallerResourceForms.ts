/** Document claims share Coding's bounded resource ledger, without weakening
 * the CHECK-only resource parser or any CHECK recovery source binding. */
import { parseCheckResource, type CheckResource } from './codingDjobForms.js';
import { callerRequire as must } from './callerContracts.js';
export type DocumentResource=Omit<CheckResource,'purpose'>&{purpose:'document'};
export type CallerResource=CheckResource|DocumentResource;
export function parseCallerResource(v:unknown):CallerResource{
 if(v&&typeof v==='object'&&'purpose' in v&&v.purpose==='document'){
  const r=parseCheckResource({...v,purpose:'check'});
  must(r.inputBytes<=2097152&&r.generatedThreshold<=262144&&r.retainedBytes<=2359296,'DOCUMENT_CAPACITY');
  return {...r,purpose:'document'};
 }
 return parseCheckResource(v);
}
