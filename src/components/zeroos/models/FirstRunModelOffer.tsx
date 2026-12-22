import {useEffect, useRef, useState} from 'react';
import {MODEL_DOES_NOT_FIT, type FirstRunChoice, type FirstRunResult} from '../../../../shared/contracts/modelLibrary';
import {ModelLibraryRequestError, modelLibraryApi} from '../../../lib/zeroos/modelLibraryApi';

type Offer = Extract<FirstRunResult,{state:'offer'}>;
const label = (choice:FirstRunChoice) => choice.name+' ('+choice.variant+')';
const deferred = (offer:Offer) => 'zeroos-first-run-deferred:'+
  [offer.choices.chat, offer.choices.coding].map(choices=>choices.map(choice=>choice.id).sort().join('.')).join('/');

export function FirstRunModelOffer() {
  const [offer,setOffer] = useState<Offer|null>(null);
  const [editing,setEditing] = useState(false);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [retry,setRetry] = useState(false);
  const [attempt,setAttempt] = useState(0);
  const current = useRef(0);

  useEffect(()=>{
    const request = ++current.current;
    const controller = new AbortController();
    modelLibraryApi.offer(undefined,controller.signal).then(result=>{
      if (request !== current.current) return;
      if (result.state !== 'offer') {
        if (attempt) {
          setRetry(false);
          setNotice('Open Models to review your current choices.');
        }
        return;
      }
      setRetry(false);
      setNotice('');
      try { if (localStorage.getItem(deferred(result))) return; } catch { /* Storage is optional. */ }
      setOffer(result);
    }).catch(()=>{});
    return ()=>{++current.current;controller.abort();};
  },[attempt]);

  async function act(choice?:{chatId:string;codingId:string|null}) {
    if (!offer || busy) return;
    const request = ++current.current;
    setBusy(true);
    try {
      const result = choice ? await modelLibraryApi.offer(choice) : await modelLibraryApi.confirm(offer.offerId,offer.digest);
      if (request !== current.current) return;
      setOffer(result.state === 'offer' ? result : null);
      if (result.state === 'saved') {
        const model = offer.chat.name;
        if (result.chat === 'ready') setNotice(`Chat is ready with ${model}.`);
        else if (result.chat === 'unknown') setNotice('Choice saved. Open Models to check whether Chat is ready.');
        else if (result.reason === 'too-large') setNotice('Choice saved. ' + MODEL_DOES_NOT_FIT);
        else {
          const detail = result.reason === 'memory' ? `zeroOS is waiting for enough safe memory to load ${model}.`
            : result.reason === 'admission' ? 'Open Models to check whether this computer can load the model now.'
            : result.reason === 'another-model' ? 'Another selected model is already loaded.'
            : result.reason === 'load-unavailable' ? 'Check the selected model’s files in Settings → Models, then try again.'
            : 'Open Settings → Models to check its status.';
          setNotice(`Choice saved. Chat is waiting to load. ${detail}`);
        }
      } else if (result.state !== 'offer') {
        setNotice('The model offer changed. Open Models to check your choices.');
        setRetry(true);
      }
    } catch (error) {
      if (request === current.current) {
        setOffer(null);
        setNotice(error instanceof ModelLibraryRequestError ? error.message : 'Open Models to check whether your choices were saved.');
        setRetry(true);
      }
    } finally { if (request === current.current) setBusy(false); }
  }
  if (!offer) return notice ? <div className="px-4 py-2 text-sm">
    <p role="status">{notice}</p>
    {retry && <button onClick={()=>setAttempt(value=>value+1)}>Check setup again</button>}
  </div> : null;
  const same = offer.chat.id === offer.coding?.id;
  return <section aria-label="Local model setup" className="border-b border-border bg-panel px-4 py-3 text-sm text-fg">
    <p>{same ? label(offer.chat)+' is estimated to fit this computer. Use it for Chat and Coding?'
      : !offer.coding ? label(offer.chat)+' is estimated to fit this computer. Use it for Chat?'
      : 'Use '+label(offer.chat)+' for Chat and '+label(offer.coding)+' for Coding? Each is estimated to fit on its own. Available memory decides when both can run.'}</p>
    <p className="mt-1 break-all text-xs text-muted">
      {same ? 'Chat and Coding revision ' : 'Chat revision '}{offer.chat.revision}
      {offer.coding && !same && <> · Coding revision {offer.coding.revision}</>}
    </p>
    {editing && <div className="mt-2 flex flex-wrap gap-3">
      <label>Chat <select value={offer.chat.id} disabled={busy}
        onChange={event=>void act({chatId:event.target.value,codingId:offer.coding?.id??null})}>
        {offer.choices.chat.map(row=><option key={row.id} value={row.id}>{label(row)}</option>)}
      </select></label>
      {offer.choices.coding.length>0 && <label>Coding <select value={offer.coding?.id??''} disabled={busy}
        onChange={event=>void act({chatId:offer.chat.id,codingId:event.target.value||null})}>
        <option value="">Leave unset</option>
        {offer.choices.coding.map(row=><option key={row.id} value={row.id}>{label(row)}</option>)}
      </select></label>}
    </div>}
    <div className="mt-2 flex flex-wrap gap-4">
      <button disabled={busy} onClick={()=>void act()}>Approve and use</button>
      {!editing && (offer.choices.chat.length>1 || offer.choices.coding.length>0) &&
        <button disabled={busy} onClick={()=>setEditing(true)}>Choose another model</button>}
      <button disabled={busy} onClick={()=>{
        try {localStorage.setItem(deferred(offer),'1');} catch { /* Remain dismissed for this Open. */ }
        setOffer(null);
      }}>Not now</button>
    </div>
  </section>;
}
