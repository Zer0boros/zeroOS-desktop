import {useMemo} from 'react';
import {encodeP3InvitationQr} from '../../../../shared/contracts/p3InvitationQr';
import {qrSvg} from '@/lib/zeroos/qr';

/** Presentation only. The parent owns authority, expiry and secret retirement. */
export function PhoneInvitationQr({text,passphrase}:{text:string;passphrase:string}) {
 const svg=useMemo(()=>{try{return qrSvg(encodeP3InvitationQr(text,passphrase));}catch{return null;}},[text,passphrase]);
 if(!svg)return <p className="ua-subtle" role="status">QR unavailable. Copy the invitation and passphrase below instead.</p>;
 return <section className="ua-phone-qr-section" aria-label="Scan invitation">
  <p className="ua-field-label">Scan once in the zeroOS phone app</p>
  <div className="ua-phone-qr" role="img" aria-label="Invitation QR code" dangerouslySetInnerHTML={{__html:svg}}/>
  <p className="ua-subtle">One scan includes the invitation and passphrase, so nothing else needs sending. Show it only to the person you’re inviting. They still need approval.</p>
 </section>;
}
