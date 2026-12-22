/** Opt-in synthetic browser check. Uses a disposable profile and blocks external network resolution. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {mock,test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {launchChrome} from './cdp.mjs';

let launchedEntry='';
mock.module('node:child_process',{namedExports:{
 execFile:Object.assign(()=>{},{
  [promisify.custom]:async(executable:string,args:string[])=>{
   if(executable==='/usr/bin/osascript')return {stdout:'/Applications/Synthetic Browser.app\n',stderr:''};
   assert.equal(executable,'/usr/bin/open');
   assert.equal(launchedEntry,'');
   launchedEntry=args[3];
   return {stdout:'',stderr:''};
  },
 }),
}});
const {dispatchCodingBrowser}=await import('../../server/codingBrowserOpen.js');

const page=`<!doctype html>
<html lang="en"><head><title>Website asset check</title><link rel="stylesheet" href="assets/page.css"></head>
<body><main><img id="mark" src="assets/mark.svg" alt="Teal test graphic">
<p class="label">ZER0 WEBSITE COPY</p><h1>Website asset check</h1>
<p id="status">Local files loaded.</p><button id="button" type="button">Run script</button>
</main><script src="assets/page.js"></script></body></html>`;
const css=`body { margin:0; min-height:100vh; display:grid; place-items:center; background:#111827; color:#f9fafb; font:18px system-ui }
main { width:min(420px,75vw); padding:36px; background:#1f2937; border:1px solid #374151; border-radius:20px }
h1 { font-size:32px; margin:12px 0 } .label { color:#5eead4; font-size:12px; letter-spacing:2px; font-weight:700 }
button { background:#5eead4; color:#111827; border:0; border-radius:8px; padding:12px 16px; font-weight:700 }`;
const script=`document.querySelector('#button').addEventListener('click',()=>{
 document.querySelector('#status').textContent='JavaScript ran from a separate file.';
});
window.violations=[];
addEventListener('securitypolicyviolation',event=>window.violations.push([event.effectiveDirective,event.blockedURI]));
const image=document.createElement('img');
image.src='https://external-assets.invalid/blocked.png';
image.hidden=true;
document.body.append(image);
fetch('https://external-assets.invalid/blocked.json').catch(()=>{});
`;
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" rx="12" fill="#14b8a6"/><path fill="none" stroke="#fff" stroke-width="4" d="m16 30 9 9 19-20"/></svg>';

test('staged file renders separate stylesheet, script and image and blocks remote subresources',{timeout:60_000},async()=>{
 const evidence=process.env.ZEROOS_BROWSER_EVIDENCE;
 assert.ok(evidence?.startsWith('/private/tmp/'),'Use a fresh disposable evidence directory.');
 const profile=await fs.mkdtemp(join(evidence,'chrome-profile-'));
 const files=Object.entries({'index.html':page,'assets/page.css':css,'assets/page.js':script,'assets/mark.svg':svg})
  .map(([path,text])=>({path,bytes:Buffer.from(text),sha256:createHash('sha256').update(text).digest('hex')}));
 await dispatchCodingBrowser({entry:'index.html',files},async()=>{},()=>{});
 const browser=await launchChrome(evidence,profile,{args:[
  '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=http://127.0.0.1:9','--disable-extensions',
 ]});
 try{
  const tab=await browser.page();
  await tab.call('Emulation.setDeviceMetricsOverride',{width:1000,height:700,deviceScaleFactor:1,mobile:false});
  await tab.call('Page.navigate',{url:pathToFileURL(launchedEntry).href});
  for(let attempt=0;attempt<40&&!await tab.eval('document.readyState==="complete" && window.violations?.length>=2');attempt++)await delay(100);
  assert.equal(await tab.eval('getComputedStyle(document.body).backgroundColor'),'rgb(17, 24, 39)');
  assert.equal(await tab.eval('document.querySelector("#mark").naturalWidth'),60);
  assert.deepEqual(await tab.eval('window.violations.map(([directive,url])=>[directive,new URL(url).hostname]).sort()'),
   [['connect-src','external-assets.invalid'],['img-src','external-assets.invalid']]);
  const take=async(name:string)=>{
   const {data}=await tab.call('Page.captureScreenshot',{format:'png'});
   await fs.writeFile(join(evidence,name),Buffer.from(data,'base64'));
  };
  await take('01-styled-website.png');
  await tab.eval('document.querySelector("#button").click()');
  assert.equal(await tab.eval('document.querySelector("#status").textContent'),'JavaScript ran from a separate file.');
  await take('02-website-script.png');
 }finally{
  await browser.close();
  await fs.rm(profile,{recursive:true,force:true});
 }
});
