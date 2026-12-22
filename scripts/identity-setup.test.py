import importlib.util,json,os,pathlib,sys,tempfile,unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
class SetupTests(unittest.TestCase):
 def module(self):
  p=pathlib.Path(__file__).with_name('identity_setup.py');self.assertTrue(p.exists(),'fixed setup owner is missing');spec=importlib.util.spec_from_file_location('identity_setup',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
 def fixture(self):
  temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);root=pathlib.Path(temp.name).resolve();(root/'data').mkdir();(root/'data/chat.txt').write_text('Studio must remain unchanged');(root/'config.json').write_text(json.dumps({'dataRoot':str(root/'data'),'layoutVersion':1}));return root
 def test_cancel_has_no_write(self):
  m=self.module();root=self.fixture();effects=[]
  class Channel:
   def send(self,row):self.offer=row
   def receive(self,deadline):return {'action':'cancel'}
   def live(self,deadline=None):pass
  with self.assertRaises(ValueError):m.confirm(Channel(),lambda:{'root':str(root/'data')},lambda binding:effects.append(binding),clock=lambda:1,wall=lambda:2)
  self.assertEqual(effects,[]);self.assertEqual((root/'data/chat.txt').read_text(),'Studio must remain unchanged')
 def test_exact_approval_once_and_revalidation(self):
  m=self.module();root=self.fixture();effects=[];state={'root':str(root/'data')}
  class Channel:
   def send(self,row):self.offer=row
   def receive(self,deadline):return {'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce']}
   def live(self,deadline=None):pass
  m.confirm(Channel(),lambda:dict(state),lambda binding:effects.append(binding),clock=lambda:1,wall=lambda:2);self.assertEqual(len(effects),1)
  class Drifting(Channel):
   def receive(self,deadline):state['root']='changed';return super().receive(deadline)
  with self.assertRaises(ValueError):m.confirm(Drifting(),lambda:dict(state),lambda binding:effects.append(binding),clock=lambda:1,wall=lambda:2)
  self.assertEqual(len(effects),1)
 def test_deadline_and_eof_refuse_before_effect(self):
  m=self.module();effects=[];at=[1]
  class Channel:
   def send(self,row):self.offer=row
   def receive(self,deadline):at[0]=122;return {'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce']}
   def live(self,deadline=None):pass
  with self.assertRaises(ValueError):m.confirm(Channel(),lambda:{'root':'synthetic'},lambda b:effects.append(b),clock=lambda:at[0],wall=lambda:2)
  self.assertEqual(effects,[])
 def test_target_snapshot_changes_when_contents_change_or_target_appears(self):
  m=self.module();root=self.fixture();target=root/'destination'
  absent=m.target_observation(str(target));target.mkdir()
  self.assertNotEqual(absent,m.target_observation(str(target)))
  before=m.target_observation(str(target));(target/'item').write_text('changed')
  self.assertNotEqual(before,m.target_observation(str(target)))
 def test_eof_refuses_before_effect(self):
  m=self.module();effects=[]
  class Channel:
   def send(self,row):self.offer=row
   def receive(self,deadline):return {'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce']}
   def live(self,deadline=None):raise EOFError('controller ended')
  with self.assertRaises(EOFError):m.confirm(Channel(),lambda:{'root':'synthetic'},lambda b:effects.append(b),clock=lambda:1,wall=lambda:2)
  self.assertEqual(effects,[])
 def test_installed_and_preview_locks_use_one_domain_without_self_conflict(self):
  from unittest.mock import patch
  import fcntl
  m=self.module();root=self.fixture();home=root/'home';home.mkdir();release=home/'Library/Application Support/zeroOS/releases/test';runtime=release/'.zeroos-runtime';runtime.mkdir(parents=True)
  lock=runtime/'launcher.lock';lock.touch(mode=0o600)
  with patch.object(m.rp,'owner_home',return_value=home):
   with m.exclusive_operation(root,release) as held:
    self.assertGreaterEqual(len(held),2)
    with self.assertRaises((ValueError,m.rp.PromotionError)):
     with m.exclusive_operation(root,release):self.fail('concurrent setup entered')
   fd=os.open(lock,os.O_RDWR)
   try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
   finally:os.close(fd)
 def test_n1_writable_own_launcher_locks_are_tightened_not_refused(self):
  # C08 N1 (X recheck r1): identity_setup agrees with the launcher: an own, regular, single-link lock that is
  # group/world writable (0664 from a launch under umask 002) is fchmod-ed to 0600; links and foreign owners refuse.
  from unittest.mock import patch
  m=self.module();root=self.fixture();home=root/'home';home.mkdir();release=home/'Library/Application Support/zeroOS/releases/test';runtime=release/'.zeroos-runtime';runtime.mkdir(parents=True)
  older=home/'Library/Application Support/zeroOS/releases/old/.zeroos-runtime';older.mkdir(parents=True)
  locks=[runtime/'launcher.lock',older/'launcher.lock']
  for lock in locks:lock.touch();os.chmod(lock,0o664)
  with patch.object(m.rp,'owner_home',return_value=home):
   with m.exclusive_operation(root,release) as held:self.assertGreaterEqual(len(held),3)
   for lock in locks:self.assertEqual(os.stat(lock).st_mode&0o777,0o600)
   os.chmod(locks[1],0o664);real=os.getuid()
   with patch('os.getuid',return_value=real+1):
    with self.assertRaisesRegex(ValueError,'ownership changed'):
     with m.exclusive_operation(root,release):self.fail('entered with a foreign lock')
   self.assertEqual(os.stat(locks[1]).st_mode&0o777,0o664,'a refused lock is never chmod-ed')
   locks[1].unlink();target=home/'elsewhere';target.touch(mode=0o600);locks[1].symlink_to(target)
   with self.assertRaises((OSError,ValueError)):
    with m.exclusive_operation(root,release):self.fail('entered through a symlinked lock')
   locks[1].unlink();os.link(target,locks[1])
   with self.assertRaisesRegex(ValueError,'ownership changed'):
    with m.exclusive_operation(root,release):self.fail('entered through a hard-linked lock')
 def test_wrong_digest_nonce_extra_frame_and_replay_refuse(self):
  m=self.module();effects=[]
  for wrong in ('digest','nonce','extra','replay'):
   class Channel:
    def send(self,row):self.offer=row
    def receive(self,deadline):
     reply={'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce']}
     if wrong=='extra':reply['target']='unapproved'
     elif wrong!='replay':reply[wrong]='wrong'
     return reply
    def live(self,deadline=None):
     if wrong=='replay':raise ValueError('second frame queued')
   with self.assertRaises(ValueError):m.confirm(Channel(),lambda:{'root':'synthetic'},lambda b:effects.append(b),clock=lambda:1,wall=lambda:2)
  self.assertEqual(effects,[])
class FirstUseTests(unittest.TestCase):
 def setUp(self):
  from unittest.mock import patch
  from contextlib import ExitStack
  import identity_setup as worker
  self.w=worker;self.stack=ExitStack();self.addCleanup(self.stack.close)
  self.temp=self.stack.enter_context(tempfile.TemporaryDirectory());self.home=pathlib.Path(self.temp).resolve()
  self.root=self.home/'data';self.root.mkdir();self.config=self.home/'.zeroos';self.config.mkdir()
  (self.config/'config.json').write_text(json.dumps({'dataRoot':str(self.root),'layoutVersion':1}))
  self.marker=self.config/'last-session.json';self.release=self.home/'release';(self.release/'.zeroos-runtime').mkdir(parents=True)
  self.backup=self.home/'checkpoint';(self.backup/'ZeroOS').mkdir(parents=True);(self.backup/'MANIFEST.sha256').write_text('synthetic')
  self.selected={'mode':'production-required','scope':'preview','account':'synthetic','home':str(self.home),'workspaceParent':str(self.home),'root':str(self.root),'configurationDirectory':str(self.config),'personalPreview':{'schema':1}}
  self.request={'version':1,'action':'initialize-local-identity','readerInventorySha256':'a'*64,'checkpoint':str(self.backup)}
  self.reader={'path':str(self.release)}
  self.stack.enter_context(patch.object(worker.selection,'select',side_effect=lambda release:dict(self.selected)))
  self.stack.enter_context(patch.object(worker.selection,'_selected',self.selected))
  self.stack.enter_context(patch.object(worker.rp,'owner_home',return_value=self.home))
  self.stack.enter_context(patch.object(worker.rp,'verify_reader_release',return_value=self.reader))
  self.stack.enter_context(patch.object(worker,'qualify_checkpoint',return_value={'readerInventorySha256':'a'*64}))
  # No live listeners or child processes: only these external boundaries are replaced.
  self.stack.enter_context(patch.object(worker.rp,'require_services_absent'))
  self.stack.enter_context(patch.object(worker.subprocess,'Popen',side_effect=AssertionError('No effect subprocess may start')))
 def channel(self,after_offer=None):
  request=self.request
  class Channel:
   offer=None
   @property
   def incoming(self):raise AssertionError("Changed marker must refuse before effect custody")
   def send(self,row):self.offer=row
   def receive(self,deadline):
    if self.offer is None:return dict(request)
    if after_offer:return after_offer(self.offer)
    return {'action':'cancel'}
   def live(self,deadline=None):pass
  return Channel()
 def run_worker(self,channel):return self.w.run(channel,release=self.release)
 def clean(self):self.marker.write_text(json.dumps({'schemaVersion':1,'state':'clean','sessionId':'synthetic'}))
 def test_fresh_preview_reaches_offer_cancel_writes_neither_identity_nor_marker(self):
  c=self.channel()
  try:self.run_worker(c)
  except (ValueError,self.w.rp.PromotionError):pass
  self.assertIsNotNone(c.offer,'fresh Personal preview must reach native approval without fabricated clean marker')
  self.assertEqual(c.offer['binding']['target']['setupLifecycle'],{'kind':'first-use','markerAbsent':True})
  self.assertFalse(self.marker.exists());self.assertFalse((self.root/'identity').exists())
 def test_clean_setup_reaches_offer_and_binds_marker(self):
  self.clean();before=self.marker.read_bytes();c=self.channel()
  with self.assertRaisesRegex(ValueError,'denied'):self.run_worker(c)
  self.assertEqual(c.offer['binding']['target']['setupLifecycle']['kind'],'clean')
  self.assertEqual(c.offer['binding']['target']['setupLifecycle']['sha256'],self.w.rp.sha(self.marker))
  self.assertEqual(self.marker.read_bytes(),before)
 def test_missing_marker_is_not_general_setup_bypass(self):
  for scope,preview,action in [('production',True,'initialize-local-identity'),('preview',False,'initialize-local-identity'),('preview',True,'change-data-root')]:
   with self.subTest(scope=scope,preview=preview,action=action):
    selected={**self.selected,'scope':scope}
    if not preview:selected.pop('personalPreview')
    with self.assertRaises((ValueError,self.w.rp.PromotionError)):self.w.setup_lifecycle(selected,action)
  (self.config/'config.json').write_text(json.dumps({'dataRoot':str(self.root),'layoutVersion':2}))
  with self.assertRaises((ValueError,self.w.rp.PromotionError)):self.w.setup_lifecycle(self.selected,'initialize-local-identity')
 def test_existing_partial_identity_cannot_use_first_use(self):
  (self.root/'identity').mkdir();c=self.channel()
  with self.assertRaises((ValueError,self.w.rp.PromotionError)):self.run_worker(c)
  self.assertIsNone(c.offer);self.assertEqual(list((self.root/'identity').iterdir()),[])
 def test_dirty_invalid_and_linked_markers_refuse_without_offer(self):
  for content in ['{"schemaVersion":1,"state":"running"}','{','null','']:
   self.marker.write_text(content);c=self.channel()
   with self.assertRaises((ValueError,self.w.rp.PromotionError)):self.run_worker(c)
   self.assertIsNone(c.offer);self.assertEqual(self.marker.read_text(),content)
  self.marker.unlink();self.marker.symlink_to(self.home/'absent');c=self.channel()
  with self.assertRaises((ValueError,self.w.rp.PromotionError)):self.run_worker(c)
  self.assertIsNone(c.offer);self.assertTrue(self.marker.is_symlink())
 def test_marker_appearing_after_offer_invalidates_approval(self):
  def apply(offer):
   self.clean()
   return {'action':'apply','digest':offer['digest'],'nonce':offer['binding']['nonce']}
  c=self.channel(apply)
  with self.assertRaisesRegex(ValueError,'changed before effect'):self.run_worker(c)
  self.assertIsNotNone(c.offer);self.assertFalse((self.root/'identity').exists())
 def test_effect_frontier_rechecks_marker_and_eof_writes_nothing(self):
  saved={}
  def eof(offer):saved.update(offer);raise EOFError('controller disconnected')
  c=self.channel(eof)
  with self.assertRaises(EOFError):self.run_worker(c)
  self.assertFalse(self.marker.exists());self.assertFalse((self.root/'identity').exists())
  self.clean()
  with self.assertRaisesRegex(ValueError,'changed before effect'):self.w.verify_bound_frontier(saved['binding'],self.release)
 def test_first_use_still_requires_services_absent(self):
  from unittest.mock import patch
  with patch.object(self.w.rp,'require_services_absent',side_effect=self.w.rp.PromotionError('service still listening')):
   c=self.channel()
   try:self.run_worker(c)
   except (ValueError,self.w.rp.PromotionError):pass
   self.assertIsNone(c.offer,'listening service must refuse before native offer');self.assertFalse(self.marker.exists())
 def test_clean_marker_changed_after_offer_invalidates_approval(self):
  self.clean()
  def apply(offer):
   self.marker.write_text(json.dumps({'schemaVersion':1,'state':'clean','sessionId':'different'}))
   return {'action':'apply','digest':offer['digest'],'nonce':offer['binding']['nonce']}
  with self.assertRaisesRegex(ValueError,'changed before effect'):self.run_worker(self.channel(apply))
  self.assertFalse((self.root/'identity').exists())
 def test_other_setup_actions_keep_shared_clean_off_guard(self):
  from unittest.mock import patch
  for action in ('change-data-root',):
   with self.subTest(action=action):
    # Do not accept a different refusal: it must be the shared clean-OFF rule.
    refused=None
    try:self.w.setup_environment(self.selected,action)
    except Exception as error:refused=error
    self.assertIsInstance(refused,self.w.rp.PromotionError,'non-initialization must retain shared clean-OFF refusal')
    self.assertIn('Authoritative lifecycle marker',str(refused))
    self.clean()
    with patch.object(self.w.rp,'require_services_absent',side_effect=self.w.rp.PromotionError('selected service is listening')):
     with self.assertRaisesRegex(self.w.rp.PromotionError,'selected service is listening'):
      self.w.setup_environment(self.selected,action)
    self.marker.unlink()
 def test_lstat_errors_never_count_as_marker_absence(self):
  from unittest.mock import patch
  original=pathlib.Path.lstat
  for error in (PermissionError('marker access denied'),NotADirectoryError('marker parent invalid')):
   def lstat(p,*args,**kwargs):
    if p==self.marker:raise error
    return original(p,*args,**kwargs)
   with self.subTest(error=type(error).__name__),patch.object(pathlib.Path,'lstat',lstat):
    c=self.channel()
    try:self.run_worker(c)
    except (ValueError,OSError,self.w.rp.PromotionError):pass
    self.assertIsNone(c.offer,'lstat failure must refuse before native offer')
    self.assertFalse((self.root/'identity').exists())
 def test_writable_or_hardlinked_clean_marker_refuses(self):
  self.clean();before=self.marker.read_bytes();self.marker.chmod(0o666)
  for kind in ('writable','hardlinked'):
   with self.subTest(kind=kind):
    if kind=='hardlinked':
     self.marker.chmod(0o600);os.link(self.marker,self.home/'foreign-marker-link')
    c=self.channel()
    try:self.run_worker(c)
    except (ValueError,OSError,self.w.rp.PromotionError):pass
    self.assertIsNone(c.offer,'unsafe clean marker must refuse before native offer')
    self.assertEqual(self.marker.read_bytes(),before);self.assertFalse((self.root/'identity').exists())
 def test_service_appearing_during_approval_refuses(self):
  from unittest.mock import patch
  listening=False
  def probe(ports):
   if listening:raise self.w.rp.PromotionError('service appeared during approval')
  def apply(offer):
   nonlocal listening
   listening=True
   return {'action':'apply','digest':offer['digest'],'nonce':offer['binding']['nonce']}
  c=self.channel(apply)
  with patch.object(self.w.rp,'require_services_absent',side_effect=probe):
   with self.assertRaisesRegex(self.w.rp.PromotionError,'service appeared during approval'):self.run_worker(c)
  self.assertIsNotNone(c.offer);self.assertFalse(self.marker.exists());self.assertFalse((self.root/'identity').exists())
 def test_partial_identity_defeats_first_use_directly(self):
  for kind in ('directory','file','dangling-link'):
   identity=self.root/'identity'
   if kind=='directory':identity.mkdir()
   elif kind=='file':identity.write_text('partial')
   else:identity.symlink_to(self.home/'missing-identity')
   with self.subTest(kind=kind),self.assertRaisesRegex(ValueError,'clean OFF is required'):
    self.w.setup_lifecycle(self.selected,'initialize-local-identity')
   if kind=='directory':identity.rmdir()
   else:identity.unlink()
 def test_unreadable_marker_is_not_absence(self):
  from unittest.mock import patch
  self.clean();original=pathlib.Path.read_text
  def read(p,*a,**kw):
   if p==self.marker:raise PermissionError('synthetic unreadable marker')
   return original(p,*a,**kw)
  with patch.object(pathlib.Path,'read_text',read):
   c=self.channel()
   with self.assertRaises((ValueError,OSError,self.w.rp.PromotionError)):self.run_worker(c)
   self.assertIsNone(c.offer)

if __name__=='__main__':unittest.main()
