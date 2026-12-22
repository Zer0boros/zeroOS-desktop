"""U16 minting tool: synthetic git repo + mocked qualified closure; never a real closure, signing or home."""
import hashlib,json,os,pathlib,subprocess,sys,tempfile,unittest
from unittest import mock
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
import release_profile_mint as m
import desktop_release as dr
ENV={**os.environ,'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_AUTHOR_NAME':'fixture','GIT_AUTHOR_EMAIL':'f@zeroos.invalid','GIT_COMMITTER_NAME':'fixture','GIT_COMMITTER_EMAIL':'f@zeroos.invalid'}
class MintTests(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.root=pathlib.Path(t.name).resolve();self.src=self.root/'src';(self.src/'scripts').mkdir(parents=True)
        (self.src/'scripts/launcher.py').write_text('launcher');(self.src/'scripts/controller_intents.py').write_text('intents');(self.src/'scripts/desktop_release.py').write_text('packaging')
        g=lambda *a:subprocess.run(['git',*a],cwd=self.src,env=ENV,check=True,capture_output=True)
        g('init','-q');g('add','.');g('commit','-q','-m','synthetic')
        self.commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=self.src,text=True).strip()
        self.closure=self.root/'closure/release';self.closure.mkdir(parents=True);(self.root/'closure/release-inventory.json').write_text('{}')
        (self.root/'helper').write_text('helper')
        self.patches=[mock.patch.object(dr,'resolve_frontend',return_value={'digest':'a'*64,'helper':self.root/'helper'}),mock.patch.object(dr,'verify_qualified',return_value=None)]
        for p in self.patches:p.start();self.addCleanup(p.stop)
    def mint(self,**kw):return m.mint(self.src,'HEAD',self.closure,'rb3-phone-1','69120',**{'workspace':'zeroos-qualification',**kw})
    def test_profile_is_valid_and_matches_verifier(self):
        p=self.mint()
        self.assertEqual(p['schema'],3);self.assertEqual(p['productCommit'],self.commit);self.assertNotIn('personalAccess',p)
        self.assertEqual(p['identity'],{'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':'zeroos-qualification'})
        self.assertEqual(p['launcherSha256'],hashlib.sha256(b'launcher').hexdigest())
        self.assertEqual(dr.verify_product_source(self.src,p).keys(),{'scripts/launcher.py','scripts/controller_intents.py'},'packaging paths are excluded exactly as the verifier does')
        self.assertEqual(p['qualifiedInventorySha256'],dr.sha(self.root/'closure/release-inventory.json'));self.assertEqual(dr.validate_profile(p),p)
    def test_personal_access_and_replies(self):
        self.assertEqual(self.mint(personal_access=True)['personalAccess'],{'schema':1,'address':'127.0.0.1'})
        self.assertEqual(self.mint(personal_access=True,personal_replies=True)['personalAccess'],{'schema':1,'address':'127.0.0.1','personalReplies':True})
        with self.assertRaises(ValueError):self.mint(personal_replies=True)
    def test_refusals(self):
        (self.src/'scripts/launcher.py').write_text('dirty')
        with self.assertRaises(ValueError):self.mint()
        (self.src/'scripts/launcher.py').write_text('launcher')
        for kw in ({'release_id':'bad id'},{'build_version':'0'},{'workspace':'.zeroos'},{'workspace':None},{'workspace':''},{'workspace':'../x'},{'workspace':'a/b'},{'workspace':'zeroos-p2-preview-x'}):
            args=dict(release_id='rb3-phone-1',build_version='69120',workspace='zeroos-qualification');args.update(kw)
            with self.assertRaises(ValueError,msg=repr(kw)):m.mint(self.src,'HEAD',self.closure,**args)
    def test_cli_writes_fresh_file_only(self):
        out=self.root/'profile.json';argv=['--source',str(self.src),'--commit','HEAD','--qualified',str(self.closure),'--release-id','rb3-phone-1','--build-version','69120','--workspace','zeroos-qualification','--personal-access','--output',str(out)]
        for flag,value in (('--account','synthetic'),('--uid','501'),('--home','/Users/synthetic')):
            with mock.patch('sys.stderr'),self.assertRaises(SystemExit):m.main(argv+[flag,value])
            self.assertFalse(out.exists())
        with mock.patch('builtins.print'):m.main(argv)
        self.assertEqual(json.loads(out.read_text())['identity']['workspace'],'zeroos-qualification')
        self.assertEqual(json.loads(out.read_text())['personalAccess'],{'schema':1,'address':'127.0.0.1'})
        with self.assertRaises(SystemExit):m.main(argv)
    def test_b1_workspace_is_required_never_defaulted(self):
        # B1 guard: without --workspace the CLI refuses (argparse) and mint() has no default; no production profile names ~/.zeroos.
        out=self.root/'nows.json';argv=['--source',str(self.src),'--commit','HEAD','--qualified',str(self.closure),'--release-id','rb3-phone-1','--build-version','69120','--output',str(out)]
        with mock.patch('sys.stderr'),self.assertRaises(SystemExit):m.main(argv)
        self.assertFalse(out.exists())
        with self.assertRaises(TypeError):m.mint(self.src,'HEAD',self.closure,'rb3-phone-1','69120')
        p=self.mint();bad={**p,'identity':{k:v for k,v in p['identity'].items() if k!='workspace'}}
        with self.assertRaisesRegex(ValueError,'Invalid Identity'):dr.validate_profile(bad)
if __name__=='__main__':unittest.main()
