import { useEffect, useRef, type ReactNode } from 'react';
import type { CheckRow, EvidenceRow, WriteRow } from '../api/productTypes';
import type { RetainedController, RetainedState, RecordKind } from '../state/retainedController';
import {FileDiff,FileText,FlaskConical} from 'lucide-react';
export const recordTitle: Record<RecordKind,string> = {evidence:'Evidence',writes:'Changes',checks:'CHECK jobs'};
export function recordSummary(state: RetainedState, kind: RecordKind) {
  const p=state[kind];return p.loading ? 'Reading…' : p.error ? (p.loaded ? `${p.items.length} loaded · stale` : 'Unavailable') : !p.loaded ? 'Not read' : p.items.length===0 ? 'None recorded' : `${p.items.length} loaded${p.nextCursor ? ' · more available' : ''}${p.stale ? ' · stale' : ''}`;
}
export function RecordCards({state,onShow}:{state:RetainedState;onShow:(kind:RecordKind)=>void}) {
  if(!state.executionId)return null;
  return <section className="zer0-record-cards" aria-label="Retained task records">{(['evidence','writes','checks'] as const).map(kind=>{const Icon=kind==='evidence'?FileText:kind==='writes'?FileDiff:FlaskConical;return <button key={kind} type="button" className="zer0-record-card" onClick={()=>onShow(kind)}><strong><Icon size={16} aria-hidden="true"/>{recordTitle[kind]}</strong><span>{recordSummary(state,kind)}</span><small>{kind==='checks'?'Historical jobs · unverified':kind==='writes'?'Recorded WRITE receipts':'Retained text / directory'}</small></button>;})}</section>;
}
export function RecordList({kind,state,controller,onOpen}:{kind:RecordKind;state:RetainedState;controller:RetainedController;onOpen:(kind:RecordKind,id:string)=>void}) {
  const p=state[kind],blocked=controller.readReason();
  return <section className="zer0-record-list" aria-label={recordTitle[kind]} aria-busy={p.loading}>
    <div className="zer0-record-heading"><h3>{recordTitle[kind]}</h3><button type="button" disabled={p.loading || !!blocked || !state.executionId} onClick={()=>void controller.load(kind)}>Refresh {recordTitle[kind]}</button></div>
    <p className="zer0-source-caption">{recordSummary(state,kind)} · {kind==='checks'?'Jobs are not test-case counts. Historical results; current files have not been checked.':kind==='writes'?'Historical recorded changes, not a live Git diff.':'Only scoped retained records. Prior provenance is verified by the product read; ambiguous linkage is omitted.'}</p>
    {blocked && <p role="status">{blocked}</p>}{p.stale && <p role="status">Last verified records · stale</p>}{p.error && <p role="alert">{p.error.message} Use Refresh to retry this GET.</p>}
    {!state.executionId ? <p>Select a task to read records.</p> : !p.loaded && !p.loading && !p.error ? <p>Records have not been read.</p> : p.loaded && !p.items.length && <p>{kind==='evidence'?'No retained evidence returned. Unreferenced or ambiguous prior evidence is excluded.':kind==='writes'?'No WRITE receipts recorded.':'No CHECK jobs recorded.'}</p>}
    <ul>{p.items.map(row=>{
      const r=row as EvidenceRow & WriteRow & CheckRow,id=kind==='checks'?r.jobId:r.id;
      const label=kind==='checks'?`${r.checkKind} · ${r.effectiveResult ?? 'PENDING'}`:r.relativePath || 'Project directory';
      const selected=state.selectedEvidence.some(e=>e.id===id);
      return <li key={id}><button type="button" className="zer0-record-row" disabled={!!blocked || p.loading || p.stale} onClick={()=>onOpen(kind,id)}><strong>{label}</strong><small>{kind==='evidence'?`${r.extractionKind} · ${r.coverage.complete?'complete':'partial'} ${r.coverage.kind}`:kind==='writes'?`${r.operation} · ${r.result}${r.helperSettled?' · helper settled':''}`:`Original: ${r.originalResult ?? 'not recorded'} · unverified${r.checkBlocked?' · CHECK blocked':''}`}</small></button>{kind==='evidence' && <button type="button" className="zer0-evidence-select" disabled={!selected && !controller.canSelectEvidence(id)} title={selected?'Remove this evidence chip':controller.evidenceReason() ?? 'Select verified retained evidence for a future explicit Send'} onClick={()=>selected?controller.removeEvidence(id):controller.selectEvidence(id)}>{selected?'Remove':'Use in Send'}</button>}</li>;
    })}</ul>
    {p.nextCursor && <button type="button" disabled={p.loading || p.stale || !!blocked} onClick={()=>void controller.load(kind,true)}>Load more {recordTitle[kind]}</button>}
  </section>;
}

export function RetainedRecordPanel({children,onClose}:{children:ReactNode;onClose:()=>void}) {
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    panel.current?.focus();
    return ()=>{if(opener?.isConnected)opener.focus();else document.getElementById('zer0-stage')?.focus();};
  },[]);
  return <section ref={panel} tabIndex={-1} className="zer0-retained-preview" aria-label="Expanded retained records" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}}}><div className="zer0-record-heading"><h2>Retained task records</h2><button type="button" onClick={onClose}>Close records</button></div>{children}</section>;
}
