import {PRIVATE_CA_CERTIFICATE_ENDPOINT,type PrivateCaCertificate} from '../../../shared/contracts/privateCa';
import {PRIVATE_DNS_STATUS_ENDPOINT,parsePrivateDnsStatus,type PrivateDnsStatus} from '../../../shared/contracts/privateDns';
import {PRIVATE_CONNECTION_ENDPOINT,parsePrivateConnection,isPrivateServiceMode,fixedPrivateProfile,type PrivateServiceMode,type PrivateConnectionInput,type PrivateConnectionView} from '../../../shared/contracts/privateConnection';
const API="http://127.0.0.1:8787";
export function createPrivateConnectionApi(base:string,request:typeof fetch=(...args)=>fetch(...args)){
 async function call(signal:AbortSignal,body?:{profile:PrivateConnectionInput;expectedRevision:number;configurationSha256:string}|{associationProposalSha256:string;expectedRevision:number;configurationSha256:string}|{serviceMode:PrivateServiceMode;expectedRevision:number;configurationSha256:string}|{routeAction:'select-current'|'remove';expectedRevision:number;configurationSha256:string},unchangedProfile?:PrivateConnectionView['profile']){
  const response=await request(base+PRIVATE_CONNECTION_ENDPOINT,{credentials:'include',cache:'no-store',signal,...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const envelope=await response.json(),v=envelope?.data;
  if(!response.ok||envelope?.ok!==true||!v||v.status!==(body?'restart-required':'ready')||typeof v.root!=='string'||!v.root.startsWith('/')||typeof v.storeId!=='string'||!Number.isSafeInteger(v.revision)||v.revision<0||!Number.isSafeInteger(v.epoch)||v.epoch<0||! /^[a-f0-9]{64}$/.test(v.configurationSha256)||!(v.legacyOrigin===null||v.legacyOrigin==='https://zeroos.home.arpa:8443'))throw Error('Configuration not confirmed. Refresh status; a restart may be required.');
  if(v.profile!==null){parsePrivateConnection(v.profile,true);if(v.profile.storeId!==v.storeId||Object.hasOwn(v.profile,'associatedApps'))throw Error('Profile binding differs.');}
  if(v.associationProposal!==undefined&&(!v.associationProposal||Object.keys(v.associationProposal).join(',')!=='sha256'||typeof v.associationProposal.sha256!=='string'||! /^[a-f0-9]{64}$/.test(v.associationProposal.sha256)))throw Error('Prepared phone setup unavailable.');
  if(body&&'profile'in body){
   const expected={...body.profile,...(unchangedProfile?.routeBinding?{version:2,routeBinding:unchangedProfile.routeBinding}:{}),storeId:undefined};
   if(!v.profile||JSON.stringify({...v.profile,storeId:undefined})!==JSON.stringify(expected))throw Error('Saved profile differs.');
  }
  if(body&&'serviceMode'in body&&(!unchangedProfile||JSON.stringify(v.profile)!==JSON.stringify({...unchangedProfile,serviceMode:body.serviceMode})))throw Error('Saved personal tools setting differs.');
  if(body&&'associationProposalSha256'in body&&(JSON.stringify(v.profile)!==JSON.stringify(unchangedProfile)||v.associationProposal!==undefined))throw Error('Saved connection settings differ.');
  if(body&&'routeAction'in body){
   const withoutRoute=(profile:NonNullable<PrivateConnectionView['profile']>)=>({...profile,version:1,routeBinding:undefined});
   if(!unchangedProfile||!v.profile||JSON.stringify(withoutRoute(v.profile))!==JSON.stringify(withoutRoute(unchangedProfile))||(body.routeAction==='remove'?v.profile.routeBinding!==undefined:!v.profile.routeBinding))throw Error('Saved route differs.');
  }
  return v as PrivateConnectionView;
 }
 /** 205 S8-e (gate §9.3): read-only GET of the public root certificate and its fingerprint; exactly those two fields,
  *  one PEM certificate and no key material, or nothing. The file is saved by the page, never by this reader. */
 async function certificate(signal:AbortSignal):Promise<PrivateCaCertificate&{thumbprint:string}>{
  const response=await request(base+PRIVATE_CA_CERTIFICATE_ENDPOINT,{credentials:'include',cache:'no-store',signal});
  const envelope=await response.json(),v=envelope?.data;
  if(!response.ok||envelope?.ok!==true||!v||typeof v!=='object'||Object.keys(v).sort().join(',')!=='certificate,sha256'||typeof v.certificate!=='string'||typeof v.sha256!=='string'||! /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(v.sha256))throw Error('Certificate unavailable.');
  const blocks=v.certificate.match(/-----BEGIN [^-]+-----/g)??[];
  if(blocks.length!==1||blocks[0]!=='-----BEGIN CERTIFICATE-----'||/PRIVATE KEY/.test(v.certificate))throw Error('Certificate unavailable.');
  // The fingerprint the page shows must be the one of the bytes it saves: SHA-256 of the certificate's DER bytes.
  const body=/-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/.exec(v.certificate)?.[1].replace(/\s+/g,'');if(!body)throw Error('Certificate unavailable.');
  const der=Uint8Array.from(atob(body),c=>c.charCodeAt(0)),digest=new Uint8Array(await crypto.subtle.digest('SHA-256',der));
  if([...digest].map(b=>b.toString(16).padStart(2,'0').toUpperCase()).join(':')!==v.sha256)throw Error('Certificate unavailable.');
  // 205 S8-b item 4: the SHA-1 thumbprint of the same verified DER bytes, as the Windows certificate window shows it.
  const thumbprint=[...new Uint8Array(await crypto.subtle.digest('SHA-1',der))].map(b=>b.toString(16).padStart(2,'0')).join(' ');
  return {certificate:v.certificate,sha256:v.sha256,thumbprint};
 }
 /** 206 route 2 (S8-d): read-only GET of the name service's live state; exactly the closed shape, or nothing. */
 async function nameService(signal:AbortSignal):Promise<PrivateDnsStatus>{
  const response=await request(base+PRIVATE_DNS_STATUS_ENDPOINT,{credentials:'include',cache:'no-store',signal});
  const envelope=await response.json();
  if(!response.ok||envelope?.ok!==true)throw Error('Name service status unavailable.');
  return parsePrivateDnsStatus(envelope.data);
 }
 return {load:(signal:AbortSignal)=>call(signal),certificate,nameService,save:(profile:PrivateConnectionInput,view:PrivateConnectionView,signal:AbortSignal)=>call(signal,{profile,expectedRevision:view.revision,configurationSha256:view.configurationSha256},view.profile),
  changeServiceMode:async(serviceMode:PrivateServiceMode,view:PrivateConnectionView,signal:AbortSignal)=>{
   if(view.status!=='ready'||!view.profile||!isPrivateServiceMode(serviceMode)||view.profile.serviceMode===serviceMode)throw Error('Personal tools setting unavailable.');
   const saved=await call(signal,{serviceMode,expectedRevision:view.revision,configurationSha256:view.configurationSha256},view.profile);
   if(saved.root!==view.root||saved.storeId!==view.storeId||saved.epoch!==view.epoch||saved.revision!==view.revision)throw Error('Saved personal tools authority differs.');
   return saved;
  },
  changeRoute:async(routeAction:'select-current'|'remove',view:PrivateConnectionView,signal:AbortSignal)=>{
   // 205 S8-a D2b: with no stored profile, select-current returns the server-built fixed profile (shared constant) plus the route.
   const unchanged=view.profile??(routeAction==='select-current'?fixedPrivateProfile(view.storeId):null);
   if(view.status!=='ready'||!unchanged||unchanged.bindAddress!=='127.0.0.1'||unchanged.listenPort===undefined||(routeAction==='remove'&&!unchanged.routeBinding))throw Error('Private route selection unavailable.');
   const saved=await call(signal,{routeAction,expectedRevision:view.revision,configurationSha256:view.configurationSha256},unchanged);
   if(saved.root!==view.root||saved.storeId!==view.storeId||saved.epoch!==view.epoch||saved.revision!==view.revision)throw Error('Saved route authority differs.');
   return saved;
  },
  applyAssociation:(view:PrivateConnectionView,signal:AbortSignal)=>{
   if(view.status!=='ready'||!view.profile||!view.associationProposal||! /^[a-f0-9]{64}$/.test(view.associationProposal.sha256))throw Error('Prepared phone setup unavailable.');
   return call(signal,{associationProposalSha256:view.associationProposal.sha256,expectedRevision:view.revision,configurationSha256:view.configurationSha256},view.profile);
  }};
}
export const privateConnectionApi=createPrivateConnectionApi(API);
