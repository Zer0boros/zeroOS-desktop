import {CODEX_COPY} from '../chat/codexCopy';
import type {ReactNode} from 'react';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {DiffHunk,DiffLine,LineDiff} from './lineDiff';
import {REVIEW_COPY as COPY} from './reviewCopy';
import {languageFor,tokenizeLine,SYNTAX_MAX_FILE_LINES,type LanguageId,type SyntaxToken} from './syntaxTokens';
import {changeStarts,hunkWordChanges,splitRows,WORD_DIFF_MAX_PAIRS_PER_FILE,type TextRange} from './wordDiff';
import {commentKey,commentSide,DIFF_SPLIT_MIN_WIDTH,type DiffComment,type DiffCommentTarget} from './diffReview';

/** New files show this many lines before "Show N more lines" (plan v3 A4). */
export const DIFF_NEW_FILE_PREVIEW_LINES = 20;

/** B13: inline comments, owned by the Review panel. Omitted: no comment controls. */
export type DiffCommentsControl = {
 readonly list:readonly DiffComment[];
 /** commentKey of the line whose editor is open. */
 readonly editing:string|null;
 open(target:DiffCommentTarget):void;
 save(target:DiffCommentTarget,text:string):void;
 remove(key:string):void;
 cancel():void;
};
export type DiffLayout = 'auto'|'unified'|'split';
export type FileDiffCardProps = {
 path:string;
 diff:LineDiff;
 oldMode?:string|null;
 newMode?:string|null;
 /** DOM id, so a Review panel can scroll to and focus this file. */
 id?:string;
 /** B13: 'auto' (default) shows the split layout when the card is at least 900 px wide. */
 layout?:DiffLayout;
 comments?:DiffCommentsControl;
 openCode?:()=>void;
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

/**
 * B13: one line's text as React text nodes. Syntax ranges become spans; changed word
 * runs are wrapped once in <mark> (never one wrapper per token). No markup is ever
 * built from the text, so file content can never become HTML.
 */
export function LineText({text,tokens=[],marks=[]}:{text:string;tokens?:readonly SyntaxToken[];marks?:readonly TextRange[]}){
 if(!tokens.length&&!marks.length)return <>{text}</>;
 const cuts=new Set<number>([0,text.length]);
 for(const r of [...tokens,...marks]){cuts.add(Math.max(0,Math.min(text.length,r.start)));cuts.add(Math.max(0,Math.min(text.length,r.end)));}
 const at=[...cuts].sort((a,b)=>a-b);
 type Seg={text:string;kind:SyntaxToken['kind']|null;marked:boolean};
 const segs:Seg[]=[];let ti=0,mi=0;
 for(let i=0;i+1<at.length;i++){
  const a=at[i],b=at[i+1];if(a===b)continue;
  while(ti<tokens.length&&tokens[ti].end<=a)ti++;
  while(mi<marks.length&&marks[mi].end<=a)mi++;
  const kind=ti<tokens.length&&tokens[ti].start<=a?tokens[ti].kind:null;
  const marked=mi<marks.length&&marks[mi].start<=a;
  const last=segs.at(-1);
  if(last&&last.kind===kind&&last.marked===marked)last.text+=text.slice(a,b);else segs.push({text:text.slice(a,b),kind,marked});
 }
 // Group consecutive marked segments first, then build each element once.
 const groups:{marked:boolean;items:{seg:Seg;i:number}[]}[]=[];
 segs.forEach((seg,i)=>{const g=groups.at(-1);if(g&&g.marked&&seg.marked)g.items.push({seg,i});else groups.push({marked:seg.marked,items:[{seg,i}]});});
 const node=({seg,i}:{seg:Seg;i:number})=>seg.kind?<span key={i} className={`zer0-syn-${seg.kind}`}>{seg.text}</span>:seg.text;
 return <>{groups.map((g,gi)=>g.marked?<mark key={`m${gi}`} className="zer0-diff-change">{g.items.map(node)}</mark>:node(g.items[0]))}</>;
}

type Ctx={path:string;language:LanguageId|null;comments?:DiffCommentsControl};
const SIGN={added:'+',removed:'−',context:' '} as const;
const WORD={added:COPY.line.added,removed:COPY.line.removed,context:COPY.line.context} as const;
const targetOf=(path:string,line:DiffLine):DiffCommentTarget=>{const side=commentSide(line.kind);return {path,side,line:(side==='old'?line.oldNumber:line.newNumber)??0,kind:line.kind,lineText:line.text};};

function CommentButton({ctx,line}:{ctx:Ctx;line:DiffLine}){
 if(!ctx.comments||line.kind==='context')return null;
 const t=targetOf(ctx.path,line);
 return <button type="button" className="zer0-diff-comment-add" aria-label={COPY.comments.addLabel(t.line,line.kind)} onClick={()=>ctx.comments!.open(t)}>{COPY.comments.add}</button>;
}
function CommentEditor({ctx,target,initial}:{ctx:Ctx;target:DiffCommentTarget;initial:string}){
 const ref=useRef<HTMLTextAreaElement>(null);
 useEffect(()=>{ref.current?.focus();},[]);
 const C=COPY.comments;
 return <div className="zer0-diff-comment-editor">
  <textarea ref={ref} aria-label={C.addLabel(target.line,target.kind)} placeholder={C.placeholder} defaultValue={initial} rows={2} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();ctx.comments!.cancel();}}}/>
  <div className="zer0-diff-comment-actions"><button type="button" onClick={()=>ctx.comments!.cancel()}>{C.cancel}</button><button type="button" className="zer0-principal" onClick={()=>ctx.comments!.save(target,ref.current?.value??'')}>{C.save}</button></div>
 </div>;
}
/** The saved comment and/or the open editor under one line; null when neither. */
function CommentRow({ctx,line}:{ctx:Ctx;line:DiffLine|null}){
 if(!ctx.comments||!line||line.kind==='context')return null;
 const t=targetOf(ctx.path,line),key=commentKey(t),C=COPY.comments;
 const saved=ctx.comments.list.find(c=>commentKey(c)===key);
 if(ctx.comments.editing===key)return <CommentEditor ctx={ctx} target={t} initial={saved?.text??''}/>;
 if(!saved)return null;
 return <div className="zer0-diff-comment" role="note" aria-label={C.label(t.line)}><p>{saved.text}</p><div className="zer0-diff-comment-actions"><button type="button" onClick={()=>ctx.comments!.open(t)}>{C.edit}</button><button type="button" aria-label={C.removeLabel(t.line)} onClick={()=>ctx.comments!.remove(key)}>{C.remove}</button></div></div>;
}

function Line({line,ctx,marks,changeStart=false}:{line:DiffLine;ctx:Ctx;marks?:readonly TextRange[];changeStart?:boolean}){
 const row=<CommentRow ctx={ctx} line={line}/>;
 return <>
  <li className="zer0-diff-line" data-diff-change={changeStart?'':undefined} tabIndex={changeStart?-1:undefined} data-kind={line.kind}>
   <span className="zer0-diff-num" aria-hidden="true">{line.oldNumber??''}</span><span className="zer0-diff-num" aria-hidden="true">{line.newNumber??''}</span>
   <span className="zer0-diff-sign" aria-hidden="true">{SIGN[line.kind]}</span>
   <span className="zer0-sr-only">{WORD[line.kind]}: </span><span className="zer0-diff-text"><LineText text={line.text} tokens={tokenizeLine(line.text,ctx.language)} marks={marks}/></span>
   {line.noNewline&&<small className="zer0-diff-eol">{COPY.noNewline}</small>}
   <CommentButton ctx={ctx} line={line}/>
  </li>
  {ctx.comments&&<CommentSlot ctx={ctx} line={line}>{row}</CommentSlot>}
 </>;
}
/** Renders the comment row in its own list item only when there is something to show. */
function CommentSlot({ctx,line,children}:{ctx:Ctx;line:DiffLine;children:ReactNode}){
 if(!ctx.comments||line.kind==='context')return null;
 const key=commentKey(targetOf(ctx.path,line));
 if(ctx.comments.editing!==key&&!ctx.comments.list.some(c=>commentKey(c)===key))return null;
 return <li className="zer0-diff-comment-row">{children}</li>;
}
function SplitCell({line,side,ctx,marks}:{line:DiffLine|null;side:'old'|'new';ctx:Ctx;marks?:readonly TextRange[]}){
 if(!line)return <><span className="zer0-diff-num" aria-hidden="true"/><span className="zer0-diff-cell" data-kind="empty"/></>;
 const kind=line.kind;
 return <>
  <span className="zer0-diff-num" aria-hidden="true">{(side==='old'?line.oldNumber:line.newNumber)??''}</span>
  <span className="zer0-diff-cell" data-kind={kind}>
   <span className="zer0-diff-sign" aria-hidden="true">{SIGN[kind]}</span>
   <span className="zer0-sr-only">{side==='old'?COPY.split.before:COPY.split.after}, {WORD[kind]}: </span><span className="zer0-diff-text"><LineText text={line.text} tokens={tokenizeLine(line.text,ctx.language)} marks={marks}/></span>
   {line.noNewline&&<small className="zer0-diff-eol">{COPY.noNewline}</small>}
   <CommentButton ctx={ctx} line={line}/>
  </span>
 </>;
}
function SplitHunk({hunk,hi,ctx,words}:{hunk:DiffHunk;hi:number;ctx:Ctx;words:Map<number,readonly TextRange[]>}){
 return <>{splitRows(hunk.lines).map((r,j)=>{
  const left=r.left===null?null:hunk.lines[r.left],right=r.right===null?null:hunk.lines[r.right];
  const context=left?.kind==='context';
  return <SplitRowItems key={`${hi}:${j}`} ctx={ctx} left={left} right={context?null:right} change={r.changeStart}>
   <SplitCell line={left} side="old" ctx={ctx} marks={r.left===null?undefined:words.get(r.left)}/>
   <SplitCell line={right} side="new" ctx={ctx} marks={r.right===null?undefined:words.get(r.right)}/>
  </SplitRowItems>;
 })}</>;
}
function SplitRowItems({ctx,left,right,change,children}:{ctx:Ctx;left:DiffLine|null;right:DiffLine|null;change:boolean;children:ReactNode}){
 return <>
  <li className="zer0-diff-split-row" data-diff-change={change?'':undefined} tabIndex={change?-1:undefined}>{children}</li>
  {left&&<CommentSlot ctx={ctx} line={left}><CommentRow ctx={ctx} line={left}/></CommentSlot>}
  {right&&<CommentSlot ctx={ctx} line={right}><CommentRow ctx={ctx} line={right}/></CommentSlot>}
 </>;
}
function Hunks({hunks,skippedAfter,limit,ctx,words=[],split=false}:{hunks:readonly DiffHunk[];skippedAfter:number;limit?:number;ctx:Ctx;words?:readonly Map<number,readonly TextRange[]>[];split?:boolean}){
 const rows:ReactNode[]=[];let shown=0;
 hunks.forEach((h,i)=>{
  if(h.skippedBefore>0)rows.push(<li key={`s${i}`} className="zer0-diff-skip">{COPY.skipped(h.skippedBefore)}</li>);
  const w=words[i]??new Map<number,readonly TextRange[]>();
  if(split&&limit===undefined){rows.push(<SplitHunk key={`h${i}`} hunk={h} hi={i} ctx={ctx} words={w}/>);return;}
  const starts=new Set(changeStarts(h.lines));
  for(const [j,line] of h.lines.entries()){if(limit!==undefined&&shown>=limit)return;rows.push(<Line key={`${i}:${j}`} line={line} ctx={ctx} marks={w.get(j)} changeStart={starts.has(j)}/>);shown++;}
 });
 if(skippedAfter>0&&hunks.length&&limit===undefined)rows.push(<li key="after" className="zer0-diff-skip">{COPY.skipped(skippedAfter)}</li>);
 return <ol className={split?'zer0-diff-lines zer0-diff-split':'zer0-diff-lines'}>{rows}</ol>;
}
function Body({diff,ctx,split}:{diff:LineDiff;ctx:Ctx;split:boolean}){
 const words=useMemo(()=>{if(diff.status!=='M')return [];const budget={pairs:WORD_DIFF_MAX_PAIRS_PER_FILE};return diff.hunks.map(h=>hunkWordChanges(h.lines,budget));},[diff]);
 if(diff.binary)return <p className="zer0-diff-notice">{COPY.binary}</p>;
 if(diff.truncated)return <p className="zer0-diff-notice"><strong>{COPY.tooLarge}</strong> · {COPY.tooLargeDetail[diff.truncatedReason??'chars']}</p>;
 if(diff.identical)return <p className="zer0-diff-notice">{COPY.identical}</p>;
 if(diff.rewritten)return <details className="zer0-diff-collapsed"><summary><strong>{COPY.rewritten}</strong> · {COPY.rewrittenDetail}</summary>{diff.hunks.length?<Hunks hunks={diff.hunks} skippedAfter={diff.skippedAfter} ctx={ctx} words={words} split={split}/>:<p className="zer0-diff-notice">{COPY.tooLargeDetail.edits}</p>}</details>;
 if((diff.status==='D'||diff.status==='A')&&!diff.hunks.length)return <p className="zer0-diff-notice">{COPY.emptyFile}</p>;
 if(diff.status==='D')return <details className="zer0-diff-collapsed"><summary>{COPY.deletedCollapsed}</summary><Hunks hunks={diff.hunks} skippedAfter={0} ctx={ctx}/></details>;
 if(diff.status==='A'){const total=diff.hunks[0].lines.length;
  return <><Hunks hunks={diff.hunks} skippedAfter={0} limit={DIFF_NEW_FILE_PREVIEW_LINES} ctx={ctx}/>{total>DIFF_NEW_FILE_PREVIEW_LINES&&<details className="zer0-diff-collapsed"><summary>{COPY.moreLines(total-DIFF_NEW_FILE_PREVIEW_LINES)}</summary><ol className="zer0-diff-lines">{diff.hunks[0].lines.slice(DIFF_NEW_FILE_PREVIEW_LINES).map((line,j)=><Line key={j} line={line} ctx={ctx}/>)}</ol></details>}</>;}
 return <Hunks hunks={diff.hunks} skippedAfter={diff.skippedAfter} ctx={ctx} words={words} split={split}/>;
}
/** True once the element is at least `min` px wide. Never true without ResizeObserver (server render, tests). */
function useWide(ref:{current:HTMLElement|null},enabled:boolean,min=DIFF_SPLIT_MIN_WIDTH){
 const [wide,setWide]=useState(false);
 useEffect(()=>{
  const el=ref.current;if(!enabled||!el||typeof ResizeObserver==='undefined')return;
  const ro=new ResizeObserver(entries=>{const w=entries[0]?.contentRect.width??0;setWide(w>=min);});
  ro.observe(el);return()=>ro.disconnect();
 },[enabled,min,ref]);
 return wide;
}
/** Shown lines across all hunks (syntax colour is skipped above SYNTAX_MAX_FILE_LINES). */
const shownLines=(diff:LineDiff)=>diff.hunks.reduce((n,h)=>n+h.lines.length,0);
/** A4 + B13: one file's changes. Presentation only; renders the engine's review text, never model payloads. */
export function FileDiffCard({path,diff,oldMode=null,newMode=null,id,layout='auto',comments,openCode}:FileDiffCardProps){
 const eol=diff.status==='M'&&!diff.binary&&diff.lineEndings.old!==diff.lineEndings.new&&diff.lineEndings.old!=='none'&&diff.lineEndings.new!=='none';
 const ref=useRef<HTMLElement>(null),wide=useWide(ref,layout==='auto'&&diff.status==='M');
 // Split only for modified files: added and deleted files have one side.
 const split=diff.status==='M'&&(layout==='split'||(layout==='auto'&&wide));
 const language=shownLines(diff)<=SYNTAX_MAX_FILE_LINES?languageFor(path):null;
 const ctx:Ctx={path,language,comments};
 return <section ref={ref} className="zer0-diff-file" data-status={diff.status} data-layout={split?'split':'unified'} id={id} aria-label={COPY.diffRegion(path)}>
  <header className="zer0-diff-header"><DiffStatusBadge status={diff.status}/><code className="zer0-diff-path">{path}</code><DiffCounts diff={diff}/>{openCode&&<button type="button" className="zer0-link-button zer0-diff-open-code" aria-label={CODEX_COPY.activity.openCodeFor(path)} onClick={openCode}>{CODEX_COPY.activity.openCode}</button>}</header>
  {oldMode&&newMode&&oldMode!==newMode&&<p className="zer0-diff-notice">{COPY.modeChanged(oldMode,newMode)}</p>}
  {eol&&<p className="zer0-diff-notice">{COPY.lineEndings(diff.lineEndings.old.toUpperCase(),diff.lineEndings.new.toUpperCase())}</p>}
  <Body diff={diff} ctx={ctx} split={split}/>
 </section>;
}

/**
 * One file, never blank: its diff card, a static loading line, or an explicit
 * "Can’t show this file" notice. Used when a file is opened from the ending card.
 */
export function FileChangeView({path,file,loading=false,id}:{path:string;file:{diff:LineDiff;oldMode?:string|null;newMode?:string|null}|null|undefined;loading?:boolean;id?:string}){
 if(file)return <FileDiffCard path={path} diff={file.diff} oldMode={file.oldMode} newMode={file.newMode} id={id}/>;
 return <section className="zer0-diff-file" id={id} aria-label={COPY.diffRegion(path)}>
  <header className="zer0-diff-header"><code className="zer0-diff-path">{path}</code></header>
  {loading?<p className="zer0-diff-notice" role="status">{COPY.loadingFile}</p>:<p className="zer0-diff-notice" role="status"><strong>{COPY.notAvailable}</strong> · {COPY.notAvailableDetail}</p>}
 </section>;
}
