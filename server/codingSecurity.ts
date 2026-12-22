import {isDeepStrictEqual} from 'node:util';
import {persistedCodingCandidate,type CodingCandidate} from './codingCandidate.js';
import {strictCallerJson} from './codingCallerProtocol.js';
import {SECURITY_V2_DETAILS,compareSecurityFindings,SECURITY_REFUSAL,SecurityFailure,type SecurityRuleId,type SecurityFindingV2,type SecurityCheckV2} from '../shared/codingSecurity.js';
// Selected regex expressions adapted from affaan-m/agentshield,
// b0891303bdcd6037376a94263d45cfd2ff3dfb98 src/rules/secrets.ts and permissions.ts.
// MIT notice: docs/licenses/coding-security-AgentShield-MIT.txt.
// No donor scanner, discovery, raw evidence, env exemption or auto-fix is imported.
const rules:readonly [SecurityRuleId,RegExp][]=[
 ['aws-access-key',/AKIA[0-9A-Z]{16}/g],
 ['private-key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
 ['secret-assignment',/(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*["'][^"'\n]{6,}["']/gi],
 ['github-token',/ghp_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{20,}/g],
 ['huggingface-token',/hf_[a-zA-Z0-9]{20,}/g],
 ['service-api-token',/sk-ant-[a-zA-Z0-9_-]{20,}|sk-proj-[a-zA-Z0-9_-]{20,}/g],
];
function must(ok:unknown):asserts ok{if(!ok)throw Error(SECURITY_REFUSAL);}
function obj(v:unknown):Record<string,unknown>{must(v&&typeof v==='object'&&!Array.isArray(v));return v as Record<string,unknown>;}
function boundedJSON(text:string){try{
 const v=strictCallerJson(text);let total=0;
 const walk=(v:unknown)=>{must(++total<=2048);if(v&&typeof v==='object'){const values=Object.values(v);must(values.length<=256);for(const child of values)walk(child);}};
 walk(v);return obj(v);}catch{throw new SecurityFailure('CONFIGURATION');}
}
/** Deterministic bounded steps; async caller yields at every image/rule. */
function* scan(input:CodingCandidate):Generator<void,SecurityCheckV2>{
 if(Buffer.byteLength(JSON.stringify(input))>65536)throw new SecurityFailure('INPUT_LIMIT');
 const candidate=persistedCodingCandidate(input);must(isDeepStrictEqual(candidate,input));
 const findings:SecurityFindingV2[]=[],coverage:SecurityCheckV2['coverage']={entries:candidate.entries.length,images:0,rules:(Object.keys(SECURITY_V2_DETAILS) as SecurityRuleId[]).map(ruleId=>({ruleId,images:0,notApplicable:0}))};
 const seen=new Set<string>();
 const add=(ruleId:SecurityRuleId,entryIndex:number,side:'before'|'after',locator:{line:number}|{jsonPointer:string})=>{const key=JSON.stringify([ruleId,entryIndex,side,locator]);if(seen.has(key))return;seen.add(key);if(findings.length===16)throw new SecurityFailure('FINDING_LIMIT');findings.push({ruleId,entryIndex,side,severity:'warning',detail:SECURITY_V2_DETAILS[ruleId],...locator});};
 for(const [entryIndex,entry] of candidate.entries.entries())for(const side of ['before','after'] as const){
  const image=entry[side];if(!image)continue;yield;coverage.images++;
  for(const [ruleId,expression] of rules){yield;coverage.rules.find(r=>r.ruleId===ruleId)!.images++;
   for(const match of image.text.matchAll(new RegExp(expression)))add(ruleId,entryIndex,side,{line:image.text.slice(0,match.index).split('\n').length});
  }
  const settings=['.claude/settings.json','.claude/settings.local.json'].includes(entry.path),mcp=settings||entry.path==='.mcp.json';
  let config:Record<string,unknown>|undefined;
  if(mcp)config=boundedJSON(image.text);
  for(const ruleId of ['unbounded-tool-allow','project-mcp-autoapproval'] as const){yield;const row=coverage.rules.find(r=>r.ruleId===ruleId)!;
   if(!(ruleId==='unbounded-tool-allow'?settings:mcp)){row.notApplicable++;continue;}row.images++;
   if(ruleId==='unbounded-tool-allow'&&Object.hasOwn(config!,'permissions')){
    const p=config!.permissions;if(!p||typeof p!=='object'||Array.isArray(p))throw new SecurityFailure('CONFIGURATION');const permissions=p as Record<string,unknown>;if(Object.hasOwn(permissions,'allow')){if(!Array.isArray(permissions.allow)||!permissions.allow.every(v=>typeof v==='string'))throw new SecurityFailure('CONFIGURATION');for(const [i,v]of permissions.allow.entries())if(/^(?:Bash|Write|Edit)\(\*\)$/.test(v))add(ruleId,entryIndex,side,{jsonPointer:`/permissions/allow/${i}`});}
   }
   if(ruleId==='project-mcp-autoapproval'&&Object.hasOwn(config!,'enableAllProjectMcpServers')){if(typeof config!.enableAllProjectMcpServers!=='boolean')throw new SecurityFailure('CONFIGURATION');if(config!.enableAllProjectMcpServers)add(ruleId,entryIndex,side,{jsonPointer:'/enableAllProjectMcpServers'});}
  }
 }
 findings.sort(compareSecurityFindings);
 return {checkSetVersion:2,coverage,findings};
}
export async function inspectScopedSecuritySnapshot(input:CodingCandidate,signal:AbortSignal):Promise<SecurityCheckV2>{
 try{signal.throwIfAborted();const steps=scan(input);for(;;){const result=steps.next();signal.throwIfAborted();if(result.done)return result.value;await new Promise<void>(resolve=>setImmediate(resolve));}}
 catch(error){if(signal.aborted)throw new SecurityFailure('CANCELLED');if(error instanceof SecurityFailure)throw error;throw Error(SECURITY_REFUSAL);}
}
/** Historical validation recomputes the bounded, pure checkset; no I/O or replay. */
export function validateSecurityCheckV2(input:unknown,candidate:CodingCandidate):SecurityCheckV2{
 try{const steps=scan(candidate);for(;;){const r=steps.next();if(r.done){must(isDeepStrictEqual(r.value,input));return structuredClone(r.value);}}}catch{throw Error(SECURITY_REFUSAL);}
}
