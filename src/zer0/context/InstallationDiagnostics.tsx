import React,{useEffect,useRef,useState} from 'react';
import {INSTALLATION_DIAGNOSTICS_PATH,parseInstallationDiagnostics,type InstallationDiagnostics as Snapshot} from '../../../shared/contracts/installationDiagnostics';
import {boundedJsonRead} from '../../lib/zeroos/boundedJsonRead';
import {localBackendTransport} from '../api/localTransport';

const states:Record<Snapshot['events'][number]['state'],string>={
  prepared:'Ready to install',publishing:'Replacing files','checking-startup':'Checking startup',
  committed:'Installation complete','rolling-back':'Putting back the previous version',
  'rolled-back':'Installation changes rolled back','rollback-incomplete':'Rollback needs attention',
  'preparation-failed':'Installation could not start','restoring-apps':'Recovering app folders','apps-restored':'App folders recovered',
};
const failures:Record<NonNullable<Snapshot['events'][number]['failure']>,string>={
  preparation:'Could not verify the installation files.',publication:'Could not replace the installation files.',
  interrupted:'The installation was interrupted.','startup-failed':'zeroOS could not start.',
  'startup-unhealthy':'The new version did not pass its startup check.','startup-timeout':'Startup took too long.',
  'startup-interrupted':'The startup check was interrupted.','selection-changed':'The selected data changed during installation.',
};
const steps:Record<Snapshot['events'][number]['step'],string>={
  prepare:'Prepare files','retain-controller':'Keep previous zeroOS','retain-viewer':'Keep previous ZER0','retain-zvid':'Keep previous zVid',
  'publish-inventory':'Save release information','publish-runtime':'Set up runtime','publish-viewer':'Replace ZER0',
  'publish-zvid':'Replace zVid','publish-controller':'Replace zeroOS','startup-check':'Startup check',
};
const lifecycles:Record<Snapshot['lifecycle'],string>={
  off:'Off',starting:'Starting',ready:'Ready',active:'Working',stopping:'Stopping',startup_failed:'Startup failed',recovery:'Recovery required',
};
const codingServices:Record<Snapshot['models']['codingService'],string>={
  unavailable:'Unavailable',stopped:'Stopped',starting:'Starting',ready:'Ready',backoff:'Waiting to retry',
  retiring:'Stopping','retirement-unconfirmed':'Shutdown unconfirmed',
};
const counted = (count: number, label: string) => `${count} ${label}${count===1?'':'s'}`;
const residency=(value:boolean|null)=>value===null?'Unavailable':value?'Loaded':'Unloaded';

export function InstallationDiagnosticsDetails({snapshot}:{snapshot:Snapshot}) {
  const {models,replies,events}=snapshot;
  return <>
    <dl className="zer0-record-facts">
      <dt>zeroOS</dt><dd>{lifecycles[snapshot.lifecycle]}</dd>
      <dt>ZER0</dt><dd>Local connection verified</dd>
      <dt>Startup errors</dt><dd>{snapshot.startupErrors}</dd>
      <dt>Recent recovery log</dt><dd>{snapshot.recoveryLog
        ? `${counted(snapshot.recoveryLog.errors,'error')} · ${counted(snapshot.recoveryLog.warnings,'warning')}`:'Unavailable'}</dd>
      <dt>Direct MLX chat</dt><dd>{residency(models.chat)}</dd>
      <dt>oMLX Coding service</dt><dd>{codingServices[models.codingService]}</dd>
      <dt>Vision model</dt><dd>{residency(models.vision)}</dd>
      <dt>Image model</dt><dd>{residency(models.image)}</dd>
      <dt>Local replies</dt><dd>{replies.failed} failed · {replies.saveFailed} could not save · {replies.interrupted} interrupted in the last hour</dd>
    </dl>
    <h4>Installer history</h4>
    {snapshot.history==='unavailable'?<p>Installer history could not be verified.</p>:
      events.length===0?<p>No installer receipts.</p>:<ul>{events.map((event,i)=><li key={i}>
        <strong>{states[event.state]}</strong><p>{steps[event.step]}{event.failure?' · '+failures[event.failure]:''}</p>
        {event.reversed>0&&<p>{event.reversed} {event.reversed===1?'step':'steps'} undone.</p>}
      </li>)}</ul>}
  </>;
}

export function InstallationDiagnostics() {
  const pending=useRef<AbortController|null>(null);
  const [status,setStatus]=useState<'idle'|'loading'|'error'|'ready'>('idle');
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function read() {
    pending.current?.abort();
    const request=new AbortController();
    pending.current=request;
    setSnapshot(null);
    setStatus('loading');
    try {
      const result=await boundedJsonRead<{ok?:boolean;data?:unknown}>(localBackendTransport.origin+INSTALLATION_DIAGNOSTICS_PATH,
        {method:'GET',credentials:'include',cache:'no-store',redirect:'error'},
        {timeoutMs:10000,signal:request.signal},'Installation diagnostics');
      if (!result.response.ok || result.body.ok!==true) throw Error('Read unavailable');
      const observed=parseInstallationDiagnostics(result.body.data);
      if (!request.signal.aborted) {setSnapshot(observed);setStatus('ready');}
    } catch {
      if (!request.signal.aborted) setStatus('error');
    }
  }
  return <section className="zer0-installation-diagnostics" aria-label="Installation diagnostics" aria-busy={status==='loading'}>
    <h3>Installation diagnostics</h3>
    <button type="button" disabled={status==='loading'} onClick={()=>void read()}>
      {status==='loading'?'Reading…':'Read installation diagnostics'}
    </button>
    {status==='error'&&<p role="status">Installation diagnostics are unavailable. Reconnect on this Mac and try again.</p>}
    {snapshot&&<InstallationDiagnosticsDetails snapshot={snapshot}/>}
  </section>;
}
