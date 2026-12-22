/**
 * better-chats-1 (4), the Owner's decision t705u: a per-chat word limit on stored conversations.
 * Pure and shared (server and clients count the same way). A word is a whitespace-separated run; inside a run,
 * every CJK ideograph, Hangul syllable/jamo and kana character counts as one word on its own (those scripts do not
 * put spaces between words), and each remaining non-CJK stretch counts once.
 */
export const CHAT_WORD_LIMIT=200000;
export const CHAT_WORD_WARN=180000;
export type ChatLimitState='ok'|'warn'|'reached';
export type ChatWordInfo=Readonly<{wordCount:number;wordLimit:number;wordWarnAt:number;limitState:ChatLimitState}>;
/** CJK Unified (+Ext A, compatibility), Hiragana, Katakana (+phonetic ext., half-width), Hangul syllables and jamo. */
const CJK=/[\u1100-\u11ff\u3040-\u309f\u30a0-\u30ff\u3130-\u318f\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7af\ud7b0-\ud7ff\uf900-\ufaff\uff66-\uff9f]|[\u{20000}-\u{3134f}]/u;
export function countWords(text:string):number{
 let words=0;
 for(const run of text.split(/\s+/u)){
  if(!run)continue;
  let inOther=false;
  for(const ch of run){
   if(CJK.test(ch)){words++;inOther=false;}
   else if(!inOther){words++;inOther=true;}
  }
 }
 return words;
}
export function chatLimitState(wordCount:number):ChatLimitState{return wordCount>=CHAT_WORD_LIMIT?'reached':wordCount>=CHAT_WORD_WARN?'warn':'ok';}
/** Words of a stored conversation: every message's text (user and assistant). */
export function chatWordInfo(messages:ReadonlyArray<{content?:unknown}>):ChatWordInfo{
 const wordCount=messages.reduce((n,m)=>n+(typeof m.content==='string'?countWords(m.content):0),0);
 return Object.freeze({wordCount,wordLimit:CHAT_WORD_LIMIT,wordWarnAt:CHAT_WORD_WARN,limitState:chatLimitState(wordCount)});
}
export const CHAT_LIMIT_REACHED='CHAT_LIMIT_REACHED';
export const CHAT_LIMIT_REACHED_COPY='This chat has reached its 200,000-word limit. Start a new chat to keep going.';
