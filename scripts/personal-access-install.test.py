"""RB3 phone phase 1: the installer accepts a schema-3 production Identity package (local signing, layout-2 deployment);
schema-2 behaviour is unchanged (local-signing.test.py keeps passing unmodified); a schema-3 preview and personalPreview stay refused.
Reuses the synthetic local-signing fixture; no keychain, no signing, no real home."""
import copy,importlib.util,os,plistlib,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import native_installation as install
from rollback_kit import inventory
from login_binding import create as bind_login, expected_record
from desktop_release import native_identity_policy
_spec=importlib.util.spec_from_file_location('local_signing_fixture',Path(__file__).with_name('local-signing.test.py'))
fixture=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(fixture)

def identity(scope='production'):
    if scope=='production':
        return {'schema':2,'mode':'production-required','scope':scope,'binding':'login-record-v1',
                'namespace':None,'workspace':'zeroos-qualification'}
    return {'schema':1,'mode':'production-required','scope':scope,'account':'synthetic','uid':123,
            'home':'/synthetic','namespace':'zeroos-p2-preview-test'}


def production_login(home):
    account={'uid':os.getuid(),'username':'synthetic','home':str(home)}
    with install.installation_lock(home,os.getuid()):
        bind_login(expected_record(account,identity()['workspace']))
    return account


class InstallableProfileTests(unittest.TestCase):
    def base(self,**extra):
        return {'schema':3,'releaseID':'synthetic','identity':identity(),**extra}
    def test_matrix(self):
        self.assertTrue(install.installable_profile({'schema':2,'qualification':{'schema':2}}))
        self.assertFalse(install.installable_profile({'schema':2,'qualification':{'schema':1}}))
        self.assertTrue(install.installable_profile(self.base()))
        self.assertTrue(install.installable_profile(self.base(personalAccess={'schema':1,'address':'127.0.0.1'})))
        for bad in (self.base(personalPreview={'schema':1,'address':'127.0.0.1'}),dict(schema=3,identity=identity('preview')),
                    dict(schema=3,identity={**identity(),'namespace':'x'}),dict(schema=3),{'schema':1},None,[],
                    # B1: a production policy without, or with an invalid, profile workspace is never installable.
                    self.base(identity={k:v for k,v in identity().items() if k!='workspace'}),self.base(identity={**identity(),'workspace':'.zeroos'}),
                    self.base(identity={**identity(),'workspace':'../x'}),self.base(identity={**identity(),'workspace':None})):
            self.assertFalse(install.installable_profile(bad),repr(bad))
    def test_deployment_destination(self):
        layout={'schema':2,'layout':'application-support','baseCommit':'1'*40,'baseTree':'2'*40,'frontendDigest':'a'*64,
                'controllerReleaseSourceSha256':'b'*64,'installationToolSha256':'c'*64,'deployment':{'kind':'current-account-retained','applications':'/Applications'}}
        self.assertEqual(install.deployment_destination(layout,self.base(),{'x':1}),Path('/Applications'))
        self.assertEqual(install.deployment_destination(layout,{'schema':2,'qualification':{'schema':2}},{'x':1}),Path('/Applications'))
        for profile,local in ((self.base(),None),(dict(schema=3,identity=identity('preview')),{'x':1}),(self.base(personalPreview={}),{'x':1})):
            with self.assertRaises(install.InstallationError):install.deployment_destination(layout,profile,local)

class ProductionPackageTests(fixture.PackageTests):
    """Every inherited schema-2 test also runs here against the schema-3 production package."""
    def setUp(self):
        super().setUp()
        self.profile=dict(self.profile);del self.profile['qualification'];self.profile.update(schema=3,identity=identity(),personalAccess={'schema':1,'address':'127.0.0.1'})
        for app,identifier in fixture.IDS.items():
            p=self.root/app/'Contents/Info.plist';info=plistlib.loads(p.read_bytes());del info['ZeroOSQualification']
            info['ZeroOSIdentity']=native_identity_policy(self.profile['identity']);p.write_bytes(plistlib.dumps(info))
        self.value['releaseProfile']=self.profile;self.value['apps']={app:inventory(self.root/app) for app in fixture.IDS}
    def test_schema3_production_verifies(self):
        self.assertEqual(self.verify()['releaseProfile']['identity']['scope'],'production')
    def test_native_identity_binding_is_checked(self):
        for app in fixture.IDS:
            p=self.root/app/'Contents/Info.plist';info=plistlib.loads(p.read_bytes());info['ZeroOSIdentity']={**info['ZeroOSIdentity'],'uid':124};p.write_bytes(plistlib.dumps(info))
        value=copy.deepcopy(self.value);value['apps']={app:inventory(self.root/app) for app in fixture.IDS}
        with self.assertRaisesRegex(install.InstallationError,'Native required Identity binding differs'):self.verify(value)
    def test_schema3_preview_and_personal_preview_refuse(self):
        for profile in ({**self.profile,'identity':identity('preview')},{**{k:v for k,v in self.profile.items() if k!='personalAccess'},'identity':identity('preview'),'personalPreview':{'schema':1,'address':'127.0.0.1'}}):
            value=copy.deepcopy(self.value);value['releaseProfile']=profile
            with self.assertRaises(ValueError):self.verify(value)  # InstallationError is a ValueError; the CLI refuses both.
    def production_destination_fixture(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);home=Path(t.name).resolve()
        value=copy.deepcopy(self.value)
        account=production_login(home)
        config=home/identity()['workspace']/'.zeroos';config.mkdir(parents=True)
        (config/'config.json').write_text('{}')
        return value,home,account

    def test_qualification_destination_binds_identity_account(self):
        value,home,account=self.production_destination_fixture()
        uid=account['uid']
        with (patch('qualification.require_free_ports',return_value=None) as ports,
              patch('identity_selection.actual_account',return_value=account),
              patch.object(install,'deployment_destination',return_value=Path('/Applications'))):
            install.qualification_destination(value,self.root,'/Applications',home,uid)
            ports.assert_called_once()
            for apps,selected_home,owner in ((home/'Applications',home,uid),('/Applications',home/'other',uid),('/Applications',home,uid+1)):
                with self.assertRaisesRegex(install.InstallationError,'recorded account and declared Applications destination'):
                    install.qualification_destination(value,self.root,apps,selected_home,owner)
            ports.assert_called_once()

    def test_n4_login_account_is_checked_like_schema2(self):
        value,home,account=self.production_destination_fixture()
        with (patch('qualification.require_free_ports',return_value=None) as ports,
              patch.object(install,'deployment_destination',return_value=Path('/Applications'))):
            for actual in ({**account,'username':'other'},{**account,'home':str(home/'other')},{**account,'uid':account['uid']+1}):
                with patch('identity_selection.actual_account',return_value=actual):
                    with self.assertRaises(install.InstallationError):
                        install.qualification_destination(value,self.root,'/Applications',home,account['uid'])
            with patch('identity_selection.actual_account',side_effect=ValueError('Qualification requires the actual non-root login account, not a HOME override')):
                with self.assertRaisesRegex(install.InstallationError,'HOME override'):
                    install.qualification_destination(value,self.root,'/Applications',home,account['uid'])
            ports.assert_not_called()

    # Inherited schema-2-only assertions that do not describe schema 3:
    def test_signed_mode_cannot_be_laundered_as_legacy_or_unbound(self):
        value=copy.deepcopy(self.value);value['schema']=1;del value['localSigning']
        with self.assertRaises(install.InstallationError):self.verify(value)

class ProductionWorkspaceTests(unittest.TestCase):
    """B1: the installer requires the profile-bound workspace (U28 root) with its config and never touches ~/.zeroos."""
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.home=Path(t.name).resolve()
        self.account=production_login(self.home)
        self.policy=identity()
        self.value={'releaseProfile':{'schema':3,'releaseID':'synthetic','identity':self.policy}}
        (self.home/'.zeroos').mkdir();(self.home/'.zeroos/config.json').write_text('canonical sentinel')
    def run_destination(self):
        with patch('qualification.require_free_ports',return_value=None),patch('identity_selection.actual_account',return_value=self.account),patch.object(install,'deployment_destination',return_value=Path('/Applications')):
            install.qualification_destination(self.value,self.home,'/Applications',self.home,os.getuid())
    def test_missing_workspace_refuses_even_with_canonical_config(self):
        with self.assertRaises(install.InstallationError):self.run_destination()
        w=self.home/'zeroos-qualification';w.mkdir(mode=0o755);(w/'.zeroos').mkdir(mode=0o700)
        with self.assertRaises(install.InstallationError):self.run_destination()  # config.json missing
        (w/'.zeroos/config.json').write_text('{}');self.run_destination()
        self.assertEqual((self.home/'.zeroos/config.json').read_text(),'canonical sentinel')
    def test_symlinked_workspace_refuses(self):
        real=self.home/'elsewhere';(real/'.zeroos').mkdir(parents=True);(real/'.zeroos/config.json').write_text('{}')
        (self.home/'zeroos-qualification').symlink_to(real)
        with self.assertRaises(install.InstallationError):self.run_destination()

if __name__=='__main__':unittest.main()
