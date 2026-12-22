/** Actual composer, synthetic selected package and PEM. No listener, child, Caddy or model starts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {IdentityRuntime} from './identity.js';
import type {HostEntry} from './hostEntry.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {composeApplicationIdentity} from './applicationIdentity.js';
import {publishedAccess,accessFixture} from './personalAccess.fixture.js';
import {p3TlsFixture} from './p3Tls.fixture.js';
import {deviceRegistry} from './deviceDetails.js';
import {resolvePhoneDeviceHandle} from './routes/helper2Rb3.js';
const host={...syntheticHostEntryAuthority,...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})} as unknown as HostEntry;
async function input(t:test.TestContext){const pem=await p3TlsFixture(t),control=path.join(pem.dir,'control');await fs.mkdir(control,{mode:0o700});let subscriptions=0;
 return {control,subscriptions:()=>subscriptions,p3:{service:{serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa'},controlDirectory:control,helper:{path:path.join(pem.dir,'absent-helper'),sha256:'a'.repeat(64)},child:{executable:{path:path.join(pem.dir,'absent-child'),sha256:'b'.repeat(64)},args:[]},tls:{certificate:pem.certificate,privateKey:pem.privateKey,caCertificate:pem.ca,valid:()=>true,onInvalidated:()=>{subscriptions++;return()=>{};}}}};}
test('actual application composer returns combined lifecycle and separate inert P3 with one Identity',async t=>{
 const f=await publishedAccess(t,{origin:'https://zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-granted-tools-v1'}),i=await input(t),attached:{identity:IdentityRuntime;seams:Parameters<IdentityRuntime['attachPhoneDevices']>[0]}[]=[];
 const attach=IdentityRuntime.prototype.attachPhoneDevices;t.mock.method(IdentityRuntime.prototype,'attachPhoneDevices',function(this:IdentityRuntime,seams:Parameters<IdentityRuntime['attachPhoneDevices']>[0]){attached.push({identity:this,seams});return attach.call(this,seams);});
 const c=await composeApplicationIdentity(f.binding,null,host,f.release,{p3:i.p3});t.after(async()=>{await c.p3Access?.stop();await c.privateAccess.stop();await c.identity.close({timeoutMs:1000});deviceRegistry.cancelPending();});
 assert.ok(c.p3Access,'the approved optional P3 input must not be ignored');assert.notEqual(c.p3Access,c.privateAccess);assert.equal(c.p3Access.running(),false);assert.equal(c.privateAccess.running(),false);assert.deepEqual(c.identity.deviceServiceDescriptor,i.p3.service);assert.equal(c.identity.snapshot()?.schemaVersion,3);assert.equal(attached.length,2);assert(attached.every(a=>a.identity===c.identity&&a.seams.resolvePhoneDevice===resolvePhoneDeviceHandle&&a.seams.deviceRegistry===deviceRegistry));assert.equal(i.subscriptions(),0);assert.deepEqual(await fs.readdir(i.control),[]);
 await c.privateAccess.stop();await assert.rejects(c.p3Access.start());assert.equal(i.subscriptions(),0,'combined Stop retires P3 before any provider subscription or startup');assert.equal(c.privateAccess.running(),false);
});
test('default no-P3 composition retains return fields and legacy authority',async t=>{
 const f=await publishedAccess(t),c=await composeApplicationIdentity(f.binding,null,host,f.release);t.after(()=>c.identity.close({timeoutMs:1000}));assert.deepEqual(Object.keys(c).sort(),['identity','preview','privateAccess']);assert.equal(c.identity.deviceServiceDescriptor,null);assert.equal(c.privateAccess.running(),false);assert.equal(c.identity.privateAuthority.origin,'https://zeroos.home.arpa');
});
test('normal-service state directory is captured once and stays outside content and control roots',async t=>{
 const f=await publishedAccess(t),i=await input(t),base={serviceId:i.p3.service.serverId,tailnetId:'tailnet-fixture',selfStableId:'server-fixture',selfKey:'nodekey:'+'a'.repeat(64),directory:path.join(path.dirname(i.control),'state'),hostname:'p3-fixture',controlUrl:'https://controlplane.tailscale.com'};
 let opened=0;const open=IdentityRuntime.prototype.open;t.mock.method(IdentityRuntime.prototype,'open',function(this:IdentityRuntime){opened++;return open.call(this);});
 for(const directory of [f.root,path.join(f.root,'state'),path.dirname(f.root),i.control,path.join(i.control,'state')])await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release,{p3:{...i.p3,child:{...i.p3.child,config:{...base,directory}}}}));
 assert.equal(opened,0);let reads=0;const config={...base,get directory(){reads++;return reads===1?base.directory:f.root;}};
 const c=await composeApplicationIdentity(f.binding,null,host,f.release,{p3:{...i.p3,child:{...i.p3.child,config}}});t.after(async()=>{await c.p3Access?.stop();await c.privateAccess.stop();await c.identity.close({timeoutMs:1000});});assert.equal(reads,1);assert.equal(c.p3Access?.running(),false);assert.deepEqual(await fs.readdir(i.control),[]);
});
test('P3 requires existing selected binding; bad TLS and service fail before Identity open or resource effects',async t=>{
 const f=await publishedAccess(t),i=await input(t),before=await fs.readFile(path.join(f.root,'identity/store.json'));let opened=0;const open=IdentityRuntime.prototype.open;t.mock.method(IdentityRuntime.prototype,'open',function(this:IdentityRuntime){opened++;return open.call(this);});
 await assert.rejects(composeApplicationIdentity(null,null,host,undefined,{p3:i.p3}));const absent=await accessFixture(t);await assert.rejects(composeApplicationIdentity(absent.binding,null,host,absent.release,{p3:i.p3}));
 await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release,{p3:{...i.p3,tls:{...i.p3.tls,caCertificate:i.p3.tls.certificate}}}));
 await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release,{p3:{...i.p3,service:{...i.p3.service,origin:'https://wrong.test'}}}));
 assert.equal(opened,0);assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),before);assert.equal(i.subscriptions(),0);assert.deepEqual(await fs.readdir(i.control),[]);
});
test('optional failure after fresh open reports the actual left-open Identity disposition',async t=>{
 const f=await publishedAccess(t),i=await input(t),open=IdentityRuntime.prototype.open,close=IdentityRuntime.prototype.close;let closed=0;
 t.mock.method(IdentityRuntime.prototype,'open',async function(this:IdentityRuntime){await open.call(this);throw Error('synthetic post-open failure');});t.mock.method(IdentityRuntime.prototype,'close',function(this:IdentityRuntime,options:Parameters<IdentityRuntime['close']>[0]){closed++;return close.call(this,options);});
 await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release,{p3:i.p3}),(e:unknown)=>e instanceof AggregateError&&e.message.includes('retirement unconfirmed')&&e.errors.some(v=>v.message==='synthetic post-open failure'));assert.equal(closed,1);assert.equal(i.subscriptions(),0);assert.deepEqual(await fs.readdir(i.control),[]);
});

test('optional composition failure preserves the original error when actual Identity cleanup is clean',async t=>{
 const f=await publishedAccess(t),i=await input(t),open=IdentityRuntime.prototype.open,close=IdentityRuntime.prototype.close;let disposition='';
 t.mock.method(IdentityRuntime.prototype,'open',async function(this:IdentityRuntime){await open.call(this);await this.issueHostSession({description:'synthetic cleanup control'});throw Error('synthetic construction refusal');});
 t.mock.method(IdentityRuntime.prototype,'close',async function(this:IdentityRuntime,options:Parameters<IdentityRuntime['close']>[0]){const result=await close.call(this,options);disposition=result;return result;});
 await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release,{p3:i.p3}),/^Error: synthetic construction refusal$/);assert.equal(disposition,'clean');assert.deepEqual(await fs.readdir(i.control),[]);
});
