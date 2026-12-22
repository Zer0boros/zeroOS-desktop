export interface SpeechCapability { available:boolean; offline:boolean; providerId:string|null; locale:string; microphone:string; speech:string; reason?:string }
export interface SpeechTranscript {captureId:string;text:string;language:string;providerId:string;warnings:string[]}
export interface SpeechPartial {captureId:string;text:string;sequence:number}
export function speechPartial(value:unknown):SpeechPartial|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const p=value as Record<string,unknown>;
  return typeof p.captureId==='string'&&typeof p.text==='string'&&p.text.length<=8192&&Number.isSafeInteger(p.sequence)&&(p.sequence as number)>0?{captureId:p.captureId,text:p.text,sequence:p.sequence as number}:null;
}
export interface SpeechCapture {captureId:string;ready:Promise<void>;finish():Promise<SpeechTranscript>;cancel():Promise<{captureId:string;cancelled:true}>}
export interface SpeechToTextProvider {capabilities():Promise<SpeechCapability>;begin(options:{captureId:string;locale:string}):SpeechCapture}
type Message={action:'capabilities'}|{action:'begin';captureId:string;locale:string}|{action:'finish'|'cancel';captureId:string};
export type SpeechTransport=(message:Message)=>Promise<unknown>;
function transport():SpeechTransport|null {
  if(typeof window==='undefined')return null;
  const handler=(window as unknown as {webkit?:{messageHandlers?:{zer0Dictation?:{postMessage:SpeechTransport}}}}).webkit?.messageHandlers?.zer0Dictation;
  return handler?message=>handler.postMessage(message):null;
}
const record=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Local dictation response unavailable.');return v as Record<string,unknown>;};
const unavailable:SpeechCapability={available:false,offline:false,providerId:null,locale:'en-US',microphone:'unavailable',speech:'unavailable',reason:'Local dictation requires the native ZER0 provider.'};
/** Only this replaceable text-input provider sees the narrow native bridge. No browser speech fallback. */
export class NativeSpeechToTextProvider implements SpeechToTextProvider {
  constructor(private readonly send:SpeechTransport|null=transport()){}
  async capabilities():Promise<SpeechCapability>{
    if(!this.send)return unavailable;
    const c=record(await this.send({action:'capabilities'}));
    const permissions=['authorized','notDetermined','denied','restricted','unavailable'];
    if(typeof c.available!=='boolean'||typeof c.offline!=='boolean'||c.providerId!=='apple-speech-on-device'||c.locale!=='en-US'||!permissions.includes(String(c.microphone))||!permissions.includes(String(c.speech))||c.available&&!c.offline||c.reason!==undefined&&typeof c.reason!=='string')throw new Error('Local offline capability could not be verified.');
    return {available:c.available,offline:c.offline,providerId:c.providerId,locale:c.locale,microphone:String(c.microphone),speech:String(c.speech),...(typeof c.reason==='string'?{reason:c.reason}:{})};
  }
  begin({captureId,locale}:{captureId:string;locale:string}):SpeechCapture{
    if(!this.send||locale!=='en-US'||!/^dc_[a-f0-9-]{36}$/i.test(captureId))throw new Error('Native local dictation unavailable.');
    const send=this.send;
    const ready=send({action:'begin',captureId,locale}).then(value=>{const r=record(value);if(r.captureId!==captureId||r.recording!==true)throw new Error('Capture start was not confirmed.');});
    return {captureId,ready,finish:async()=>{
      const r=record(await send({action:'finish',captureId}));
      if(r.captureId!==captureId||r.providerId!=='apple-speech-on-device'||r.language!==locale||typeof r.text!=='string'||r.text.length>8192||!Array.isArray(r.warnings)||!r.warnings.every(w=>typeof w==='string'&&w.length<=1024))throw new Error('Transcript identity or content unavailable.');
      return {captureId,text:r.text,language:locale,providerId:r.providerId,warnings:r.warnings as string[]};
    },cancel:async()=>{const r=record(await send({action:'cancel',captureId}));if(r.captureId!==captureId||r.cancelled!==true)throw new Error('Capture cancellation not confirmed.');return {captureId,cancelled:true};}};
  }
}
