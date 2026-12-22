"""Test-only actual source reader/promoter on caller-owned disposable fixtures.

The verification seam binds source bytes, not a signed/installed release. There is
no native authentication claim. No production module imports this probe.
"""
import json,sys,shutil,subprocess
from contextlib import ExitStack
from pathlib import Path
import restore_promotion as rp
import content_layout as content
import backup_inventory
backup=Path(sys.argv[1]).resolve(strict=True);home=Path(sys.argv[2]).resolve(strict=True)
assert str(home).startswith('/private/tmp/') and str(backup).startswith('/private/tmp/')
assert home.parent==backup.parent and home.name=='promotion-home'
root=home/'data';root.mkdir();(root/'.zeroos-root').write_text('');(root/'.zeroos-root.json').write_text(json.dumps({'product':'zeroOS','layoutVersion':1,'createdAt':'2026-10-25T00:00:00Z'}));(root/'original-sentinel').write_text('retain exactly')
config=home/'.zeroos';config.mkdir();(config/'config.json').write_text(json.dumps({'dataRoot':str(root),'layoutVersion':1}));(config/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean'}))
original_run=subprocess.run
def traced_run(*args,**kwargs):
 result=original_run(*args,**kwargs)
 if result.returncode:print(json.dumps({'readerExit':result.returncode,'stdout':result.stdout,'stderr':result.stderr}),file=sys.stderr)
 return result
subprocess.run=traced_run
source={name:rp.sha(rp.ROOT/name) for name in [*content.CONTRACT['readerFiles'],'scripts/restore_promotion.py','scripts/restore-zeroos-data.sh','scripts/verify-zeroos-data-backup.sh','runtime/node/bin/node','content-layout-capabilities.json']}
def reader(path,digest):
 assert Path(path)==rp.ROOT and digest=='a'*64
 assert all(rp.sha(rp.ROOT/name)==value for name,value in source.items())
 return {'path':str(path),'inventorySha256':digest,'releaseID':'synthetic-source-only','content':content.reader_capability(path)}
def promote(checkpoint):
 approvals=[]
 def authorize(record):
  approvals.append(record['operationId']);return lambda:None
 before=rp.tree_inventory(root)
 root_mode=root.stat().st_mode & 0o7777
 # A successful promotion seals the retained tree read-only while preserving the original mode inventory.
 sealed_rows=[[name,kind,mode & ~0o222,*rest] if kind in ('file','directory') else [name,kind,mode,*rest]
              for name,kind,mode,*rest in before['rows']]
 result=rp.promote(backup=checkpoint,manifest_sha=rp.sha(checkpoint/'MANIFEST.sha256'),live=root,reader=rp.ROOT,reader_inventory_sha='a'*64,home=home,ports=(),verify_reader=reader,authorize=authorize)
 assert approvals==[result['operationId']] and result['state']=='completed'
 retained=Path(result['retained']['path'])
 assert retained.parent==home and rp.identity(retained)==result['live']['identity']
 # Restore the verified fixture's original permissions so the test runner can remove its temporary tree.
 cleanup.callback(rp.restore_retained_modes, home/('.zeroos-promotion-'+result['operationId']), result)
 assert result['retainedInventory']['digest']==before['digest']
 assert rp.tree_inventory(retained)['rows']==sealed_rows
 assert retained.stat().st_mode & 0o7777 == root_mode & ~0o222
 return result
with ExitStack() as cleanup:
 up=promote(backup);assert json.loads((config/'config.json').read_text())['layoutVersion']==2;content.read_layout(root,2)
 # Owner ruling 21: no content foundation slot; the Personal text lives in the registered person's own partition.
 own=[p['relativePath'] for p in json.loads((root/'content-layout.json').read_text())['partitions'] if json.loads((root/p['relativePath']/'conversations/user.json').read_text())['conversations'][:1] and json.loads((root/p['relativePath']/'conversations/user.json').read_text())['conversations'][0]['title']=='Personal']
 assert len(own)==1;own=own[0]
 assert json.loads((root/'conversations/user.json').read_text())['conversations'][0]['title']=='Local'
 older=home/'older';shutil.copytree(backup,older)
 shutil.rmtree(older/'ZeroOS/personal')
 for name in ['content-layout.json','CONTENT-INVENTORY.json']:(older/'ZeroOS'/name).unlink()
 meta=older/'ZeroOS/.zeroos-root.json';value=json.loads(meta.read_text());value['layoutVersion']=1;meta.write_text(json.dumps(value))
 info=older/'BACKUP-INFO.txt';info.write_text(info.read_text().replace('backupSchemaVersion=3','backupSchemaVersion=2'));(older/'MANIFEST.sha256').unlink();backup_inventory.create_manifest(older)
 down=promote(older);assert json.loads((config/'config.json').read_text())['layoutVersion']==1;content.read_layout(root,1)
 assert not (root/'personal').exists() and (Path(down['retained']['path'])/own/'conversations/user.json').is_file()
 before=(config/'config.json').read_bytes();stamp=rp.identity(config/'config.json');same=promote(older)
 assert (config/'config.json').read_bytes()==before and rp.identity(config/'config.json')==stamp
 print(json.dumps({'upgrade':'PASS','downgrade':'PASS','sameLayoutConfigInert':'PASS','retainedRoots':'PASS','sourceOnly':True}))
