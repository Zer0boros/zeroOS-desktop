import {useRef,useState,type ReactNode} from 'react';
type CopyStatus='idle'|'copied'|'refused'|'unavailable'|'failed';
const failures:Record<Exclude<CopyStatus,'idle'|'copied'>,string>={refused:'the system did not allow clipboard access for this click.',unavailable:'clipboard access is not available here.',failed:'the clipboard did not confirm the copy.'};
const refusal=(error:unknown):CopyStatus=>['NotAllowedError','SecurityError'].includes(String((error as {name?:unknown}|null)?.name))?'refused':'failed';
/** Copy the source string, never reconstructed rendered text. The clipboard is asked synchronously
 * inside the click (WebKit grants writes only during the click's user activation); only a resolved
 * write reports Copied, and only the newest attempt may set the shown outcome. */
export function CopyText({text,label='Copy answer',fallback='Select and copy the text manually.',buttonClass,icon}:{text:string;label?:string;fallback?:string;buttonClass?:string;icon?:ReactNode}){
 const [status,setStatus]=useState<CopyStatus>('idle'),attempt=useRef(0);
 function copy(){
  const id=++attempt.current,settle=(next:CopyStatus)=>{if(attempt.current===id)setStatus(next);};
  setStatus('idle');let write:Promise<void>;
  try{const clipboard=typeof navigator==='undefined'?undefined:navigator.clipboard;if(typeof clipboard?.writeText!=='function'){settle('unavailable');return;}write=clipboard.writeText(text);}
  catch(error){settle(refusal(error));return;}
  void Promise.resolve(write).then(()=>settle('copied'),error=>settle(refusal(error)));
 }
 return <span data-transcript-noncontent="" className="zero-copy-text"><button type="button" className={buttonClass} aria-label={status==='copied'?'Copied':label} onClick={copy}>{icon}{status==='copied'?'Copied':label}</button>{status!=='idle'&&status!=='copied'&&<span role="status">Copy unavailable: {failures[status]} {fallback}</span>}</span>;
}
