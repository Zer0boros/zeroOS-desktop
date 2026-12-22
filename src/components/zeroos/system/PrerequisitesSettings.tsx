import { useEffect, useState } from 'react';
import { RUNTIME_COMPONENTS, type RuntimeComponent, type RuntimePrerequisite, type RuntimeReleaseCheck } from '../../../../shared/contracts/runtimePrerequisites';
import { Button } from '@/components/ui/button';
import { modelLibraryApi } from '@/lib/zeroos/modelLibraryApi';
import { Panel } from '../primitives';

const components = {
  mlx: {name:'MLX', purpose:'Runs Chat and serves as the fallback for ZER0 Coding.'},
  omlx: {name:'oMLX', purpose:'Preferred for eligible ZER0 Coding requests when available.'},
};
const stateNames = {
  detected:'Detected', verified:'Verified', missing:'Not installed', unavailable:'Unavailable',
};
const packageNames = {mlx:'MLX', 'mlx-lm':'MLX LM', omlx:'oMLX'};
const date = new Intl.DateTimeFormat(undefined,{dateStyle:'medium'});
const comparisonNames = {matches:'Matches this release',differs:'Differs from this release',unknown:'Could not compare installed versions'};

type Observation = RuntimePrerequisite | 'checking' | 'unavailable';
type Observations = Record<RuntimeComponent,Observation>;
const checking: Observations = {mlx:'checking',omlx:'checking'};

function ComponentStatus({component, observation, checked}:{component:RuntimeComponent; observation:Observation; checked?:RuntimeReleaseCheck|'unavailable'}) {
  const {name,purpose}=components[component];
  const result=typeof observation==='object'?observation:null;
  const state=result?.state ?? (observation==='checking'?'checking':'unavailable');
  const detected=result?.detectedAt && Date.parse(result.detectedAt);
  const missing=state==='missing';
  return <li className="rounded-lg border border-border p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-base font-semibold">{name}</h3>
      <span role="status" className="text-sm text-muted">{state==='checking'?'Checking…':stateNames[state]}</span>
    </div>
    <p className="mt-1 text-sm text-muted">{purpose}</p>
    <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted">Installed version</dt>
      <dd>{result?.versions.length?result.versions.map(({package:pkg,version})=>`${packageNames[pkg]} ${version}`).join(' · '):missing?'Not installed':'Unavailable'}</dd>
      {component==='mlx' && result?.state==='detected' && <>
        <dt className="text-muted">Vision library</dt>
        <dd>{result.mediaLibraries?.['mlx-vlm'] ? `MLX-VLM ${result.mediaLibraries['mlx-vlm']}` : 'MLX-VLM could not be confirmed'}</dd>
        <dt className="text-muted">Imagine library</dt>
        <dd>{result.mediaLibraries?.mflux ? `mflux ${result.mediaLibraries.mflux}` : 'mflux could not be confirmed'}</dd>
      </>}
      <dt className="text-muted">Last checked</dt>
      <dd>{typeof detected==='number'&&Number.isFinite(detected)?date.format(detected):'—'}</dd>
      {checked&&<>
        <dt className="text-muted">{component==='mlx' ? 'Approved MLX and MLX LM versions' : 'Approved versions'}</dt>
        <dd>{checked==='unavailable'||!checked.approvedVersions.length?'Unavailable':checked.approvedVersions.map(({package:pkg,version})=>`${packageNames[pkg]} ${version}`).join(' · ')}</dd>
        <dt className="text-muted">Comparison</dt>
        <dd role="status">{checked==='unavailable'?'Could not check this release.'
          :component==='omlx'&&missing?'This optional component isn’t installed.'
          :comparisonNames[checked.comparison]}</dd>
      </>}
    </dl>
    <p className="mt-3 text-sm text-muted">{component==='mlx'?'MLX updates require a verified setup package.':'oMLX is managed separately. zeroOS verifies the installed app before use.'}</p>
  </li>;
}

export function PrerequisitesStatusPanel({observations, checks, onRefresh}:{observations:Observations;checks?:Partial<Record<RuntimeComponent,RuntimeReleaseCheck|'unavailable'>>;onRefresh:()=>void}) {
  const busy=RUNTIME_COMPONENTS.some(component=>observations[component]==='checking');
  return <Panel className="max-w-3xl">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h2 className="text-xl font-semibold">Prerequisites</h2>
      <Button type="button" variant="outline" disabled={busy} aria-busy={busy || undefined} onClick={onRefresh}>
        {busy?'Checking…':'Check again'}
      </Button>
    </div>
    <p className="mt-2 text-sm text-muted">Compare the installed components with the versions approved for this zeroOS release. The check works offline.</p>
    <ul className="mt-4 grid gap-3" aria-label="Local runtime components">
      {RUNTIME_COMPONENTS.map(component=><ComponentStatus key={component} component={component} observation={observations[component]} checked={checks?.[component]}/>)}
    </ul>
  </Panel>;
}

export function PrerequisitesSettings({read=modelLibraryApi.readPrerequisite,check=modelLibraryApi.checkPrerequisite}:{read?:typeof modelLibraryApi.readPrerequisite;check?:typeof modelLibraryApi.checkPrerequisite}={}) {
  const [observations,setObservations]=useState<Observations>(checking);
  const [checks,setChecks]=useState<Partial<Record<RuntimeComponent,RuntimeReleaseCheck|'unavailable'>>>({});
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    for (const component of RUNTIME_COMPONENTS) {
      const observe=(result:Observation)=>{
        if (!controller.signal.aborted) setObservations(current=>({...current,[component]:result}));
      };
      if (!refresh) {
        void read(component,controller.signal).then(result=>observe(result?.component===component?result:'unavailable'),()=>observe('unavailable'));
      } else {
        const record=(result:RuntimeReleaseCheck|'unavailable')=>{
          if (controller.signal.aborted) return;
          setChecks(current=>({...current,[component]:result}));
          observe(result==='unavailable'?result:result.installed);
        };
        void check(component,controller.signal).then(result=>record(result?.installed?.component===component?result:'unavailable'),()=>record('unavailable'));
      }
    }
    return ()=>controller.abort();
  },[read,check,refresh]);
  return <PrerequisitesStatusPanel observations={observations} checks={checks} onRefresh={()=>{setObservations(checking);setChecks({});setRefresh(n=>n+1);}}/>;
}
