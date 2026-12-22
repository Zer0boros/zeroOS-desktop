import test from 'node:test';
import assert from 'node:assert/strict';
import {PersonalBioVault,readPersonalBioVault} from '../personal/ui/personalBioVault';
import {signedImageBlob} from '../personal/ui/personalImagine';
import {PersonalClient,PersonalRequestError} from './personalClient';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection';
import {clientForToolGrant,personalPlaces} from '../personal/ui/sharedPresentation';
import {parseContext} from '../personal/ui/capabilityView';
import type {PersonalImage} from '../shared/contracts/personalImagine';

const id='3df865ee-3a93-4da8-aeeb-8ad5bbcf01fc';
const base={principal:'person_'+'a'.repeat(32),sessionId:'s_abcdefghijkl',label:'User',repliesAvailable:true};
const all={chat:true,projects:true,library:true,memory:true,biovault:true,imagine:true};
test('BioVault and Imagine require the effective signed grant even if the saved feature was already on',()=>{
 for(const tool of ['biovault','imagine'] as const)for(const [features,available,revision,expected] of [
  [all,all,undefined,false],[all,{...all,[tool]:false},3,false],[{...all,[tool]:false},all,3,false],[all,all,3,true]
 ] as const){
  const ctx=parseContext({...base,features,availableFeatures:available,toolGrantRevision:revision});assert.ok(ctx.ok);
  assert.equal(personalPlaces(ctx.context).includes(tool),expected);
 }
});
test('BioVault validates manual entries and exposes only the signed projection',()=>{
 const m={id,kg:61,date:'2024-02-29',time:'15:00',createdAt:9},valid={revision:1,heightCm:160,weightKg:61,measurements:[m]};
 assert.deepEqual(readPersonalBioVault({...valid,otherPerson:'discard'}),valid);
 for(const bad of [{...valid,heightCm:Infinity},{...valid,measurements:[m,m]},{...valid,measurements:[{...m,date:'2026-02-29'}]},
  {...valid,measurements:[{...m,time:'24:00'}]}, {...valid,measurements:[{...m,kg:0}]}])
  assert.throws(()=>readPersonalBioVault(bad));
});
test('an image read must match the selected record and describe PNG bytes of the agreed dimensions',()=>{
 const bytes=Buffer.alloc(33);bytes.writeUInt32BE(0x89504e47,0);bytes.writeUInt32BE(0x0d0a1a0a,4);bytes.writeUInt32BE(13,8);bytes.write('IHDR',12);bytes.writeUInt32BE(512,16);bytes.writeUInt32BE(512,20);
 const item:PersonalImage={id,prompt:'Square',createdAt:42,width:512,height:512,sizeBytes:bytes.length};
 const good={...item,mediaType:'image/png',contentBase64:bytes.toString('base64')};
 assert.equal(signedImageBlob(good,item).type,'image/png');
 const forged=Buffer.from(bytes);forged.write('evil',12);
 for(const bad of [{...good,prompt:'Other prompt'},{...good,id:'6c72de44-dc30-44c2-9027-c5b5cebb8836'},{...good,sizeBytes:31},{...good,mediaType:'image/svg+xml'},
  {...good,contentBase64:forged.toString('base64')},{...good,contentBase64:'https://untrusted.test/'}])
  assert.throws(()=>signedImageBlob(bad,item));
});
test('signed personal routes accept only scoped health and image operations, and condition known errors on the exact route and status',async()=>{
 const calls:string[]=[];let status=200,code='';
 const client=new PersonalClient(async(url,init)=>{
  const uri=new URL(String(url));assert.ok(new Headers(init?.headers).get('x-zeroos-proof'));calls.push(uri.pathname+uri.search);
  return Response.json(status===200?{ok:true,data:{}}:{ok:false,error:{code,message:'untrusted detail'}},{status});
 },LEGACY_PRIVATE_ORIGIN);
 await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));
 client.acceptSession(base.sessionId);const scoped=clientForToolGrant(client,2);
 await scoped.read('/biovault');await scoped.write('/biovault/profile',{});await scoped.write('/biovault/measurement',{});
 await scoped.read('/imagine');await scoped.read('/imagine/'+id);await scoped.write('/imagine/generate',{});
 assert.ok(calls.every(path=>path.endsWith('?grant=2')));
 for(const p of ['/imagine?grant=-1','/biovault?grant=4&user=other','/imagine/../health?grant=1','/biovault?grant=01','/biovault/measurements?grant=2'])
  await assert.rejects(client.read(p));
 await assert.rejects(client.call('/imagine/generate?grant=2',{}));
 for(const [path,known,response,copy] of [
  ['/imagine/generate','PERSONAL_IMAGINE_UNAVAILABLE',503,/check zeroOS and the image model/],['/imagine/generate','PERSONAL_IMAGINE_FULL',409,/gallery is full/],
  ['/imagine/generate','PERSONAL_IMAGINE_CAPACITY',409,/cannot safely load/],
  ['/biovault/profile','PERSONAL_BIOVAULT_CHANGED',409,/Refresh BioVault/],['/biovault/measurement','PERSONAL_BIOVAULT_FULL',409,/storage limit/]
 ] as const){status=response;code=known;await assert.rejects(scoped.write(path,{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='operation'&&copy.test(e.message));}
 assert.equal(client.signedIn,true);
});


test('Personal BioVault presents Body history with the Mac Add record workflow',async()=>{
 const {harness,settle,elements,words}=await import('./phase2dUiHarness');
 const {PageHeader}=await import('../src/components/zeroos/primitives');
 const panel=harness(()=>PersonalBioVault({client:{read:async()=>({revision:1,heightCm:170,weightKg:65,measurements:[{id,kg:65,date:'2026-11-04',createdAt:1}]}),write:async()=>assert.fail('No write expected')},admitted:()=>true,onError:()=>assert.fail()}));
 try{panel.render();panel.flush();await settle();const tree=panel.render(),header=elements(tree).find(e=>e.type===PageHeader)!;
  assert.match(words((header.props as {actions:import('react').ReactNode}).actions),/Add record/);
  assert.ok(elements(tree).some(e=>typeof e.type==='function'&&e.type.name==='BodyTab'),'actual shared BodyTab');
 }finally{panel.restore();}
});
