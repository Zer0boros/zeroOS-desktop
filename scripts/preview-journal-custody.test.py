"""PR-F1: preview journal custody before any read. Disposable synthetic fixtures only;
no native approval, live roots, reader, network or effects (writers are patched to fail)."""
import contextlib,io,json,os,sys,tempfile,threading,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import offline_recovery as offline
import restore_promotion as rp

OPERATION='12345678-1234-4234-8234-123456789012'

class Stop(Exception):
 """Deliberate test stop after the surface under test; never an effect."""

@contextlib.contextmanager
def watch(*targets):
 """Record every successful open (any API, any alias) of the given inodes."""
 idents={(os.stat(t).st_dev,os.stat(t).st_ino) for t in targets};hits=[]
 real_os_open,real_io_open=os.open,io.open
 def os_open(path,*a,**k):
  fd=real_os_open(path,*a,**k);s=os.fstat(fd)
  if (s.st_dev,s.st_ino) in idents:hits.append(('os.open',str(path)))
  return fd
 def io_open(file,*a,**k):
  handle=real_io_open(file,*a,**k)
  try:s=os.fstat(handle.fileno())
  except (OSError,ValueError,AttributeError):return handle
  if (s.st_dev,s.st_ino) in idents:hits.append(('io.open',str(file)))
  return handle
 with patch.object(os,'open',os_open),patch.object(io,'open',io_open),patch('builtins.open',io_open):
  yield hits

class Recover:
 def __init__(self):self.offer=None;self.on_apply=None
 def receive(self,_):
  if self.offer is None:return {'version':1,'action':'recover','readerInventorySha256':'a'*64,'operationId':OPERATION}
  if self.on_apply:self.on_apply()
  return {'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce'],'trustCleared':True}
 def send(self,row):self.offer=row
 def live(self,*_):pass

class PreviewJournalCustody(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='preview-journal-custody-',dir='/private/tmp');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name);self.ns=self.base/'preview';self.ns.mkdir(mode=0o755);self.live=self.ns/'data';self.live.mkdir()
  self.backup=self.ns/'checkpoint';self.backup.mkdir();(self.backup/'MANIFEST.sha256').write_text('synthetic\n')
  self.operation=self.ns/('.zeroos-promotion-'+OPERATION);self.operation.mkdir(mode=0o700);self.journal=self.operation/'promotion.json'
  # Every target named by this record is inside the namespace: validate_record alone cannot detect a linked journal.
  self.record={'schema':rp.SCHEMA,'operationId':OPERATION,'state':'promoting','history':[],'config':{'path':str(self.live)},
   'live':{'path':str(self.live),'identity':rp.identity(self.live)},'retained':{'path':str(self.ns/'data.retained')},
   'staging':{'path':str(self.operation/'staging'),'identity':[0,0]},'backup':{'path':str(self.backup),'manifestSha256':'b'*64}}
  self.payload=(json.dumps(self.record,sort_keys=True,indent=2)+'\n').encode()
  self.outside=self.base/'outside-journal.json';self.outside.write_bytes(self.payload)
 def common(self):
  stack=contextlib.ExitStack()
  for target,name,kw in [(offline,'owned_root',{'return_value':self.live}),(rp,'read_config',{'return_value':{'path':str(self.live)}}),
                         (rp,'environment_guard',{}),(rp,'promotion_lock',{'return_value':contextlib.nullcontext()}),
                         (rp,'launcher_locks',{'return_value':contextlib.nullcontext()}),
                         (rp,'write_journal',{'side_effect':AssertionError('journal write effect reached')}),
                         (rp,'publish_layout_config',{'side_effect':AssertionError('config effect reached')}),
                         (rp,'rename_excl',{'side_effect':AssertionError('rename effect reached')}),
                         (rp,'_complete',{'side_effect':AssertionError('completion effect reached')})]:
   stack.enter_context(patch.object(target,name,**kw))
  return stack
 def run_recover(self,channel=None,plan=None):
  with self.common(),patch.object(rp,'recovery_plan',side_effect=plan or Stop('custody admitted the journal; stopped before plan reads')) as planner:
   offline.run(channel or Recover(),home=self.base,reader=self.base,verify_reader=lambda *_:{},preview_namespace=self.ns)
  return planner
 def assert_custody_refusal(self,hits,error):
  self.assertEqual(hits,[],'journal custody opened an outside or aliased inode')
  self.assertIsInstance(error,rp.PromotionError,repr(error))
  self.assertIn('custody',str(error))

 # ---- recover(): initial journal read (the demonstrated PR-F1 surface) ----
 def refused_recover(self,*targets):
  with watch(*targets) as hits:
   try:self.run_recover();error=None
   except BaseException as raised:error=raised
  return hits,error
 def test_symlink_to_outside_refused_before_read(self):
  self.journal.symlink_to(self.outside)
  self.assert_custody_refusal(*self.refused_recover(self.outside))
 def test_symlink_inside_namespace_refused_before_read(self):
  inside=self.ns/'alias-journal.json';inside.write_bytes(self.payload);self.journal.symlink_to(inside)
  self.assert_custody_refusal(*self.refused_recover(inside))
 def test_hardlink_to_outside_refused_before_read(self):
  os.link(self.outside,self.journal)
  self.assert_custody_refusal(*self.refused_recover(self.outside))
 def test_hardlinked_inside_alias_refused_before_read(self):
  self.journal.write_bytes(self.payload);self.journal.chmod(0o600);os.link(self.journal,self.ns/'second-name.json')
  self.assert_custody_refusal(*self.refused_recover(self.journal))
 def test_dangling_symlink_refused_as_link(self):
  self.journal.symlink_to(self.base/'missing-outside.json')
  hits,error=self.refused_recover(self.outside);self.assert_custody_refusal(hits,error)
 def test_fifo_refused_without_open(self):
  os.mkfifo(self.journal,0o600)
  def feed():  # Only so a pre-fix reader does not block forever; custody must never open it.
   try:
    fd=os.open(self.journal,os.O_WRONLY)
    try:os.write(fd,self.payload)
    finally:os.close(fd)
   except OSError:pass
  feeder=threading.Thread(target=feed,daemon=True);feeder.start()
  try:hits,error=self.refused_recover(self.outside)
  finally:
   with contextlib.suppress(OSError):os.close(os.open(self.journal,os.O_RDONLY|os.O_NONBLOCK))
   feeder.join(5)
  self.assert_custody_refusal(hits,error)
 def test_group_writable_journal_refused(self):
  self.journal.write_bytes(self.payload);self.journal.chmod(0o666)
  self.assert_custody_refusal(*self.refused_recover(self.outside))
 def test_regular_owned_journal_still_admitted(self):
  self.journal.write_bytes(self.payload);self.journal.chmod(0o600)
  with self.assertRaises(Stop):self.run_recover()

 # ---- recover(): digest read and pre-effect revalidation reads ----
 def test_digest_read_refuses_journal_swapped_to_symlink(self):
  self.journal.write_bytes(self.payload);self.journal.chmod(0o600)
  def plan(_):  # Swap after the custody-checked parse; identical bytes keep the digest equal.
   self.journal.unlink();self.journal.symlink_to(self.outside);return 'abandon'
  with watch(self.outside) as hits:
   try:self.run_recover(plan=plan);error=None
   except BaseException as raised:error=raised
  self.assert_custody_refusal(hits,error)
 def test_revalidation_refuses_journal_swapped_to_hardlink_after_apply(self):
  self.journal.write_bytes(self.payload);self.journal.chmod(0o600);self.outside.chmod(0o600)
  channel=Recover()
  def swap():self.journal.unlink();os.link(self.outside,self.journal)
  channel.on_apply=swap
  with watch(self.outside) as hits:
   try:self.run_recover(channel=channel,plan=lambda _:'abandon');error=None
   except BaseException as raised:error=raised
  self.assert_custody_refusal(hits,error)

 # ---- failure_receipt(): last-observation read on refusal ----
 def test_failure_receipt_never_reads_hardlinked_outside_journal(self):
  self.journal.write_bytes(self.payload);self.journal.chmod(0o600)
  outside=self.base/'outside-terminal.json';outside.write_bytes(json.dumps({**self.record,'state':'completed'}).encode())
  def plan(_):
   self.journal.unlink();os.link(outside,self.journal);rp.refuse('synthetic refusal after swap')
  with watch(outside) as hits:
   with self.assertRaises(rp.PromotionError) as caught:self.run_recover(plan=plan)
  self.assertEqual(hits,[],'failure receipt read an aliased outside inode')
  self.assertIsNone(getattr(caught.exception,'recovery_journal_state','unset'))

 # ---- promote(): pending-journal enumeration (operations/require_no_pending) ----
 def refused_promote(self,target):
  class Promote:
   def receive(s,_):return {'version':1,'action':'promote','readerInventorySha256':'a'*64,'backup':str(self.backup)}
  with self.common(),patch.object(rp,'live_root',side_effect=AssertionError('promotion continued past pending-journal check')),watch(target) as hits:
   try:offline.run(Promote(),home=self.base,reader=self.base,verify_reader=lambda *_:{},preview_namespace=self.ns);error=None
   except BaseException as raised:error=raised
  return hits,error
 def test_pending_enumeration_does_not_follow_symlinked_journal(self):
  terminal=self.base/'outside-terminal.json';terminal.write_text(json.dumps({'state':'completed'}))
  self.journal.symlink_to(terminal)
  hits,error=self.refused_promote(terminal)
  self.assertEqual(hits,[],'pending enumeration read an outside journal')
  self.assertIsInstance(error,rp.PromotionError,repr(error));self.assertIn('not finished',str(error))
 def test_pending_enumeration_does_not_read_hardlinked_journal(self):
  terminal=self.base/'outside-terminal.json';terminal.write_text(json.dumps({'state':'completed'}));os.link(terminal,self.journal)
  hits,error=self.refused_promote(terminal)
  self.assertEqual(hits,[],'pending enumeration read an aliased outside inode')
  self.assertIsInstance(error,rp.PromotionError,repr(error));self.assertIn('not finished',str(error))

 # ---- installed callers: no new arguments, existing signature/order retained ----
 def test_installed_worker_passes_no_preview_custody(self):
  seen={}
  def capture(name):
   def call(**kw):seen[name]=set(kw);raise Stop(name)
   return call
  for action,extra,target in [('recover',{'operationId':OPERATION},'recover'),('promote',{'backup':str(self.backup)},'promote')]:
   class Channel:
    def receive(s,_):return {'version':1,'action':action,'readerInventorySha256':'a'*64,**extra}
   with patch.object(offline,'owned_root',return_value=self.live),patch.object(rp,'environment_guard'),patch.object(rp,target,side_effect=capture(target)):
    with self.assertRaises(Stop):offline.run(Channel(),home=self.base,reader=self.base,verify_reader=lambda *_:{})
  self.assertEqual(seen['recover'],{'live','operation_id','home','ports','authorize'})
  self.assertEqual(seen['promote'],{'backup','manifest_sha','live','reader','reader_inventory_sha','home','ports','verify_reader','authorize'})


# ---- Successor (auditor M1): read_preview_journal race, namespace and uid cases, adopted from the
# independent reviewer's adv-probe.py. Each case asserts the refused/admitted outcome AND zero opens
# of the outside inode, so every non-equivalent custody element is pinned by at least one test. ----
class ReaderCustody(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='preview-journal-reader-',dir='/private/tmp');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name).resolve();self.ns=self.base/'preview';self.ns.mkdir(mode=0o755)
  self.op=self.ns/('.zeroos-promotion-'+OPERATION);self.op.mkdir(mode=0o700);self.journal=self.op/'promotion.json'
  self.outside=self.base/'outside.json';self.outside.write_text('{"state":"completed","marker":"OUTSIDE"}')
 def good(self,path):path.write_text(json.dumps({'state':'promoting'}));os.chmod(path,0o600)
 def read(self,path=None,identity=None):
  with watch(self.outside) as hits:
   try:result=offline.read_preview_journal(self.ns,path or self.journal,identity or rp.identity(self.ns))
   except (rp.PromotionError,OSError) as error:result=error
  self.assertEqual(hits,[],'custody opened the outside inode')
  return result
 def refused(self,result,kind=rp.PromotionError,text=None):
  self.assertIsInstance(result,kind,repr(result))
  if text:self.assertIn(text,str(result))
 def on_journal_lstat(self,action):
  real=os.stat
  def stat_hook(path,*a,**k):
   item=real(path,*a,**k)
   if path=='promotion.json' and k.get('dir_fd') is not None:action()
   return item
  return patch.object(offline.os,'stat',stat_hook)
 # uid (killed: drop uid check)
 def test_journal_owned_by_other_uid_refused(self):
  self.good(self.journal);real=os.stat
  def other(path,*a,**k):
   r=real(path,*a,**k)
   if path!='promotion.json':return r
   return os.stat_result((r.st_mode,r.st_ino,r.st_dev,r.st_nlink,r.st_uid+1,r.st_gid,r.st_size,int(r.st_atime),int(r.st_mtime),int(r.st_ctime)))
  with patch.object(offline.os,'stat',other):self.refused(self.read(),text='custody')
 # namespace re-check (killed: drop require_preview_paths on the operation directory)
 def test_ancestor_symlink_inside_namespace_refused(self):
  real=self.base/'realsub';real.mkdir(mode=0o755);op=real/self.op.name;op.mkdir(mode=0o700);self.good(op/'promotion.json')
  (self.ns/'sub').symlink_to(real)
  self.refused(self.read(self.ns/'sub'/self.op.name/'promotion.json'),text='escapes its namespace')
 def test_dotdot_escape_refused(self):
  op=self.base/self.op.name;op.mkdir(mode=0o700);self.good(op/'promotion.json')
  self.refused(self.read(Path(str(self.ns)+'/../'+op.name+'/promotion.json')),text='escapes its namespace')
 def test_operation_outside_namespace_refused(self):
  op=self.base/self.op.name;op.mkdir(mode=0o700);self.good(op/'promotion.json')
  self.refused(self.read(op/'promotion.json'),text='escapes its namespace')
 def test_group_writable_operation_directory_refused(self):
  self.good(self.journal);os.chmod(self.op,0o770)
  self.refused(self.read(),text='not an owned directory')
 def test_replaced_namespace_refused(self):
  self.good(self.journal);identity=rp.identity(self.ns);os.rename(self.ns,self.base/'old-namespace')
  self.ns.mkdir(mode=0o755);op=self.ns/self.op.name;op.mkdir(mode=0o700);self.good(op/'promotion.json')
  self.refused(self.read(op/'promotion.json',identity),text='identity changed')
 # held operation-directory identity (killed: drop held fd identity check)
 def test_operation_directory_swapped_after_open_refused(self):
  self.good(self.journal);evil=self.base/'evil';evil.mkdir(mode=0o700);self.good(evil/'promotion.json');real=offline.require_preview_paths
  def swap(*a,**k):os.rename(self.op,self.base/'moved');os.rename(evil,self.op);return real(*a,**k)
  with patch.object(offline,'require_preview_paths',swap):self.refused(self.read(),text='operation directory changed')
 # O_NOFOLLOW on the journal open (killed: drop O_NOFOLLOW)
 def test_journal_swapped_to_symlink_between_lstat_and_open_refused(self):
  self.good(self.journal)
  def swap():self.journal.unlink();self.journal.symlink_to(self.outside)
  with self.on_journal_lstat(swap):self.refused(self.read(),kind=OSError)
 # fstat re-check incl. dev/ino equality (killed: drop fstat re-check, drop dev/ino only)
 def test_journal_swapped_to_other_regular_file_between_lstat_and_open_refused(self):
  self.good(self.journal)
  def swap():other=self.op/'other.json';self.good(other);os.replace(other,self.journal)
  with self.on_journal_lstat(swap):self.refused(self.read(),text='changed while opening')
 def test_journal_swapped_to_fifo_between_lstat_and_open_refused_without_blocking(self):
  self.good(self.journal)
  def swap():self.journal.unlink();os.mkfifo(self.journal,0o600)
  with self.on_journal_lstat(swap):self.refused(self.read(),text='changed while opening')
 def test_journal_hardlinked_after_lstat_refused(self):
  self.good(self.journal)
  with self.on_journal_lstat(lambda:os.link(self.journal,self.base/'outside-alias.json')):self.refused(self.read(),text='changed while opening')
 # bytes come from the held descriptor (killed: check then re-read by path)
 def test_held_descriptor_is_read_after_directory_swap(self):
  self.good(self.journal);evil=self.base/'evil';evil.mkdir(mode=0o700);(evil/'promotion.json').write_text('{"state":"EVIL"}');os.chmod(evil/'promotion.json',0o600)
  real=rp.identity;done=[]
  def identity(path):
   r=real(path)
   if Path(path)==self.op and not done:done.append(1);os.rename(self.op,self.base/'moved');os.rename(evil,self.op)
   return r
  with patch.object(rp,'identity',identity):result=self.read(identity=real(self.ns))
  self.assertEqual(done,[1]);self.assertIsInstance(result,bytes,repr(result));self.assertNotIn(b'EVIL',result)
 def test_owned_0644_journal_admitted(self):
  self.good(self.journal);os.chmod(self.journal,0o644)
  self.assertEqual(json.loads(self.read()),{'state':'promoting'})

# ---- Successor (auditor ruling b): preview enumeration fails closed on non-directory operation entries ----
class PreviewEnumeration(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='preview-journal-enum-',dir='/private/tmp');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name).resolve();self.ns=self.base/'preview';self.ns.mkdir(mode=0o755);self.op=self.ns/('.zeroos-promotion-'+OPERATION)
  identity=rp.identity(self.ns);self.custody=lambda path:offline.read_preview_journal(self.ns,path,identity)
 def moved_pending(self):
  moved=self.base/'moved-op';moved.mkdir(mode=0o700);(moved/'promotion.json').write_text(json.dumps({'state':'promoting'}));os.chmod(moved/'promotion.json',0o600)
  self.op.symlink_to(moved)
 def test_symlinked_operation_directory_is_pending_in_preview(self):
  self.moved_pending()
  with self.assertRaisesRegex(rp.PromotionError,'not finished'):rp.require_no_pending(self.ns,self.custody)
 def test_dangling_operation_symlink_is_pending_in_preview(self):
  self.op.symlink_to(self.base/'does-not-exist')
  with self.assertRaisesRegex(rp.PromotionError,'not finished'):rp.require_no_pending(self.ns,self.custody)
 def test_installed_enumeration_behaviour_unchanged(self):
  # Deferred (auditor ruling d): installed callers keep the pre-existing skip until installed custody is designed.
  self.moved_pending();self.assertEqual(rp.operations(self.ns),[]);rp.require_no_pending(self.ns)

# ---- Successor (auditor H1): identity_setup preview pending gate under custody ----
class IdentitySetupPendingGate(unittest.TestCase):
 def setUp(self):
  import identity_setup;self.ids=identity_setup
  self.temp=tempfile.TemporaryDirectory(prefix='preview-journal-setup-',dir='/private/tmp');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name).resolve();self.ns=self.base/'zeroos-p2-preview-custody';self.ns.mkdir(mode=0o755)
  self.root=self.ns/'root';self.root.mkdir(mode=0o700);self.cfg=self.ns/'cfg';self.cfg.mkdir(mode=0o700)
  self.op=self.ns/('.zeroos-promotion-'+OPERATION);self.op.mkdir(mode=0o700);self.journal=self.op/'promotion.json'
  self.outside=self.base/'outside.json';self.outside.write_text(json.dumps({'state':'completed','marker':'OUTSIDE'}))
 def run_setup(self,scope='preview',environment=lambda *a:None):
  selected={'mode':'production-required','scope':scope,'namespace':self.ns.name if scope=='preview' else None,'root':str(self.root),
            'configurationDirectory':str(self.cfg),'workspaceParent':str(self.ns if scope=='preview' else self.base)}
  request={'version':1,'action':'initialize-local-identity','readerInventorySha256':'0'*64,'checkpoint':'/synthetic'}
  class Channel:
   def receive(s,_):return dict(request)
  ids=self.ids
  with patch.object(ids.selection,'select',lambda _:dict(selected)),patch.object(ids.rp,'verify_reader_release',lambda *a:{}),\
       patch.object(ids,'exclusive_operation',lambda *a:contextlib.nullcontext(None)),patch.object(ids,'setup_environment',environment),\
       patch.object(ids,'observation',lambda *a:None),patch.object(ids,'qualify_checkpoint',side_effect=Stop('pending gate passed')),watch(self.outside) as hits:
   try:ids.run(Channel(),release=self.ns);error=None
   except BaseException as raised:error=raised
  return hits,error
 def assert_refused(self,hits,error):
  self.assertEqual(hits,[],'setup pending gate read an outside journal')
  self.assertIsInstance(error,rp.PromotionError,repr(error));self.assertIn('not finished',str(error))
 def test_symlink_to_outside_completed_journal_refuses_setup(self):
  self.journal.symlink_to(self.outside);self.assert_refused(*self.run_setup())
 def test_hardlink_to_outside_completed_journal_refuses_setup(self):
  os.link(self.outside,self.journal);self.assert_refused(*self.run_setup())
 def test_regular_pending_journal_refuses_setup(self):
  self.journal.write_text(json.dumps({'state':'promoting'}));os.chmod(self.journal,0o600);self.assert_refused(*self.run_setup())
 def test_regular_completed_journal_admitted_to_next_step(self):
  self.journal.write_text(json.dumps({'state':'completed'}));os.chmod(self.journal,0o600)
  hits,error=self.run_setup();self.assertIsInstance(error,Stop,repr(error))
 def test_namespace_replaced_after_selection_refuses_setup(self):
  # Namespace identity is bound at selection; a later replacement with a completed journal must not pass the gate.
  self.journal.write_text(json.dumps({'state':'promoting'}));os.chmod(self.journal,0o600)
  def replace(*_):
   os.rename(self.ns,self.base/'replaced-namespace');self.ns.mkdir(mode=0o755);self.root.mkdir(mode=0o700)
   self.op.mkdir(mode=0o700);self.journal.write_text(json.dumps({'state':'completed'}));os.chmod(self.journal,0o600)
  self.assert_refused(*self.run_setup(environment=replace))
 def test_installed_scope_passes_no_custody(self):
  seen=[]
  with patch.object(self.ids.rp,'require_no_pending',lambda parent,reader=None:seen.append(reader)):
   hits,error=self.run_setup(scope='production')
  self.assertIsInstance(error,Stop,repr(error));self.assertEqual(seen,[None])

if __name__=='__main__':unittest.main(verbosity=2)
