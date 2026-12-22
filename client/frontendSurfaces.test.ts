import test from 'node:test';import assert from 'node:assert/strict';import {frontendSurfaces,frontendSurfaceAllowed as allowed,zer0ContentSecurityPolicy,ZER0_CONTENT_SECURITY_POLICY} from '../scripts/frontendSurfaces.js';
import {frontendReleaseChanged,frontendReleaseFingerprint} from '../src/lib/zeroos/frontendRelease';

test('recognizes a changed built entry on the current frontend surface',()=>{
 for(const [surface,port] of [['zeroOS',8080],['zer0',8090]] as const){
  const origin = 'http://127.0.0.1:' + port;
  const entry = '/assets/' + surface + '-old-81.js';
  const other = '/assets/' + (surface === 'zeroOS' ? 'zer0' : 'zeroOS') + '-new-12.js';
  const updated = '/assets/' + surface + '-new_12.js';
  assert.equal(frontendReleaseFingerprint([entry,other,'/assets/vendor-U08.js'],origin,surface),entry);
  assert.equal(frontendReleaseChanged(entry,[updated],origin,surface),true);
  const styles = '/assets/' + surface + '-styles42.css';
  const newerStyles = '/assets/' + surface + '-styles43.css';
  const withStyles = frontendReleaseFingerprint([entry,styles],origin,surface);
  assert.ok(withStyles);
  assert.equal(frontendReleaseChanged(withStyles,[entry,styles],origin,surface),false);
  assert.equal(frontendReleaseChanged(withStyles,[entry,newerStyles],origin,surface),true);
  for (const ignored of [[entry],[other],['/src/main.tsx'],['https://example.invalid'+updated],[entry,updated],[]]) {
   assert.equal(frontendReleaseChanged(entry,ignored,origin,surface),false);
  }
 }
});

test('Run24 exact listener Host and closed frontend HTML entries, including encoded aliases',()=>{
 for(const port of [8080,8090]){const host=`127.0.0.1:${port}`,own=port===8080?'/index.html':'/zer0.html',other=port===8080?'/zer0.html':'/index.html';assert.ok(allowed(port,host,own));assert.ok(allowed(port,host,'/'));assert.ok(allowed(port,host,'/assets/index.js'));for(const path of [other,other.replace('/','/%')+'/../index.html','/another.html','/@fs/root/index.html','/%2e%2e/index.html','/a\\b','/%zz'])assert.equal(allowed(port,host,path),false,path);for(const bad of ['localhost:'+port,'127.0.0.1:9999','evil'])assert.equal(allowed(port,bad,own),false);}
 assert.equal(allowed(8080,'127.0.0.1:8080','/%7aer0.html'),false);assert.equal(allowed(8090,'127.0.0.1:8090','/%69ndex.html'),false);
});
test('built zer0.html gets the minimal CSP; index.html and development are unchanged',()=>{
 const plugin=zer0ContentSecurityPolicy();assert.equal(plugin.apply,'build');
 const hook=(plugin.transformIndexHtml as {handler:(html:string,ctx:{filename:string})=>unknown}).handler;
 const out=hook('<html><head></head></html>',{filename:'/repo/zer0.html'}) as {tags:{attrs:Record<string,string>}[]};
 assert.equal(out.tags.length,1);assert.equal(out.tags[0].attrs['http-equiv'],'Content-Security-Policy');assert.equal(out.tags[0].attrs.content,ZER0_CONTENT_SECURITY_POLICY);
 for(const directive of ["script-src 'self'","object-src 'none'","base-uri 'none'","frame-src 'none'","form-action 'none'"])assert.ok(ZER0_CONTENT_SECURITY_POLICY.split('; ').includes(directive));
 assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(ZER0_CONTENT_SECURITY_POLICY));
 assert.equal(hook('<html></html>',{filename:'/repo/index.html'}),'<html></html>');
 assert.throws(()=>hook('<meta http-equiv="Content-Security-Policy" content="x">',{filename:'/repo/zer0.html'}));
});

test('real frontend middleware adds same-origin framing policy without blocking either main document',async()=>{
 const {EventEmitter}=await import('node:events');
 type Middleware=(request:{socket:{localPort:number};headers:{host:string};url:string},
  response:{setHeader:(k:string,v:string)=>void;writeHead:()=>never;end:()=>void},next:()=>void)=>void;
 const handlers:Middleware[]=[],plugin=frontendSurfaces();
 const fixture={httpServer:new EventEmitter(),middlewares:{use:(handler:Middleware)=>handlers.push(handler)},config:{logger:{error:()=>{}}}};
 assert.equal(typeof plugin.configureServer,'function');
 const attach=plugin.configureServer as unknown as (server:typeof fixture)=>void;
 const close=plugin.closeBundle as ()=>Promise<void>;
 try{
  attach(fixture);
  assert.equal(handlers.length,1);
  for(const port of [8080,8090]){
   const headers:Record<string,string>={};let passed=false;
   handlers[0]({socket:{localPort:port},headers:{host:`127.0.0.1:${port}`},url:'/'},
    {setHeader:(name,value)=>{headers[name]=value;},writeHead:()=>assert.fail('main document refused'),end(){}},()=>{passed=true;});
   assert.ok(passed);assert.equal(headers['Content-Security-Policy'],"frame-ancestors 'self'");
  }
 }finally{await close();}
});
