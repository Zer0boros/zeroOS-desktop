"""Synthetic config publication only: no services, native prompts or live roots."""
import json,os,tempfile,unittest,uuid
from pathlib import Path
import restore_promotion as rp

class LayoutConfigTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.home=Path(self.temp.name).resolve();(self.home/'.zeroos').mkdir();self.live=self.home/'data';self.live.mkdir();self.stage=self.home/'stage';self.stage.mkdir()
  self.config=self.home/'.zeroos/config.json';self.config.write_text(json.dumps({'dataRoot':str(self.live),'layoutVersion':1})+'\n')
  self.root(self.live,1);self.root(self.stage,2)
  self.record={'config':rp.read_config(self.home),'live':{'path':str(self.live),'identity':rp.identity(self.live)},'compatibility':{'contract':'zeroos-protected-checkpoint-v2'},'reader':{'content':{'readerFingerprint':'a'*64}}}
 def root(self,p,v):
  (p/'.zeroos-root').write_text('');(p/'.zeroos-root.json').write_text(json.dumps({'product':'zeroOS','layoutVersion':v,'createdAt':'2026-10-25T00:00:00Z'}))
  if v==2:
   # Owner ruling 21: no content foundation slot; a fresh layout-2 root has an empty Personal parent.
   (p/'identity').mkdir();(p/'identity/store.json').write_text(json.dumps({'schemaVersion':2,'kind':'zeroos-identity','storeId':'synthetic','epoch':0}));(p/'personal').mkdir()
   (p/'content-layout.json').write_text(json.dumps({'version':1,'kind':'zeroos-content-layout','layoutVersion':2,'storeId':'synthetic','revision':1,'partitions':[]}))
 def test_prepare_is_inert_and_exact_upgrade(self):
  before=self.config.read_bytes();rp.prepare_layout_config(self.home,self.record,self.stage)
  self.assertEqual(self.config.read_bytes(),before)
  rp.publish_layout_config(self.home,self.record,'next')
  self.assertEqual(json.loads(self.config.read_bytes()),{'dataRoot':str(self.live),'layoutVersion':2})
  self.assertEqual(self.record['layoutConfig']['previous']['sha256'],__import__('hashlib').sha256(before).hexdigest())
 def test_same_layout_is_config_inert(self):
  self.record['compatibility']['contract']='zeroos-protected-checkpoint-v1'
  before=self.config.read_bytes();stamp=rp.identity(self.config)
  rp.prepare_layout_config(self.home,self.record,self.live);rp.publish_layout_config(self.home,self.record,'next')
  self.assertNotIn('layoutConfig',self.record);self.assertEqual(self.config.read_bytes(),before);self.assertEqual(rp.identity(self.config),stamp)
 def test_forged_layout_journal_same_version_and_path_refuse(self):
  import base64,hashlib,copy
  rp.prepare_layout_config(self.home,self.record,self.stage);before=self.config.read_bytes()
  for label,version,root,message in [('same',1,self.live,'Same-layout'),('path',2,self.home/'other','path change')]:
   with self.subTest(label=label):
    row=copy.deepcopy(self.record);raw=json.dumps({'dataRoot':str(root),'layoutVersion':version}).encode();row['layoutConfig']['next']={'bytes':base64.b64encode(raw).decode(),'sha256':hashlib.sha256(raw).hexdigest(),'layoutVersion':version}
    with self.assertRaisesRegex(rp.PromotionError,message):rp.publish_layout_config(self.home,row,'next')
    self.assertEqual(self.config.read_bytes(),before)
 def test_late_retained_name_collision_never_replaces_existing_directory(self):
  operation,retained,record=self.publication();live=rp.identity(self.live);staged=rp.identity(self.stage);seen=[]
  def collision(point):
   if point=='before-rename-live':retained.mkdir();seen.append(rp.identity(retained))
  with self.assertRaisesRegex(rp.PromotionError,'No-replace rename refused'):rp._publish(record,operation,self.live,retained,self.stage,staged,self.home,(),collision)
  self.assertEqual(rp.identity(retained),seen[0]);self.assertEqual(list(retained.iterdir()),[]);self.assertEqual(rp.identity(self.live),live);self.assertEqual(rp.identity(self.stage),staged)
 def test_changed_config_and_arbitrary_paths_refuse(self):
  rp.prepare_layout_config(self.home,self.record,self.stage);self.config.write_text(json.dumps({'dataRoot':str(self.home/'other'),'layoutVersion':1}))
  before=self.config.read_bytes()
  with self.assertRaises(rp.PromotionError):rp.publish_layout_config(self.home,self.record,'next')
  self.assertEqual(self.config.read_bytes(),before)
 def test_faults_keep_only_exact_old_or_new_config(self):
  rp.prepare_layout_config(self.home,self.record,self.stage);old=self.config.read_bytes()
  for point in ['config-before-write','config-after-write','config-before-replace','config-after-replace','config-before-dir-fsync','config-durable']:
   with self.subTest(point=point):
    self.config.write_bytes(old)
    def fault(at):
     if at==point:raise RuntimeError(point)
    with self.assertRaisesRegex(RuntimeError,point):rp.publish_layout_config(self.home,self.record,'next',fault=fault)
    self.assertIn(json.loads(self.config.read_bytes())['layoutVersion'],[1,2]);self.assertEqual(json.loads(self.config.read_bytes())['dataRoot'],str(self.live))
 def test_unreviewed_reader_cannot_prepare_forward_config(self):
  self.record['reader']={}
  with self.assertRaises(rp.PromotionError):rp.prepare_layout_config(self.home,self.record,self.stage)
 def publication(self,upgrade=True):
  if not upgrade:
   original=self.home/'legacy';self.live.rename(original);self.stage.rename(self.live);original.rename(self.stage)
   self.config.write_text(json.dumps({'dataRoot':str(self.live),'layoutVersion':2})+'\n')
  (self.home/'.zeroos/last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean'}))
  opid=str(uuid.uuid4());operation=self.home/('.zeroos-promotion-'+opid);operation.mkdir();retained=self.home/'retained'
  record={'schema':1,'operationId':opid,'history':[],'state':'staged','config':rp.read_config(self.home),
          'live':{'path':str(self.live),'identity':rp.identity(self.live)},'retained':{'path':str(retained)},
          'staging':{'path':str(self.stage),'identity':rp.identity(self.stage)},'stagedInventory':rp.tree_inventory(self.stage)['digest'],
          'compatibility':{'contract':'zeroos-protected-checkpoint-v2' if upgrade else 'zeroos-protected-checkpoint-v1','storeVersions':{}},
          'reader':{'content':{'readerFingerprint':'a'*64}}}
  rp.prepare_layout_config(self.home,record,self.stage);rp.write_journal(operation,record,'staged')
  return operation,retained,record
 def test_actual_publication_keeps_fence_until_new_root_and_retains_old(self):
  for upgrade in [True,False]:
   with self.subTest(upgrade=upgrade):
    self.setUp();operation,retained,record=self.publication(upgrade);old=rp.tree_inventory(self.live)['digest'];seen=[]
    def observe(point):
     version=json.loads(self.config.read_text())['layoutVersion'];seen.append((point,version))
     if point=='after-rename-staging':self.assertEqual(version,2,'forward fence remains through root publication')
    result=rp._publish(record,operation,self.live,retained,self.stage,rp.identity(self.stage),self.home,(),observe)
    self.assertEqual(result['state'],'completed');self.assertEqual(rp.retained_fingerprint(result),old)  # C08-Q17: sealed read-only
    self.assertEqual(json.loads(self.config.read_text())['layoutVersion'],2 if upgrade else 1)
    self.assertIn(('after-rename-staging',2),seen)
 def test_interrupted_publication_requires_explicit_recovery_and_coherent_config(self):
  for upgrade in [True,False]:
   for point in ['config-before-write','config-after-write','config-before-replace','config-after-replace','config-before-dir-fsync','config-durable','before-rename-live','after-rename-live','renamed-live','before-rename-staging','after-rename-staging','renamed-staging']:
    with self.subTest(upgrade=upgrade,point=point):
     self.setUp();operation,retained,record=self.publication(upgrade);before=rp.tree_inventory(self.live);old=before['digest'];calls=[]
     def crash(at):
      if at==point:raise RuntimeError(point)
     with self.assertRaisesRegex(RuntimeError,point):rp._publish(record,operation,self.live,retained,self.stage,rp.identity(self.stage),self.home,(),crash)
     def authorize(row):
      calls.append(row['operationId']);return lambda:None
     result=rp.recover(live=self.live,operation_id=record['operationId'],home=self.home,ports=(),authorize=authorize)
     self.assertEqual(calls,[record['operationId']]);self.assertIn(result['state'],['abandoned','rolled_back','completed'])
     current=json.loads(self.config.read_text())['layoutVersion'];meta=json.loads((self.live/'.zeroos-root.json').read_text())['layoutVersion'];self.assertEqual(current,meta)
     saved=retained if retained.exists() else self.live;sealed=saved==retained and result['state']=='completed'  # C08-Q17
     self.assertEqual(rp.tree_inventory(saved)['digest'],rp.read_only_inventory(before['rows'])['digest'] if sealed else old)
 def test_cancel_at_native_frontier_leaves_root_and_config_unchanged(self):
  operation,retained,record=self.publication();before=self.config.read_bytes();root=rp.tree_inventory(self.live)['digest']
  def cancelled():raise rp.PromotionError('controller EOF')
  with self.assertRaisesRegex(rp.PromotionError,'EOF'):rp._publish(record,operation,self.live,retained,self.stage,rp.identity(self.stage),self.home,(),None,cancelled)
  self.assertEqual(self.config.read_bytes(),before);self.assertEqual(rp.tree_inventory(self.live)['digest'],root);self.assertFalse(retained.exists())
 def test_root_swap_during_config_fence_refuses_before_retaining_replacement(self):
  operation,retained,record=self.publication();old=self.home/'original'
  def swap(point):
   if point=='config-durable':self.live.rename(old);self.live.mkdir();(self.live/'sentinel').write_text('replacement')
  with self.assertRaisesRegex(rp.PromotionError,'Root identity changed'):rp._publish(record,operation,self.live,retained,self.stage,rp.identity(self.stage),self.home,(),swap)
  self.assertFalse(retained.exists());self.assertEqual((self.live/'sentinel').read_text(),'replacement');self.assertEqual(rp.identity(old),record['live']['identity'])
if __name__=='__main__':unittest.main()
