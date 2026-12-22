// VENDORED verbatim from /workspace/zer0a-review (branch zer0a-review) src/zer0/review/FileDiffCard.tsx @ 913d438. Do not edit; deleted at the swap (see ../../reviewAdapter.ts).
import type {ReactNode} from 'react';
import type {DiffHunk,DiffLine,LineDiff} from './lineDiff';
import {REVIEW_COPY as COPY} from './reviewCopy';

/** New files show this many lines before "Show N more lines" (plan v3 A4). */
export const DIFF_NEW_FILE_PREVIEW_LINES = 20;

export type FileDiffCardProps = {
 path:string;
 diff:LineDiff;
 oldMode?:string|null;
 newMode?:string|null;
 /** DOM id, so a Review panel can scroll to and focus this file. */
 id?:string;
};

/** A/M/D badge plus its word. The letter is decorative; the word is always present. */
export function DiffStatusBadge({status}:{status:LineDiff['status']}){
 const s=COPY.status[status];
 return <span className="zer0-diff-status" data-status={status}><span className="zer0-diff-badge" aria-hidden="true">{s.letter}</span><span className="zer0-diff-word">{s.word}</span></span>;
}
/** "+3 −1" with a spoken label; whole-file wording when exact counts are unavailable. */
export function DiffCounts({diff}:{diff:LineDiff}){
 if(diff.binary)return null;
 if(!diff.countsExact)return <span className="zer0-diff-counts">{COPY.wholeFile(diff.oldLineCount,diff.newLineCount)}</span>;
 return <span className="zer0-diff-counts" role="img" aria-label={COPY.counts(diff.added,diff.removed)}><span data-kind="added">+{diff.added}</span> <span data-kind="removed">−{diff.removed}</span></span>;
}
const SIGN={added:'+',removed:'−',context:' '} as const;
const WORD={added:COPY.line.added,removed:COPY.line.removed,context:COPY.line.context} as const;
function Line({line}:{line:DiffLine}){
 return <li className="zer0-diff-line" data-kind={line.kind}>
  <span className="zer0-diff-num" aria-hidden="true">{line.oldNumber??''}</span><span className="zer0-diff-num" aria-hidden="true">{line.newNumber??''}</span>
  <span className="zer0-diff-sign" aria-hidden="true">{SIGN[line.kind]}</span>
  <span className="zer0-sr-only">{WORD[line.kind]}: </span><span className="zer0-diff-text">{line.text}</span>
  {line.noNewline&&<small className="zer0-diff-eol">{COPY.noNewline}</small>}
 </li>;
}
function Hunks({hunks,skippedAfter,limit}:{hunks:readonly DiffHunk[];skippedAfter:number;limit?:number}){
 const rows:ReactNode[]=[];let shown=0;
 hunks.forEach((h,i)=>{
  if(h.skippedBefore>0)rows.push(<li key={`s${i}`} className="zer0-diff-skip">{COPY.skipped(h.skippedBefore)}</li>);
  for(const [j,line] of h.lines.entries()){if(limit!==undefined&&shown>=limit)return;rows.push(<Line key={`${i}:${j}`} line={line}/>);shown++;}
 });
 if(skippedAfter>0&&hunks.length&&limit===undefined)rows.push(<li key="after" className="zer0-diff-skip">{COPY.skipped(skippedAfter)}</li>);
 return <ol className="zer0-diff-lines">{rows}</ol>;
}
function Body({diff}:{diff:LineDiff}){
 if(diff.binary)return <p className="zer0-diff-notice">{COPY.binary}</p>;
 if(diff.truncated)return <p className="zer0-diff-notice"><strong>{COPY.tooLarge}</strong> · {COPY.tooLargeDetail[diff.truncatedReason??'chars']}</p>;
 if(diff.identical)return <p className="zer0-diff-notice">{COPY.identical}</p>;
 if(diff.rewritten)return <details className="zer0-diff-collapsed"><summary><strong>{COPY.rewritten}</strong> · {COPY.rewrittenDetail}</summary>{diff.hunks.length?<Hunks hunks={diff.hunks} skippedAfter={diff.skippedAfter}/>:<p className="zer0-diff-notice">{COPY.tooLargeDetail.edits}</p>}</details>;
 if((diff.status==='D'||diff.status==='A')&&!diff.hunks.length)return <p className="zer0-diff-notice">{COPY.emptyFile}</p>;
 if(diff.status==='D')return <details className="zer0-diff-collapsed"><summary>{COPY.deletedCollapsed}</summary><Hunks hunks={diff.hunks} skippedAfter={0}/></details>;
 if(diff.status==='A'){const total=diff.hunks[0].lines.length;
  return <><Hunks hunks={diff.hunks} skippedAfter={0} limit={DIFF_NEW_FILE_PREVIEW_LINES}/>{total>DIFF_NEW_FILE_PREVIEW_LINES&&<details className="zer0-diff-collapsed"><summary>{COPY.moreLines(total-DIFF_NEW_FILE_PREVIEW_LINES)}</summary><ol className="zer0-diff-lines">{diff.hunks[0].lines.slice(DIFF_NEW_FILE_PREVIEW_LINES).map((line,j)=><Line key={j} line={line}/>)}</ol></details>}</>;}
 return <Hunks hunks={diff.hunks} skippedAfter={diff.skippedAfter}/>;
}
/** A4: one file's changes. Presentation only; renders the engine's review text, never model payloads. */
export function FileDiffCard({path,diff,oldMode=null,newMode=null,id}:FileDiffCardProps){
 const eol=diff.status==='M'&&!diff.binary&&diff.lineEndings.old!==diff.lineEndings.new&&diff.lineEndings.old!=='none'&&diff.lineEndings.new!=='none';
 return <section className="zer0-diff-file" data-status={diff.status} id={id} aria-label={COPY.diffRegion(path)}>
  <header className="zer0-diff-header"><DiffStatusBadge status={diff.status}/><code className="zer0-diff-path">{path}</code><DiffCounts diff={diff}/></header>
  {oldMode&&newMode&&oldMode!==newMode&&<p className="zer0-diff-notice">{COPY.modeChanged(oldMode,newMode)}</p>}
  {eol&&<p className="zer0-diff-notice">{COPY.lineEndings(diff.lineEndings.old.toUpperCase(),diff.lineEndings.new.toUpperCase())}</p>}
  <Body diff={diff}/>
 </section>;
}

/**
 * One file, never blank: its diff card, a static loading line, or an explicit
 * "Content not available" notice. Used when a file is opened from the ending card.
 */
export function FileChangeView({path,file,loading=false,id}:{path:string;file:{diff:LineDiff;oldMode?:string|null;newMode?:string|null}|null|undefined;loading?:boolean;id?:string}){
 if(file)return <FileDiffCard path={path} diff={file.diff} oldMode={file.oldMode} newMode={file.newMode} id={id}/>;
 return <section className="zer0-diff-file" id={id} aria-label={COPY.diffRegion(path)}>
  <header className="zer0-diff-header"><code className="zer0-diff-path">{path}</code></header>
  {loading?<p className="zer0-diff-notice" role="status">{COPY.loadingFile}</p>:<p className="zer0-diff-notice" role="status"><strong>{COPY.notAvailable}</strong> · {COPY.notAvailableDetail}</p>}
 </section>;
}
