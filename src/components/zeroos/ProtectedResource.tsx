import {useEffect,useRef,useState,useSyncExternalStore,type ImgHTMLAttributes,type AnchorHTMLAttributes,type SyntheticEvent} from 'react';
import {toast} from 'sonner';
import {studioAccess,studioContentIdentity} from '@/lib/zeroos/studioAccess';
/** Presentation custody only; actual HTTP proof and Identity admission protect every read. */
export function ProtectedImage(props:ImgHTMLAttributes<HTMLImageElement>){
  const access=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get);
  const [loaded,setLoaded]=useState<{source:string;url:string;identity:string}|null>(null);
  const protectedSource=props.src?.startsWith('http://127.0.0.1:8787/')&&access.phase!=='disabled';
  const identity=studioContentIdentity(access);
  // Fixpack B-1: reads happen only while access is 'allowed'. During a recheck ('checking', e.g. a tab
  // hide/return) nothing is fetched, the last good bitmap stays on screen and no error is reported; once
  // access is allowed again the image is re-read. Only a refusal while access is allowed is an error.
  const allowed=access.phase==='allowed';
  // A failed protected fetch never reaches the <img>, so report it through the caller's onError
  // (GeneratedImagePreview then shows 'Generated image preview unavailable.'). Kept in a ref so a new
  // handler identity does not refetch.
  const onError=useRef(props.onError);onError.current=props.onError;
  // The shown object URL is revoked only when it is replaced, dropped or unmounted, never by a recheck.
  const shown=useRef<string|undefined>(undefined);
  useEffect(()=>()=>{if(shown.current)URL.revokeObjectURL(shown.current);shown.current=undefined;},[]);
  useEffect(()=>{
    const show=(next:{source:string;url:string;identity:string}|null)=>{const previous=shown.current;shown.current=next?.url;setLoaded(next);if(previous&&previous!==next?.url)URL.revokeObjectURL(previous);};
    if(!protectedSource||!identity||loaded&&loaded.identity!==identity)show(null);
    if(!protectedSource||!props.src||!allowed||!identity)return;
    const controller=new AbortController(),source=props.src;
    const current=()=>!controller.signal.aborted&&studioAccess.get().phase==='allowed'&&studioContentIdentity()===identity;
    void fetch(source,{credentials:'include',cache:'no-store',signal:controller.signal}).then(async response=>{if(!response.ok)throw Error('Asset unavailable');return response.blob();}).then(blob=>{if(!current())return;show({source,identity,url:URL.createObjectURL(blob)});}).catch(()=>{if(!current())return;show(null);onError.current?.(new Event('error') as unknown as SyntheticEvent<HTMLImageElement,Event>);});
    return()=>controller.abort();
  },[props.src,protectedSource,allowed,access.generation,identity]);
  return <img {...props} src={protectedSource?(identity&&loaded?.identity===identity&&loaded.source===props.src?loaded.url:undefined):props.src}/>;
}
/** Calls onAllowed each time access becomes 'allowed' again after a recheck (a new allowed generation),
 *  so a failure flag shown during or before the recheck is cleared and the image is read again. */
export function useAccessAllowedAgain(onAllowed:()=>void){
  const access=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get);
  const allowedGeneration=access.phase==='allowed'?access.generation:null;
  const last=useRef(allowedGeneration);const callback=useRef(onAllowed);callback.current=onAllowed;
  useEffect(()=>{if(allowedGeneration===null||allowedGeneration===last.current)return;last.current=allowedGeneration;callback.current();},[allowedGeneration]);
}
/** Hook-free host for useAccessAllowedAgain inside larger components (keeps their hook order unchanged). */
export function AccessAllowedAgain({onAllowed}:{onAllowed:()=>void}){useAccessAllowedAgain(onAllowed);return null;}
export async function downloadProtectedResource(url:string,filename?:string){
  if(!studioAccess.get().enabled){window.location.href=url;return;}
  try {
  const response=await fetch(url,{credentials:'include',cache:'no-store'});if(!response.ok)throw Error('Download unavailable. Recheck local access.');
  const blob=await response.blob();const object=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=object;anchor.download=filename??'download';anchor.click();setTimeout(()=>URL.revokeObjectURL(object),1000);
  } catch(error) {toast.error('Download unavailable. Recheck local access.');throw error;}
}
export function ProtectedDownload(props:AnchorHTMLAttributes<HTMLAnchorElement>){return <a {...props} onClick={event=>{props.onClick?.(event);if(event.defaultPrevented||!studioAccess.get().enabled||!props.href)return;event.preventDefault();void downloadProtectedResource(props.href,typeof props.download==='string'?props.download:undefined).catch(()=>undefined);}}/>;}
