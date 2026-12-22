import type {BuildRunView,BuildStepView} from '../../../shared/buildObservation';
import {DETAILS_COPY,EVIDENCE_COPY,LEGEND_ORDER,type EvidenceKind} from './timelineCopy';
export type {EvidenceKind} from './timelineCopy';

/**
 * A3 evidence language. A symbol is never shown without its word; the glyph carries
 * the spoken label, the visible word is not read twice, and the title is the tooltip.
 * Solid ✓ is reserved for confirmed effects. Unknown is never shown as done.
 */
export function EvidenceMark({kind,word,tooltip}:{kind:EvidenceKind;word?:string;tooltip?:string}){
 const copy=EVIDENCE_COPY[kind],label=word??copy.word;
 return <span className="zer0-evidence" data-evidence={kind} title={tooltip??copy.tooltip}>
  <span className="zer0-evidence-glyph" role="img" aria-label={label}>{copy.glyph}</span>
  <span className="zer0-evidence-word" aria-hidden="true">{label}</span>
 </span>;
}

/** The one legend; it lives in Details only. */
export function EvidenceLegend(){
 return <dl className="zer0-evidence-legend" aria-label={DETAILS_COPY.legend}>
  {LEGEND_ORDER.map(kind=><div key={kind}><dt><EvidenceMark kind={kind}/></dt><dd>{EVIDENCE_COPY[kind].tooltip.split(' · ')[1]??EVIDENCE_COPY[kind].word}</dd></div>)}
 </dl>;
}

/** Recorded step outcome → evidence. `live` marks the one step still in progress. */
export function stepEvidence(step:BuildStepView,live=false):EvidenceKind{
 if(step.outcome==='refused')return 'blocked';
 if(step.outcome==='unknown')return live?'working':'unconfirmed';
 if(step.action==='INVALID')return 'failed';
 // A command that ran is not a confirmed result: the receipt decides (F44).
 if(step.action==='RUN')return 'noResults';
 return 'done';
}

/** Command receipt → evidence. Exit 0 with nothing parsed is "Finished, no results", never ✓. */
export function runEvidence(run:BuildRunView):EvidenceKind{
 if(run.state==='unknown')return 'unconfirmed';
 if(run.state!=='settled'&&run.state!=='released')return 'working';
 if(run.result?.status==='failed')return 'failed';
 if(run.result?.status==='passed'&&run.result.settlement==='confirmed_foreground'&&run.result.exitCode===0)return 'noResults';
 return 'unconfirmed';
}
