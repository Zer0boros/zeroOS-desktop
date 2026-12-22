import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lstat,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {mock,test} from 'node:test';
import {promisify} from 'node:util';
import type {WebsiteSnapshot} from './codingWebsiteSnapshot.js';

const calls:{executable:string;args:string[];cwd?:string;env:object}[]=[];
let observedFile:string|undefined;
const defaultBrowser='/Applications/Synthetic Default Browser.app';
let resolveBrowser=defaultBrowser;

mock.module('node:child_process',{namedExports:{
 execFile:Object.assign(()=>{},{
  [promisify.custom]:async(executable:string,args:string[],options:{cwd?:string;env:object})=>{
   calls.push({executable,args,cwd:options.cwd,env:options.env});
   if(executable==='/usr/bin/osascript')return {stdout:resolveBrowser+'\n',stderr:''};
   observedFile=args[3];
   return {stdout:'',stderr:''};
  },
 }),
}});
const {dispatchCodingBrowser}=await import('./codingBrowserOpen.js');
const html='<!doctype html>\n<title>Synthetic website</title><link rel="stylesheet" href="assets/page.css">\n';
function snapshot(entries:Record<string,string|Buffer>={'index.html':html}):WebsiteSnapshot{
 return {entry:'index.html',files:Object.entries(entries).map(([path,data])=>{
  const bytes=Buffer.from(data);
  return {path,bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
 })};
}

test('website opener dispatches a private read-only folder and adds CSP before all page content',async t=>{
 const events:string[]=[];
 calls.length=0;
 const assets={'index.html':html,'more.html':'<script src="https://example.invalid/script.js"></script>',
  'assets/page.css':'body { color: teal }','assets/image.png':Buffer.from([0,255,123])};
 await dispatchCodingBrowser(snapshot(assets),async()=>{events.push('reverified');},()=>events.push('authority'));
 assert.deepEqual(events,[...Array.from({length:Object.keys(assets).length+1},()=> 'authority'),'reverified','authority']);
 assert.equal(calls.length,2);
 assert.deepEqual(calls[0].args.slice(0,3),['-l','JavaScript','-e']);
 assert.match(calls[0].args[3],/URLForApplicationToOpenURL/);
 assert.equal(calls[1].executable,'/usr/bin/open');
 assert.deepEqual(calls.map(call=>call.env),[{},{}]);
 assert.deepEqual(calls[1].args.slice(0,3),['-a',defaultBrowser,'--']);
 const copy=observedFile!;
 t.after(()=>rm(dirname(copy),{recursive:true,force:true}));
 assert.equal(calls[1].cwd,dirname(copy));
 assert.match(basename(dirname(copy)),/^zer0-website-/);
 assert.equal((await lstat(dirname(copy))).mode&0o777,0o700);
 assert.equal((await lstat(copy)).mode&0o777,0o400);
 assert.deepEqual((await readdir(dirname(copy))).sort(),['assets','index.html','more.html']);
 const root=dirname(copy);
 assert.equal((await lstat(join(root,'assets'))).mode&0o777,0o700);
 for(const [name,bytes] of Object.entries(assets)){
  const file=join(root,name);
  assert.equal((await lstat(file)).mode&0o777,0o400);
  if(!name.endsWith('.html'))assert.deepEqual(await readFile(file),Buffer.from(bytes));
  else{
   const text=await readFile(file,'utf8');
   assert.match(text,/^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/);
   assert.ok(text.includes("connect-src 'none'"));
   const original=String(bytes).replace(/^<!doctype html>/,'');
   assert.ok(text.endsWith(original));
  }
 }
});

test('a copied SVG has only a static image carrier in its outer XML document',async t=>{
 calls.length=0;
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="24" height="12" viewBox="-2 3 24 12" onload="document.title=123"><script>document.title=456</script><rect x="-2" y="3" width="24" height="12" fill="lime"/></svg>';
 await dispatchCodingBrowser(snapshot({'index.html':html+'<img src="assets/banner.SVG">','assets/banner.SVG':svg,
  'assets/viewbox.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="-2 3 24 12"/>'}),async()=>{},()=>{});
 const root=dirname(observedFile!);
 t.after(()=>rm(root,{recursive:true,force:true}));
 const copy=await readFile(join(root,'assets/banner.SVG'),'utf8');
 const carrier=/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="24" height="12"><image width="100%" height="100%" preserveAspectRatio="none" href="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)"\/><\/svg>\n$/u.exec(copy);
 assert.ok(carrier);
 assert.equal(Buffer.from(carrier[1],'base64').toString('utf8'),svg);
 assert.match(await readFile(join(root,'index.html'),'utf8'),/<img src="assets\/banner\.SVG">/);
 assert.equal((await lstat(join(root,'assets/banner.SVG'))).mode&0o777,0o400);
 assert.match(await readFile(join(root,'assets/viewbox.svg'),'utf8'),/ width="100%" height="100%" viewBox="0 0 24 12"><image /);
});

test('website opener never dispatches a stale copy or substitutes a different application',async()=>{
 calls.length=0;
 const before=new Set(await readdir(tmpdir()));
 let copy:string|undefined;
 await assert.rejects(dispatchCodingBrowser(snapshot({'index.html':html,'assets/nested/page.css':'body {}'}),async()=>{
  const directories=(await readdir(tmpdir())).filter(name=>name.startsWith('zer0-website-')&&!before.has(name));
  assert.equal(directories.length,1);
  copy=join(tmpdir(),directories[0]);
  throw Error('current revision changed');
 },()=>{}),/current revision changed/);
 assert.ok(copy);
 await assert.rejects(lstat(copy),{code:'ENOENT'});
 assert.equal(calls.some(call=>call.executable==='/usr/bin/open'),false);
 resolveBrowser='injected --argument';
 try{
  await assert.rejects(dispatchCodingBrowser(snapshot(),async()=>{},()=>{}),/default browser is unavailable/);
  assert.equal(calls.some(call=>call.executable==='/usr/bin/open'),false);
 }finally{resolveBrowser=defaultBrowser;}
});

test('website opener refuses path escape, unauthenticated bytes and transformed copies past the size limit',async()=>{
 calls.length=0;
 const badPath=snapshot({'index.html':html,'../outside.css':'body {}'});
 const changed=snapshot();
 changed.files[0].bytes[0]=0;
 const large=snapshot({'index.html':html,'a.jpg':Buffer.alloc(4*1024*1024)});
 const largeSvg=snapshot({'index.html':html,'a.svg':Buffer.alloc(3*1024*1024)});
 for(const input of [badPath,changed,large,largeSvg])
  await assert.rejects(dispatchCodingBrowser(input,async()=>assert.fail('invalid copy reached re-verification'),()=>{}),/temporary browser copy/);
 assert.equal(calls.some(call=>call.executable==='/usr/bin/open'),false);
});
