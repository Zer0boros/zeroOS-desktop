import {useLayoutEffect,useRef,useState} from 'react';
import {PersonalRequestError,type PersonalClient} from '../../client/personalClient';

export type PersonalToolProps = {
  client:Pick<PersonalClient,'read'|'write'>; admitted:()=>boolean; onError:(error:unknown)=>void;
};

/** The signed grant belongs to this one mounted panel. Late results cannot populate another grant's view. */
export function usePersonalTool({admitted,onError}:PersonalToolProps,clear:()=>void) {
  const [status,setStatus] = useState(''), [busy,setBusy] = useState(false);
  const epoch = useRef(0), working = useRef(false);
  useLayoutEffect(() => () => { epoch.current++; working.current=false; }, []);
  async function run(work:(current:()=>boolean)=>Promise<void>) {
    if (working.current || !admitted()) return;
    const revision = ++epoch.current;
    const current = () => revision === epoch.current && admitted();
    working.current=true; setBusy(true); setStatus('');
    try { await work(current); }
    catch (err) {
      if (current()) {
        if (!(err instanceof PersonalRequestError && err.kind==='operation')) clear();
        setStatus(err instanceof Error ? err.message : 'Unavailable. Refresh to try again.');
        onError(err);
      }
    } finally { if (revision===epoch.current) { working.current=false; setBusy(false); } }
  }
  return {status,setStatus,busy,run};
}
