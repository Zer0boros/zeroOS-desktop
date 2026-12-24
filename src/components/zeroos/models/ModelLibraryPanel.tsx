import {useCallback,useEffect,useId,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {LOCAL_IMAGE,MODEL_ROLES,type ModelEntryView,type ModelLibraryAction,type ModelLibraryView,type MediaRole,type ModelRole,type OmlxInstallationStatus} from '../../../../shared/contracts/modelLibrary';
import {MODEL_TESTER_STOP_UNCONFIRMED, type ModelTesterView} from '../../../../shared/contracts/modelTester';
import {modelLibraryApi,ModelLibraryRequestError,type TesterAction} from '@/lib/zeroos/modelLibraryApi';
import {Button} from '@/components/ui/button';
import {Panel} from '../primitives';

const roleLabels:Record<ModelRole|MediaRole,string>={chat:'Chat',coding:'Coding',research:'Research',vision:'Vision',image:'Imagine'};
const confirmation={
  'choose-folder':'The folder could not be added.',
  'remove-folder':'The folder could not be removed.',
  approve:'The model could not be approved.',
  'approve-local-image':'Check that only the transformer weights differ from the original 4-bit package.',
  remove:'Model removal could not be confirmed.',
  assign:'The assignment could not be saved.',
  'auto-pick':'The automatic choice setting could not be saved.',
} as const;
const selectClass='zero-action-row min-h-10 w-full min-w-0 rounded-md border border-border bg-panel px-3 py-2 text-sm text-fg disabled:text-muted';
const size=(value:number)=>`${new Intl.NumberFormat('en',{maximumFractionDigits:2}).format(value/1_000_000_000)} GB`;

export function modelAvailabilityText(model:ModelEntryView){
  if(model.availability==='disconnected')return 'Not available — drive disconnected';
  if(model.approvalVolumeChanged)return 'Storage refreshed · model files verified';
  if(model.availability==='changed')return model.reapprovalAvailable ? 'The model folder or its contents changed' : 'Model files could not be verified';
  if(model.availability==='unsupported' && model.architecture==='Image generation pipeline')return 'Image files found · no image loader assigned';
  if(model.availability==='unsupported')return 'Unsupported format';
  if(model.fit==='too-large')return 'Too big for this computer';
  if(model.fit==='unknown')return 'Memory fit unknown';
  if(model.verifyOnLoad)return 'Files will be verified before use';
  return 'Fits in memory';
}

export function canUseLibraryModel(model:ModelEntryView){
  return model.availability==='available'&&model.fit==='fits';
}

function ModelDetails({model}:{model:ModelEntryView}){
  const facts=[
    model.architecture,
    model.parameters?`${new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(model.parameters)} parameters`:null,
    model.quantizationBits?`${model.quantizationBits}-bit`:null,
    model.sizeBytes?size(model.sizeBytes):null,
    model.contextTokens?`${model.contextTokens.toLocaleString('en')} tokens`:null,
    model.memoryBytes?`About ${size(model.memoryBytes)} of memory`:null,
  ].filter(Boolean);
  return <>
    <p className="break-words text-sm font-medium">{model.name}</p>
    {facts.length>0&&<p className="mt-1 break-words text-xs text-muted">{facts.join(' · ')}</p>}
    <p className="mt-1 text-xs text-muted">{modelAvailabilityText(model)}</p>
    {model.availability==='available' && <p className="mt-1 text-xs text-muted">{
      model.mediaRole==='vision' ? 'Verified Vision profile for picture attachments'
        : model.mediaRole==='image' ? model.localTransformerOffer
          ? 'Choose Approve for the original model. For a fine-tune, only the weights in the two transformer files can differ.'
          : model.architecture === LOCAL_IMAGE ? 'Local Imagine fine-tune · experimental. If you change the weights, remove approval and approve the fine-tune again.'
          : model.approved ? 'Approved Imagine model' : 'Imagine candidate · files checked on approval'
        : 'No verified Vision profile or Imagine profile for these files.'
    }</p>}
  </>;
}

function Section({title,children}:{title:string;children:ReactNode}){
  return <section className="border-t border-border pt-5">
    <h3 className="mb-3 text-sm font-semibold">{title}</h3>
    {children}
  </section>;
}

type SettingsProps = {
  view: ModelLibraryView;
  busy: boolean;
  onAction: (action: ModelLibraryAction) => void;
};

export function modelReapprovalLabel(model:ModelEntryView){
  return model.approvalVolumeChanged ? 'Renew approval' : 'Approve again';
}

function reapprovalHint(model:ModelEntryView){
  if(model.approvalVolumeChanged && model.mediaRole==='image')return 'Choose Renew approval, then select it for Imagine in Default models.';
  if(model.mediaRole==='image')return 'If you trust this model, approve it again. Then select it for Imagine in Default models.';
  if(model.approvalVolumeChanged)return 'After approval, select this model again for the roles and chats that should use it.';
  return 'If you trust this model, approve it again. Then select it in Default models or in your Coding chat.';
}

function ModelLibrarySources({view,busy,onAction}:SettingsProps){
  const approved=view.models.filter(model=>model.approved);
  const unapproved=view.models.filter(model=>!model.approved);
  const chosenFolders=view.folders.filter(folder=>!folder.builtIn);
  const unavailableLocal=new Map(chosenFolders.filter(folder=>!folder.external&&!folder.available).map(folder=>[folder.id,folder.name]));
  const helpId=useId();
  return <>
    <Section title="Model folders">
      {chosenFolders.length>0&&<ul className="mb-3 space-y-2" aria-label="Model folders">
        {chosenFolders.map(folder=><li className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm" key={folder.id}>
          <span className="min-w-0 break-words">{folder.name}{!folder.available&&<span className="ml-2 text-xs text-muted">
            {folder.external?'Drive disconnected':'Not available'}
          </span>}
          {folder.available&&!folder.external&&folder.recheckAfterRestart&&<span className="mt-1 block max-w-prose text-xs text-muted">
            You may need to choose this folder again after restarting your Mac.
          </span>}
          {unavailableLocal.has(folder.id)&&<span id={`${helpId}-${folder.id}`} className="mt-1 block max-w-prose text-xs text-muted">
            Restore the original folder and choose Refresh models. If it stays unavailable, use Remove, then Choose folder… to add it again. Approve and select the models again.
            <strong className="mt-1 block font-medium text-fg">Removing this folder keeps your files. It clears all model approvals, defaults and Coding chat choices for this folder.</strong>
          </span>}</span>
          <Button type="button" variant="ghost" size="sm" aria-label={`Remove model folder ${folder.name}`} disabled={busy}
            aria-describedby={unavailableLocal.has(folder.id)?`${helpId}-${folder.id}`:undefined}
            onClick={()=>onAction({action:'remove-folder',folderId:folder.id})}>Remove</Button>
        </li>)}
      </ul>}
      {chosenFolders.some(folder=>folder.external)&&<p className="mb-3 text-xs text-muted">Models on external drives can take longer to load.</p>}
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>onAction({action:'choose-folder'})}>Choose folder…</Button>
    </Section>
    <Section title="Approved models">
      {approved.length?<ul className="divide-y divide-border">
        {approved.map(model=><li className="flex flex-wrap items-start justify-between gap-3 py-3" key={model.id}>
          <div className="min-w-0"><ModelDetails model={model}/>
            {model.availability==='changed'&&<p className="mt-1 text-xs text-muted">{model.reapprovalAvailable
              ? reapprovalHint(model)
              : model.architecture === LOCAL_IMAGE
              ? 'To use changed weights, remove approval and choose Approve fine-tune again.'
              : unavailableLocal.has(model.folderId) ? `See ${unavailableLocal.get(model.folderId)} in Model folders.`
              : 'Check the model folder, then choose Refresh models.'}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {model.reapprovalAvailable&&<Button type="button" variant="outline" size="sm" aria-label={`${modelReapprovalLabel(model)} for ${model.name}`} disabled={busy}
              onClick={()=>onAction({action:'approve',modelId:model.id})}>{modelReapprovalLabel(model)}</Button>}
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove approval for ${model.name}`} disabled={busy}
              onClick={()=>onAction({action:'remove',modelId:model.id})}>Remove approval</Button>
          </div>
        </li>)}
      </ul>:<p className="text-sm text-muted">No models approved through this library.</p>}
    </Section>
    <Section title="Models found on this computer">
      {unapproved.length?<ul className="divide-y divide-border">
        {unapproved.map(model=><li className="flex flex-wrap items-start justify-between gap-3 py-3" key={model.id}>
          <div className="min-w-0"><ModelDetails model={model}/></div>
          {model.availability==='available'&&<Button type="button" variant="outline" size="sm" aria-label={`Approve ${model.name}`} disabled={busy}
            onClick={()=>onAction({action:'approve',modelId:model.id})}>Approve</Button>}
          {model.availability==='available' && model.localTransformerOffer &&
            <Button type="button" variant="outline" size="sm" aria-label={`Approve fine-tune for ${model.name}`} disabled={busy}
              onClick={()=>onAction({action:'approve-local-image',modelId:model.id,offer:model.localTransformerOffer!})}>Approve fine-tune</Button>}
        </li>)}
      </ul>:<p className="text-sm text-muted">{approved.length?'All discovered models are approved.':'Choose a model folder to get started.'}</p>}
    </Section>
  </>;
}

function modelChoiceHint(role:ModelRole|MediaRole,view:ModelLibraryView,eligible:ModelEntryView[],pending:ModelEntryView[]){
  if(role==='chat' && pending.some(model=>model.mediaRole!=='image')){
    return 'To add a Chat model, choose Approve under “Models found on this computer”.';
  }
  if(role!=='vision' && role!=='image')return null;
  if(!view.mediaSetupAvailable)return 'This installation could not confirm the workspace for saving media choices.';
  if(pending.some(model=>model.mediaRole===role)){
    return role==='vision' ? 'To add a Vision model, choose Approve under “Models found on this computer”.'
      : 'To add an Imagine model, choose Approve under “Models found on this computer”.';
  }
  if(!eligible.length)return 'Choose a compatible folder in “Model folders”, then approve the model.';
  return role==='vision' ? 'Understands pictures attached to Chat.' : 'Creates images in Imagine.';
}

function ModelDefaultSettings({view,busy,onAction}:SettingsProps){
  const approved=view.models.filter(model=>model.approved);
  const pending=view.models.filter(model=>!model.approved && canUseLibraryModel(model));
  return <Section title="Default models">
    <div className="grid gap-3 sm:grid-cols-3">
      {([...MODEL_ROLES,'vision','image'] as const).map(role=>{
        const media=role==='vision'||role==='image';
        const eligible=approved.filter(model=>media ? model.mediaRole===role || model.id===view.assignments[role] : model.mediaRole!=='image');
        const hint=modelChoiceHint(role,view,eligible,pending);
        return <label className="min-w-0 space-y-1 text-sm" key={role}>
        <span>{roleLabels[role]}</span>
        <select className={selectClass} aria-label={`${roleLabels[role]} default model`} value={view.assignments[role]??''} disabled={busy || (media && !view.mediaSetupAvailable)}
          onChange={event=>onAction({action:'assign',role,modelId:event.currentTarget.value||null,selectionRevision:view.selectionRevision})}>
          <option value="">No model selected</option>
          {eligible.map(model=><option key={model.id} value={model.id} disabled={!canUseLibraryModel(model)}>
            {model.name}{canUseLibraryModel(model)?'':` · ${modelAvailabilityText(model)}`}
          </option>)}
        </select>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
        {media && view.mediaSetupAvailable && <span className="block text-xs text-muted">
          {role==='vision' ? 'Supported weights include Qwen3-VL-2B 4-bit MLX.' : 'Imagine supports FLUX.2 Klein 4B and Z-Image Turbo (4-bit). Experimental options include Klein 4B (8-bit) and 9B (4-bit or 8-bit). The 9B model has separate non-commercial terms. Local 4-bit fine-tunes of Klein 4B and Z-Image Turbo are experimental.'}
        </span>}
      </label>;})}
    </div>
    <label className="mt-4 flex items-start gap-2 text-sm">
      <input className="mt-1" type="checkbox" checked={view.autoPick} disabled={busy}
        onChange={event=>onAction({action:'auto-pick',enabled:event.currentTarget.checked})}/>
      <span>Pick the best model for each coding task automatically
        <span className="mt-1 block text-xs text-muted">Uses the Coding default until a tested model clearly wins.</span>
      </span>
    </label>
  </Section>;
}

export function ModelLibrarySettings(props:SettingsProps){
  return <><ModelLibrarySources {...props}/><ModelDefaultSettings {...props}/></>;
}

type TesterClient=Pick<typeof modelLibraryApi,'readTester'|'updateTester'>;

function testCount(score:ModelTesterView['scores'][number]){
  if(!score.tests)return 'No test receipt';
  return [
    score.tests.status==='did-not-complete'?'Tests didn’t finish':null,
    score.tests.passed?`${score.tests.passed} passed`:null,
    score.tests.failed?`${score.tests.failed} failed`:null,
  ].filter(Boolean).join(' · ')||'0 tests recorded';
}

export function ModelTesterScores({scores}:{scores:ModelTesterView['scores']}){
  if(!scores.length)return <p className="text-sm text-muted">No Model Tester results yet.</p>;
  return <div className="w-full overflow-x-auto">
    <table className="w-full min-w-[620px] text-left text-xs">
      <caption className="sr-only">Coding model scores</caption>
      <thead className="border-b border-border text-muted">
        <tr>{['Model','Coding task','Result','Project tests','Time','Steps'].map(label=><th className="py-2 pr-3 font-medium" scope="col" key={label}>{label}</th>)}</tr>
      </thead>
      <tbody className="divide-y divide-border">
        {scores.map((score,index)=><tr key={`${score.modelId}/${score.fixtureId}/${score.measuredAt}/${index}`}>
          <th scope="row" className="py-2 pr-3 font-medium">{score.modelName}</th>
          <td className="py-2 pr-3">{score.fixtureName}</td>
          <td className="py-2 pr-3">
            {!score.finished?'Didn’t finish':score.passed?'Passed':'Failed'}
            {score.checks.total>0&&<p className="text-muted">{score.checks.passed} of {score.checks.total} independent checks passed</p>}
            {score.error&&<p className="text-muted">{score.error}</p>}
          </td>
          <td className="py-2 pr-3">{testCount(score)}</td>
          <td className="py-2 pr-3 tabular-nums">{(score.timeMs/1000).toFixed(1)} s</td>
          <td className="py-2 pr-3 tabular-nums">{score.steps}</td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function ModelTester({models,client}:{models:ModelEntryView[];client:TesterClient}){
  const [view,setView]=useState<ModelTesterView|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<string[]>([]);
  const operation=useRef(0);
  const readLock=useRef(false);
  const writeLock=useRef(false);
  const approved=models.filter(model=>model.approved&&model.mediaRole!=='image'&&canUseLibraryModel(model));
  const selectedIds=approved.filter(model=>selected.includes(model.id)).map(model=>model.id);
  const running=!!view?.run;
  const recoveryRequired = view?.error === MODEL_TESTER_STOP_UNCONFIRMED || error === MODEL_TESTER_STOP_UNCONFIRMED;
  const read=useCallback(async()=>{
    if(readLock.current||writeLock.current)return;
    readLock.current=true;
    const version=operation.current;
    try{
      const result=await client.readTester();
      if(operation.current===version){setView(result);setError('');}
    }catch{
      if(operation.current===version)setError('Model Tester status is unavailable. Try refreshing.');
    }finally{readLock.current=false;}
  },[client]);
  useEffect(()=>{
    void read();
    if(!running)return;
    const timer=window.setInterval(()=>void read(),1_500);
    return()=>window.clearInterval(timer);
  },[read,running]);
  useEffect(()=>()=>{operation.current+=1;},[]);

  async function update(action:TesterAction){
    if(writeLock.current)return;
    writeLock.current=true;
    const version=++operation.current;
    setBusy(true);
    setError('');
    try{
      const result=await client.updateTester(action);
      if(operation.current===version)setView(result);
    }catch(error){
      if(operation.current===version)setError(error instanceof ModelLibraryRequestError?error.message:
        'The Model Tester action could not be confirmed. Refresh to check its status.');
    }finally{
      writeLock.current=false;
      if(operation.current===version)setBusy(false);
    }
  }

  return <Section title="Model Tester">
    <p className="mb-3 text-sm text-muted">Run the same coding tasks on the models you choose. They run one at a time.</p>
    {approved.length?<fieldset className="mb-3 space-y-2 text-sm" disabled={running||busy||!view||!!error}>
      <legend className="mb-2 text-xs text-muted">Models to test</legend>
      {approved.map(model=><label className="flex items-center gap-2" key={model.id}>
        <input type="checkbox" checked={selected.includes(model.id)}
          onChange={event=>{
            const checked=event.currentTarget.checked;
            setSelected(ids=>checked?[...ids,model.id]:ids.filter(id=>id!==model.id));
          }}/>{model.name}
      </label>)}
    </fieldset>:<p className="mb-3 text-xs text-muted">Approve a model that fits this computer to start testing.</p>}
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" disabled={!view||!!error||recoveryRequired||running||busy||!selectedIds.length}
        onClick={()=>void update({action:'start',modelIds:selectedIds})}>Start tests</Button>
      {view?.run&&<Button type="button" size="sm" variant="outline" disabled={busy||view.run.state==='stopping'}
        onClick={()=>{if(view.run)void update({action:'stop',runId:view.run.id});}}>Stop</Button>}
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={()=>void read()}>Refresh results</Button>
    </div>
    {view?.run&&<p className="mb-3 text-sm text-muted" role="status">{view.run.state==='stopping'?'Stopping tests…':`Testing · ${view.run.completed} of ${view.run.total} finished`}</p>}
    {(error||view?.error)&&<p className="mb-3 text-sm text-danger" role="alert">{error||view?.error}</p>}
    {recoveryRequired && <p className="mb-3 text-sm text-fg">Shut down zeroOS. In Recovery, choose “Review and run recovery”. Start zeroOS when it is off. Finished scores are kept.</p>}
    {view?<ModelTesterScores scores={view.scores}/>:!error&&<p className="text-sm text-muted" role="status">Loading test results…</p>}
  </Section>;
}

type SidebarModels = {
  roles: (view: ModelLibraryView | null) => ReactNode;
  admission: ReactNode;
};

export function ModelLibraryPanel({client=modelLibraryApi,sidebar}:{client?:typeof modelLibraryApi;sidebar?:SidebarModels}){
  const [view,setView]=useState<ModelLibraryView|null>(null);
  const [omlx,setOmlx]=useState<OmlxInstallationStatus|null>(null);
  const [error,setError]=useState('');
  const [pending,setPending]=useState<string|null>(null);
  const operation=useRef(0);
  const active=useRef(false);
  const omlxReading=useRef<object|null>(null);

  const refreshOmlx=useCallback(()=>{
    if(omlxReading.current)return;
    const request={};
    omlxReading.current=request;
    void client.readOmlxStatus().then(status=>{
      if(omlxReading.current===request)setOmlx(status);
    },()=>{
      if(omlxReading.current===request)setOmlx(null);
    }).finally(()=>{
      if(omlxReading.current===request)omlxReading.current=null;
    });
  },[client]);

  const load=useCallback(async(action?:ModelLibraryAction)=>{
    if(active.current)return;
    active.current=true;
    const version=++operation.current;
    setError('');
    setPending(action?.action??'read');
    try{
      const result=await (action?client.update(action):client.read());
      if(operation.current===version)setView(result);
    }catch(error){
      if(operation.current===version)setError(error instanceof ModelLibraryRequestError?error.message:
        action?confirmation[action.action]:'The local model list is unavailable.');
    }finally{
      if(operation.current===version){active.current=false;setPending(null);}
    }
  },[client]);

  useEffect(()=>{
    void load();
    refreshOmlx();
    return()=>{operation.current+=1;active.current=false;omlxReading.current=null;};
  },[load,refreshOmlx]);

  const settings=view?{view,busy:!!pending,onAction:(action:ModelLibraryAction)=>void load(action)}:null;
  const tester=view&&<ModelTester models={view.models} client={client}/>;
  const library=<Panel className={sidebar?"mb-4 min-w-0":"mb-4 max-w-5xl"}>
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">Local model library</h2>
        <p className="mt-1 text-sm text-muted">Approve models already on this computer and choose what they handle.</p>
        {omlx&&<p className="mt-1 text-xs text-muted">
          {omlx.installedVersion===null?'oMLX · Not available on this computer':`oMLX · Installed · ${omlx.installedVersion}`}
        </p>}
      </div>
      <Button type="button" size="sm" variant="outline" disabled={!!pending} onClick={()=>{void load();refreshOmlx();}}>Refresh models</Button>
    </div>
    {error&&<p className="mb-3 text-sm text-danger" role="alert">{error}</p>}
    {pending&&<p className="mb-3 text-sm text-muted" role="status">{pending==='read'?'Checking local folders…':pending==='choose-folder'?'Waiting for a folder…':'Saving model settings…'}</p>}
    {settings&&<div className="space-y-5">
      {sidebar?<ModelLibrarySources {...settings}/>:<><ModelLibrarySettings {...settings}/>{tester}</>}
    </div>}
  </Panel>;
  if(!sidebar)return library;
  return <>
    {sidebar.roles(view)}
    {settings&&<Panel className="mb-4 min-w-0 space-y-5 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
      <ModelDefaultSettings {...settings}/>
      {tester}
    </Panel>}
    {sidebar.admission}
    {library}
  </>;
}
