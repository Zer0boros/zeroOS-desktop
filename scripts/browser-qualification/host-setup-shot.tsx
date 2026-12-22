/** Connection05 lab-only, opt-in (ZEROOS_H05_HTTPS_LAB=1): desktop screenshots of the actual host-setup presentation components
 * (NetworkProfilePresentation) fed with the real host-setup views recorded by https-run.ts.
 * Static server render + production-built CSS in a disposable Chrome; not the full AppShell, no network, no product launcher. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {launchChrome} from './cdp.mjs';
import {NetworkProfilePresentation} from '../../src/components/zeroos/system/Network';

if(process.env.ZEROOS_H05_HTTPS_LAB!=='1')throw Error('Opt-in lab only.');
const evidence=process.env.ZEROOS_H05_EVIDENCE??'',chrome=process.env.ZEROOS_H05_CHROME??'',assets=process.env.ZEROOS_BROWSER_DESKTOP_ASSETS??'';
if(!path.isAbsolute(evidence)||!path.isAbsolute(chrome))throw Error('Evidence and Chrome paths are required.');
const views=JSON.parse(await fs.readFile(path.join(evidence,'host-setup-views.json'),'utf8'));
const css=assets?(await Promise.all((await fs.readdir(assets)).filter(f=>f.startsWith('zeroOS-')&&f.endsWith('.css')).sort().map(f=>fs.readFile(path.join(assets,f),'utf8')))).join('\n'):'';
const noop=()=>{};
const draft=(p:any)=>p?{version:1,origin:p.origin,rpId:p.rpId,bindAddress:p.bindAddress,serviceMode:p.serviceMode,certificate:{provider:'external-pem',certificate:p.certificate.certificate,privateKey:p.certificate.privateKey}}:{version:1,origin:'https://h05-a.zeroos.test:18543',rpId:'h05-a.zeroos.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
const states:Array<[string,React.ReactElement]>=[
 ['desktop-host-network-before',<NetworkProfilePresentation view={views.privateConnection.before} draft={draft(views.privateConnection.saved.profile) as never} busy={false} message="" onDraft={noop} onRefresh={noop} onSave={noop} onCancel={noop}/>],
 ['desktop-host-network-saved-restart-required',<NetworkProfilePresentation view={views.privateConnection.saved} draft={draft(views.privateConnection.saved.profile) as never} busy={false} message="" onDraft={noop} onRefresh={noop} onSave={noop} onCancel={noop}/>],
];
const shots=path.join(evidence,'screenshots');await fs.mkdir(shots,{recursive:true});
const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'h05-shot-')),home=path.join(top,'home');await fs.mkdir(home,{mode:0o700});
const b=await launchChrome(top,path.join(top,'profile'),{binary:chrome,args:['--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server','--password-store=basic','--window-size=1440,960'],env:{PATH:'/usr/bin:/bin',HOME:home,TMPDIR:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,LANG:'en_US.UTF-8'}});
const written:string[]=[];
try{
 const p=await b.page();await p.call('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
 for(const [name,el] of states){
  const html=`<!doctype html><html data-theme="dark" class="dark"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div style="max-width:1100px;margin:0 auto">${renderToStaticMarkup(el)}</div></body></html>`;
  const file=path.join(top,name+'.html');await fs.writeFile(file,html);await p.call('Page.navigate',{url:'file://'+file});
  for(let n=0;n<50&&await p.eval('document.readyState')!=='complete';n++)await new Promise(r=>setTimeout(r,100));
  await p.eval('document.querySelectorAll("details").forEach(d=>d.open=true)');await new Promise(r=>setTimeout(r,150));
  const {data}=await p.call('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(shots,name+'.png'),Buffer.from(data,'base64'));written.push(name);
 }
}finally{await b.close();await fs.rm(top,{recursive:true,force:true});}
await fs.writeFile(path.join(evidence,'host-setup-shots.json'),JSON.stringify({layer:'real browser (static render of actual presentation components with real lab views; production CSS '+(css?'included':'absent')+')',written},null,1));
console.log('H05 host-setup shots',written.join(','));
