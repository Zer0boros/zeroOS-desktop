"""Disposable stopped publisher tests; real Node owning parsers, no native proof claim."""
import json,os,subprocess,tempfile,unittest
from pathlib import Path
import personal_provision as p
import restore_promotion as rp
ROOT=Path(__file__).resolve().parents[1]
# The owned signing-build Node (pinned path under the running account's home, as before; ZEROOS_TEST_NODE may name
# the same owned Node elsewhere). Never the Node on PATH (CR L5).
NODE=os.environ.get('ZEROOS_TEST_NODE') or str(Path.home()/'Downloads/zero-signing-build-20261022/inputs/runtime/node/bin/node')
class OwnedNodeTests(unittest.TestCase):
 def test_node_is_the_owned_pinned_node_never_path(self):
  # CR L5: the owned signing-build Node, not whichever node is first on PATH.
  if 'ZEROOS_TEST_NODE' not in os.environ:
   self.assertEqual(NODE,str(Path.home()/'Downloads/zero-signing-build-20261022/inputs/runtime/node/bin/node'))
  self.assertNotIn('shutil.which',Path(__file__).read_text().split('class OwnedNodeTests')[0])
class PersonalProvisionTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='personal-provision-',dir='/private/tmp');self.addCleanup(self.temp.cleanup);self.home=Path(self.temp.name).resolve();self.root=self.home/'data';self.root.mkdir();self.config=self.home/'.zeroos';self.config.mkdir()
  (self.root/'.zeroos-root').write_text('');(self.root/'.zeroos-root.json').write_text(json.dumps({'product':'zeroOS','layoutVersion':1,'createdAt':'2026-10-25T00:00:00Z'}));(self.root/'local-sentinel').write_text('existing local corpus')
  (self.root/'conversations').mkdir();(self.root/'conversations/user.json').write_text(json.dumps({'schemaVersion':1,'revision':0,'access':'user','currentId':'local','conversations':[{'id':'local','title':'Existing local history','createdAt':1,'updatedAt':1,'messages':[]}],'savedAt':1}))
  (self.config/'config.json').write_text(json.dumps({'dataRoot':str(self.root),'layoutVersion':1}));self.selected={'root':str(self.root),'configurationDirectory':str(self.config),'home':str(self.home)}
  self.env={'PATH':'/usr/bin:/bin','HOME':str(self.home),'TMPDIR':str(self.home),'TSX_DISABLE_CACHE':'1'}
  self.node('scripts/identity-recovery-probe.ts','init',str(self.root/'identity'))
 def node(self,*args):
  r=subprocess.run([NODE,'--import',str(ROOT/'node_modules/tsx/dist/loader.mjs'),*args],cwd=ROOT,env=self.env,capture_output=True,text=True,check=True);return json.loads(r.stdout)
 def prepare(self):return p.prepare(self.selected,{'manifestSha256':'a'*64},{'inventorySha256':'b'*64},qualify=lambda root,stage:self.node('scripts/personal-provision-qualify.ts',str(root),str(stage)))
 def publish(self,prepared,**kw):return p.publish(self.selected,prepared,assert_before_effect=lambda:None,channel_live=lambda:None,**kw)
 def test_preparation_is_inert_and_owning_parsers_accept_empty_fixed_profile(self):
  before=rp.tree_inventory(self.root)['digest'];prepared=self.prepare();self.assertEqual(rp.tree_inventory(self.root)['digest'],before)
  proposal,state,_=p.observe(self.selected,prepared);self.assertEqual(state['personal'],'staged');self.assertEqual(proposal['kind'],'zeroos-layout-transition')
 def test_publication_preserves_local_and_identity_and_is_not_replayable(self):
  identity=(self.root/'identity/store.json').read_bytes();before=p.corpus(self.root);prepared=self.prepare();result=self.publish(prepared)
  self.assertEqual(result['state'],'completed');self.assertEqual(p.corpus(self.root),before);self.assertEqual((self.root/'identity/store.json').read_bytes(),identity)
  self.assertEqual(json.loads((self.config/'config.json').read_text())['layoutVersion'],2);self.assertFalse((self.root/p.MARKER).exists());p.content.read_layout(self.root,2)
  with self.assertRaises(ValueError):self.publish(prepared)
 def test_native_denial_and_target_drift_refuse_before_canonical_effect(self):
  prepared=self.prepare();before=rp.tree_inventory(self.root)['digest']
  def denied():raise ValueError('native denied')
  with self.assertRaisesRegex(ValueError,'denied'):p.publish(self.selected,prepared,assert_before_effect=denied,channel_live=lambda:None)
  self.assertEqual(rp.tree_inventory(self.root)['digest'],before)
  (self.root/'local-sentinel').write_text('changed')
  with self.assertRaisesRegex(ValueError,'corpus'):self.publish(prepared)
 def test_existing_personal_target_is_never_adopted_or_overwritten(self):
  prepared=self.prepare();(self.root/'personal').mkdir();(self.root/'personal/sentinel').write_text('leave alone')
  with self.assertRaises(ValueError):self.publish(prepared)
  self.assertEqual((self.root/'personal/sentinel').read_text(),'leave alone')
 def test_interrupted_fence_blocks_ordinary_reader_and_requires_fresh_frontier(self):
  prepared=self.prepare();calls=[]
  def crash(point):
   if point=='fence-after':raise RuntimeError('interrupt')
  with self.assertRaisesRegex(RuntimeError,'interrupt'):self.publish(prepared,fault=crash)
  with self.assertRaises(ValueError):p.content.read_layout(self.root)
  def approval():calls.append('fresh')
  result=p.publish(self.selected,prepared,assert_before_effect=approval,channel_live=lambda:None)
  self.assertEqual(calls,['fresh']);self.assertEqual(result['state'],'completed');p.content.read_layout(self.root,2)
 def test_fault_frontiers_preserve_local_bytes_and_refuse_implicit_resume(self):
  points=['intent-before-prepare','intent-before-open','intent-after-open','intent-before-write','intent-after-write','intent-before-file-fsync','intent-after-file-fsync','intent-before-dir-fsync','intent-after-dir-fsync','intent-before-rename','intent-after-rename','intent-before-source-dir-fsync','intent-after-source-dir-fsync','intent-before-root-dir-fsync','intent-durable',
          'prepared-before-journal','prepared-after-journal','fence-before','config-before-write','config-after-write','config-before-replace','config-after-replace','config-before-dir-fsync','config-durable','fence-after','fenced-before-journal','fenced-after-journal',
          'partition-before-rename','partition-after-rename','partition-durable','descriptor-before-rename','descriptor-after-rename','descriptor-durable','partition-published-before-journal','partition-published-after-journal',
          'metadata-before-rename','metadata-after-rename','metadata-durable','root-published-before-journal','root-published-after-journal','completed-before-journal','completed-after-journal','completion-before-unlink','completion-after-unlink','completion-durable']
  for label in ['descriptor-temp','metadata-temp']:
   points += [label+'-'+phase for phase in ['before-open','after-open','before-write','after-write','before-file-fsync','after-file-fsync','before-dir-fsync','after-dir-fsync']]
  self.assertEqual(len(points),len(set(points)),'fault labels must be unique')
  for point in points:
   with self.subTest(point=point):
    self.setUp();prepared=self.prepare();before=p.corpus(self.root);identity=(self.root/'identity/store.json').read_bytes()
    root_before=rp.tree_inventory(self.root)['digest'];config_before=(self.config/'config.json').read_bytes()
    def crash(at):
     if at==point:raise RuntimeError(point)
    with self.assertRaisesRegex(RuntimeError,point):self.publish(prepared,fault=crash)
    self.assertEqual(p.corpus(self.root),before);self.assertEqual((self.root/'identity/store.json').read_bytes(),identity)
    expected_marker=points.index(point)>=points.index('intent-after-rename') and point not in ['completion-after-unlink','completion-durable']
    self.assertEqual((self.root/p.MARKER).exists(),expected_marker,'marker presence must match exact publication window')
    if expected_marker:
     with self.assertRaises(ValueError):p.content.read_layout(self.root)
     self.assertGreater((self.root/p.MARKER).stat().st_size,0,'intent must be complete')
     calls=[];result=p.publish(self.selected,prepared,assert_before_effect=lambda:calls.append('fresh'),channel_live=lambda:None)
     self.assertEqual(calls,['fresh']);self.assertEqual(result['state'],'completed')
    else:
     p.content.read_layout(self.root)
     if points.index(point)<points.index('intent-after-rename'):
      self.assertEqual(rp.tree_inventory(self.root)['digest'],root_before);self.assertEqual((self.config/'config.json').read_bytes(),config_before)
      fresh=[];result=p.publish(self.selected,prepared,assert_before_effect=lambda:fresh.append('fresh'),channel_live=lambda:None)
      self.assertEqual(fresh,['fresh','fresh']);self.assertEqual(result['state'],'completed')
 def test_worker_refuses_removed_personal_actions(self):
  # RB3 r5 L3: the stopped worker no longer admits the removed personal provision/recover actions.
  import identity_setup as worker
  class Channel:
   def __init__(self,request):self.request=request;self.offer=None
   def receive(self,deadline):return dict(self.request)
   def send(self,value):self.offer=value
  for verb in ('provision','recover'):
   request={'version':1,'action':verb+'-owner'+'-personal','readerInventorySha256':'b'*64,'checkpoint':str(self.home)}
   channel=Channel(request)
   with self.assertRaisesRegex(ValueError,'Unsupported setup request'):worker.run(channel,release=self.home/'release')
   self.assertIsNone(channel.offer)
 def test_corrupt_or_ahead_journal_refuses_without_effect(self):
  prepared=self.prepare()
  def crash(point):
   if point=='fence-after':raise RuntimeError('interrupted')
  with self.assertRaises(RuntimeError):self.publish(prepared,fault=crash)
  stage=p.fixed_stage(self.root,prepared['operationId']);file=stage/'promotion.json';original=file.read_bytes();before=rp.tree_inventory(self.root)['digest']
  for mutate in [lambda j:j.update(state='completed'),lambda j:j.update(operationId='wrong'),lambda j:j.update(preparationSha256='0'*64)]:
   journal=json.loads(original);mutate(journal);file.write_text(json.dumps(journal))
   with self.assertRaises(ValueError):self.publish(prepared)
   self.assertEqual(rp.tree_inventory(self.root)['digest'],before)
  file.write_bytes(original);self.assertEqual(self.publish(prepared)['state'],'completed')
 def test_intent_open_interruption_leaves_root_usable_then_fresh_publish(self):
  prepared=self.prepare();before=rp.tree_inventory(self.root)['digest'];config=(self.config/'config.json').read_bytes()
  def crash(at):
   if at=='intent-after-open':raise RuntimeError('intent open interrupted')
  with self.assertRaisesRegex(RuntimeError,'intent open interrupted'):self.publish(prepared,fault=crash)
  self.assertFalse((self.root/p.MARKER).exists(),'partial intent must never be published')
  self.assertEqual(rp.tree_inventory(self.root)['digest'],before);self.assertEqual((self.config/'config.json').read_bytes(),config);p.content.read_layout(self.root,1)
  self.assertEqual(self.publish(prepared)['state'],'completed')
 def test_second_native_frontier_denial_prevents_intent_publication(self):
  prepared=self.prepare();root_before=rp.tree_inventory(self.root)['digest'];config_before=(self.config/'config.json').read_bytes();calls=[]
  def native():
   calls.append('check')
   if len(calls)==2:raise ValueError('second native frontier denied')
  with self.assertRaisesRegex(ValueError,'second native frontier denied'):p.publish(self.selected,prepared,assert_before_effect=native,channel_live=lambda:None)
  self.assertEqual(calls,['check','check']);self.assertFalse((self.root/p.MARKER).exists());self.assertEqual(rp.tree_inventory(self.root)['digest'],root_before);self.assertEqual((self.config/'config.json').read_bytes(),config_before)
 def test_corpus_drift_at_intent_rename_refuses_without_marker(self):
  prepared=self.prepare();config_before=(self.config/'config.json').read_bytes();changed=[]
  def drift(at):
   if at=='intent-before-rename':
    (self.root/'local-sentinel').write_text('concurrent change');changed.append(rp.tree_inventory(self.root)['digest'])
  with self.assertRaisesRegex(ValueError,'Existing local corpus changed'):self.publish(prepared,fault=drift)
  self.assertFalse((self.root/p.MARKER).exists());self.assertEqual(rp.tree_inventory(self.root)['digest'],changed[0]);self.assertEqual((self.config/'config.json').read_bytes(),config_before)
 def test_foreign_marker_after_last_check_is_never_replaced(self):
  from unittest.mock import patch
  prepared=self.prepare();config_before=(self.config/'config.json').read_bytes();foreign=b'foreign intent must survive';checks=[];injected=[];observe=p.observe
  def observed(*args):
   result=observe(*args)
   if len(checks)==2 and not injected:
    (self.root/p.MARKER).write_bytes(foreign);injected.append(rp.tree_inventory(self.root)['digest'])
   return result
  with patch.object(p,'observe',side_effect=observed):
   with self.assertRaisesRegex(rp.PromotionError,'No-replace rename refused'):p.publish(self.selected,prepared,assert_before_effect=lambda:checks.append('native'),channel_live=lambda:None)
  self.assertEqual(len(injected),1);self.assertEqual((self.root/p.MARKER).read_bytes(),foreign);self.assertEqual(rp.tree_inventory(self.root)['digest'],injected[0]);self.assertEqual((self.config/'config.json').read_bytes(),config_before)
 def test_old_empty_or_truncated_intent_refuses_without_any_write(self):
  prepared=self.prepare();stage=p.fixed_stage(self.root,prepared['operationId']);config_before=(self.config/'config.json').read_bytes()
  for raw in [b'',b'{"version":']:
   with self.subTest(raw=raw):
    (self.root/p.MARKER).write_bytes(raw);root_before=rp.tree_inventory(self.root)['digest'];stage_before=rp.tree_inventory(stage)['digest']
    with self.assertRaisesRegex(ValueError,'Pending transition evidence differs'):self.publish(prepared)
    self.assertEqual((self.root/p.MARKER).read_bytes(),raw);self.assertEqual(rp.tree_inventory(self.root)['digest'],root_before);self.assertEqual(rp.tree_inventory(stage)['digest'],stage_before);self.assertEqual((self.config/'config.json').read_bytes(),config_before)
 def test_nonobject_journals_refuse_without_effect(self):
  prepared=self.prepare()
  def crash(at):
   if at=='fence-after':raise RuntimeError('interrupted')
  with self.assertRaises(RuntimeError):self.publish(prepared,fault=crash)
  stage=p.fixed_stage(self.root,prepared['operationId']);file=stage/'promotion.json';before=rp.tree_inventory(self.root)['digest']
  for value in [[],1,None]:
   with self.subTest(value=value):
    file.write_text(json.dumps(value))
    with self.assertRaisesRegex(ValueError,'Invalid transition journal'):self.publish(prepared)
    self.assertEqual(rp.tree_inventory(self.root)['digest'],before)
 def test_partition_evidence_and_pending_marker_substitution_refuse_before_effect(self):
  import uuid
  for kind in ['partition','evidence','pending']:
   with self.subTest(kind=kind):
    self.setUp();prepared=self.prepare();stage=p.fixed_stage(self.root,prepared['operationId'])
    if kind=='partition':
     (stage/'personal'/str(uuid.uuid4())).mkdir();message='Personal target changed' # ruling 21: the staged parent is empty
    elif kind=='evidence':
     file=self.root/'identity'/rp.IDENTITY_EVIDENCE;file.write_bytes(file.read_bytes()+b'\n');message='Transition Identity changed'
    else:
     marker=p.observe(self.selected,prepared)[2];value=json.loads(marker);value['operationId']=str(uuid.uuid4());(self.root/p.MARKER).write_text(json.dumps(value));message='Pending transition evidence differs'
    before=rp.tree_inventory(self.root)['digest'];config=(self.config/'config.json').read_bytes()
    with self.assertRaisesRegex(ValueError,message):self.publish(prepared)
    self.assertEqual(rp.tree_inventory(self.root)['digest'],before);self.assertEqual((self.config/'config.json').read_bytes(),config)
 def test_different_volume_refuses_before_staging(self):
  from unittest.mock import patch
  original=Path.stat
  def stat_path(target,*args,**kwargs):
   value=original(target,*args,**kwargs)
   if target==self.root.parent:
    items=list(value);items[2]+=1;return os.stat_result(items)
   return value
  with patch.object(Path,'stat',stat_path):
   with self.assertRaisesRegex(ValueError,'one filesystem'):self.prepare()
  self.assertEqual(list(self.home.glob('.zeroos-layout-*')),[])
 def test_unqualified_stage_cannot_reach_publication(self):
  before=rp.tree_inventory(self.root)['digest']
  with self.assertRaisesRegex(ValueError,'Owning parser'):p.prepare(self.selected,{}, {},qualify=lambda root,stage:{})
  self.assertEqual(rp.tree_inventory(self.root)['digest'],before)
 def test_pending_archive_and_import_refuse_without_canonical_writes(self):
  for name in ['projects/archive-transition.json','biovault/.document-imports/unexpected/intent.json']:
   with self.subTest(name=name):
    self.setUp();file=self.root/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_text('{}');before=rp.tree_inventory(self.root)['digest']
    with self.assertRaises(subprocess.CalledProcessError):self.prepare()
    self.assertEqual(rp.tree_inventory(self.root)['digest'],before)
 def test_open_identity_refuses_before_preparing_a_partition(self):
  file=self.root/'identity/store.json';store=json.loads(file.read_text());store['authRun']['state']='open';file.write_text(json.dumps(store))
  with self.assertRaises((ValueError,rp.PromotionError)):self.prepare()
  self.assertEqual(list(self.home.glob('.zeroos-layout-*')),[])
if __name__=='__main__':unittest.main()
