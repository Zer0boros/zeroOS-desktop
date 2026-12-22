"""Offline guard of the phone setup step (scripts/private_connection_offline.py). Temp folders and synthetic selections only.
The release selection is replaced (it needs the bound account and an installed release); the clean-OFF reader, the configuration
directory rule of an installed release, and the locks are the product's own."""
import contextlib,fcntl,io,json,os,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import identity_selection,qualification
import restore_promotion as rp
import private_connection_offline as guard_module

class OfflineGuardTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='pc-offline-');t=Path(self.tmp.name).resolve()
        self.home=t/'home';self.workspace='zeroos-u28-example';self.config=self.home/self.workspace/'.zeroos';self.config.mkdir(parents=True,mode=0o700)
        self.release=t/'release';(self.release/'.zeroos-runtime').mkdir(parents=True)
        support=self.home/rp.SUPPORT;(support/'releases/r1/.zeroos-runtime').mkdir(parents=True)
        self.installation=support/'installation.lock';self.installation.write_bytes(b'');os.chmod(self.installation,0o600)
        self.other_launcher=support/'releases/r1/.zeroos-runtime/launcher.lock';self.other_launcher.write_bytes(b'');os.chmod(self.other_launcher,0o600)
        (self.config/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean'}))
        self.calls=[]
        # As in an installed release: the configuration directory refuses until the release was selected.
        self.saved=(qualification.installed_identity_release,identity_selection._selected)
        qualification.installed_identity_release=lambda release=None:True;identity_selection._selected=None
    def tearDown(self):
        qualification.installed_identity_release,identity_selection._selected=self.saved;self.tmp.cleanup()
    def selection(self,**over):
        return dict({'mode':'production-required','scope':'production','home':str(self.home),'workspace':self.workspace,
            'configurationDirectory':str(self.config),'personalAccess':{'address':'127.0.0.1'}},**over)
    def select(self,record=True,**over):
        def run(release):
            self.calls.append('select');value=self.selection(**over)
            if record:identity_selection._selected=value
            return value
        return run
    def clean_off(self,home):
        self.calls.append('clean_off');return rp.require_clean_off(home)
    def run_guard(self,**kw):
        kw.setdefault('select',self.select());kw.setdefault('clean_off',self.clean_off);kw.setdefault('services_absent',lambda ports:None)
        return guard_module.guard(self.release,**kw)
    def free(self,path):
        fd=os.open(path,os.O_RDWR)
        try:
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);return True
        except BlockingIOError:return False
        finally:os.close(fd)

    def test_selects_first_then_holds_every_lock_until_closed(self):
        selected,held=self.run_guard()
        try:
            self.assertEqual(self.calls,['select','clean_off']);self.assertEqual(selected['workspace'],self.workspace)
            own=self.config/'identity-maintenance.lock';self.assertTrue(own.is_file());self.assertEqual(own.stat().st_mode&0o777,0o600)
            for p in (own,self.installation,self.other_launcher):self.assertFalse(self.free(p),str(p.name)+' not held')
            self.assertFalse((self.release/'.zeroos-runtime/launcher.lock').exists(),'no launcher lock is created')
        finally:
            for fd in held:os.close(fd)
        for p in (self.config/'identity-maintenance.lock',self.installation,self.other_launcher):self.assertTrue(self.free(p))

    def test_without_selection_the_installed_release_refuses_the_configuration(self):
        # Revert proof for "select first": the same reader without a recorded selection refuses; nothing is held.
        with self.assertRaisesRegex(ValueError,'not selected'):rp.require_clean_off(self.home)
        with self.assertRaisesRegex(ValueError,'not selected'):self.run_guard(select=self.select(record=False))
        self.assertFalse((self.config/'identity-maintenance.lock').exists())

    def test_clean_off_refusals(self):
        marker=self.config/'last-session.json'
        marker.write_text(json.dumps({'schemaVersion':1,'state':'running'}))
        with self.assertRaises(rp.PromotionError):self.run_guard()
        marker.unlink()
        with self.assertRaisesRegex(ValueError,'clean OFF'):self.run_guard()
        real=self.config/'real.json';real.write_text(json.dumps({'schemaVersion':1,'state':'clean'}));marker.symlink_to(real)
        with self.assertRaisesRegex(ValueError,'clean OFF'):self.run_guard()
        self.assertFalse((self.config/'identity-maintenance.lock').exists(),'refusal before any lock file')

    def test_a_held_lock_refuses_and_releases_the_others(self):
        for path in (self.installation,self.other_launcher):
            fd=os.open(path,os.O_RDWR);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            try:
                with self.assertRaisesRegex(ValueError,'holds '+path.name):self.run_guard()
                self.assertTrue(self.free(self.config/'identity-maintenance.lock'),'own lock released on refusal')
            finally:os.close(fd)

    def test_no_zeroos_service_on_the_product_ports(self):
        def busy(ports):raise rp.PromotionError('A zeroOS service is listening on port 8787; stop zeroOS first')
        with self.assertRaisesRegex(rp.PromotionError,'listening on port 8787'):self.run_guard(services_absent=busy)
        self.assertFalse((self.config/'identity-maintenance.lock').exists(),'refusal before any lock file')
        seen=[];selected,held=self.run_guard(services_absent=lambda ports:seen.append(ports))
        for fd in held:os.close(fd)
        self.assertEqual(seen,[(8080,8787,8090)])

    def test_dry_run_creates_no_lock_file(self):
        selected,held=self.run_guard(dry_run=True)
        for fd in held:os.close(fd)
        self.assertFalse((self.config/'identity-maintenance.lock').exists())

    def test_only_the_installed_production_build_with_phone_access(self):
        for over in ({'scope':'preview'},{'personalAccess':None},{'personalPreview':{}},{'mode':'qualification'}):
            with self.subTest(over=over),self.assertRaisesRegex(ValueError,'not the installed production build'):self.run_guard(select=self.select(**over))

    def test_cli_answers_one_json_line_and_never_prints_the_home(self):
        out=io.StringIO();saved=(guard_module.guard,sys.stdin)
        try:
            guard_module.guard=lambda release,dry_run=False:(self.selection(),[]);sys.stdin=io.StringIO('')
            with contextlib.redirect_stdout(out):self.assertEqual(guard_module.main([str(self.release)]),0)
            self.assertEqual(json.loads(out.getvalue()),{'ok':True,'workspace':self.workspace,'locks':0})
            def refuse(release,dry_run=False):raise ValueError('zeroOS has not recorded a clean OFF')
            guard_module.guard=refuse;out=io.StringIO()
            with contextlib.redirect_stdout(out):self.assertEqual(guard_module.main([str(self.release),'--dry-run']),1)
            self.assertEqual(json.loads(out.getvalue()),{'ok':False,'reason':'zeroOS has not recorded a clean OFF'})
            out=io.StringIO()
            with contextlib.redirect_stdout(out):self.assertEqual(guard_module.main([]),2)
            self.assertNotIn(str(self.home),out.getvalue())
        finally:guard_module.guard,sys.stdin=saved

if __name__=='__main__':
    unittest.main()
