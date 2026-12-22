import {type DocumentResearchView} from '../../../shared/contracts/documentResearch';
/** Historical snapshot projection, never a Knowledge source or fact-verification badge. */
export function ResearchDisclosure({research}:{research:DocumentResearchView}){
 return <section aria-label="Local Research sources"><p>Local Research · {research.answer.status}. References resolve to captured text; they do not verify the answer's claims.</p>
 {research.answer.blocks.map((b,i)=><div key={i}><p>{b.basis==='inference'?'Interpretation':b.basis==='limitation'?'Limitation':'Source-based answer'}: {b.text}</p>{b.citations.map((c,j)=>{const d=research.evidence.find(d=>d.sourceId===c.sourceId)!;return <details key={j}><summary>{d.name} · captured text, lines {c.startLine}–{c.endLine} · reference resolved</summary><pre>{research.excerpts[i][j]}</pre><small>Captured text SHA-256: {d.textSha256}</small></details>;})}</div>)}
 {research.answer.gaps.length>0&&<div><p>Evidence gaps</p><ul>{research.answer.gaps.map((gap,i)=><li key={i}>{gap}</li>)}</ul></div>}
 <p>Historical uploaded snapshots. Changes to the original files require explicit reselection. No files changed or permissions granted.</p></section>;
}
