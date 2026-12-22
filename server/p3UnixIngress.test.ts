import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {p3TlsFixture} from './p3Tls.fixture.js';
import {createP3UnixIngress, p3Service, p3HttpAuthority, P3ReplayWindow, P3_REPLAY_CAPACITY, P3_KEEPALIVE_MS, P3_TLS_MINIMUM} from './p3UnixIngress.js';
const service=p3Service({serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa'});
test('ingress child uses private ancillary paths even when startup refuses before listening',async t=>{
  const fixture=await p3TlsFixture(t),control=path.join(fixture.dir,'control'),observed=path.join(fixture.dir,'observed'),file=path.join(fixture.dir,'child');
  await fs.mkdir(control,{mode:0o700});
  // Synthetic child exits before the identity handshake; no SDK, query helper or listener runs.
  const script=`#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(observed)},JSON.stringify({cwd:process.cwd(),env:process.env}),{mode:0o600});\n`;
  await fs.writeFile(file,script,{mode:0o700});
  const pin={path:file,sha256:createHash('sha256').update(script).digest('hex')};
  const ingress=createP3UnixIngress({service,controlDirectory:control,helper:pin,child:{executable:pin,args:[]},
    tls:{certificate:fixture.certificate,privateKey:fixture.privateKey,valid:()=>true,onInvalidated:()=>()=>{}},personalHandler:()=>{assert.fail('no request may be admitted');}});
  await assert.rejects(ingress.start());await ingress.stop();
  const value=JSON.parse(await fs.readFile(observed,'utf8'));delete value.env.__CF_USER_TEXT_ENCODING;
  assert.deepEqual(value,{cwd:control,env:{PATH:'/usr/bin:/bin',TS_LOGS_DIR:control}});
  // 69169 B4: the only file left is the persistent phone-link log, holding just the allowlisted exit line.
  assert.deepEqual(await fs.readdir(control),['p3-link.log']);assert.match(await fs.readFile(path.join(control,'p3-link.log'),'utf8'),/^\S+ \[private\] phone link exited code=\d+ stage=[a-z-]+\n$/);assert.equal(ingress.running(),false);
});
test('P3 origin is fixed, canonical and independent from WebAuthn profile', () => {
  assert(Object.isFrozen(service));
  for(const origin of ['http://zeroos.home.arpa','https://zeroos.home.arpa:443','https://ZEROOS.home.arpa',
    'https://zeroos.home.arpa/','https://127.0.0.1','https://a..example','https://-a.example'])
    assert.throws(()=>p3Service({...service,origin}));
});
test('P3 raw HTTP Host/Origin refuses duplicate and alternate authority', () => {
  assert(p3HttpAuthority(['Host','zeroos.home.arpa'],service));
  assert(p3HttpAuthority(['host','zeroos.home.arpa','Origin',service.origin],service));
  for(const raw of [[],['Host'],['Host','zeroos.home.arpa:443'],['Host','ZEROOS.home.arpa'],
    ['Host','zeroos.home.arpa','host','zeroos.home.arpa'],['Host','zeroos.home.arpa','Origin',service.origin,'origin',service.origin],
    ['Host','zeroos.home.arpa','Origin','null'],['Host','other.example']]) assert.equal(p3HttpAuthority(raw,service),false);
});
test('P3 replay never evicts or aliases input bytes; cap can only tighten', () => {
  assert.equal(P3_REPLAY_CAPACITY,65536); assert.equal(P3_KEEPALIVE_MS,35000); assert.equal(P3_TLS_MINIMUM,'TLSv1.3');
  for(const capacity of [0,-1,1.5,65537]) assert.throws(()=>new P3ReplayWindow(capacity));
  const replay=new P3ReplayWindow(2), first=new Uint8Array(16), second=new Uint8Array(16).fill(1);
  assert(replay.reserve(first)); first.fill(7);
  assert.equal(replay.reserve(new Uint8Array(16)),false);
  assert.equal(replay.reserve(new Uint8Array(15)),false);
  assert(replay.reserve(second)); assert(replay.full);
  assert.equal(replay.reserve(first),false); assert.equal(replay.reserve(second),false);
  assert(new P3ReplayWindow(2).reserve(second));
});
