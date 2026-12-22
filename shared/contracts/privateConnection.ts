/** Host configuration only. This record neither activates transport nor issues authority. */
import {parseAssociatedApps,type AssociatedApps} from './associatedDomains.js';
export const PRIVATE_CONNECTION_ENDPOINT='/identity/private-connection';
/** listenPort (optional): loopback-only TCP port the transport listens on instead of 443 (see assertProfileListenPort). Absent = 443. */
export type ExternalPemReference={provider:'external-pem';certificate:string;privateKey:string};
/** RB3-NP: stored-profile-only TLS source. Caddy `tls internal` from the namespace's own private CA (the CA the legacy :8443 site already uses); no PEM, no key handling. Never a host-UI proposal. */
export type CaddyInternalTls={provider:'caddy-internal'};
export type PrivateServiceMode='personal-text-projects'|'personal-granted-tools-v1';
export const isPrivateServiceMode=(value:unknown):value is PrivateServiceMode=>value==='personal-text-projects'||value==='personal-granted-tools-v1';
export type PrivateConnectionInput={version:1;origin:string;rpId:string;bindAddress:string;listenPort?:number;serviceMode:PrivateServiceMode;certificate:ExternalPemReference};
/** Connection09 W61: associatedApps is a stored-profile-only slot (host file custody). A host-UI proposal can never carry it. */
export type PrivateRouteBinding={version:1;nodeId:string;tailnetDnsName:string;ipv4:string};
export type PrivateConnectionProfile=Omit<PrivateConnectionInput,'version'|'certificate'>&{version:1|2;routeBinding?:PrivateRouteBinding;certificate:ExternalPemReference|CaddyInternalTls;storeId:string;associatedApps?:AssociatedApps};
export type PrivateConnectionView={status:'ready'|'restart-required';root:string;storeId:string;epoch:number;revision:number;configurationSha256:string;profile:PrivateConnectionProfile|null;legacyOrigin:string|null;associationProposal?:{sha256:string}};
/** A final label that is all digits or 0x-hex makes WHATWG URL parse the host as IPv4; refuse it in every reader. */
const numericLastLabel=(host:string)=>/^(?:\d+|0x[0-9a-f]*)$/.test(host.slice(host.lastIndexOf('.')+1));
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
export function parsePrivateRouteBinding(value:unknown):PrivateRouteBinding {
 if(!exact(value,['version','nodeId','tailnetDnsName','ipv4'])||value.version!==1||typeof value.nodeId!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(value.nodeId)||typeof value.tailnetDnsName!=='string'||value.tailnetDnsName.length>253||!value.tailnetDnsName.endsWith('.ts.net')||!value.tailnetDnsName.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)))throw Error('Invalid private route binding.');
 assertProfileBind(value.ipv4);const ip=value.ipv4.split('.').map(Number);if(ip[0]!==100||ip[1]<64||ip[1]>127)throw Error('Private route requires own tailnet IPv4.');
 return structuredClone(value) as PrivateRouteBinding;
}
export function parsePrivateConnection(value:unknown,stored=false):PrivateConnectionInput|PrivateConnectionProfile {
 const slot=stored&&!!value&&typeof value==='object'&&Object.hasOwn(value,'associatedApps');
 const route=stored&&!!value&&typeof value==='object'&&Object.hasOwn(value,'routeBinding');
 const port=!!value&&typeof value==='object'&&Object.hasOwn(value,'listenPort');
 if(!exact(value,['version','origin','rpId','bindAddress','serviceMode','certificate',...(port?['listenPort']:[]),...(stored?['storeId']:[]),...(slot?['associatedApps']:[]),...(route?['routeBinding']:[])])||(route?value.version!==2:value.version!==1)||!isPrivateServiceMode(value.serviceMode))throw Error('Unsupported private connection profile.');
 const {origin,rpId,bindAddress,certificate}=value;
 if(typeof origin!=='string'||origin.length>320||!/^[\x21-\x7e]+$/.test(origin)||typeof rpId!=='string'||rpId.length>253||!rpId.includes('.')||!rpId.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))||/^\d+(\.\d+){3}$/.test(rpId)||numericLastLabel(rpId))throw Error('Canonical HTTPS DNS origin and RP required.');
 const url=new URL(origin);
 if(url.protocol!=='https:'||url.port==='0'||url.origin!==origin||url.hostname!==rpId||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Origin/RP mismatch.');
 assertProfileBind(bindAddress);
 if(route){parsePrivateRouteBinding(value.routeBinding);if(bindAddress!=='127.0.0.1'||!port)throw Error('Private route requires selected loopback listen port.');}
 if(port)assertProfileListenPort(bindAddress,value.listenPort,url.port===''?443:Number(url.port));
 const internalTls=stored&&exact(certificate,['provider'])&&certificate.provider==='caddy-internal';
 if(!internalTls&&(!exact(certificate,['provider','certificate','privateKey'])||certificate.provider!=='external-pem'||![certificate.certificate,certificate.privateKey].every(n=>typeof n==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.pem$/.test(n))||(certificate.certificate as string).toLowerCase()===(certificate.privateKey as string).toLowerCase()))throw Error('Contained PEM references required.');
 if(stored&&(typeof value.storeId!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.storeId)))throw Error('Invalid profile store binding.');
 const apps=slot?parseAssociatedApps(value.associatedApps):undefined; // Invalid slot: the whole stored profile is refused.
 return {...structuredClone(value),...(apps?{associatedApps:apps}:{})} as PrivateConnectionInput|PrivateConnectionProfile;
}
export type ExternalDataRoot={version:1;uuid:string;inode:string;storeId:string};
export function parseExternalDataRoot(value:unknown,root:string,layoutVersion:number):ExternalDataRoot {
 const components=root.split('/');
 if(layoutVersion!==2||components.length<4||components[0]!==''||components[1]!=='Volumes'||components.slice(2).some(part=>!part||part.startsWith('.')||/[\x00-\x1f\x7f]/.test(part))||
    !exact(value,['version','uuid','inode','storeId'])||value.version!==1||typeof value.uuid!=='string'||!/^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/.test(value.uuid)||
    typeof value.inode!=='string'||!/^[1-9][0-9]{0,19}$/.test(value.inode)||BigInt(value.inode)>2n**64n-1n||
    typeof value.storeId!=='string'||!/^[A-Za-z0-9-]{1,80}$/.test(value.storeId))throw Error('Invalid external data drive binding.');
 return structuredClone(value) as ExternalDataRoot;
}
export type SelectedConfiguration={dataRoot:string;layoutVersion:1|2;privateConnection?:PrivateConnectionProfile;externalRoot?:ExternalDataRoot};
export function parseSelectedConfiguration(value:unknown):SelectedConfiguration{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid selected configuration.');
 const v=value as Record<string,unknown>;
 if(!exact(v,['dataRoot','layoutVersion',...(Object.hasOwn(v,'privateConnection')?['privateConnection']:[]),...(Object.hasOwn(v,'externalRoot')?['externalRoot']:[])])||typeof v.dataRoot!=='string'||![1,2].includes(v.layoutVersion as number))throw Error('Invalid selected configuration.');
 if(Object.hasOwn(v,'privateConnection'))parsePrivateConnection(v.privateConnection,true);
 if(Object.hasOwn(v,'externalRoot'))parseExternalDataRoot(v.externalRoot,v.dataRoot,v.layoutVersion as number);
 return structuredClone(v) as SelectedConfiguration;
}
export const LEGACY_PRIVATE_ORIGIN='https://zeroos.home.arpa:8443';
/** 205 S8 D2/D2b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8, §9.1): the one fixed, secretless stored
 *  profile the Supervisor publishes when none is stored (portless zeroos.home.arpa, loopback 8443, Caddy internal TLS; no Team
 *  ID, no associatedApps). Server-built only: a browser never supplies any of its fields. */
export const fixedPrivateProfile=(storeId:string):PrivateConnectionProfile=>({version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId});
export const LEGACY_PRIVATE_RP='zeroos.home.arpa';
/** One process-selected Personal authority tuple. Origin, RP, Host and port never vary per request. */
export type PrivateAuthority=Readonly<{mode:'legacy-preview'|'stored-profile';origin:string;rpId:string;host:string;port:number;personalTools?:true}>;
/** Canonical HTTPS DNS origin whose hostname is the RP. Rejects anything a browser would serialize differently. */
export function canonicalHttpsOrigin(origin:unknown):URL|null {
 if(typeof origin!=='string'||origin.length>320||!/^[\x21-\x7e]+$/.test(origin))return null;
 let url:URL;try{url=new URL(origin);}catch{return null;}
 if(url.protocol!=='https:'||url.port==='0'||url.origin!==origin||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return null;
 if(!url.hostname.includes('.')||/^\d+(\.\d+){3}$/.test(url.hostname)||numericLastLabel(url.hostname)||!url.hostname.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x)))return null;
 return url;
}
function authority(mode:PrivateAuthority['mode'],origin:string,rpId:string):PrivateAuthority {
 const url=canonicalHttpsOrigin(origin);if(!url||url.hostname!==rpId)throw Error('Origin/RP mismatch.');
 return Object.freeze({mode,origin,rpId,host:url.host,port:url.port===''?443:Number(url.port)});
}
export const LEGACY_PRIVATE_AUTHORITY=/* @__PURE__ */authority('legacy-preview',LEGACY_PRIVATE_ORIGIN,LEGACY_PRIVATE_RP);
/** Derived only from a stored, store-bound profile; never from request, environment or browser input. */
export function profileAuthority(profile:PrivateConnectionProfile):PrivateAuthority {
 const p=parsePrivateConnection(profile,true),base=authority('stored-profile',p.origin,p.rpId);
 return p.serviceMode==='personal-granted-tools-v1'?Object.freeze({...base,personalTools:true as const}):base;
}
export function sameAuthority(a:PrivateAuthority,b:PrivateAuthority){return a.mode===b.mode&&a.origin===b.origin&&a.rpId===b.rpId&&a.host===b.host&&a.port===b.port&&a.personalTools===b.personalTools;}
/** Connection07 W66: name of the served page-authority meta. The server inserts it when serving '/' (server/personalPreview.ts,
 * from the one process-selected authority); the page trusts its own origin only when it equals this value exactly. */
export const PERSONAL_ORIGIN_META='zeroos-personal-origin';
/** Serve-time only (the on-disk asset and its integrity hash are not changed): inserts
 * <meta name="zeroos-personal-origin" content="ORIGIN"> before the single </head>. Throws on a non-canonical origin,
 * on a page that already names an authority, and unless there is exactly one </head>. */
export function withPersonalAuthority(html:string,origin:string):string{
 if(!canonicalHttpsOrigin(origin))throw Error('Personal authority unavailable.');
 if(html.includes(PERSONAL_ORIGIN_META))throw Error('Personal page already names an authority.');
 const at=html.indexOf('</head>');if(at<0||html.indexOf('</head>',at+1)>=0)throw Error('Personal page head differs.');
 return html.slice(0,at)+'<meta name="'+PERSONAL_ORIGIN_META+'" content="'+origin+'">'+html.slice(at);
}
/** Browser: the page's authority origin, or '' (no authority). Exactly one meta, canonical, exactly equal to location.origin.
 * Never a default, a prefix/host-only match or a legacy fallback. */
export function pageAuthorityOrigin(doc:{querySelectorAll(selector:string):ArrayLike<{getAttribute(name:string):string|null}>},locationOrigin:string):string{
 const metas=doc.querySelectorAll('meta[name="'+PERSONAL_ORIGIN_META+'"]');if(metas.length!==1)return '';
 const value=metas[0].getAttribute('content');
 return typeof value==='string'&&!!canonicalHttpsOrigin(value)&&value===locationOrigin?locationOrigin:'';
}
/** Browser ceremony gate: server-selected options must name exactly this page's canonical origin and its hostname as RP. No default, no legacy fallback. */
export function ceremonyMatchesPage(pageOrigin:string,start:{origin?:unknown;rpId?:unknown}):boolean{const url=canonicalHttpsOrigin(pageOrigin);return !!url&&url.origin===pageOrigin&&start.origin===pageOrigin&&start.rpId===url.hostname;}

/** The one profile bind predicate, shared by the profile parser and the transport (h02: the transport accepts exactly what the profile accepts). 100.64/10 is a bind location only, never authority. */
export function assertProfileBind(bindAddress:unknown):asserts bindAddress is string{
 if(typeof bindAddress!=='string'||!bindAddress.split('.').every(x=>/^(0|[1-9][0-9]{0,2})$/.test(x)&&Number(x)<=255))throw Error('Exact private IPv4 address required.');
 const ip=bindAddress.split('.').map(Number);
 if(ip.length!==4||ip[3]===0||ip[3]===255||!(bindAddress==='127.0.0.1'||ip[0]===10||ip[0]===172&&ip[1]>=16&&ip[1]<=31||ip[0]===192&&ip[1]===168||ip[0]===100&&ip[1]>=64&&ip[1]<=127))throw Error('Public or ambiguous bind refused.');
}
/** Loopback listen port (Owner Mac: a non-root process cannot bind 127.0.0.1:443). The transport then listens on
 * 127.0.0.1:<listenPort> (Caddy global https_port) and a local forwarder (Tailscale Serve TCP passthrough) carries the
 * public :443 to it. The authority (origin, RP, Host, SNI) is unchanged and stays portless: the browser still sees :443.
 * Fail-closed: integer 1024..65535 only, only with the loopback bind 127.0.0.1 (IPv6 binds such as ::1 are refused by
 * assertProfileBind), and only for a portless (443) origin; a ported origin already names its own listening port. */
export const LISTEN_PORT_MIN=1024,LISTEN_PORT_MAX=65535;
export function assertProfileListenPort(bindAddress:string,listenPort:unknown,originPort:number):asserts listenPort is number{
 if(typeof listenPort!=='number'||!Number.isInteger(listenPort)||listenPort<LISTEN_PORT_MIN||listenPort>LISTEN_PORT_MAX)throw Error('Listen port must be an integer from 1024 to 65535.');
 if(bindAddress!=='127.0.0.1')throw Error('Listen port requires the loopback bind address 127.0.0.1.');
 if(originPort!==443)throw Error('Listen port requires a portless (443) origin.');
}
