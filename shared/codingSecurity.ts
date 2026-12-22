/** Fixed observations only. No source text, path, score or approval field. */
export const SECURITY_V2_DETAILS = Object.freeze({
 'aws-access-key':'AWS access-key-shaped text present; credential validity was not tested.',
 'private-key':'Private-key header present; key validity was not tested.',
 'secret-assignment':'Quoted secret-shaped assignment present; this may be a placeholder and is not proof of a live credential.',
 'github-token':'GitHub-token-shaped text present; token validity was not tested.',
 'huggingface-token':'Hugging-Face-token-shaped text present; token validity was not tested.',
 'service-api-token':'Provider-API-token-shaped text present; token validity was not tested.',
 'unbounded-tool-allow':'Broad tool access is declared in an allow list; effective permissions and runtime activation were not assessed.',
 'project-mcp-autoapproval':'Project-wide MCP autoapproval is declared; this does not prove the configuration is active.',
});
export type SecurityRuleId=keyof typeof SECURITY_V2_DETAILS;
export type SecurityFindingV2={ruleId:SecurityRuleId;entryIndex:number;side:'before'|'after';severity:'warning';detail:string}&({line:number;jsonPointer?:never}|{jsonPointer:string;line?:never});
export type SecurityCheckV2={checkSetVersion:2;coverage:{entries:number;images:number;rules:{ruleId:SecurityRuleId;images:number;notApplicable:number}[]};findings:SecurityFindingV2[]};
export const SECURITY_LIMITATION='Static pattern observations only; broader security properties, credential validity and effective configuration were not assessed. This is not approval or PASS.';
export const SECURITY_REFUSAL='Security check unavailable: current draft, access, content policy or complete-scan bounds could not be verified. No security result was produced.';
export type CodingSecurityView={version:2;access:string;conversationId:string;resultRevision:string;report:SecurityCheckV2&{kind:'coding-security-advisory';version:2;sessionId:string;reportId:string;sha256:string;identity:{taskId:string;projectId:string;submission:{version:1;sha256:string};bindingDigest:string;contentDigest:string;fingerprint:string;requestId:string};outcome:'findings'|'no_findings';limitation:string}};
export const SECURITY_FAILURES=Object.freeze({
 UNAVAILABLE:SECURITY_REFUSAL,
 CONTENT_POLICY:'Security check refused by the existing draft content policy. No scan ran.',
 INPUT_LIMIT:'Security check refused: the complete candidate exceeds the 64 KiB limit. No partial result.',
 FINDING_LIMIT:'Security check refused: more than 16 observations were found. No partial result.',
 CONFIGURATION:'Security check refused: a recognized configuration has invalid JSON, duplicate keys, unsupported types or exceeds structural bounds.',
 CANCELLED:'Security check cancelled. No current security result.',
});
export type SecurityFailureCode=keyof typeof SECURITY_FAILURES;
export class SecurityFailure extends Error{constructor(readonly code:SecurityFailureCode){super(SECURITY_FAILURES[code]);}}
/** Closed messages only; never echo arbitrary transport, parser or source errors. */
export function securityFailureMessage(error:unknown){return error instanceof Error&&Object.values(SECURITY_FAILURES).some(v=>v===error.message)?error.message:SECURITY_REFUSAL;}
export function compareSecurityFindings(a:SecurityFindingV2,b:SecurityFindingV2){
 const text=(a:string,b:string)=>a<b?-1:a>b?1:0;
 return a.entryIndex-b.entryIndex||(a.side===b.side?0:a.side==='before'?-1:1)||(a.line??0)-(b.line??0)||text(a.jsonPointer??'',b.jsonPointer??'')||text(a.ruleId,b.ruleId);
}
