import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
test('offline native boundary rejects origin/root/command frames and non-pipes without reading Owner state',()=>{
 const code=String.raw`
import os, sys, time, tempfile
from pathlib import Path
sys.path.insert(0,sys.argv[1]+'/scripts')
import offline_recovery as r
import restore_promotion as p
from unittest.mock import patch
class Request:
 def __init__(self,row):self.row=row
 def receive(self,deadline):return self.row
with tempfile.TemporaryDirectory(prefix='zeroos-offline-boundary-') as tmp:
 for extra in ['origin','home','live','command','authenticated','pid']:
  row={'version':1,'action':'promote','backup':tmp,'readerInventorySha256':'a'*64,extra:'untrusted'}
  try:r.run(Request(row),home=Path(tmp),reader=Path(tmp),verify_reader=lambda *args: (_ for _ in ()).throw(AssertionError('reader must not be reached')))
  except p.PromotionError as error:assert 'fixed' in str(error)
  else:raise AssertionError('untrusted frame accepted')
 with open(Path(tmp)/'regular','w+b') as regular:
  try:r.Channel(regular.fileno(),regular.fileno())
  except p.PromotionError:pass
  else:raise AssertionError('non-pipe accepted')
 a,b=os.pipe();c,d=os.pipe()
 try:
  with patch.object(os,'geteuid',return_value=os.getuid()+1):
   try:r.Channel(a,d)
   except p.PromotionError:pass
   else:raise AssertionError('different effective account accepted')
  channel=r.Channel(a,d)
  try:channel.receive(time.monotonic()-1)
  except p.PromotionError as error:assert 'expired' in str(error)
  else:raise AssertionError('expired request accepted')
  os.write(b,b'{}\n')
  try:channel.live(time.monotonic()+1)
  except p.PromotionError:pass
  else:raise AssertionError('re-entry accepted')
 finally:
  for fd in [a,b,c,d]:os.close(fd)
for state in p.TERMINAL:
 try:p.recovery_plan({'state':state,'operationId':'synthetic-terminal'})
 except p.PromotionError as error:assert 'already terminal' in str(error) and state in str(error)
 else:raise AssertionError('terminal recovery accepted')
print('PASS closed requests, no caller-supplied root/home/command/authority, pipe ownership, injected account mismatch, expiry/re-entry')
`;
 const result=spawnSync('/usr/bin/python3',['-I','-B','-c',code,root],{encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stdout+result.stderr);
 assert.match(result.stdout,/PASS closed requests/);
});
