import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseP3KernelPeer, p3Executable, verifyP3Executable, createP3PeerQueries} from './p3NativePeer.js';
test('P3 kernel response is closed, bounded, immutable and numeric', () => {
  const peer = parseP3KernelPeer('{"uid":501,"pid":123,"pidversion":456}\n');
  assert.deepEqual(peer, {uid:501,pid:123,pidversion:456}); assert(Object.isFrozen(peer));
  for (const bad of ['null','[]','{}','{"uid":501,"pid":0,"pidversion":1}','{"uid":501,"pid":1,"pidversion":0}',
    '{"uid":"501","pid":1,"pidversion":1}','{"uid":-1,"pid":1,"pidversion":1}',
    '{"uid":501,"pid":2147483648,"pidversion":1}','{"uid":501,"pid":1,"pidversion":1,"ok":true}',
    '{"uid":501,"uid":0,"pid":1,"pidversion":1}', ' '.repeat(1025)]) assert.throws(() => parseP3KernelPeer(bad));
});
test('P3 selected executable rejects malformed paths/pins and checks real file custody', async t => {
  const top = await fs.mkdtemp('/private/tmp/p3-pin-'); t.after(() => fs.rm(top,{recursive:true,force:true}));
  const file = path.join(top,'probe'), data = Buffer.from('synthetic nonexecuted fixture');
  await fs.writeFile(file,data,{mode:0o700});
  const pin = p3Executable({path:file,sha256:createHash('sha256').update(data).digest('hex')});
  assert(Object.isFrozen(pin)); await verifyP3Executable(pin);
  for (const p of ['relative','/private/tmp/../probe']) assert.throws(() => p3Executable({path:p,sha256:pin.sha256}));
  assert.throws(() => p3Executable({path:file,sha256:'0'}));
  await assert.rejects(verifyP3Executable({...pin,sha256:'0'.repeat(64)}));
  await fs.chmod(file,0o722); await assert.rejects(verifyP3Executable(pin));
  await fs.chmod(file,0o700); const link=path.join(top,'link'); await fs.symlink(file,link);
  await assert.rejects(verifyP3Executable({...pin,path:link}));
  const hard=path.join(top,'hard'); await fs.link(file,hard); await assert.rejects(verifyP3Executable(pin));
});

test('P3 cancelled and closed probe pools cannot begin artifact or process work', async () => {
  let lost=0;const pool=createP3PeerQueries({path:'/private/tmp/never-open-this-p3-helper',sha256:'0'.repeat(64)},()=>lost++);
  const abort=new AbortController();abort.abort();
  await assert.rejects(pool.query({} as never,abort.signal));assert.equal(pool.active(),0);
  await pool.stop();await assert.rejects(pool.query({} as never));assert.equal(lost,0);
});
