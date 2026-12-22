/** Synthetic PEM only, following connection04Authority's local OpenSSL fixture. No network or real keys. */
import type test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
export async function p3TlsFixture(t:test.TestContext,largeChain=false){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-tls-fixture-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const run=(args:string[])=>execFileSync('/usr/bin/openssl',args,{cwd:dir,stdio:'ignore',timeout:10000});
 const key=(name:string)=>{run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out',name+'.key']);};
 async function certificate(name:string,issuer?:string,ca=false,days='3',host='zeroos.home.arpa'){
  key(name);const ext='basicConstraints=critical,CA:'+(ca?'TRUE':'FALSE')+'\n'+(ca?'keyUsage=critical,keyCertSign,cRLSign\n':'keyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:'+host+'\n');
  const extra=largeChain&&(name==='ca'||name==='leaf')?'1.2.3.4=ASN1:UTF8String:'+ 'x'.repeat(25000):undefined;
  if(!issuer)run(['req','-x509','-new','-sha256','-key',name+'.key','-out',name+'.pem','-days',days,'-subj','/CN=Synthetic P3 CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign',...(extra?['-addext',extra]:[])]);
  else {await fs.writeFile(path.join(dir,name+'.ext'),ext+(extra?extra+'\n':''));run(['req','-new','-sha256','-key',name+'.key','-subj','/CN=Synthetic P3 '+name,'-out',name+'.csr']);run(['x509','-req','-sha256','-in',name+'.csr','-CA',issuer+'.pem','-CAkey',issuer+'.key','-CAcreateserial','-days',days,'-out',name+'.pem','-extfile',name+'.ext']);}
 }
 await certificate('ca',undefined,true);await certificate('other',undefined,true);await certificate('leaf','ca',false,'1');await certificate('long','ca',false,'4');await certificate('intermediate','ca',true,'2');await certificate('interleaf','intermediate',false,'1');await certificate('wronghost','ca',false,'1','other.test');
 const read=(n:string)=>fs.readFile(path.join(dir,n),'utf8');
 return {dir,ca:await read('ca.pem'),other:await read('other.pem'),certificate:await read('leaf.pem'),privateKey:await read('leaf.key'),caKey:await read('ca.key'),otherKey:await read('other.key'),long:await read('long.pem'),longKey:await read('long.key'),intermediate:await read('intermediate.pem'),interleaf:await read('interleaf.pem'),interkey:await read('interleaf.key'),wronghost:await read('wronghost.pem'),wrongkey:await read('wronghost.key')};
}
