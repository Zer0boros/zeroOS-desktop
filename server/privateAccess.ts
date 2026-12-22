/** One composition injected into the existing Supervisor; default is closed. */
import {residentPersonalImageEngine} from './personalImageEngine.js';
import type {IdentityRuntime} from './identity.js';
import type {RequiredRootBinding} from './identitySelection.js';
import {createPrivateServer,type PersonalAssets,type PersonalReplyProvider} from './privateListener.js';
import {LEGACY_PRIVATE_AUTHORITY,sameAuthority} from '../shared/contracts/privateConnection.js';
import type {AssociatedApps} from '../shared/contracts/associatedDomains.js';
import {enrolledAuthority,sameEnrolled} from './enrolledAuthority.js';
import {createPrivateTransport,type PrivateTransportResource,type PrivateTransportSettings} from './privateTransport.js';
export function composePrivateAccess(identity:IdentityRuntime,binding:RequiredRootBinding|null,selection?:{kind?:'access';assets:PersonalAssets;transport:PrivateTransportSettings&{binary:string};associatedApps?:AssociatedApps},replyProvider?:PersonalReplyProvider):PrivateTransportResource {
 if(replyProvider&&!selection)throw Error('Replies require explicit preview selection.');
 if(!selection)return {selected:false,running:()=>false,stop:async()=>{},start:async()=>{throw Error('Private access has not been qualified and selected.');}};
 if(selection.kind==='access'){
  // RB3 phone phase 1: the installed production build, only through its stored portless profile.
  if(!binding||binding.selection.scope!=='production'||!binding.selection.personalAccess||binding.selection.personalPreview!==undefined||selection.transport.authority?.mode!=='stored-profile')throw Error('Only an explicitly selected installed Personal access is supported.');
  // RB3 phone phase 2 reply gate: a provider only with the frozen schema-3 profile flag as selected through the backend pin (never the
  // marker alone). The transport then carries personalReplies, so privateTransport.ts:79 writes PERSONAL_REPLY_LIMITS.proxySeconds (655 >= the 650 s web client; better-chats-1, raised by parallel-gen-1).
  if(replyProvider&&binding.selection.personalAccess.personalReplies!==true)throw Error('Installed Personal replies are not enabled by the install profile.');
 }else if(!binding||binding.selection.scope!=='preview')throw Error('Only an explicitly selected disposable preview is supported.');
 // The transport (SNI/Host/site) and the identity (Host/Origin guard, proof URL, WebAuthn) must carry one identical tuple.
 if(!sameAuthority(selection.transport.authority??LEGACY_PRIVATE_AUTHORITY,identity.privateAuthority))throw Error('Private authority differs between transport and identity.');
 // Connection09 W61: the 443 association site and the Node AASA route are one selection; either alone fails closed.
 if((selection.transport.association===true)!==(selection.associatedApps!==undefined))throw Error('Private association selection is inconsistent.');
 const enrolled=enrolledAuthority(identity.snapshot());
 if(enrolled&&!sameEnrolled(enrolled,identity.privateAuthority))throw Error('Enrolled Personal authority differs from the selected connection.');
 const root=binding.selection.root,ca=selection.transport.caDirectory,socket=selection.transport.socket;
 if(ca===root||ca.startsWith(root+'/')||root.startsWith(ca+'/')||socket.startsWith(root+'/'))throw Error('Private transport custody overlaps content.');
 return createPrivateTransport(createPrivateServer(identity,binding,selection.assets,replyProvider,selection.associatedApps,identity.privateAuthority.personalTools?residentPersonalImageEngine:undefined),{...selection.transport,...(enrolled&&!selection.transport.certificate?{requireExistingCa:true as const}:{}),...(replyProvider?{personalReplies:true as const}:{})});
}
