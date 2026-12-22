import type { EvidenceDetail } from '../api/productTypes';
export function EvidenceViewer({ value }: { value: EvidenceDetail }) {
  const c = value.coverage;
  return <article className="zer0-retained-detail" aria-label="Retained evidence">
    <p className="zer0-source-caption">Historical retained evidence · scoped product read · no current file reread</p><h3>{value.relativePath || 'Project directory'}</h3>
    <dl className="zer0-record-facts"><dt>Evidence ID</dt><dd>{value.id}</dd><dt>Source turn</dt><dd>{value.turnId}</dd><dt>Source SHA</dt><dd>{value.sourceSha256}</dd><dt>Source bytes</dt><dd>{value.sourceBytes}</dd><dt>Extraction</dt><dd>{value.extractionKind}</dd><dt>Extraction SHA</dt><dd>{value.extractionSha256}</dd><dt>Content SHA</dt><dd>{value.contentSha256}</dd><dt>Recorded at</dt><dd>{new Date(value.createdAt).toISOString()}</dd><dt>Coverage</dt><dd>{c.complete ? 'Complete coverage' : 'Partial coverage'} · {c.kind} · {c.start}–{c.end} of {c.total ?? 'unknown total'}</dd></dl>
    {value.limitations.length > 0 && <section aria-label="Evidence limitations"><h4>Limitations</h4><ul>{value.limitations.map((text,i)=><li key={i}>{text}</li>)}</ul></section>}
    {value.content.kind === 'text' && typeof value.content.text === 'string' ? <pre>{value.content.text || '(empty retained text)'}</pre> : value.content.kind === 'directory' && value.content.entries ? <ul className="zer0-directory">{value.content.entries.map((entry,i)=><li key={i}><span>{entry.name}</span><small>{entry.kind}</small></li>)}{!value.content.entries.length && <li>Empty retained directory page</li>}</ul> : <p>Retained content unavailable.</p>}
  </article>;
}
