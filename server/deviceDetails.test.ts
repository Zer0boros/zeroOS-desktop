import assert from 'node:assert/strict';
import test from 'node:test';
import {describeUserAgent, DeviceRegistry, ONLINE_WINDOW_MS, devicesView, superDevicesView, ownDevicesView} from './deviceDetails.js';
import {createDeviceHandles} from './deviceHandle.js';
const H=createDeviceHandles(Buffer.alloc(32,7)).forSession('sess-test');
import type {IdentityStore} from './identity.js';

const UA={
  iphone:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipad:'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1',
  android:'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
  androidTab:'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  mac:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  win:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0',
  firefox:'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  app:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 zeroOS/1.4',
};

test('user agent maps to a closed name/kind/client set and never echoes the raw string', ()=>{
  assert.deepEqual(describeUserAgent(UA.iphone),{name:'iPhone',kind:'phone',client:'Safari'});
  assert.deepEqual(describeUserAgent(UA.ipad),{name:'iPad',kind:'tablet',client:'Chrome'});
  assert.deepEqual(describeUserAgent(UA.android),{name:'Android phone',kind:'phone',client:'Chrome'});
  assert.deepEqual(describeUserAgent(UA.androidTab),{name:'Android tablet',kind:'tablet',client:'Chrome'});
  assert.deepEqual(describeUserAgent(UA.mac),{name:'Mac',kind:'desktop',client:'Safari'});
  assert.deepEqual(describeUserAgent(UA.win),{name:'Windows PC',kind:'desktop',client:'Edge'});
  assert.deepEqual(describeUserAgent(UA.firefox),{name:'Linux computer',kind:'desktop',client:'Firefox'});
  assert.deepEqual(describeUserAgent(UA.app),{name:'iPhone',kind:'phone',client:'zeroOS app'});
  assert.deepEqual(describeUserAgent(undefined),{name:'Unknown device',kind:'unknown',client:'Unknown'});
  assert.deepEqual(describeUserAgent('<script>Evil Corp Laptop of Ann</script>'),{name:'Unknown device',kind:'unknown',client:'Unknown'});
});

test('A 22:17: no network address is taken or shown; observe has no address input and no view has an address field', ()=>{
  const r=new DeviceRegistry();
  r.observe({account:'user-a',credentialId:'ca1',userAgent:UA.iphone,at:NOW,signedIn:true,...{tailnetAddress:'100.90.1.3'}} as never);
  r.observeEnrollment({account:'user-a',credentialId:'cp',userAgent:UA.iphone,...{clientAddress:'addr:100.90.1.4'}} as never);
  for(const o of [r.get('user-a','ca1'),r.get('user-a','cp')])assert.deepEqual(Object.keys(o!).sort(),['account','client','credentialId','kind','lastSeenAt','name','signedInAt']);
  const v=devicesView(store(),r,NOW),all=JSON.stringify([v,superDevicesView(v,H),ownDevicesView(v,'user-a',H)]);
  assert.doesNotMatch(all,/address|100\.90\./i);
  for(const p of v.people)for(const d of p.devices)assert.deepEqual(Object.keys(d).sort(),['client','id','kind','lastSeenAt','name','online','signedInAt']);
});

const NOW=1_800_000_000_000;
function store():IdentityStore{
  const c=(id:string,state:string)=>({id,publicKey:'pk',userHandle:'uh',counter:0,transports:[],backedUp:false,deviceType:'singleDevice',state,revision:1,browserDigest:'bd',readBack:'RB',invitationId:'i',expiresAt:NOW+1,epoch:1,generation:1});
  return {accounts:[{id:'studio',template:'Mac admin',displayName:'Admin'},
    {id:'user-a',template:'User',displayName:'Ann',lifecycle:'active',hold:null,remote:{credentials:[c('ca1','active'),c('ca2','active'),c('cap','pending'),c('cax','revoked')],invitations:[]}},
    {id:'user-b',template:'User',displayName:'Bo',lifecycle:'active',hold:null,remote:{credentials:[c('cb1','active')],invitations:[]}}],
    remote:{credentials:[c('co1','active')],invitations:[]}} as unknown as IdentityStore;
}

test('devices: one per approved passkey; observed ones carry name/kind/client/online/lastSeen/signedIn', ()=>{
  const r=new DeviceRegistry();
  r.observe({account:'user-a',credentialId:'ca1',userAgent:UA.iphone,at:NOW-200_000,signedIn:true});
  r.observe({account:'user-a',credentialId:'ca1',userAgent:UA.iphone,at:NOW-10_000});
  r.observe({account:'user-a',credentialId:'ca2',userAgent:UA.mac,at:NOW-ONLINE_WINDOW_MS-1,signedIn:true});
  r.observeEnrollment({account:'user-a',credentialId:'cap',userAgent:UA.android});
  r.observe({account:'user-b',credentialId:'ca1',userAgent:UA.win,at:NOW},);
  const v=devicesView(store(),r,NOW);
  assert.equal(v.serverNow,NOW);assert.equal(v.onlineWindowSeconds,ONLINE_WINDOW_MS/1000);
  const ann=v.people.find(p=>p.id==='user-a')!;
  assert.deepEqual(ann.devices.map(d=>d.id),['ca1','ca2']);
  assert.deepEqual(ann.devices[0],{id:'ca1',name:'iPhone',kind:'phone',client:'Safari',online:true,lastSeenAt:NOW-10_000,signedInAt:NOW-200_000});
  assert.equal(ann.devices[1].online,false,'signed in but not seen inside the window');
  assert.equal(ann.lastSeenAt,NOW-10_000);
  assert.deepEqual(v.pending,[{targetId:'user-a',credentialId:'cap',device:{name:'Android phone',kind:'phone',client:'Chrome'}}]);
  const bo=v.people.find(p=>p.id==='user-b')!;
  assert.deepEqual(bo.devices,[{id:'cb1',name:'Sign-in',kind:'unknown',client:'Unknown',online:false,lastSeenAt:null,signedInAt:null}],'an observation for another account never crosses over');
  assert.equal(bo.lastSeenAt,null);
  assert.equal('owner' in v,false,'rb3-r5 ruling 16: the view has no owner entry');
});

test('sign-out clears online at once; the registry is bounded', ()=>{
  const r=new DeviceRegistry(4);
  r.observe({account:'user-a',credentialId:'ca1',userAgent:UA.iphone,at:NOW,signedIn:true});
  r.signedOut({account:'user-a',credentialId:'ca1'});
  const d=devicesView(store(),r,NOW).people[0].devices[0];
  assert.equal(d.online,false);assert.equal(d.signedInAt,null);assert.equal(d.lastSeenAt,NOW);
  for(let i=0;i<10;i++)r.observe({account:'user-x',credentialId:'x'+i,at:NOW+i});
  assert.ok(r.size()<=4);
});

test('role views: Super sees registered people only (no owner, no Mac); a person sees only their own devices', ()=>{
  const r=new DeviceRegistry();
  r.observe({account:'user-a',credentialId:'ca1',userAgent:UA.iphone,at:NOW,signedIn:true});
  const v=devicesView(store(),r,NOW);
  const sup=superDevicesView(v,H);assert.equal('owner' in sup,false);assert.deepEqual(sup.people.map(p=>p.id),['user-a','user-b']);
  const own=ownDevicesView(v,'user-b',H);assert.deepEqual(own.devices.map(d=>d.handle),[H('user-b','cb1')]);assert.equal(JSON.stringify(own).includes('ca1'),false);
});

test('review L-4: signedInAt and online are derived live: null for a blocked, held or not-active person; a revoked device is not listed', ()=>{
  const r=new DeviceRegistry();
  r.observe({account:'user-a',credentialId:'ca1',userAgent:UA.iphone,at:NOW,signedIn:true});
  r.observe({account:'user-a',credentialId:'cax',userAgent:UA.iphone,at:NOW,signedIn:true});
  const base=devicesView(store(),r,NOW).people[0];
  assert.equal(base.devices[0].online,true);assert.equal(base.devices[0].signedInAt,NOW);assert.equal(base.devices.some(d=>d.id==='cax'),false,'revoked credential is not listed');
  const variants:[string,(a:Record<string,unknown>)=>void][]=[['blocked lifecycle',a=>{a.lifecycle='blocked';}],['envelope blocked',a=>{(a.remote as Record<string,unknown>).blocked=true;}],
    ['hold',a=>{a.hold={kind:'review'};}],['pending',a=>{a.lifecycle='pending';}]];
  for(const [name,mut] of variants){
    const s=store();mut((s.accounts as unknown as Record<string,unknown>[])[1]);
    const d=devicesView(s,r,NOW).people[0].devices[0];
    assert.equal(d.signedInAt,null,name);assert.equal(d.online,false,name);assert.equal(d.lastSeenAt,NOW,name+': last seen is history and stays');
  }
});
