import sys,pathlib,tempfile,unittest,json,shutil
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
import checkpoint_binding as c
class CheckpointBinding(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.base=pathlib.Path(self.tmp.name).resolve();self.live=self.base/'live';self.copy=self.base/'copy';self.live.mkdir();(self.live/'conversations').mkdir();(self.live/'conversations/retained.json').write_text('{"text":"unchanged"}');(self.live/'models').mkdir();shutil.copytree(self.live,self.copy);shutil.rmtree(self.copy/'models')
 def identity(self,closed=False):
  for root in [self.live,self.copy]:(root/'identity').mkdir()
  prior={'schemaVersion':2,'kind':'zeroos-identity','storeId':'synthetic','epoch':1,'revision':7,'authRun':{'generation':2,'state':'open' if closed else 'clean','openedAt':'2026-10-24T00:00:00Z','closedAt':None},'accounts':['synthetic-content']}
  current=json.loads(json.dumps(prior))
  if closed:current['revision']+=1;current['authRun'].update(state='clean',closedAt='2026-10-24T01:00:00Z')
  for root,store in [(self.live,current),(self.copy,prior)]:
   (root/'identity/store.json').write_text(json.dumps(store));(root/'identity'/c.rp.IDENTITY_EVIDENCE).write_text(json.dumps({'schemaVersion':1,'kind':'zeroos-identity-restore','storeId':'synthetic','epoch':0 if root==self.live else 1,'operationId':None if root==self.live else '00000000-0000-0000-0000-000000000001'}))
 def test_absence_and_existing_model_exclusion(self):self.assertEqual(c.correspondence(self.live,self.copy,True)['identity'],'absent')
 def test_changed_content_refuses(self):
  (self.live/'conversations/retained.json').write_text('{"text":"changed"}')
  with self.assertRaises(ValueError):c.correspondence(self.live,self.copy,True)
 def test_protected_capture_and_only_clean_close(self):
  self.identity(closed=True);self.assertEqual(c.correspondence(self.live,self.copy,False)['identity'],'protected-capture-plus-one-clean-close')
  p=self.live/'identity/store.json';v=json.loads(p.read_text());v['accounts']=['different-content'];p.write_text(json.dumps(v))
  with self.assertRaises(ValueError):c.correspondence(self.live,self.copy,False)
 def test_presence_cannot_initialize(self):
  self.identity()
  with self.assertRaises(ValueError):c.correspondence(self.live,self.copy,True)
 def test_checkpoint_requires_protected_evidence(self):
  self.identity();p=self.copy/'identity'/c.rp.IDENTITY_EVIDENCE;v=json.loads(p.read_text());v.update(epoch=0,operationId=None);p.write_text(json.dumps(v))
  with self.assertRaises(ValueError):c.correspondence(self.live,self.copy,False)
 def test_more_than_finalization_refuses(self):
  self.identity(closed=True);p=self.live/'identity/store.json';v=json.loads(p.read_text());v['revision']+=1;p.write_text(json.dumps(v))
  with self.assertRaises(ValueError):c.correspondence(self.live,self.copy,False)
if __name__=='__main__':unittest.main()
