import {execFile} from 'node:child_process';
import {rmdirSync,unlinkSync} from 'node:fs';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname,isAbsolute,join,normalize} from 'node:path';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {isWebsiteAsset,websitePathParts,WEBSITE_COPY_LIMITS,type WebsiteSnapshot} from './codingWebsiteSnapshot.js';

const run=promisify(execFile);
const lookupDefaultBrowser=`
ObjC.import("AppKit");
var scheme = $.NSURL.URLWithString("https://example.invalid/");
var application = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(scheme);
ObjC.unwrap(application.path);
`;
const systemOptions={env:{},timeout:5000,maxBuffer:8192};
const lifetimeMs=60*60*1000;
const maximumCopies=32;
type StagedCopy={files:string[];directories:Set<string>};
const ownedCopies=new Set<StagedCopy>();
let copies=0;
const policy=[
 "default-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'",
 "script-src file: 'unsafe-inline'", "style-src file: 'unsafe-inline'",
 "img-src file: data:", "font-src file: data:",
].join('; ');
const policyMeta=`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">\n`;

function retireOnExit(){
 for(const {files,directories} of ownedCopies){
  for(const file of files){try{unlinkSync(file);}catch{/* The owned file may already have expired. */}}
  for(const directory of [...directories].reverse()){try{rmdirSync(directory);}catch{/* Cleanup stays within owned paths. */}}
 }
}

async function retire(copy:StagedCopy){
 // Retire only the paths owned by the request, in child-first order.
 for(const file of copy.files)await fs.unlink(file).catch(()=>{});
 for(const directory of [...copy.directories].reverse())await fs.rmdir(directory).catch(()=>{});
 ownedCopies.delete(copy);
 if(!ownedCopies.size)process.off('exit',retireOnExit);
 copies--;
}

function withWebsitePolicy(bytes:Buffer){
 const text=bytes.toString('utf8').replace(/^\ufeff/,'');
 const doctype=/^\s*<!doctype html\s*>/i.exec(text)?.[0]??'';
 return Buffer.from((doctype||'<!doctype html>')+policyMeta+text.slice(doctype.length));
}

const svgLength=/^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:%|px|em|ex|in|cm|mm|pt|pc)?$/u;
const svgNumber=/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?$/u;

/** Use the untrusted SVG only as image data, even when its copy is opened directly.
 * Extract only optional geometry from the bounded prefix for intrinsic sizing.
 * The original markup is never parsed as the outer XML document. */
function withSvgImageBoundary(bytes:Buffer){
 const prefix=bytes.subarray(0,16384).toString('utf8');
 const root=/<(?:[A-Za-z_][\w.-]*:)?svg(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/u.exec(prefix)?.[1]??'';
 let width:string|undefined,height:string|undefined,viewBox:string|undefined;
 for(const match of root.matchAll(/\s+([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)){
  const [,name,double,single]=match;
  const value=(double??single).trim();
  if(name==='width'&&svgLength.test(value))width=value;
  if(name==='height'&&svgLength.test(value))height=value;
  if(name==='viewBox'){
   const parts=value.split(/[\s,]+/u);
   if(parts.length===4&&parts.every(part=>svgNumber.test(part)&&Number.isFinite(Number(part)))&&Number(parts[2])>0&&Number(parts[3])>0)
    viewBox=`0 0 ${Number(parts[2])} ${Number(parts[3])}`;
  }
 }
 const needsRatio=!width||!height||width.endsWith('%')||height.endsWith('%');
 const geometry=[width&&`width="${width}"`,height&&`height="${height}"`,needsRatio&&viewBox&&`viewBox="${viewBox}"`].filter(Boolean).join(' ');
 const payload=bytes.toString('base64');
 return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"${geometry?' '+geometry:''}><image width="100%" height="100%" preserveAspectRatio="none" href="data:image/svg+xml;base64,${payload}"/></svg>\n`);
}

/** Opens the entry of one verified snapshot. The caller cannot supply a project path or launch command. */
export async function dispatchCodingBrowser(snapshot:WebsiteSnapshot,verify:()=>Promise<void>,check:()=>void){
 const {entry,files}=snapshot;
 if(entry!=='index.html'||!files.some(file=>file.path===entry)||files.length>WEBSITE_COPY_LIMITS.files)
  throw Error('This website is unavailable as a browser copy.');
 if(copies>=maximumCopies)throw Error('Temporary browser copies are at capacity.');
 copies++;
 let copy:StagedCopy|undefined,dispatched=false;
 try{
  let browser:string;
  try{
   const result=await run('/usr/bin/osascript',['-l','JavaScript','-e',lookupDefaultBrowser],systemOptions);
   browser=result.stdout.replace(/\r?\n$/,'');
   if(!isAbsolute(browser)||normalize(browser)!==browser||extname(browser).toLowerCase()!=='.app'||/[\x00-\x1f\x7f]/.test(browser))throw Error();
  }catch{throw Error('The Mac’s default browser is unavailable.');}
  check();
  let directory:string;
  try{
   directory=await fs.mkdtemp(join(tmpdir(),'zer0-website-'));
   if(!ownedCopies.size)process.once('exit',retireOnExit);
   copy={files:[],directories:new Set([directory])};
   ownedCopies.add(copy);
   let bytesWritten=0;
   for(const file of files){
    check();
    const parts=websitePathParts(file.path);
    if(!isWebsiteAsset(file.path)||createHash('sha256').update(file.bytes).digest('hex')!==file.sha256)
     throw Error('Website file identity changed.');
    const extension=extname(file.path).toLowerCase();
    const bytes=extension==='.html'?withWebsitePolicy(file.bytes):extension==='.svg'?withSvgImageBoundary(file.bytes):file.bytes;
    bytesWritten+=bytes.length;
    if(bytesWritten>WEBSITE_COPY_LIMITS.bytes)throw Error('Website copy size exceeded.');
    let parent=directory;
    for(const part of parts.slice(0,-1)){
     parent=join(parent,part);
     if(copy.directories.has(parent))continue;
     await fs.mkdir(parent,{mode:0o700});
     copy.directories.add(parent);
    }
    const destination=join(directory,...parts);
    const handle=await fs.open(destination,'wx',0o400);
    copy.files.push(destination);
    try{await handle.writeFile(bytes);}finally{await handle.close();}
   }
  }catch{throw Error('The temporary browser copy could not be created.');}
  await verify();
  check();
  dispatched=true;
  try{await run('/usr/bin/open',['-a',browser,'--',join(directory,entry)],{...systemOptions,cwd:directory});}
  catch{throw Error('The browser did not confirm the open request.');}
 }finally{
  if(copy){
   const staged=copy;
   if(dispatched)setTimeout(()=>void retire(staged),lifetimeMs).unref();
   else await retire(staged);
  }else copies--;
 }
}
