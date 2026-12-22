import { useEffect, useRef, type ReactNode } from 'react';
import type { CheckDetail, EvidenceDetail, WriteDetail } from '../api/productTypes';
import type { RetainedDetail } from '../state/retainedController';
import { EvidenceViewer } from './EvidenceViewer';
import { RetainedComparisonViewer } from './RetainedComparisonViewer';
import { CheckReceiptViewer } from './CheckReceiptViewer';
/** Presentation-only expansion. It cannot fetch URLs, render HTML or execute content. */
export function RetainedPreview({ detail, onClose, onRetry, onRequestCheck, recovery, opener: suppliedOpener }: {detail:RetainedDetail;recovery?:ReactNode;opener?:HTMLElement | null;onClose:()=>void;onRetry:()=>void;onRequestCheck?:()=>void}) {
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const opener=suppliedOpener ?? (document.activeElement instanceof HTMLElement?document.activeElement:null);
    panel.current?.focus();
    return ()=>{ if(opener?.isConnected)opener.focus();else document.getElementById('zer0-stage')?.focus(); };
  },[suppliedOpener]);
  return <section ref={panel} tabIndex={-1} className="zer0-retained-preview" aria-label="Expanded retained Preview" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}}}>
    <div className="zer0-record-heading"><h2>Retained Preview</h2><button type="button" onClick={onClose}>Close Preview</button></div><p className="zer0-source-caption">Read-only retained source · historical content</p>
    {detail.loading && <p role="status">Reading bounded retained detail…</p>}{detail.stale && <p role="status">Stale or unavailable detail · refresh source before reuse.</p>}
    {detail.error && <div role="alert"><p>{detail.error.message}</p><button type="button" onClick={onRetry}>Retry detail GET</button></div>}
    {detail.value && (detail.kind==='evidence'?<EvidenceViewer value={detail.value as EvidenceDetail}/>:detail.kind==='writes'?<RetainedComparisonViewer value={detail.value as WriteDetail}/>:<CheckReceiptViewer value={detail.value as CheckDetail} onRequest={onRequestCheck}/>)}
    {recovery}
  </section>;
}
