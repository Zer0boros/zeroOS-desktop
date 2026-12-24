import type {FirstRunResult, ModelLibraryAction, ModelLibraryView, OmlxInstallationStatus} from '../../../shared/contracts/modelLibrary';
import type {ModelTesterView} from '../../../shared/contracts/modelTester';
import type {RuntimeComponent, RuntimePrerequisite, RuntimeReleaseCheck} from '../../../shared/contracts/runtimePrerequisites';
import {boundedJsonRead} from './boundedJsonRead';

const endpoint='http://127.0.0.1:8787/model-library';
export class ModelLibraryRequestError extends Error {}

export type TesterAction={action:'start';modelIds:string[]}|{action:'stop';runId:string};

async function request<View>(suffix:string, action?:object, timeoutMs=15_000, signal?:AbortSignal):Promise<View>{
  const {response,body}=await boundedJsonRead<{ok?:boolean;data:View;error?:{message?:string}}>(endpoint+suffix,{
    method:action?'POST':'GET',
    credentials:'include',
    cache:'no-store',
    redirect:'error',
    ...(action?{headers:{'Content-Type':'application/json'},body:JSON.stringify(action)}:{}),
  },{timeoutMs,signal},'Local Models request');
  if(!response.ok||body.ok===false){
    const message=body.error?.message;
    if(response.status===409&&typeof message==='string'&&/^[^\\/\x00-\x1f\x7f]{1,240}$/.test(message)){
      throw new ModelLibraryRequestError(message);
    }
    throw Error('The request could not be confirmed.');
  }
  return body.data;
}

// A model-library receipt invalidates the shell's previous readiness observation.
type ModelChangeListener = (chatCleared: boolean) => void;
const modelChangeListeners = new Set<ModelChangeListener>();
let latestMutation = 0;
export function subscribeModelChanges(listener: ModelChangeListener) {
  modelChangeListeners.add(listener);
  return () => { modelChangeListeners.delete(listener); };
}
function notifyModelChange(clearedFor?: ReadonlySet<ModelChangeListener>) {
  for (const listener of modelChangeListeners) listener(clearedFor?.has(listener) ?? false);
}
async function observedOffer(result: Promise<FirstRunResult>) {
  const confirmed = await result;
  if (confirmed.state === 'saved') {
    latestMutation++;
    notifyModelChange();
  }
  return confirmed;
}

export const modelLibraryApi={
  offer:(choice?:{chatId:string;codingId:string|null},signal?:AbortSignal)=>observedOffer(request<FirstRunResult>('',{action:'offer',...choice},120_000,signal)),
  confirm:(offerId:string,digest:string)=>observedOffer(request<FirstRunResult>('',{action:'confirm-offer',offerId,digest},120_000)),
  read:()=>request<ModelLibraryView>(''),
  readOmlxStatus:()=>request<OmlxInstallationStatus>('?status=omlx',undefined,110_000),
  readPrerequisite:(component:RuntimeComponent,signal?:AbortSignal)=>request<RuntimePrerequisite>(`?prerequisite=${component}`,undefined,component==='omlx'?110_000:15_000,signal),
  checkPrerequisite:(component:RuntimeComponent,signal?:AbortSignal)=>request<RuntimeReleaseCheck>(`?check-prerequisite=${component}`,undefined,component==='omlx'?110_000:15_000,signal),
  async update(action: ModelLibraryAction) {
    // A late receipt may trigger a refresh, but cannot clear a newer view's selection.
    const observers = new Set(modelChangeListeners);
    const mutation = action.action === 'auto-pick' ? undefined : ++latestMutation;
    const view = await request<ModelLibraryView>('',action,action.action==='choose-folder'?150_000:['approve','approve-local-image','assign'].includes(action.action)?120_000:15_000);
    if (mutation !== undefined) {
      notifyModelChange(mutation === latestMutation && view.assignments?.chat === null ? observers : undefined);
    }
    return view;
  },
  readTester:()=>request<ModelTesterView>('/tester'),
  async updateTester(action:TesterAction){
    await request<unknown>('/tester',action);
    return this.readTester();
  },
};
