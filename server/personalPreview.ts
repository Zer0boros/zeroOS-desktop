/** Package selection only. No environment, HTTP or local-storage activation. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {productionWorkspace,type RequiredRootBinding} from './identitySelection.js';
import type {PersonalAssets} from './privateListener.js';
import {privateCaddyfile} from './privateTransport.js';
import {initializeLocalIdentity} from './localIdentitySetup.js';
import {privateConnectionCertificatePaths} from './config.js';
import {LEGACY_PRIVATE_AUTHORITY,LEGACY_PRIVATE_RP,fixedPrivateProfile,parsePrivateConnection,parseSelectedConfiguration,profileAuthority,withPersonalAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {readRegularStore} from './enrolledAuthority.js';
export type PersonalPreviewProfile={schema:1;address:string;personalReplies?:true;productCommit:string;productTree:string;productInventorySha256:string;assets:Record<'index.html'|'personal.js'|'personal.css',string>;markerSha256:string;release:string};
const defaultRelease=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const hash=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
function regular(file:string){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('Personal package file changed.');return fs.readFileSync(file);}
export function loadPersonalPreview(binding:RequiredRootBinding|null,release=defaultRelease){
 const p=binding?.selection.personalPreview;if(!p)return null;
 const config=path.join(binding.selection.configurationDirectory,'config.json'),raw=regular(config).toString();binding.assertConfigurationFile(config,raw); // Includes the profile storeId === store.json binding.
 // Exactly one authority per process: the store-bound stored profile, else the explicit legacy preview tuple. Never request/env/browser derived.
 const profile=parseSelectedConfiguration(JSON.parse(raw)).privateConnection;
 const authority=profile?profileAuthority(profile):LEGACY_PRIVATE_AUTHORITY;
 if(binding.selection.scope!=='preview'||p.schema!==1||('personalReplies' in p&&p.personalReplies!==true)||p.release!==release)throw Error('Personal package selection differs.');
 const base=binding.selection.workspaceParent;
 if(!path.isAbsolute(base)||!binding.selection.root.startsWith(base+'/')||base===binding.selection.home)throw Error('Personal namespace differs.');
 // Profile: host-selected bind + source-qualified external PEM custody (qualified again at Start). Legacy: marker address + internal TLS.
 // RB3-NP: a caddy-internal profile keeps internal TLS from the namespace CA; it never reads PEM custody.
 const internalTls=profile?.certificate.provider==='caddy-internal';
 const certificate=profile&&!internalTls?(({certificate,privateKey})=>({certificate,privateKey}))(privateConnectionCertificatePaths(binding,profile)):undefined;
 const transport={address:profile?profile.bindAddress:p.address,socket:path.join(base,'private-control','listener.sock'),caDirectory:path.join(base,'private-ca'),binary:path.join(release,'.zeroos-runtime/personal-caddy'),authority,...(certificate?{certificate}:{}),...(internalTls?{internalTls:true as const}:{}),...(profile?.associatedApps?{association:true as const}:{}),...(profile?.listenPort!==undefined?{listenPort:profile.listenPort}:{})};
 privateCaddyfile(transport); // Same reviewed exact-address/path parser; no process.
 const assertSelected=(configuration:(file:string,raw:string)=>void)=>{
  binding.assertRoot(binding.selection.root);
  const config=path.join(binding.selection.configurationDirectory,'config.json');configuration(config,regular(config).toString());
  const bytes=regular(path.join(release,'personal-preview.json'));
  if(hash(bytes)!==p.markerSha256)throw Error('Personal package selection changed.');
  const marker=JSON.parse(bytes.toString());
  const keys=['schema','address','productCommit','productTree','productInventorySha256','assets',...(p.personalReplies===true?['personalReplies']:[])].sort().join(',');
  if(Object.keys(marker).sort().join(',')!==keys||marker.personalReplies!==p.personalReplies||marker.schema!==1||marker.address!==p.address||marker.productCommit!==p.productCommit||marker.productTree!==p.productTree||marker.productInventorySha256!==p.productInventorySha256||JSON.stringify(marker.assets)!==JSON.stringify(p.assets))throw Error('Personal selection binding changed.');
  for(const name of ['index.html','personal.js','personal.css'] as const)if(hash(regular(path.join(release,'personal-dist',name)))!==p.assets[name])throw Error('Personal asset binding changed.');
 };
 const assertCurrent=()=>assertSelected(binding.assertConfigurationFile.bind(binding));
 const assertPublicationCurrent=()=>assertSelected(binding.assertConfigurationCustody.bind(binding));
 assertCurrent();
 // Connection07 W66: '/' is served with <meta name="zeroos-personal-origin"> naming this process's one authority (above), never
 // Host/forwarded/request input. Asset integrity stays explicit: assertCurrent hashes the unmodified disk bytes; only the served copy gains the meta.
 const assets:PersonalAssets=Object.freeze({'/':withPersonalAuthority(regular(path.join(release,'personal-dist/index.html')).toString(),authority.origin),'/personal.js':regular(path.join(release,'personal-dist/personal.js')).toString(),'/personal.css':regular(path.join(release,'personal-dist/personal.css')).toString()});
 const assertProvisioned=()=>{assertCurrent();if(JSON.parse(regular(path.join(binding.selection.configurationDirectory,'config.json')).toString()).layoutVersion!==2)throw Error('Explicit Personal provisioning is required.');};
 // Connection09 W61: the stored slot selects the 443 association site and the Node route together (composePrivateAccess pins the pair).
 return {assets,transport,...(profile?.associatedApps?{associatedApps:profile.associatedApps}:{}),assertCurrent,assertPublicationCurrent,assertProvisioned,personalReplies:p.personalReplies===true,target:{root:binding.selection.root,rootIdentity:binding.selection.rootIdentity,configIdentity:binding.selection.configIdentity,configSha256:binding.selection.configSha256,markerSha256:p.markerSha256,address:transport.address,origin:authority.origin,rpId:authority.rpId,mode:authority.mode,source:p.productCommit},authority};
}
/** RB3 phone phase 1 (installed production build). Python-equal canonical digest of product-source-inventory.json:
 * json.dumps(value,sort_keys=True,separators=(',',':')) with its default ASCII escaping. */
export function inventoryDigest(value:unknown):string{
 const canon=(v:unknown):string=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?`[${v.map(canon).join(',')}]`:`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canon((v as Record<string,unknown>)[k])}`).join(',')}}`;
 return hash(canon(value).replace(/[\u0080-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
}
export type PersonalAccessProfile={schema:1;nativeInventoryRequired?:true;address:'127.0.0.1';personalReplies?:true;productCommit:string;productTree:string;productInventorySha256:string;assets:Record<'index.html'|'personal.js'|'personal.css',string>;markerSha256:string;release:string};
/** RB3 phone phase 1: Personal on the INSTALLED production build (schema-3, scope production, personal-access.json).
 * Opens ONLY with a stored, store-bound privateConnection profile on the route-A shape: portless https://zeroos.home.arpa,
 * rpId zeroos.home.arpa, loopback bind (marker address) with an explicit listenPort. There is no legacy :8443 authority in
 * production: no profile => null (phone closed). The preview loader above is unchanged. */
/** 205 S8-b setup-only loader (gate 2026-12-07-205-easy-phone-setup §5.7): ``setupStoreId`` is passed only by the iPhone
 *  setup operations, with OFF. With no stored profile, the server-constant fixed profile of THIS store stands in so that the
 *  same marker, inventory, asset and installed-shape checks run; it is never written here, and a stored profile always wins.
 *  The process selection (binding.selection) is unchanged, so Personal, Caddy and sign-in still see no profile. */
export function loadPersonalAccess(binding:RequiredRootBinding|null,release=defaultRelease,setupStoreId?:string){
 const p=binding?.selection.personalAccess;if(!p)return null;
 if(binding.selection.personalPreview!==undefined||binding.selection.scope!=='production'||p.schema!==1||p.address!=='127.0.0.1'||('personalReplies' in p&&p.personalReplies!==true)||p.release!==release)throw Error('Personal package selection differs.');
 // RB3 phone phase 2 (the lead's call, AppArchitect 20:35/20:50): personalReplies comes from the frozen schema-3 profile through the
 // backend-pinned selection (binding.selection.personalAccess), never from the marker alone; the reply gate is privateAccess.ts.
 const base=binding.selection.workspaceParent;
 // RB3 phone B1: the profile-bound workspace (identity.workspace; never ~/.zeroos); custody (socket, CA) lives beside the config.
 let bound='';try{bound=productionWorkspace(binding.selection);}catch{throw Error('Personal namespace differs.');}
 if(!path.isAbsolute(base)||base!==bound)throw Error('Personal namespace differs.');
 const config=path.join(binding.selection.configurationDirectory,'config.json'),raw=regular(config).toString();binding.assertConfigurationFile(config,raw);
 const stored=parseSelectedConfiguration(JSON.parse(raw)).privateConnection;
 if(!stored&&setupStoreId!==undefined&&(readRegularStore(path.join(binding.selection.root,'identity/store.json')) as {storeId?:unknown}|null)?.storeId!==setupStoreId)throw Error('Personal package selection differs.');
 const profile=stored??(setupStoreId!==undefined?parsePrivateConnection(fixedPrivateProfile(setupStoreId),true) as PrivateConnectionProfile:undefined);
 if(!profile)return null;
 const authority=profileAuthority(profile);
 if(authority.mode!=='stored-profile'||authority.rpId!==LEGACY_PRIVATE_RP||authority.origin!==`https://${LEGACY_PRIVATE_RP}`||authority.port!==443||profile.bindAddress!==p.address||profile.listenPort===undefined)throw Error('Installed Personal requires the portless loopback profile.');
 const internalTls=profile.certificate.provider==='caddy-internal';
 const certificate=!internalTls?(({certificate,privateKey})=>({certificate,privateKey}))(privateConnectionCertificatePaths(binding,profile)):undefined;
 const transport={...(p.nativeInventoryRequired?{personalRelease:release}:{}),address:profile.bindAddress,socket:path.join(base,'private-control','listener.sock'),caDirectory:path.join(base,'private-ca'),binary:path.join(release,'.zeroos-runtime/personal-caddy'),authority,...(certificate?{certificate}:{}),...(internalTls?{internalTls:true as const}:{}),...(profile.associatedApps?{association:true as const}:{}),listenPort:profile.listenPort};
 privateCaddyfile(transport);
 const assertSelected=(configuration:(file:string,raw:string)=>void)=>{
  binding.assertRoot(binding.selection.root);
  const config=path.join(binding.selection.configurationDirectory,'config.json');configuration(config,regular(config).toString());
  if(fs.lstatSync(path.join(release,'personal-preview.json'),{throwIfNoEntry:false})!==undefined)throw Error('Conflicting Personal package selections.');
  const bytes=regular(path.join(release,'personal-access.json'));
  if(hash(bytes)!==p.markerSha256)throw Error('Personal package selection changed.');
  const marker=JSON.parse(bytes.toString());
  const keys=['schema','address','productCommit','productTree','productInventorySha256','assets',...(p.personalReplies===true?['personalReplies']:[])].sort().join(',');
  if(Object.keys(marker).sort().join(',')!==keys||marker.personalReplies!==p.personalReplies||marker.schema!==1||marker.address!==p.address||marker.productCommit!==p.productCommit||marker.productTree!==p.productTree||marker.productInventorySha256!==p.productInventorySha256||JSON.stringify(marker.assets)!==JSON.stringify(p.assets))throw Error('Personal selection binding changed.');
  if(inventoryDigest(JSON.parse(regular(path.join(release,'product-source-inventory.json')).toString()))!==p.productInventorySha256)throw Error('Personal source inventory changed.');
  for(const name of ['index.html','personal.js','personal.css'] as const)if(hash(regular(path.join(release,'personal-dist',name)))!==p.assets[name])throw Error('Personal asset binding changed.');
 };
 const assertCurrent=()=>assertSelected(binding.assertConfigurationFile.bind(binding));
 const assertPublicationCurrent=()=>assertSelected(binding.assertConfigurationCustody.bind(binding));
 assertCurrent();
 const assets:PersonalAssets=Object.freeze({'/':withPersonalAuthority(regular(path.join(release,'personal-dist/index.html')).toString(),authority.origin),'/personal.js':regular(path.join(release,'personal-dist/personal.js')).toString(),'/personal.css':regular(path.join(release,'personal-dist/personal.css')).toString()});
 const assertProvisioned=()=>{assertCurrent();if(JSON.parse(regular(path.join(binding.selection.configurationDirectory,'config.json')).toString()).layoutVersion!==2)throw Error('Explicit Personal provisioning is required.');};
 return {kind:'access' as const,assets,transport,...(profile.associatedApps?{associatedApps:profile.associatedApps}:{}),assertCurrent,assertPublicationCurrent,assertProvisioned,personalReplies:p.personalReplies===true,target:{root:binding.selection.root,rootIdentity:binding.selection.rootIdentity,configIdentity:binding.selection.configIdentity,configSha256:binding.selection.configSha256,markerSha256:p.markerSha256,address:transport.address,origin:authority.origin,rpId:authority.rpId,mode:authority.mode,source:p.productCommit},authority};
}
/** Exactly one Personal kind per process: the disposable preview or the installed production access. */
export function loadPersonalSelection(binding:RequiredRootBinding|null,release=defaultRelease,setupStoreId?:string){
 if(binding?.selection.personalPreview!==undefined&&binding.selection.personalAccess!==undefined)throw Error('Conflicting Personal package selections.');
 return loadPersonalPreview(binding,release)??loadPersonalAccess(binding,release,setupStoreId);
}
/** Called only by the existing native-bound setup worker; no migration/reset. */
export async function initializeSelectedIdentity(binding:RequiredRootBinding,frontier:()=>void,release=defaultRelease){
 const preview=loadPersonalSelection(binding,release);
 // Installed production: the remote section exists from first use (selection verified the access marker); the phone stays
 // closed until a stored privateConnection profile is published and the process restarts.
 return initializeLocalIdentity(binding.selection.root,()=>{preview?.assertCurrent();frontier();},{remotePreview:preview!==null||binding.selection.personalAccess!==undefined});
}
