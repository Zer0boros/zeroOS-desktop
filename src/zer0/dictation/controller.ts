import {NativeSpeechToTextProvider,speechPartial,type SpeechCapability,type SpeechCapture,type SpeechTranscript,type SpeechToTextProvider} from './provider';
import type {NavigationController,NavigationState} from '../state/presentation';
export interface DictationState {phase:'unavailable'|'idle'|'permission-needed'|'recording'|'processing'|'complete'|'error';capability:SpeechCapability|null;message:string;displaced:SpeechTranscript|null;insertion:{revision:number;caret:number}|null;provisional?:{draft:string;text:string}|null;capturing?:boolean}
const identity=(s:NavigationState)=>JSON.stringify([s.selection,s.localChatRevision,s.screen]);
type Active={capture:SpeechCapture;identity:string;revision:number;selectionRevision:number;draft:string;start:number;end:number;serial:number;finishing:boolean;ready:boolean;partialSequence:number;previewed:boolean};
/** Input-only owner. Draft revisions and capture generations are presentation guards, never caller authority. */
export class DictationController {
  private state:DictationState={phase:'unavailable',capability:null,message:'Checking local dictation capability…',displaced:null,insertion:null,provisional:null,capturing:false};
  private listeners=new Set<()=>void>();private unsubscribe:(()=>void)|null=null;private active:Active|null=null;private serial=0;private capabilityVersion=0;
  private timer:ReturnType<typeof setTimeout>|null=null;
  private selectionRevision=0;private selection={start:0,end:0};private selectionSource:(()=>{start:number;end:number}|null)|null=null;
  setSelectionSource(source:(()=>{start:number;end:number}|null)|null){this.selectionSource=source;}
  observeInsertionSelection(start:number,end:number){if(start!==this.selection.start||end!==this.selection.end){this.selection={start,end};this.selectionRevision++;}}
  private clearTimer(){if(this.timer)clearTimeout(this.timer);this.timer=null;}
  constructor(private readonly navigation:NavigationController,private readonly provider:SpeechToTextProvider=new NativeSpeechToTextProvider(),private readonly captureId=()=>`dc_${crypto.randomUUID()}`){}
  getSnapshot=()=>this.state;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  private update(patch:Partial<DictationState>){this.state={...this.state,...patch};this.listeners.forEach(l=>l());}
  attach=()=>{if(this.unsubscribe)return;this.unsubscribe=this.navigation.subscribe(()=>{if(this.active){if(identity(this.navigation.getSnapshot())!==this.active.identity)void this.cancel('Chat or Project changed. Capture cancelled.');else if(this.navigation.getDraftRevision()!==this.active.revision&&this.state.provisional)this.update({provisional:null});}});};
  dispose=()=>{this.unsubscribe?.();this.unsubscribe=null;this.capabilityVersion++;void this.cancel('Dictation view closed.');};
  async refreshCapabilities(){const version=++this.capabilityVersion;try{const capability=await this.provider.capabilities();if(version!==this.capabilityVersion)return;
    const ready=capability.available&&capability.offline,permission=capability.microphone==='notDetermined'||capability.speech==='notDetermined';
    this.update({capability,...(!this.active&&this.state.phase!=='processing'?{phase:ready?permission?'permission-needed' as const:'idle' as const:'unavailable' as const,message:capability.reason??(permission?'Permission needed. Click microphone to request normal macOS consent.':'Click microphone to dictate locally.')}:{})});
  }catch{if(version===this.capabilityVersion)this.update({capability:null,...(!this.active?{phase:'unavailable',message:'Local dictation capability unavailable. Refresh status.'}:{})});}}
  begin(start:number,end:number){
    if(this.active||this.state.phase==='processing'||!this.state.capability?.available||!this.state.capability.offline)return;
    const nav=this.navigation.getSnapshot(),serial=++this.serial;
    this.observeInsertionSelection(start,end);
    try{const capture=this.provider.begin({captureId:this.captureId(),locale:this.state.capability.locale});
      const active:Active={capture,identity:identity(nav),revision:this.navigation.getDraftRevision(),selectionRevision:this.selectionRevision,draft:nav.draft,start:Math.max(0,Math.min(start,nav.draft.length)),end:Math.max(0,Math.min(start,nav.draft.length)),serial,finishing:false,ready:false,partialSequence:0,previewed:false};this.active=active;
      const permissions=this.state.capability.microphone==='notDetermined'||this.state.capability.speech==='notDetermined';
      this.update({phase:permissions?'permission-needed':'recording',message:permissions?'Requesting macOS microphone/speech consent. If capture is cancelled, click again after approval.':'Recording locally · live text is provisional · click to finish · Escape cancels',insertion:null,provisional:null,capturing:true});
      void capture.ready.then(()=>{if(this.active===active&&!active.finishing){active.ready=true;this.update({phase:'recording',message:'Recording locally · live text is provisional · click to finish · Escape cancels'});this.timer=setTimeout(()=>void this.cancel('60-second local capture limit reached. Click again for another segment.'),60000);void this.refreshCapabilities();}},error=>{if(this.active===active&&!active.finishing){this.active=null;this.clearTimer();this.update({phase:'error',capturing:false,provisional:null,message:error instanceof Error?error.message:'Local capture could not start.'});}});
    }catch(error){this.update({phase:'error',message:error instanceof Error?error.message:'Local capture unavailable.'});}
  }
  toggle(start:number,end:number){
    if(this.active){if(!this.active.finishing){if(this.active.ready)void this.finish();else void this.cancel('Capture cancelled before microphone was ready. Click again after permission settles.');}}
    else if(this.state.phase!=='processing')this.begin(start,end);
  }
  receivePartial(value:unknown){
    const partial=speechPartial(value),active=this.active;
    if(!partial||!active||partial.captureId!==active.capture.captureId||partial.sequence<=active.partialSequence)return;
    active.partialSequence=partial.sequence;
    if(identity(this.navigation.getSnapshot())!==active.identity||this.navigation.getDraftRevision()!==active.revision||this.selectionRevision!==active.selectionRevision)return;
    active.previewed=true;
    this.update({provisional:{text:partial.text,draft:active.draft.slice(0,active.start)+partial.text+active.draft.slice(active.end)}});
  }
  async finish(){const active=this.active;if(!active||active.finishing)return;this.clearTimer();active.finishing=true;this.update({phase:'processing',message:'Processing speech locally…'});
    try{const transcript=await active.capture.finish();if(this.active!==active||active.serial!==this.serial)return;
      if(transcript.captureId!==active.capture.captureId)throw new Error('Transcript identity unavailable.');
      this.active=null;this.update({provisional:null,capturing:false});
      const selected=this.selectionSource?.();if(selected&&!active.previewed)this.observeInsertionSelection(selected.start,selected.end);
      if(identity(this.navigation.getSnapshot())!==active.identity||this.navigation.getDraftRevision()!==active.revision||this.selectionRevision!==active.selectionRevision){this.update({phase:'complete',message:'Draft or insertion selection changed. Transcript retained for explicit placement.',displaced:transcript});return;}
      this.insert(transcript,active.start,active.end);
    }catch(error){if(this.active===active){this.active=null;this.update({phase:'error',capturing:false,provisional:null,message:error instanceof Error?error.message:'Local recognition unavailable.'});}}
  }
  async cancel(reason='Capture cancelled.'){const active=this.active;if(!active)return;this.clearTimer();this.active=null;++this.serial;this.update({phase:'processing',capturing:false,provisional:null,message:'Cancelling audio capture…'});
    const serial=this.serial;
    try{await active.capture.cancel();if(this.serial!==serial)return;this.update({phase:'idle',message:reason});}catch{if(this.serial!==serial)return;this.update({phase:'error',message:'Capture cancellation not confirmed. Close the native window to retire input.'});}
  }
  private insert(transcript:SpeechTranscript,start:number,end:number){const draft=this.navigation.getSnapshot().draft;
      if(!transcript.text.trim()){this.update({phase:'complete',message:'No speech transcript returned. Draft unchanged.'});return;}
      const a=Math.max(0,Math.min(start,draft.length)),b=Math.max(a,Math.min(end,draft.length));this.navigation.setDraft(draft.slice(0,a)+transcript.text+draft.slice(b));
      this.update({phase:'complete',message:'Transcript inserted. Edit it, then press Send explicitly.',displaced:null,insertion:{revision:this.navigation.getDraftRevision(),caret:a+transcript.text.length}});
    }
  placeTranscript(start:number,end:number){const transcript=this.state.displaced;if(!transcript||this.active||this.state.phase==='processing')return;this.insert(transcript,start,end);}
  discardTranscript=()=>this.update({displaced:null,message:'Retained unsent transcript discarded.'});
  captureEnded(id:unknown){if(typeof id==='string'&&this.active?.capture.captureId===id)void this.finish();}
}
