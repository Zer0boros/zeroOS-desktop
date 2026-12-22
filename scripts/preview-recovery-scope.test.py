"""Pure disposable path/worker admission tests; no native approval or live roots."""
import contextlib,json,os,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import offline_recovery as offline
import restore_promotion as rp

class PreviewScope(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='preview-recovery-scope-',dir='/private/tmp');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name);self.namespace=self.base/'preview';self.namespace.mkdir();self.live=self.namespace/'data';self.live.mkdir();self.backup=self.namespace/'checkpoint';self.backup.mkdir()
 def test_exact_and_missing_descendants_accept(self):
  offline.require_preview_paths(self.namespace,[self.live,self.backup,self.namespace/'.retained-next'])
 def test_outside_prefix_parent_dotdot_and_symlink_refuse(self):
  outside=self.base/'preview-other';outside.mkdir();link=self.namespace/'link';link.symlink_to(outside,target_is_directory=True)
  for path in [outside,self.namespace,self.namespace/'..'/'preview'/'data',link,link/'missing']:
   with self.subTest(path=path),self.assertRaises(rp.PromotionError):offline.require_preview_paths(self.namespace,[path])
 def test_writable_namespace_refuses(self):
  self.namespace.chmod(0o777)
  with self.assertRaises(rp.PromotionError):offline.require_preview_paths(self.namespace,[self.live])
 def test_namespace_symlink_refuses(self):
  alias=self.base/'alias';alias.symlink_to(self.namespace,target_is_directory=True)
  with self.assertRaises(rp.PromotionError):offline.require_preview_paths(alias,[alias/'data'])
 def test_changed_namespace_identity_refuses(self):
  before=rp.identity(self.namespace);self.namespace.rename(self.base/'old');self.namespace.mkdir()
  with self.assertRaises(rp.PromotionError):offline.require_preview_paths(self.namespace,[self.namespace/'data'],expected_identity=before)
 def test_worker_refuses_outside_live_before_environment_or_writer(self):
  class Channel:
   def receive(s,_):return {'version':1,'action':'promote','readerInventorySha256':'a'*64,'backup':str(self.backup)}
  with patch.object(offline,'owned_root',return_value=self.base/'outside'),patch.object(rp,'environment_guard') as env,patch.object(rp,'promote') as writer:
   with self.assertRaises(rp.PromotionError):offline.run(Channel(),home=self.base,reader=self.base,verify_reader=lambda *_:{},preview_namespace=self.namespace)
   env.assert_not_called();writer.assert_not_called()
 def test_worker_refuses_outside_backup_before_writer(self):
  outside=self.base/'outside';outside.mkdir()
  class Channel:
   def receive(s,_):return {'version':1,'action':'promote','readerInventorySha256':'a'*64,'backup':str(outside)}
  with patch.object(offline,'owned_root',return_value=self.live),patch.object(rp,'environment_guard'),patch.object(rp,'promote') as writer:
   with self.assertRaises(rp.PromotionError):offline.run(Channel(),home=self.base,reader=self.base,verify_reader=lambda *_:{},preview_namespace=self.namespace)
   writer.assert_not_called()
 def test_reentry_refuses_outside_journal_before_plan_reads(self):
  operation='12345678-1234-4234-8234-123456789012';folder=self.namespace/('.zeroos-promotion-'+operation);folder.mkdir()
  (folder/'promotion.json').write_text(json.dumps({'operationId':operation,'state':'promoting','live':{'path':str(self.live)},'retained':{'path':str(self.base/'outside')},'backup':{'path':str(self.backup)}}))
  class Channel:
   def receive(s,_):return {'version':1,'action':'recover','readerInventorySha256':'a'*64,'operationId':operation}
  with patch.object(offline,'owned_root',return_value=self.live),patch.object(rp,'read_config',return_value={'path':str(self.live)}),patch.object(rp,'environment_guard'),patch.object(rp,'promotion_lock',return_value=contextlib.nullcontext()),patch.object(rp,'launcher_locks',return_value=contextlib.nullcontext()),patch.object(rp,'failure_receipt',return_value=contextlib.nullcontext()),patch.object(rp,'recovery_plan',side_effect=AssertionError('outside journal reached plan reads')) as plan:
   with self.assertRaises(rp.PromotionError):offline.run(Channel(),home=self.base,reader=self.base,verify_reader=lambda *_:{},preview_namespace=self.namespace)
   plan.assert_not_called()
 def test_changed_backup_link_refuses_at_apply_before_manifest_read(self):
  outside=self.base/'outside';outside.mkdir();record={'state':'staged','live':{'path':str(self.live)},'retained':{'path':str(self.namespace/'retained')},'backup':{'path':str(self.backup),'manifestSha256':'b'*64}}
  outer=self
  class Channel:
   offer=None
   def receive(channel,_):
    if channel.offer is None:return {'version':1,'action':'promote','readerInventorySha256':'a'*64,'backup':str(outer.backup)}
    outer.backup.rename(outer.namespace/'original-checkpoint');outer.backup.symlink_to(outside,target_is_directory=True)
    return {'action':'apply','digest':channel.offer['digest'],'nonce':channel.offer['binding']['nonce'],'trustCleared':True}
   def send(channel,row):channel.offer=row
   def live(channel):pass
  def promote(**kw):return kw['authorize'](record)
  def safe_hash(path):
   if Path(path).parent.is_symlink():raise AssertionError('outside checkpoint read after Apply')
   return 'b'*64
  with patch.object(offline,'owned_root',return_value=self.live),patch.object(rp,'read_config',return_value={'path':str(self.live)}),patch.object(rp,'environment_guard'),patch.object(rp,'promote',side_effect=promote),patch.object(rp,'recovery_plan',return_value='promote'),patch.object(rp,'sha',side_effect=safe_hash):
   with self.assertRaises(rp.PromotionError):offline.run(Channel(),home=self.base,reader=self.base,verify_reader=lambda *_:{},preview_namespace=self.namespace)
if __name__=='__main__':unittest.main(verbosity=2)
