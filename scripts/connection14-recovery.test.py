"""OPT-IN macOS synthetic full-owner recovery rehearsal. No product service/native UI.
ZEROOS_C14_READER=<reader.json> ZEROOS_C14_TIMELINE=<fixture directory> python3 -B this-file.
All data/keys are synthetic and stay in /private/tmp. Native confirmation is emulated.
Reader verification, child parsers, locks, journal and renamex_np are production code.
"""
import fcntl,hashlib,json,os,shutil,subprocess,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
META=os.environ.get('ZEROOS_C14_READER');TIMELINE=os.environ.get('ZEROOS_C14_TIMELINE')
if not META or not TIMELINE:raise SystemExit('Explicit disposable reader and timeline required; no default real paths')
meta=json.loads(Path(META).read_text());READER=Path(meta['reader']);TIMELINE=Path(TIMELINE)
assert str(READER).startswith('/private/tmp/') and str(TIMELINE).startswith('/private/tmp/')
sys.path.insert(0,str(READER/'scripts'))
import restore_promotion as rp,offline_recovery as offline

class NativeFixture:
 """Only the already-bound native confirmation interface is simulated."""
 def __init__(self,request,alter=None):self.request=request;self.offer=None;self.result=None;self.alter=alter
 def receive(self,deadline):
  if self.offer is None:return self.request
  if self.alter:self.alter(self.offer)
  return {'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce'],'trustCleared':True}
 def send(self,row):
  if row['kind']=='approval':self.offer=row
  else:self.result=row
 def live(self,deadline=None):pass

class Recovery(unittest.TestCase):
 def setUp(self):
  self.home=Path(tempfile.mkdtemp(prefix='c14-case-',dir='/private/tmp'));self.live=self.home/'data';shutil.copytree(TIMELINE/'current-root',self.live)
  cfg=self.home/'.zeroos';cfg.mkdir(mode=0o700);(cfg/'config.json').write_text(json.dumps({'dataRoot':str(self.live),'layoutVersion':2}));(cfg/'config.json').chmod(0o600);(cfg/'last-session.json').write_text('{"schemaVersion":1,"state":"clean"}')
  self.backup=TIMELINE/'latest';self.before=rp.tree_inventory(self.live)['digest'];self.timeline=json.loads((TIMELINE/'timeline.json').read_text());self.digest=meta['inventorySHA256']
  self.channel=None
 def execute(self,action='promote',operation=None,alter=None):
  request={'version':1,'action':action,'readerInventorySha256':self.digest,('backup' if action=='promote' else 'operationId'):str(self.backup) if action=='promote' else operation}
  self.channel=NativeFixture(request,alter)
  # No verify_reader override: actual default profile/inventory/fingerprint owner.
  return offline.run(self.channel,home=self.home,reader=READER,ports=())
 def unchanged(self):self.assertEqual(rp.tree_inventory(self.live)['digest'],self.before)
 def journal(self):
  rows=list(self.home.glob('.zeroos-promotion-*/promotion.json'))
  if not rows:rows=list(self.home.glob('.zeroos-promotion-*/journal.json'))
  self.assertEqual(len(rows),1);return json.loads(rows[0].read_text())
 def assert_latest(self,root):
  store=json.loads((root/'identity/store.json').read_text());self.assertEqual(store['schemaVersion'],5);self.assertEqual(store['storeId'],self.timeline['storeId']);a=next(a for a in store['accounts'] if a['id']==self.timeline['ordinary']);self.assertTrue(a['remote']['blocked']);self.assertEqual(a['remote']['credentials'][0]['state'],'revoked')
  for relative,label in [('personal/'+self.timeline['ownerPartition'],'OWNER LATEST'),('personal/'+self.timeline['partition'],'ORDINARY LATEST')]:
   workspace=json.loads((root/relative/'conversations/user.json').read_text());self.assertEqual(workspace['conversations'][0]['title'],label);self.assertEqual(workspace['conversations'][0]['messages'][0]['content'],label+' saved after enrollment');self.assertEqual(json.loads((root/relative/'projects/index.json').read_text())['projects'][0]['name'],label)
 def test_latest_checkpoint_full_owner_then_fresh_identity_hold(self):
  actual=rp.verify_reader_release(READER,self.digest);self.assertEqual(actual['productCommit'],meta['sourceCommit'])
  result=self.execute();self.assertEqual(result['state'],'completed');self.assertEqual(result['compatibility']['identity'],'protected-v5');self.assertEqual(result['compatibility']['contract'],'zeroos-protected-checkpoint-v2');self.assert_latest(self.live);self.assert_latest(Path(result['retained']['path']));self.assertEqual(rp.retained_fingerprint(result),self.before)
  self.assertEqual((self.live/'identity/store.json').read_bytes(),(self.backup/'ZeroOS/identity/store.json').read_bytes(),'promotion preserves canonical Identity bytes before sole-owner startup')
  node=READER/'runtime/node/bin/node';opened=subprocess.run([str(node),'--import',str(READER/'node_modules/tsx/dist/loader.mjs'),str(Path(__file__).with_name('connection14-reopen.fixture.ts')),str(self.live),str(TIMELINE/'synthetic-sessions.json')],cwd=READER,env={**os.environ,'HOME':str(self.home),'TMPDIR':str(self.home)},capture_output=True,text=True,timeout=20)
  self.assertEqual(opened.returncode,0,opened.stderr);proof=json.loads(opened.stdout);self.assertTrue(proof['held']);self.assert_latest(self.live)
  print(json.dumps({'case':'latest-full-owner','state':result['state'],'reader':actual,'qualification':result['qualification'],'freshIdentity':proof,'nativeConfirmation':'synthetic','macNoReplaceRename':'actual renamex_np'}),flush=True)
 def test_stale_inventory_and_launcher_lock_refuse_before_effect(self):
  self.digest='0'*64
  with self.assertRaises(rp.PromotionError):self.execute()
  self.unchanged();self.digest=meta['inventorySHA256'];lock=self.home/rp.SUPPORT/'releases/synthetic/.zeroos-runtime/launcher.lock';lock.parent.mkdir(parents=True);lock.touch();fd=os.open(lock,os.O_RDWR)
  try:
   fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
   with self.assertRaisesRegex(rp.PromotionError,'launcher'):self.execute()
  finally:os.close(fd)
  self.unchanged()
 def test_stale_approved_manifest_refuses_without_root_change(self):
  copy=self.home/'backup';shutil.copytree(self.backup,copy);self.backup=copy
  def changed(_):
   p=copy/'MANIFEST.sha256';p.write_text(p.read_text()+'\n')
  with self.assertRaisesRegex(rp.PromotionError,'manifest'):self.execute(alter=changed)
  self.unchanged()
 def test_corrupt_checkpoint_refuses_before_native_approval(self):
  copy=self.home/'backup';shutil.copytree(self.backup,copy);self.backup=copy;(copy/'ZeroOS/identity/store.json').write_text('{}')
  with self.assertRaises(rp.PromotionError):self.execute()
  self.assertIsNone(self.channel.offer);self.unchanged()
 def test_interrupt_after_staging_rename_completes_through_recover(self):
  real=rp.promote
  def interrupted(**kw):
   def fault(at):
    if at=='after-rename-staging':raise RuntimeError('synthetic interruption after publish')
   return real(**kw,fault=fault)
  with patch.object(rp,'promote',side_effect=interrupted):
   with self.assertRaisesRegex(RuntimeError,'synthetic interruption'):self.execute()
  row=self.journal();self.assertEqual(row['state'],'promoting');result=self.execute('recover',row['operationId']);self.assertEqual(result['state'],'completed');self.assert_latest(self.live);self.assertEqual(rp.retained_fingerprint(result),self.before)
 def test_interrupt_before_checkpoint_publish_returns_latest_original(self):
  real=rp.promote
  def interrupted(**kw):
   def fault(at):
    if at=='after-rename-live':raise RuntimeError('synthetic interruption after retain')
   return real(**kw,fault=fault)
  with patch.object(rp,'promote',side_effect=interrupted):
   with self.assertRaisesRegex(RuntimeError,'synthetic interruption'):self.execute()
  row=self.journal();self.assertFalse(self.live.exists());result=self.execute('recover',row['operationId']);self.assertEqual(result['state'],'rolled_back');self.unchanged();self.assert_latest(self.live)
 def test_inventory_failure_refuses_before_swap(self):
  real=rp.tree_inventory
  def failure(root):
   if Path(root)==self.live:raise PermissionError('synthetic inventory failure')
   return real(root)
  with patch.object(rp,'tree_inventory',side_effect=failure):
   with self.assertRaisesRegex(rp.PromotionError,'inventoried'):self.execute()
  self.unchanged();self.assertFalse(list(self.home.glob('data.retained-*')))

 @unittest.skipUnless(meta['sourceCommit']=='323ca40eafadf6cfd94f5ae05e6d9b550cb53cd5','Run separately with exact predecessor reader metadata')
 def test_old_selected_reader_refuses_latest_format(self):
  self.assertEqual(meta['sourceCommit'],'323ca40eafadf6cfd94f5ae05e6d9b550cb53cd5','Exact predecessor metadata required')
  with self.assertRaisesRegex((rp.PromotionError,ValueError),'Identity|qualification|reader|Reader'):self.execute()
  self.assertIsNone(self.channel.offer);self.unchanged()
 def test_newer_valid_inventory_refuses_in_owning_parser(self):
  import backup_inventory
  copy=self.home/'future-checkpoint';shutil.copytree(self.backup,copy);self.backup=copy
  target=copy/'ZeroOS/identity/store.json';value=json.loads(target.read_text());value['schemaVersion']=6;target.write_text(json.dumps(value));data=target.read_bytes()
  inventory=copy/'ZeroOS/CONTENT-INVENTORY.json';v=json.loads(inventory.read_text());v['objects']['identity/store.json'].update(bytes=len(data),sha256=hashlib.sha256(data).hexdigest());inventory.write_text(json.dumps(v));(copy/'MANIFEST.sha256').unlink()
  with self.assertRaisesRegex(backup_inventory.InventoryError,'Identity'):backup_inventory.create_manifest(copy)
  self.assertTrue((copy/'MANIFEST.sha256').is_file(),'byte manifest exists; semantic refusal is preserved')
  with self.assertRaisesRegex(rp.PromotionError,'refused'):self.execute()
  self.assertIsNone(self.channel.offer);self.unchanged()
 def test_stale_approved_root_identity_refuses(self):
  moved=self.home/'original-preserved'
  def changed(_):self.live.rename(moved);shutil.copytree(moved,self.live)
  with self.assertRaisesRegex(rp.PromotionError,'root identity'):self.execute(alter=changed)
  self.assertEqual(rp.tree_inventory(moved)['digest'],self.before);self.unchanged();self.assertFalse(list(self.home.glob('data.retained-*')))
 def test_seal_failure_and_fresh_recover_preserve_latest(self):
  real=rp.os.chmod;failed=False
  def failure(target,mode,*a,**kw):
   nonlocal failed
   if '.retained-' in str(target) and not failed:failed=True;raise OSError('synthetic seal failure')
   return real(target,mode,*a,**kw)
  with patch.object(rp.os,'chmod',side_effect=failure):
   with self.assertRaisesRegex(OSError,'synthetic seal'):self.execute()
  row=self.journal();self.assertEqual(row['state'],'promoting');self.assert_latest(self.live);result=self.execute('recover',row['operationId']);self.assertEqual(result['state'],'completed');self.assertEqual(rp.retained_fingerprint(result),self.before)
 def test_ambiguous_published_bytes_refuse_recover(self):
  real=rp.promote
  def interrupted(**kw):
   def fault(at):
    if at=='after-rename-staging':
     (self.live/'ambiguous-synthetic').write_text('changed after publication');raise RuntimeError('ambiguous interruption')
   return real(**kw,fault=fault)
  with patch.object(rp,'promote',side_effect=interrupted):
   with self.assertRaisesRegex(RuntimeError,'ambiguous'):self.execute()
  row=self.journal()
  with self.assertRaisesRegex(rp.PromotionError,'bytes'):self.execute('recover',row['operationId'])
  self.assertEqual(rp.tree_inventory(Path(row['retained']['path']))['digest'],self.before);self.assertTrue((self.live/'ambiguous-synthetic').exists())

if __name__=='__main__':unittest.main(verbosity=2)
