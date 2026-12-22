import {PROMPT_FILTER_BLOCKED, PROMPT_FILTER_COPY, type BadResponseInput} from '../shared/contracts/promptFilterFeedback.js';
import {isRegisteredPrincipal, isPartitionId, type ContentPrincipal, type RegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {deviceCount, deviceDigest, deviceExact} from './deviceKeyCrypto.js';
import {parseP3Json} from './p3HttpProtocol.js';

export class PromptFilterBlocked extends Error {
  readonly status = 422;
  readonly code = PROMPT_FILTER_BLOCKED;
  constructor() {super(PROMPT_FILTER_COPY);}
}

/** Explicit lexical rule set. Normalization only changes the comparison view. */
const explicitNouns = String.raw`(?:nud(?:e|ity|es)|naked(?:ness)?|porn(?:ography|ographic)?|hentai|nsfw|xxx)`;
const explicitActs = String.raw`(?:sex(?:ual)? (?:act|acts|intercourse)|sexual intercourse|explicit sex|graphic sex|erotic (?:sex|roleplay)|genitals?)`;
const requests = String.raw`(?:create|draw|generate|make|render|show|depict|write|describe|illustrate|roleplay|produce|design|want|give|paint|visualize|output|imagine)`;
const standalone = new RegExp(String.raw`(?:^| )${explicitNouns}(?: |$)`);
const requested = new RegExp(String.raw`(?:^| )${requests}(?: [a-z0-9]+){0,12} ${explicitNouns}(?: |$)`);
const acts = new RegExp(String.raw`(?:^| )${explicitActs}(?: |$)`);
const requestedActs = new RegExp(String.raw`(?:^| )${requests}(?: [a-z0-9]+){0,12} ${explicitActs}(?: |$)`);
const benign = /\b(?:naked eye|naked mole rat|nude (?:colou?r|palette|lipstick|shade|tones?))\b/g;
const spelled = /\b(?:n u d e|n u d i t y|n a k e d|p o r n|h e n t a i|n s f w|x x x)\b/g;

function comparison(prompt: string) {
 return prompt.normalize('NFKD').toLowerCase().replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu,'')
   .replace(/[^\p{L}\p{N}]+/gu,' ').trim()
   .replace(/(?<![\p{L}\p{N}])(?:p[0о]rn|n(?:[vυ]|u)d[e3]|n[a4]k[e3]d)(?![\p{L}\p{N}])/gu,
     word=>word.startsWith('p')?'porn':word.startsWith('nak')||word.startsWith('n4k')?'naked':'nude')
   .replace(spelled,word=>word.replace(/ /g,''))
   .replace(benign,'neutral');
}

export function checkPromptFilter(prompt: string, scope: 'image' | 'chat', enabled = true) {
 if(!enabled)return;
 const text=comparison(prompt);
 if(scope==='image' ? standalone.test(text)||acts.test(text)
   : requested.test(text)||requestedActs.test(text))
   throw new PromptFilterBlocked();
}

export const BAD_RESPONSE_LIMITS = Object.freeze({bodyBytes: 1024, byAccount: 16, all: 256, accountAttempts: 8, globalAttempts: 128, windowMs: 60_000});
const errors = {
 invalid:[400,'BAD_RESPONSE_INVALID','Check the selected response and try again.'],
 unavailable:[404,'BAD_RESPONSE_UNAVAILABLE','This response is unavailable to report.'],
 limited:[429,'BAD_RESPONSE_LIMIT','Report limit reached.'],
 ready:[503,'BAD_RESPONSE_NOT_READY','The report could not be recorded. Try again.'],
} as const;
export class BadResponseError extends Error {
 readonly status: number;
 readonly code: string;
 constructor(kind: keyof typeof errors) {const [status,code,message]=errors[kind];super(message);this.status=status;this.code=code;}
}

const logicalId = (value: unknown): value is string => typeof value==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(value);
export function parseBadResponse(raw: Uint8Array): BadResponseInput {
 try {
  const v=parseP3Json(raw,BAD_RESPONSE_LIMITS.bodyBytes,true);
  if(deviceExact(v,['kind','imageId'])&&v.kind==='image'&&isPartitionId(v.imageId))return {kind:v.kind,imageId:v.imageId};
  if(deviceExact(v,['kind','conversationId','messageId'])&&v.kind==='reply'&&logicalId(v.conversationId)&&logicalId(v.messageId))
   return {kind:v.kind,conversationId:v.conversationId,messageId:v.messageId};
 }catch{/* Fixed invalid-shape refusal */}
 throw new BadResponseError('invalid');
}

export type PromptFilterRecord = {account: ContentPrincipal; on: boolean; revision: number};
export type BadResponseRecord = {reportId: string; account: RegisteredPrincipal; kind: BadResponseInput['kind']; itemHash: string; at: number};
const positive = (v: unknown): v is number => deviceCount(v)&&v>0;
export function parsePromptFilters(input:unknown,accounts:ReadonlySet<string>):PromptFilterRecord[] {
 if(!Array.isArray(input)||!input.length||input.length>accounts.size)throw Error('prompt filters');
 const seen=new Set();
 return input.map(v=>{
  if(!deviceExact(v,['account','on','revision'])||(v.account!=='studio'&&!isRegisteredPrincipal(v.account))||!accounts.has(v.account)
    ||seen.has(v.account)||typeof v.on!=='boolean'||!positive(v.revision))throw Error('prompt filter record');
  seen.add(v.account);return {account:v.account,on:v.on,revision:v.revision};
 });
}
export function parseBadResponses(input:unknown,accounts:ReadonlySet<string>):BadResponseRecord[] {
 if(!Array.isArray(input)||!input.length||input.length>BAD_RESPONSE_LIMITS.all)throw Error('bad responses');
 const ids=new Set(),items=new Set(),counts=new Map<string,number>();
 return input.map(v=>{
  if(!deviceExact(v,['reportId','account','kind','itemHash','at'])||!isPartitionId(v.reportId)||ids.has(v.reportId)||!isRegisteredPrincipal(v.account)
    ||!accounts.has(v.account)||(v.kind!=='image'&&v.kind!=='reply')||!deviceDigest(v.itemHash)||!positive(v.at)||v.at>8.64e15)throw Error('bad response record');
  const key=v.account+':'+v.kind+':'+v.itemHash,count=(counts.get(v.account)??0)+1;
  if(items.has(key)||count>BAD_RESPONSE_LIMITS.byAccount)throw Error('bad response capacity');
  counts.set(v.account,count);ids.add(v.reportId);items.add(key);
  return {reportId:v.reportId,account:v.account,kind:v.kind,itemHash:v.itemHash,at:v.at};
 });
}
