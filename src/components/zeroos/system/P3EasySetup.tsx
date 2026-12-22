/** 205 S8-a/S8-b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8, §10; Owner L251): the two Network setup sections.
 * Presentation only: no fetch, key storage or authority. "Your iPhone" names the server's setup state in plain words; the manual
 * path stays behind Advanced as "Set up by hand". "Other computers (browser)" is the route 2 step list around Home network Set up. */
import type {ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Panel} from '../primitives';
import type {P3NetworkPresentationProps,P3ConnectForm} from './P3NetworkSetup';
import type {P3Cleanup} from '../../../../shared/contracts/p3Setup';
import type {PrivateRouteBinding} from '../../../../shared/contracts/privateConnection';
import type {PrivateDnsStatus} from '../../../../shared/contracts/privateDns';
import * as copy from './easySetupCopy';
import {P3_NETWORK_COPY} from '../../../../shared/contracts/p3NetworkStatus';

const EYEBROW='text-xs font-semibold tracking-wide text-muted uppercase';
const Link=({href,children}:{href:string;children:ReactNode})=><a className="inline-flex rounded-md border border-border px-3 py-2 text-sm" href={href} target="_blank" rel="noreferrer">{children}</a>;

const FIELD='mt-2 block';
const NO_FORM:P3ConnectForm={setupKey:'',networkId:'',accountDone:false,working:false,outcome:null,onSetupKey(){},onNetworkId(){},onAccountDone(){},onConnect(){},onStartOver(){},onFinish(){}};
/** 205 S8-b (§10 I-1 steps 2-3): the setup key and network ID fields. The key field is never filled from the server. */
function keySteps(f:P3ConnectForm,disabled:boolean){
 return <>
  <li><p className="font-medium">{copy.I1_STEP2_TITLE}</p><p className="mt-1">{copy.I1_STEP2}</p><div className="mt-2"><Link href={copy.TAILSCALE_LINKS.keys}>{copy.KEYS_LINK}</Link></div>
   <label className={FIELD}>{copy.SETUP_KEY}<Input type="password" value={f.setupKey} disabled={disabled} onChange={e=>f.onSetupKey(e.target.value)} autoComplete="off" spellCheck={false} maxLength={510}/></label><p className="mt-1 text-muted">{copy.SETUP_KEY_HINT}</p></li>
  <li><p className="font-medium">{copy.I1_STEP3_TITLE}</p><p className="mt-1">{copy.I1_STEP3}</p><div className="mt-2"><Link href={copy.TAILSCALE_LINKS.general}>{copy.GENERAL_LINK}</Link></div>
   <label className={FIELD}>{copy.NETWORK_ID}<Input value={f.networkId} disabled={disabled} onChange={e=>f.onNetworkId(e.target.value)} autoComplete="off" spellCheck={false} maxLength={128}/></label></li>
 </>;
}
const touchId=<p className="mt-1 text-muted">{copy.TOUCH_ID}</p>;
const cleanupActions={
 device:{action:'Remove',page:'Machines',href:copy.TAILSCALE_LINKS.machines},
 key:{action:'Revoke',page:'Keys',href:copy.TAILSCALE_LINKS.keys},
 client:{action:'Revoke',page:'Trust credentials',href:copy.TAILSCALE_LINKS.trustCredentials},
} as const;
function CleanupInstructions({cleanup,possible=false}:{cleanup:P3Cleanup;possible?:boolean}){
 return <div className="mt-3 space-y-2 text-sm" data-iphone-cleanup>
  {possible&&<p>{cleanup.items.length?copy.START_AGAIN_NAMES:copy.START_AGAIN_UNKNOWN}</p>}
  {cleanup.items.length>0&&<ul className="list-disc space-y-1 pl-5">
   {cleanup.items.map(({kind,name},i)=>{
    const step=cleanupActions[kind];
    return <li key={i}>{step.action} <span className="break-all font-medium">{name}</span> on <a className="underline" href={step.href} target="_blank" rel="noreferrer">{step.page}</a>.</li>;
   })}
  </ul>}
  {cleanup.dedicated&&<div><p>{copy.CLEANUP_ALTERNATIVE}</p><Link href={copy.TAILSCALE_LINKS.deleteNetwork}>{copy.GENERAL_LINK}</Link></div>}
 </div>;
}
/** The live status line and the screen for each server state (§5.8 table, §10 I-0..I-4, S8-b E8/E9). */
function iphoneScreen(p:P3NetworkPresentationProps):{status:string;body?:ReactNode}{
 const c=p.view?.custody,f=p.connect??NO_FORM,disabled=p.busy||p.locked||p.restart||p.uncertain,filled=!!f.setupKey&&!!f.networkId.trim();
 if(f.working&&f.moving)return {status:copy.START_AGAIN_MOVING,body:touchId};
 if(f.working)return {status:copy.TOUCH_ID,body:<ul className="mt-3 space-y-1 text-sm" data-iphone-working>{copy.I2_LINES.map(line=><li key={line}>{line}</li>)}</ul>};
 if(p.restart&&p.view?.cleanup)return {status:copy.START_AGAIN_DONE,body:<><CleanupInstructions cleanup={p.view.cleanup} possible/><p className="mt-3 text-sm">{copy.START_AGAIN_CONNECT}</p></>};
 if(p.restart&&f.outcome==='done')return {status:copy.I3,body:<div className="mt-2"><Link href={copy.TAILSCALE_LINKS.keys}>{copy.KEYS_LINK}</Link></div>};
 if(p.restart&&f.outcome==='unfinished')return {status:p.message||copy.UNFINISHED_RESTART};
 if(p.restart)return {status:copy.P3_RESTART_LINE};
 if(p.uncertain)return {status:p.unconfirmedProvider?P3_NETWORK_COPY.inviteKeyNotReplaced:copy.P3_UNCERTAIN_LINE};
 if(!c)return {status:p.message?copy.LOAD_FAILED:'Working on it…'};
 if(c.state==='no-package')return {status:copy.NO_PACKAGE};
 if(c.state==='old-data')return {status:copy.OLD_DATA};
 if(c.state==='unavailable')return {status:copy.UNREADABLE};
 if(c.state==='configured'){
  const provider=p.view?.provider?.state;
  if(provider==='unavailable')return {status:copy.PROVIDER_UNREADABLE};
  if(p.invitationsBlocked&&provider==='absent')return {status:'No invite key is set up. Turn zeroOS off, then open Advanced → Set up by hand.'};
  if(p.invitationsBlocked)return {status:'New invitations are unavailable. Check again in a moment.'};
  if(provider==='configured')return {status:p.locked?copy.I4:copy.SET_UP_OFF};
 }
 if(p.locked)return {status:copy.I0};
 if(c.state==='incomplete'&&c.finish)return {status:copy.E9_FINISH,body:<div className="mt-3"><Button disabled={disabled} onClick={f.onFinish}>{copy.FINISH}</Button>{touchId}</div>};
 if(c.state==='incomplete')return {status:copy.START_AGAIN_READY,body:<div className="mt-3"><Button disabled={disabled} onClick={f.onStartOver}>{copy.START_AGAIN}</Button>{touchId}</div>};
 if(c.state!=='not-set-up'&&c.state!=='absent')return {status:copy.BY_HAND};
 const status=!f.accountDone?copy.I1_STATUS:!f.setupKey?copy.I1_STEP2_STATUS:!f.networkId.trim()?copy.I1_STEP3_STATUS:copy.CONNECT_READY;
 return {status,body:<ol className="mt-3 space-y-3 text-sm" data-iphone-steps>
  <li><p className="font-medium">{copy.I1_STEP1_TITLE}</p><p className="mt-1">{copy.I1_STEP1}</p><div className="mt-2 flex flex-wrap gap-2"><Link href={copy.TAILSCALE_LINKS.signUp}>{copy.I1_SIGN_UP}</Link>{!f.accountDone&&<Button variant="outline" disabled={disabled} onClick={f.onAccountDone}>{copy.DONE_THIS}</Button>}</div></li>
  {/* One step at a time (§10 rule 2): steps 2-3 and Connect appear after "I've done this". */}
  {f.accountDone&&keySteps(f,disabled)}
  {f.accountDone&&<li><Button disabled={disabled||!filled} onClick={f.onConnect}>{copy.CONNECT}</Button>{touchId}</li>}
 </ol>};
}
export function P3EasySetupPresentation(p:P3NetworkPresentationProps&{manual?:(props:P3NetworkPresentationProps)=>ReactNode}){
 const screen=iphoneScreen(p),failed=!p.view&&!!p.message;
 return <Panel><section aria-label={copy.YOUR_IPHONE} data-your-iphone>
  <p className={EYEBROW}>{copy.YOUR_IPHONE}</p>
  <p className="mt-2 text-sm" role="status">{screen.status}</p>
  {/* 205 S8-b: the last result in words (a refusal's line with its next step); the manual path below shows no second copy. */}
  {p.view&&p.message&&p.message!==screen.status&&<p className="mt-2 text-sm" role="status" data-iphone-message>{p.message}</p>}
  {p.cleanup&&<CleanupInstructions cleanup={p.cleanup}/>}
  {screen.body}
  {failed&&<div className="mt-3"><Button variant="outline" disabled={p.busy} onClick={p.onRefresh}>{copy.CHECK_AGAIN}</Button></div>}
  {p.advanced&&p.manual&&<details className="mt-4 text-sm" data-set-up-by-hand><summary>{copy.SET_UP_BY_HAND}</summary>{p.manual({...p,advanced:true,message:''})}</details>}
 </section></Panel>;
}

/** 205 S8-e (§9.3, §10 O-cert): step 7. ``sha256`` is the fingerprint the server computed from the bytes it served (Advanced
 *  only); ``thumbprint`` is the SHA-1 of the same verified bytes, in the Windows certificate window's form (205 S8-b item 4). */
export type CertificateStep={busy:boolean;sha256:string|null;thumbprint:string|null;message:string;onSave?():void};
/** 206 route 2 (S8-d): step 4. ``status`` is the Supervisor's read of the name service ('checking' before the first read,
 *  'failed' when it could not be read); ``copied`` is the outcome of the last [Copy the address]. */
export type NameServiceStep={status:PrivateDnsStatus|'checking'|'failed';copied:'copied'|'failed'|null;onCopy?():void};
/** The step 4 status line in words; zeroOS off always reads "turn zeroOS on". */
export function nameServiceLine(running:boolean,status:NameServiceStep['status'],time=(iso:string)=>new Date(iso).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})){
 if(!running)return copy.DNS_STATUS_OFF;
 if(status==='checking')return copy.DNS_STATUS_CHECKING;
 if(status==='failed')return copy.DNS_STATUS_UNKNOWN;
 if(status.state==='answering')return status.lastAnsweredAt?copy.DNS_STATUS_WORKING(time(status.lastAnsweredAt)):status.answeredBefore?copy.DNS_STATUS_READY_AGAIN:copy.DNS_STATUS_WAITING;
 if(status.state==='port-busy')return copy.E_R3;
 if(status.state==='not-running')return copy.DNS_STATUS_NOT_RUNNING;
 return copy.DNS_STATUS_UNKNOWN;
}
/** §10 O-0/O-1: the route 2 steps. ``control`` is the existing Home network row (step 2's Set up / Change / Remove). */
export function OtherComputersSection({running,route,control,routeMessage,certificate,nameService,advanced=false}:{running:boolean;route?:PrivateRouteBinding;control:ReactNode;routeMessage?:string;certificate?:CertificateStep;nameService?:NameServiceStep;advanced?:boolean}){
 const status=!route?copy.O_STATUS_NOT_SET:running?copy.O_STATUS_SET_ON:copy.O_STATUS_SET_OFF;
 const step=(index:number,extra?:ReactNode)=><li key={index}><p>{copy.O1_STEPS[index]}</p>{extra}</li>;
 return <Panel><section aria-label={copy.OTHER_COMPUTERS} data-other-computers>
  <p className={EYEBROW}>{copy.OTHER_COMPUTERS}</p>
  {running&&<p className="mt-2 text-sm">{copy.O0}</p>}
  <p className="mt-2 text-sm" role="status">{status}</p>
  <ol className="mt-3 list-decimal space-y-3 pl-5 text-sm" data-browser-steps>
   {step(0,<div className="mt-2"><Link href={copy.TAILSCALE_LINKS.download}>{copy.O1_DOWNLOAD}</Link></div>)}
   {step(1,<div className="mt-1">{control}{routeMessage&&<p className="text-sm" role="status">{routeMessage}</p>}</div>)}
   {step(2)}
   {/* 206 route 2 (S8-d): the address, the DNS page, Copy, and the live status of zeroOS's own name service. */}
   {step(3,route?<div className="mt-2" data-name-service>
    <p>{copy.DNS_ADDRESS} <span className="select-all font-mono" data-dns-address>{route.ipv4}</span></p>
    <div className="mt-2 flex flex-wrap items-center gap-2"><Link href={copy.TAILSCALE_LINKS.dns}>{copy.DNS_OPEN}</Link><Button variant="outline" disabled={!nameService?.onCopy} onClick={nameService?.onCopy}>{copy.DNS_COPY}</Button></div>
    {nameService?.copied&&<p className="mt-1 text-sm" role="status">{nameService.copied==='copied'?copy.DNS_COPIED:copy.DNS_COPY_FAILED}</p>}
    <p className="mt-2 text-sm" role="status" data-name-service-status>{nameServiceLine(running,nameService?.status??'checking')}</p>
   </div>:<p className="mt-1 text-muted">{copy.DNS_ADDRESS_LATER}</p>)}
   {step(4)}
   {step(5)}
   {step(6,<div className="mt-2" data-save-certificate>
    <Button variant="outline" disabled={!certificate?.onSave||certificate.busy} onClick={certificate?.onSave}>{copy.SAVE_CERTIFICATE}</Button>
    {certificate?.message&&<p className="mt-1 text-sm" role="status">{certificate.message}</p>}
    <p className="mt-2 font-medium">{copy.CERT_WARNING}</p>
    <ol className="mt-2 list-decimal space-y-1 pl-5">{copy.CERT_WINDOWS_STEPS.map(line=><li key={line}>{line}</li>)}<li className="break-words">{certificate?.thumbprint?copy.CERT_THUMBPRINT(certificate.thumbprint):copy.CERT_THUMBPRINT_LATER}</li></ol>
    {advanced&&certificate?.sha256&&<p className="mt-2 break-all text-muted">{copy.CERT_SHA256(certificate.sha256)}</p>}
   </div>)}
   {step(7)}
  </ol>
 </section></Panel>;
}
