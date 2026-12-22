import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,X509Certificate} from 'node:crypto';
import {bindP3Tls,type P3TlsProvider} from './p3TlsBinding.js';
import {p3TlsFixture} from './p3Tls.fixture.js';
const host='zeroos.home.arpa';
function source(f:Awaited<ReturnType<typeof p3TlsFixture>>){
 let live=true,subscriptions=0,unsubscriptions=0;const callbacks=new Set<()=>void>();
 const provider:P3TlsProvider={certificate:f.certificate,privateKey:f.privateKey,caCertificate:f.ca,valid:()=>live,onInvalidated(fn){subscriptions++;callbacks.add(fn);return()=>{unsubscriptions++;callbacks.delete(fn);};}};
 return {provider,lose:()=>{live=false;for(const fn of callbacks)fn();},counts:()=>({subscriptions,unsubscriptions,listeners:callbacks.size})};
}
test('direct root/intermediate CA supplies actual pin and captured leaf/key; composition is inert',async t=>{
 const f=await p3TlsFixture(t),s=source(f),bound=bindP3Tls(s.provider,host);
 assert.equal(bound.pin,'sha256:'+createHash('sha256').update(new X509Certificate(f.ca).publicKey.export({format:'der',type:'spki'})).digest('hex'));
 assert.equal(bound.tls.certificate.trim(),f.certificate.trim()+'\n'+f.ca.trim());assert.equal(bound.tls.privateKey,f.privateKey);assert(bound.tls.valid());assert.deepEqual(s.counts(),{subscriptions:0,unsubscriptions:0,listeners:0});
 const chain=bindP3Tls({...s.provider,certificate:f.certificate+f.ca},host);assert.equal(chain.pin,bound.pin);
 const intermediate=bindP3Tls({...s.provider,certificate:f.interleaf,privateKey:f.interkey,caCertificate:f.intermediate},host);assert.notEqual(intermediate.pin,bound.pin);assert(intermediate.tls.valid());
 Object.assign(s.provider,{certificate:f.wronghost,privateKey:f.otherKey,caCertificate:f.other,valid:()=>false});assert(bound.tls.valid(),'captured fields/method identities, not mutable provider slots');
 s.lose();assert.equal(bound.tls.valid(),false);
});
test('first contact always delivers exactly the pinned direct issuer, from leaf-only or full input',async t=>{
 const f=await p3TlsFixture(t),s=source(f);
 for(const [kind,leaf,key,issuer] of [['root',f.certificate,f.privateKey,f.ca],['intermediate',f.interleaf,f.interkey,f.intermediate]])await t.test(kind,()=>{
  for(const certificate of [leaf,leaf+issuer]){
   const bound=bindP3Tls({...s.provider,certificate,privateKey:key,caCertificate:issuer},host),blocks=bound.tls.certificate.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)??[];
   assert.equal(blocks.length,2);assert.deepEqual(new X509Certificate(blocks[0]).raw,new X509Certificate(leaf).raw);assert.deepEqual(new X509Certificate(blocks[1]).raw,new X509Certificate(issuer).raw);
   assert.equal(bound.pin,'sha256:'+createHash('sha256').update(new X509Certificate(blocks[1]).publicKey.export({format:'der',type:'spki'})).digest('hex'));assert.equal(bound.tls.privateKey,key);
  }
 });
 assert.deepEqual(s.counts(),{subscriptions:0,unsubscriptions:0,listeners:0});
});
test('normalized served chain retains its 64KiB cap before provider validation or subscription',async t=>{
 const f=await p3TlsFixture(t,true),s=source(f);let validations=0;
 assert(Buffer.byteLength(f.certificate)<65536);assert(Buffer.byteLength(f.ca)<65536);assert(Buffer.byteLength(f.certificate+f.ca)>65536);
 assert.throws(()=>bindP3Tls({...s.provider,valid:()=>{validations++;return true;}},host),/^Error: P3 TLS binding unavailable\.$/);assert.equal(validations,0);assert.deepEqual(s.counts(),{subscriptions:0,unsubscriptions:0,listeners:0});
});
test('strict material, host, CA signature, key and validity fail before subscription',async t=>{
 const f=await p3TlsFixture(t),s=source(f);
 const cases:Partial<P3TlsProvider>[]=[{caCertificate:f.other},{privateKey:f.otherKey},{certificate:f.ca,privateKey:f.caKey},{caCertificate:f.certificate},{certificate:f.wronghost,privateKey:f.wrongkey},{certificate:f.certificate+f.other},{certificate:f.certificate+f.ca+f.ca},{caCertificate:f.ca+f.other},{certificate:f.certificate+'junk'},{privateKey:f.privateKey+f.privateKey},{certificate:'x'.repeat(65537)},{caCertificate:'x'.repeat(65537)},{privateKey:'x'.repeat(16385)},{certificate:'-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'},{valid:()=>false},{valid:()=>{throw Error('private provider detail');}}];
 for(const value of cases)assert.throws(()=>bindP3Tls({...s.provider,...value},host),/^Error: P3 TLS binding unavailable\.$/);
 assert.throws(()=>bindP3Tls({...s.provider,pin:'sha256:'+'a'.repeat(64)} as P3TlsProvider,host));
 assert.throws(()=>bindP3Tls(s.provider,'wrong.test'));
 let at=Date.parse(new X509Certificate(f.certificate).validFrom)-1;const clock=t.mock.method(Date,'now',()=>at);assert.throws(()=>bindP3Tls(s.provider,host));
 at=Date.parse(new X509Certificate(f.ca).validTo)+1;assert.throws(()=>bindP3Tls({...s.provider,certificate:f.long,privateKey:f.longKey},host));clock.mock.restore();
 assert.deepEqual(s.counts(),{subscriptions:0,unsubscriptions:0,listeners:0});
});
test('provider invalidation is terminal, subscription is single and clean unsubscribe is idempotent',async t=>{
 const f=await p3TlsFixture(t),s=source(f),b=bindP3Tls(s.provider,host);let lost=0;
 const off=b.tls.onInvalidated(()=>lost++);assert.deepEqual(s.counts(),{subscriptions:1,unsubscriptions:0,listeners:1});assert.throws(()=>b.tls.onInvalidated(()=>{}));
 s.lose();s.lose();assert.equal(lost,1);assert.equal(b.tls.valid(),false);off();off();assert.deepEqual(s.counts(),{subscriptions:1,unsubscriptions:1,listeners:0});
});
test('clock-controlled leaf and earlier CA expiry invalidate at their exact bound',async t=>{
 const f=await p3TlsFixture(t);
 for(const kind of ['leaf','ca'] as const){
  const s=source(f),selected=kind==='leaf'?s.provider:{...s.provider,certificate:f.long,privateKey:f.longKey};const until=Date.parse(new X509Certificate(kind==='leaf'?f.certificate:f.ca).validTo);
  t.mock.timers.enable({apis:['Date','setTimeout'],now:until-100});let lost=0;const b=bindP3Tls(selected,host),off=b.tls.onInvalidated(()=>lost++);
  t.mock.timers.tick(99);assert.equal(lost,0);assert(b.tls.valid());t.mock.timers.tick(1);assert.equal(lost,1);assert.equal(b.tls.valid(),false);off();assert.equal(s.counts().unsubscriptions,1);t.mock.timers.reset();
 }
});
test('synchronous provider invalidation and late invalidity cannot be missed during subscribe',async t=>{
 const f=await p3TlsFixture(t);let unsub=0,lost=0,live=true;
 const p:P3TlsProvider={...source(f).provider,valid:()=>live,onInvalidated(fn){live=false;fn();return()=>{unsub++;};}},b=bindP3Tls(p,host),off=b.tls.onInvalidated(()=>lost++);
 assert.equal(lost,1);assert.equal(b.tls.valid(),false);off();assert.equal(unsub,1);
 const s=source(f),later=bindP3Tls(s.provider,host);s.lose();let laterLost=0;const laterOff=later.tls.onInvalidated(()=>laterLost++);assert.equal(laterLost,1);laterOff();assert.equal(s.counts().subscriptions,0);
});
test('provider material and method getters are captured exactly once before validation',async t=>{
 const f=await p3TlsFixture(t),s=source(f),reads:Record<string,number>={};const getter=Object.fromEntries(Object.entries(s.provider).map(([key,value])=>[key,{enumerable:true,get(){reads[key]=(reads[key]??0)+1;return reads[key]===1?value:key==='privateKey'?'x'.repeat(17000):value;}}]));
 const provider=Object.defineProperties({},getter) as P3TlsProvider,b=bindP3Tls(provider,host);assert.equal(b.tls.privateKey,f.privateKey);assert.deepEqual(reads,{certificate:1,privateKey:1,caCertificate:1,valid:1,onInvalidated:1});
});
test('unsubscribe failure stays a sanitized failure on every subsequent cleanup call',async t=>{
 const f=await p3TlsFixture(t),p={...source(f).provider,onInvalidated:()=>()=>{throw Error('synthetic-private-provider-detail');}},b=bindP3Tls(p,host),off=b.tls.onInvalidated(()=>{});
 const messages=[0,1].map(()=>{try{off();return 'RETURNED';}catch(e){return (e as Error).message;}});assert.deepEqual(messages,['P3 TLS binding unavailable.','P3 TLS binding unavailable.']);assert.equal(b.tls.valid(),false);
});
