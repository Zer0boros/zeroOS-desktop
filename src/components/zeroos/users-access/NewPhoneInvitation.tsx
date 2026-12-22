import {useEffect,useState,useSyncExternalStore} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {Smartphone} from 'lucide-react';
import {HostPhoneInviteController,validInviteName,type HostPhoneInviteState} from '@/lib/zeroos/hostPhoneInvitation';
import {phoneHostIdentity} from '@/lib/zeroos/usersAccessBoard';
import {studioAccess} from '@/lib/zeroos/studioAccess';
import {PhoneInvitationQr} from './PhoneInvitationQr';

/** Secrets are read again at the user gesture; an expired or ended native session cannot copy/share them. */
export function PhoneInvitationDelivery({controller:c}:{controller:HostPhoneInviteController}){
 const [message,setMessage]=useState('');
 async function send(kind:'text'|'passphrase'|'share'){
  c.refresh();const delivery=c.snapshot().result?.delivery;if(!delivery)return;
  try{if(kind==='share'){if(typeof navigator.share!=='function')throw Error('share');await navigator.share({text:delivery.text});}
   else{if(typeof navigator.clipboard?.writeText!=='function')throw Error('clipboard');await navigator.clipboard.writeText(delivery[kind]);}
   if(c.snapshot().result?.delivery===delivery)setMessage(kind==='share'?'Invitation shared. Send the passphrase separately.':kind==='text'?'Invitation copied.':'Passphrase copied.');
  }catch{if(c.snapshot().result?.delivery===delivery)setMessage(kind==='share'?'Sharing was not completed. You can copy the invitation instead.':'Copy was not confirmed. Select and copy the text below.');}
 }
 const d=c.snapshot().result?.delivery;if(!d)return null;
 return <div className="space-y-4" data-phone-invite-delivery>
  <PhoneInvitationQr text={d.text} passphrase={d.passphrase}/>
  <div><label className="ua-field-label" htmlFor="new-phone-invitation">Invitation</label><textarea id="new-phone-invitation" className="ua-field" value={d.text} readOnly rows={3} spellCheck={false}/><div className="ua-row wrap"><button type="button" className="ua-btn" onClick={()=>void send('text')}>Copy invitation</button>{typeof navigator!=='undefined'&&typeof navigator.share==='function'&&<button type="button" className="ua-btn" onClick={()=>void send('share')}>Share invitation</button>}</div></div>
  <div><label className="ua-field-label" htmlFor="new-phone-passphrase">Passphrase</label><input id="new-phone-passphrase" className="ua-field" value={d.passphrase} readOnly spellCheck={false}/><button type="button" className="ua-btn" onClick={()=>void send('passphrase')}>Copy passphrase</button></div>
  <p className="ua-subtle">Scan the code once, or copy or share the invitation and send the passphrase separately. They paste both into the phone app, then wait for approval. Closing this screen clears these details.</p>{message&&<p role="status">{message}</p>}
 </div>;
}
export function newPhoneInvitationBody(s:HostPhoneInviteState,c:HostPhoneInviteController){
 return <div className="ua-dlg" data-ua-dialog="new-phone-invitation"><Dialog.Title asChild><h2>Invite to the phone app</h2></Dialog.Title>
  <Dialog.Description asChild><p>They join as a standard user with their own chats and files. Only the Admin can make someone Super.</p></Dialog.Description>
  {s.phase==='draft'&&<form onSubmit={e=>{e.preventDefault();void c.create();}}><label className="ua-field-label">Their name<input className="ua-field" value={s.name} maxLength={80} autoComplete="off" disabled={s.busy} onChange={e=>c.name(e.target.value)}/></label><div className="acts"><button type="submit" className="ua-btn primary" disabled={s.busy||!validInviteName(s.name)}>Create invitation</button></div></form>}
  {s.message&&<p role="status">{s.message}</p>}
  {s.result?.delivery&&<PhoneInvitationDelivery controller={c}/>}
  <div className="acts">{c.canCheck()&&s.phase==='result'&&(!s.result||['pending','unknown','person-created'].includes(s.result.state))&&<button type="button" className="ua-btn" disabled={s.busy} onClick={()=>void c.check()}>Check request status</button>}<button type="button" className="ua-btn" onClick={()=>c.close()}>{s.busy?'Cancel request':'Done'}</button></div>
 </div>;
}
export function NewPhoneInvitation({controller}:{controller?:HostPhoneInviteController}){
 const [c]=useState(()=>controller??new HostPhoneInviteController(phoneHostIdentity)),s=useSyncExternalStore(c.subscribe,c.snapshot,c.snapshot);
 useEffect(()=>{const stop=studioAccess.subscribe(()=>c.refresh()),tick=setInterval(()=>c.refresh(),1000),hide=()=>{if(document.hidden)c.close();};document.addEventListener('visibilitychange',hide);return()=>{stop();clearInterval(tick);document.removeEventListener('visibilitychange',hide);c.clear();};},[c]);
 return <><button type="button" className="ua-btn primary" data-ua-primary-invite onClick={()=>void c.open()} disabled={s.busy}><Smartphone className="ua-icon" aria-hidden="true"/>Invite to phone app</button>
  <Dialog.Root open={s.open} onOpenChange={open=>{if(!open)c.close();}}><Dialog.Portal><Dialog.Overlay className="ua-overlay" data-users-access=""/><Dialog.Content className="ua-dialog" data-users-access="">{newPhoneInvitationBody(s,c)}</Dialog.Content></Dialog.Portal></Dialog.Root>
 </>;
}
