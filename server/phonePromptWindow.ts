/**
 * better-chats-1 (3): the phone path's adapter for SetupScriptEngineer's buildPhoneHistoryWindow.
 * The prompt (never storage) is cut to the newest whole messages that fit PHONE_HISTORY_BUDGET_TOKENS, with the
 * Option B summary reserve (PHONE_SUMMARY_RESERVE_TOKENS, module default). Runs before the model is loaded, so the
 * 200k-character checks (Knowledge room, Recall room, mlxRuntime input) all see the trimmed window.
 * Token counts are a conservative character estimate, not a model call: the runtime's real count needs the worker
 * (one IPC per candidate), and mlxRuntime still checks the real count against the context window afterwards.
 */
import {buildPhoneHistoryWindow,PhoneHistoryTooLarge,type PhoneHistoryMessage,type PhoneHistoryWindow} from './phoneHistoryWindow.js';
export {PhoneHistoryTooLarge};
export const PHONE_HISTORY_BUDGET_TOKENS=16000;
/** Per message template overhead (role markers, separators) in tokens. */
const MESSAGE_OVERHEAD_TOKENS=8;
/** Conservative tokens for `text`: ASCII 1 per 3 chars, other BMP letters 1 per char, CJK/Hangul/kana 1.5 per
 *  char, astral code points (emoji and rare CJK) 3 each. Over-counts English (~4 chars/token) on purpose. */
export function conservativeTokenCount(text:string):number{
 let ascii=0,other=0,cjk=0,astral=0;
 for(const ch of text){const c=ch.codePointAt(0)!;
  if(c<0x80)ascii++;else if(c>0xffff)astral++;
  else if((c>=0x3040&&c<=0x30ff)||(c>=0x3400&&c<=0x4dbf)||(c>=0x4e00&&c<=0x9fff)||(c>=0xac00&&c<=0xd7af)||(c>=0x1100&&c<=0x11ff)||(c>=0x3130&&c<=0x318f)||(c>=0xf900&&c<=0xfaff)||(c>=0xff00&&c<=0xffef)||(c>=0x3000&&c<=0x303f))cjk++;
  else other++;}
 return Math.ceil(ascii/3+other+cjk*1.5+astral*3)+MESSAGE_OVERHEAD_TOKENS;
}
type Turn={role:string;content:string;id?:string;createdAt?:unknown};
function inputOf(full:readonly Turn[],last:string):PhoneHistoryMessage[]{
 return full.map((m,i)=>({role:m.role as 'user'|'assistant',content:i===full.length-1?last:m.content,...(typeof m.id==='string'&&m.id?{id:m.id}:{})}));
}
/** Window `full` (oldest first, last = the new user turn) using the first of `lastCandidates` (richest first: with
 *  Recall and Knowledge, then without Recall, then bare) whose newest turn fits. Throws PhoneHistoryTooLarge when
 *  none fits (the bare message alone is over budget). */
export function windowPhonePrompt(full:readonly Turn[],lastCandidates:readonly string[],reserveTokens=0):PhoneHistoryWindow&{candidate:number}{
 let refused:unknown;
 // server-fix-1120: reserveTokens is the separate Recall system block's share of the same 16k budget.
 if(!(Number.isSafeInteger(reserveTokens)&&reserveTokens>=0&&reserveTokens<PHONE_HISTORY_BUDGET_TOKENS))throw new PhoneHistoryTooLarge(reserveTokens,PHONE_HISTORY_BUDGET_TOKENS);
 for(const [candidate,last] of lastCandidates.entries()){
  try{return {...buildPhoneHistoryWindow({messages:inputOf(full,last),budgetTokens:PHONE_HISTORY_BUDGET_TOKENS-reserveTokens,countTokens:conservativeTokenCount}),candidate};}
  catch(error){if(!(error instanceof PhoneHistoryTooLarge))throw error;refused=error;}
 }
 throw refused??new PhoneHistoryTooLarge(0,PHONE_HISTORY_BUDGET_TOKENS);
}
/** The kept raw messages (no summary folded in), for the Knowledge and Recall room checks. */
export function keptRawMessages<T extends Turn>(full:readonly T[],window:PhoneHistoryWindow):T[]{
 const ids=new Set(window.includedTurnIds);
 return full.filter((m,i)=>ids.has(typeof m.id==='string'&&m.id?m.id:`idx:${i}`)).map(m=>({...m}));
}
/** Characters of the history the phone path actually sends for the bare newest turn (the kept raw messages, as
 *  withPersonalRecall and Knowledge measure them). Audit N-4: the Recall room is sized against this, not the whole
 *  stored chat. When even the bare turn does not fit, the whole chat (the request is refused later anyway). */
export function phoneWindowChars(full:readonly Turn[]):number{
 const all=full.reduce((n,m)=>n+m.content.length,0);
 try{return keptRawMessages(full,windowPhonePrompt(full,[full.at(-1)?.content??''])).reduce((n,m)=>n+m.content.length,0);}
 catch(error){if(error instanceof PhoneHistoryTooLarge)return all;throw error;}
}
/** Phone personal text: window first (bare) so Knowledge sees the trimmed history, then window again with the
 *  augmented newest turn, dropping Recall and then Knowledge before refusing.
 *  server-fix-1120: Recall is a separate leading system message (withPersonalRecall), never part of the user's turn;
 *  its size is reserved from the same 16k budget, and it is the first thing dropped when the window cannot hold it. */
export function phoneWindowedPersonalText<T extends {role:string;content:string},R>(full:readonly Turn[],withRecall:(turns:T[])=>T[],personalText:(messages:T[],typing?:boolean)=>Promise<R>){
 const bare=full.at(-1)?.content??'';
 const first=windowPhonePrompt(full,[bare]);
 return {messages:keptRawMessages(full,first).map(m=>({role:m.role,content:m.content})) as T[],personalText:(turns:T[],typing?:boolean)=>{
  const knowledge=turns.at(-1)?.content??bare,recalled=withRecall(turns),system=recalled[0]?.role==='system'?recalled[0]:undefined;
  if(system){
   try{const w=windowPhonePrompt(full,[knowledge],conservativeTokenCount(system.content));return personalText([{role:'system',content:system.content},...w.messages] as T[],typing);}
   catch(error){if(!(error instanceof PhoneHistoryTooLarge))throw error;}
  }
  const w=windowPhonePrompt(full,[...new Set([knowledge,bare])]);
  return personalText(w.messages as T[],typing);
 }};
}
