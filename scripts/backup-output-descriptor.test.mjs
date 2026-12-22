import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('the backup output descriptor refuses missing and replaced folder identities',async t=>{
  // The subprocess imports only the inventory owner. No network, services, models or live data.
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-backup-descriptor-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const inventory=fileURLToPath(new URL('./',import.meta.url));
  execFileSync('/usr/bin/python3',['-B','-c',`
import pathlib, sys
sys.path.insert(0,sys.argv[1])
from backup_inventory import prepare_output, InventoryError
root=pathlib.Path(sys.argv[2])
folder, data, source=(root/name for name in ('backups','data','source'))
for directory in (folder,data,source): directory.mkdir()
before=folder.stat()
selected=(before.st_dev,before.st_ino)
folder.rename(root/'preserved')
try: prepare_output(folder/'new',data,source,selected)
except (OSError,InventoryError): pass
else: raise AssertionError('the missing selected folder was recreated')
assert not folder.exists()
folder.mkdir()
previous=folder/'existing'
previous.mkdir()
sentinel=previous/'keep'
sentinel.write_text('original')
try: prepare_output(folder/'new',data,source,selected)
except InventoryError: pass
else: raise AssertionError('a replacement folder passed the captured descriptor identity')
assert not (folder/'new').exists() and sentinel.read_text()=='original'
current=folder.stat()
receipt=prepare_output(folder/'new',data,source,(current.st_dev,current.st_ino))
assert receipt.path==folder/'new' and sentinel.read_text()=='original'
`,inventory,root]);
});
