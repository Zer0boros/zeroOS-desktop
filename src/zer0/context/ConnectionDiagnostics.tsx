import {useState} from 'react';
import {connectionOverview,nativeStageLabel,copySanitizedDiagnostics,diagnosticExplanation,type ConnectionProjection,type NativeStartupStatus} from '../state/connectionDiagnostics';
export function ConnectionDiagnostics({value,native}:{value:ConnectionProjection;native:NativeStartupStatus|null}) {
  const [copied,setCopied]=useState<string|null>(null);
  const summary=connectionOverview(value,native);
  return <section aria-label="Connections & Diagnostics"><h3>Connections &amp; Diagnostics</h3>
    <div role="status" aria-live="polite"><p>{summary.title}</p><p>{summary.detail}</p>
      {summary.progress&&<p>{summary.progress}</p>}{summary.completion&&<p>{summary.completion}</p>}{summary.error&&<p>{summary.error} Use Reconnect to retry verification.</p>}
    </div>
    {value.status==='online'&&value.lifecycle==='off'&&<p>Start zeroOS through its existing browser lifecycle interface. ZER0 observes status only; zeroOS owns startup and shutdown.</p>}
    <details><summary>Advanced diagnostics</summary>
    <dl className="zer0-record-facts"><dt>Backend endpoint</dt><dd>http://127.0.0.1:8787</dd>
      <dt>Last verified API</dt><dd>{value.backend}</dd><dt>Authenticated session</dt><dd>{value.session}</dd>
      <dt>Supervisor lifecycle</dt><dd>{value.lifecycle}{value.status!=='online'?' · Unknown/stale':''}</dd>
      <dt>Model residency</dt><dd>{value.model} · Coding qualification pending</dd><dt>Project read</dt><dd>{value.product}</dd>
      <dt>Last connection stage</dt><dd>{value.stage}</dd><dt>Elapsed / terminal duration</dt><dd>{value.elapsedSeconds}s</dd>
      <dt>Native operation</dt><dd>{native?`${native.operation} · ${native.phase} · ${native.elapsedSeconds}s · ${native.code}`:'Unknown · browser has no native observation'}</dd>
      <dt>Frontend document</dt><dd>{native?.frontend??'Browser document rendered; native status Unknown'}</dd>
      <dt>Error code / HTTP</dt><dd>{value.code} / {value.httpStatus??'Unknown'}</dd>
    </dl><p>{diagnosticExplanation(value.code)}</p>
    <h4>Observed connection stages</h4>
    {native?.stages?.length?<ol>{native.stages.map((stage,i)=><li key={i}>{nativeStageLabel(stage.phase)} · {stage.elapsedSeconds}s</li>)}</ol>:<p>No retained native stage observations.</p>}
    <button type="button" onClick={async()=>setCopied(await copySanitizedDiagnostics(navigator.clipboard?.writeText.bind(navigator.clipboard),value,native)?'Sanitized diagnostics copied.':'Clipboard unavailable. Read the diagnostic fields here.')}>Copy Sanitized Diagnostics</button>
    {copied&&<p role="status">{copied}</p>}</details>
  </section>;
}
