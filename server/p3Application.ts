/** Inactive application glue only. The caller supplies values; this module never selects or starts P3. */
import path from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createP3UnixIngress,p3Service,type P3IngressOptions} from './p3UnixIngress.js';
import {bindP3Tls,type P3TlsProvider} from './p3TlsBinding.js';
import {createPrivateHandler,type PersonalAssets,type PersonalReplyProvider} from './privateListener.js';
import type {RequiredRootBinding} from './identitySelection.js';
import type {IdentityRuntime} from './identity.js';
import {residentPersonalImageEngine} from './personalImageEngine.js';
import {captureP3ChildConfig,p3SeparateDirectory} from './p3ChildConfig.js';
import {createP3PhoneLink} from './p3PhoneLink.js';
import {createP3LinkHealth} from './p3LinkHealth.js';

export type P3ApplicationInput=Readonly<Omit<P3IngressOptions,'tls'|'personalHandler'>&{tls:P3TlsProvider}>;
export class P3ApplicationUnavailable extends Error{constructor(){super('P3 application composition unavailable.');}}
const unavailable=()=>new P3ApplicationUnavailable();
export function prepareP3Application(input:P3ApplicationInput,binding:RequiredRootBinding,selection:{assets:PersonalAssets;assertCurrent():void}){
 if(!input||!binding||!selection)throw unavailable();selection.assertCurrent();binding.assertRoot(binding.selection.root);
 const service=p3Service(input.service);if(service.origin!=='https://zeroos.home.arpa')throw unavailable();
 // Custody must stay outside the selected content root, just as for the existing private transport.
 const root=binding.selection.root,control=input.controlDirectory;
 if(typeof control!=='string'||!path.isAbsolute(control)||path.normalize(control)!==control||control===root||control.startsWith(root+path.sep)||root.startsWith(control+path.sep))throw unavailable();
 const suppliedChild=input.child,suppliedConfig=suppliedChild.config;
 const config=suppliedConfig===undefined?undefined:captureP3ChildConfig(suppliedConfig,service.serverId);
 if(config){p3SeparateDirectory(config.directory,root);p3SeparateDirectory(config.directory,control);}
 const child={executable:suppliedChild.executable,args:suppliedChild.args,...(config?{config}:{})};
 let material:ReturnType<typeof bindP3Tls>;try{material=bindP3Tls(input.tls,new URL(service.origin).hostname);}catch{throw unavailable();}
 let handler:((req:IncomingMessage,res:ServerResponse)=>Promise<void>)|undefined,completed=false;
 // 69169 C1: every generation (first start, Phone access On, Restart) is a fresh one-shot ingress from these same options.
 const linkHealth=createP3LinkHealth();
 const generation=()=>createP3UnixIngress({service,controlDirectory:control,helper:input.helper,child,tls:material.tls,linkHealth,personalHandler(req,res){if(!completed||!handler){res.destroy();return;}return handler(req,res);}});
 let resource:ReturnType<typeof createP3PhoneLink<ReturnType<typeof createP3UnixIngress>>>;try{resource=createP3PhoneLink({create:generation,controlDirectory:control});}catch{throw unavailable();}
 return Object.freeze({resource,bind(identity:IdentityRuntime,provider:PersonalReplyProvider|undefined){
  if(completed)throw unavailable();selection.assertCurrent();
  handler=createPrivateHandler(identity,binding,selection.assets,provider,{p3:{authority:resource.authority,server:{...service,caPins:{current:material.pin}}},imageEngine:identity.privateAuthority.personalTools?residentPersonalImageEngine:undefined});completed=true;
 }});
}
