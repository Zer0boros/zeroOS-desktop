/** Run40 disposable native fixture; never imports Supervisor or canonical roots. */
import {createInterface} from 'node:readline';
import {createServer} from 'node:http';
import {writeFile,appendFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fixture} from './identityConsequenceFixture.js';
const root=resolve(process.argv[2]??'');
if(!root.startsWith('/private/tmp/zero-identity-run40-evidence-20261020/probe/session-'))throw Error('disposable root required');
const lines=createInterface({input:process.stdin});
const iterator=lines[Symbol.asyncIterator]();
const handshake=JSON.parse((await iterator.next()).value!);
if(handshake.v!==1||typeof handshake.key!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(handshake.key))throw Error('private handshake required');
const log=(row:unknown)=>appendFile(join(root,'backend.jsonl'),JSON.stringify({at:Date.now(),...row as object})+'\n');
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
let f=await fixture({hostKey:handshake.key,liveClock:true}),pending=false,used=false,closing=false,attempt=0;
let result:Record<string,unknown>={state:'ready',attempt};
async function publish(){await writeFile(join(root,'transport.json'),JSON.stringify({origin:f.origin,controlOrigin}));}
const control=createServer(async(req,res)=>{
 try {
  if(req.headers.host!==new URL(controlOrigin).host)throw Error('wrong host');
  if(req.url==='/prepare'&&req.method==='POST'){
   if(pending){res.writeHead(409);res.end('{}');return;}
   if(used){await f.close();f=await fixture({hostKey:handshake.key,liveClock:true});await publish();}
   used=true;pending=true;attempt++;
   const before=await f.readStore();result={state:'pending',attempt,before:hash(before),after:hash(before),released:false};await log(result);
   void f.signed('/identity/commit',{operation:f.operation,operationId:f.operationId}).then(async outcome=>{
    const after=await f.readStore(),a=JSON.parse(after),b=JSON.parse(before);
    result={state:'settled',attempt,status:outcome.json.data?.status??'refused',http:outcome.status,before:hash(before),after:hash(after),unchanged:before===after,released:a.accounts[0].hold===null,revisionDelta:a.accounts[0].revision-b.accounts[0].revision,otherAccountUnchanged:JSON.stringify(a.accounts[1])===JSON.stringify(b.accounts[1])};await log(result);
   }).catch(async()=>{result={state:'unconfirmed',attempt};await log(result);}).finally(()=>{pending=false;});
  }else if(req.url!=='/status'||req.method!=='GET'){res.writeHead(404);res.end('{}');return;}
  const store=await f.readStore();res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({...result,current:hash(store),currentlyReleased:JSON.parse(store).accounts[0].hold===null}));
 }catch{res.writeHead(500);res.end('{"state":"fixture-error"}');}
});
await new Promise<void>(r=>control.listen(0,'127.0.0.1',r));
const controlOrigin=`http://127.0.0.1:${(control.address() as import('node:net').AddressInfo).port}`;
await publish();await log({event:'fixture-ready',pid:process.pid,synthetic:true});
async function close(){if(closing)return;closing=true;await f.host.duringSafetyStop(async()=>{});await new Promise(r=>setTimeout(r,50));await f.close();control.closeAllConnections();control.close();await log({event:'fixture-closed'});process.exit(0);}
process.on('SIGINT',()=>void close());process.on('SIGTERM',()=>void close());
for await(const line of {[Symbol.asyncIterator]:()=>iterator}){
 const row=JSON.parse(line);
 if(row.action==='observe')process.stdout.write(JSON.stringify({nonce:row.nonce,ok:true,target:null})+'\n');
 else if(row.action==='shutdown'){await f.host.duringSafetyStop(async()=>{});process.stdout.write(JSON.stringify({nonce:row.nonce,ok:true})+'\n');await close();}
 else process.stdout.write(JSON.stringify({nonce:row.nonce,ok:false})+'\n');
}
await close();
