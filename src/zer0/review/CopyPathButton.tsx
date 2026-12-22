import {useRef,useState} from 'react';
import {REVIEW_COPY as COPY} from './reviewCopy';

type Status='idle'|'copied'|'failed';
/**
 * "Copy path" with its own accessible name per file (CR note 4 on 913d438). Same clipboard rules as
 * components/zeroos/CopyText (not edited): ask synchronously inside the click (WebKit user activation),
 * report Copied only after the write resolves, and only the newest attempt sets the shown outcome.
 */
/** `path`: absolute path copied; `shownPath`: the path the row shows (names the button). */
export function CopyPathButton({path,shownPath}:{path:string;shownPath:string}){
 const [status,setStatus]=useState<Status>('idle'),attempt=useRef(0);
 function copy(){
  const id=++attempt.current,settle=(next:Status)=>{if(attempt.current===id)setStatus(next);};
  setStatus('idle');
  try{
   const clipboard=typeof navigator==='undefined'?undefined:navigator.clipboard;
   if(typeof clipboard?.writeText!=='function'){settle('failed');return;}
   void Promise.resolve(clipboard.writeText(path)).then(()=>settle('copied'),()=>settle('failed'));
  }catch{settle('failed');}
 }
 const E=COPY.ending;
 return <span className="zer0-ending-copy-path" data-transcript-noncontent="">
  <button type="button" className="zer0-ending-copy" aria-label={status==='copied'?E.copiedPathOf(shownPath):E.copyPathLabel(shownPath)} onClick={copy}>{status==='copied'?E.copied:E.copyPath}</button>
  {status==='failed'&&<span role="status"> {E.copyPathFailed}</span>}
 </span>;
}
