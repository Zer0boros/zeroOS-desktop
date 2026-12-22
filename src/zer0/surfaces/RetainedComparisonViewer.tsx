import type { RetainedComparison, WriteDetail } from '../api/productTypes';
const bytes = (s: string) => new TextEncoder().encode(s).length;
const validText = (s: unknown): s is string => typeof s === 'string' && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\x00/.test(s);
export function completePair(pair: RetainedComparison | undefined): pair is RetainedComparison & {beforeText: string; afterText: string} {
  return !!pair && pair.kind === 'before-after' && pair.complete === true && pair.unavailableReason === null && validText(pair.beforeText) && validText(pair.afterText) && bytes(pair.beforeText) + bytes(pair.afterText) <= 32768 && (!pair.beforeAbsent || pair.beforeText === '');
}
/** Exact line LCS with linear memory and a bounded work budget. EOF newline is significant. */
export function retainedLineCounts(pair: RetainedComparison | undefined): {added: number; removed: number} | null {
  if (!completePair(pair)) return null;
  let a: string[] = pair.beforeText.match(/[^\n]*\n|[^\n]+$/g) ?? [], b: string[] = pair.afterText.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let start = 0, end = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a[a.length-1-end] === b[b.length-1-end]) end++;
  a = a.slice(start, a.length-end); b = b.slice(start, b.length-end);
  if (a.length * b.length > 4000000) return null;
  const row = new Uint32Array(b.length+1);
  for (const line of a) { let diagonal = 0; for (let j = 1; j <= b.length; j++) { const old = row[j]; row[j] = line === b[j-1] ? diagonal+1 : Math.max(row[j],row[j-1]); diagonal = old; } }
  const common = row[b.length]; return {added:b.length-common, removed:a.length-common};
}
export function RetainedComparisonViewer({ value }: { value: WriteDetail }) {
  const pair = value.comparison, complete = completePair(pair), counts = retainedLineCounts(pair);
  return <article className="zer0-retained-detail" aria-label="Recorded WRITE comparison">
    <p className="zer0-source-caption">Historical WRITE receipt · not a live Git diff or current filesystem view</p>
    <h3>{value.relativePath || 'Recorded path unavailable'}</h3>
    <dl className="zer0-record-facts"><dt>Operation</dt><dd>{value.operation}</dd><dt>Original state</dt><dd>{value.historicalState}</dd><dt>Effective result</dt><dd>{value.result}</dd><dt>Helper settled</dt><dd>{value.helperSettled ? 'Yes' : 'No'}</dd><dt>Not started</dt><dd>{value.notStarted ? 'Yes' : 'No'}</dd><dt>Recovery disposition</dt><dd>{value.recoveryDisposition ?? 'None recorded'}</dd><dt>Before SHA</dt><dd>{value.beforeSha256 ?? (pair?.beforeAbsent ? 'Absent before write' : 'Unavailable')}</dd><dt>Proposed after SHA</dt><dd>{value.proposedAfterSha256}</dd><dt>Observed after SHA</dt><dd>{value.observedAfterSha256 ?? 'Not supplied'}</dd></dl>
    {complete ? <><p>{counts ? <span className="zer0-line-counts">Retained line comparison: +{counts.added} / −{counts.removed}</span> : 'Complete retained pair · line counts not computed within the bounded comparison budget.'}</p><div className="zer0-pair"><section><h4>Before{pair.beforeAbsent ? ' · file absent' : ''}</h4><pre>{pair.beforeText || '(empty)'}</pre></section><section><h4>After · retained proposed content</h4><pre>{pair.afterText || '(empty)'}</pre></section></div></> : <p role="status">Comparison unavailable · {pair?.unavailableReason ?? 'incomplete or invalid retained text'}. No diff or line counts are inferred.</p>}
  </article>;
}
