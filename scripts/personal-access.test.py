"""RB3 phone phase 1: installed production Personal access (personal-access.json). Preview behaviour is covered by
personal-preview.test.py and must stay unchanged; these tests pin the production twin and the frozen schema-3 shape."""
import hashlib,json,os,pathlib,sys,tempfile,unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
import personal_preview as pp
from unittest import mock

from login_binding import create as bind_login, expected_record
from native_installation import installation_lock

PRODUCTION={'scope':'production','namespace':None}
# B1 (FROZEN v2): the device-round profile workspace, the U28 fresh-setup root.
WORKSPACE='zeroos-qualification'
PREVIEW={'scope':'preview','namespace':'zeroos-p2-preview-test'}
class PrivateAssetBuildTests(unittest.TestCase):
    def setUp(self):
        import subprocess
        from rollback_kit import inventory
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = pathlib.Path(tmp.name).resolve()
        self.source = root/'checkout'
        self.release = root/'release'
        self.builder = self.source/'scripts/build-personal.mjs'
        self.builder.parent.mkdir(parents=True)
        self.builder.write_text("""import text from 'measured-package';
import fs from 'node:fs/promises';
const out = process.argv[2];
await fs.mkdir(out);
for (const name of ['index.html','personal.js','personal.css','metafile.json'])
    await fs.writeFile(out+'/'+name, text);
""")
        for args in (['init','-q'], ['add','scripts/build-personal.mjs'],
                     ['-c','user.name=fixture','-c','user.email=fixture@localhost','commit','-qm','fixture']):
            subprocess.run(['/usr/bin/git',*args], cwd=self.source, check=True)
        self.commit = subprocess.check_output(['/usr/bin/git','rev-parse','HEAD'], cwd=self.source, text=True).strip()
        deps = self.release/'node_modules'
        package = deps/'measured-package'
        package.mkdir(parents=True)
        (package/'package.json').write_text('{"exports":"./index.mjs"}')
        self.module = package/'index.mjs'
        self.module.write_text('export default "measured offline asset";')
        self.expected = inventory(deps)

    def test_private_asset_build_refuses_unmeasured_inputs_before_node(self):
        import desktop_release as desktop
        for changed, message in ((self.builder,'source'), (self.module,'dependencies')):
            with self.subTest(input=changed.name), mock.patch.object(desktop,'resolve_owned_node', side_effect=AssertionError('reached Node before admission')) as node:
                original = changed.read_bytes()
                changed.write_bytes(b'tampered')
                with self.assertRaisesRegex(ValueError,message):
                    desktop.build_personal_assets(self.source,self.release,self.commit,self.expected)
                node.assert_not_called()
                self.assertFalse((self.release/'personal-dist').exists())
                changed.write_bytes(original)

    def test_private_build_still_requires_exactly_four_regular_outputs(self):
        import desktop_release as desktop
        import shutil, subprocess
        node = os.environ.get('ZEROOS_QUALIFICATION_NODE') or shutil.which('node')
        self.assertTrue(node)
        builder = self.builder.read_text()
        from validation_network import deny_build_arguments
        def inherited_policy(args):
            launch = deny_build_arguments(args)
            self.assertIn('(deny network*)', launch[2])
            return launch[3:]
        for case, change in (
            ('missing graph', "await fs.unlink(out+'/metafile.json');"),
            ('missing page', "await fs.unlink(out+'/index.html');"),
            ('unexpected file', "await fs.writeFile(out+'/extra.txt','extra');"),
            ('linked graph', "await fs.unlink(out+'/metafile.json'); await fs.symlink('index.html',out+'/metafile.json');"),
            ('linked script', "await fs.unlink(out+'/personal.js'); await fs.symlink('index.html',out+'/personal.js');"),
        ):
            with self.subTest(case=case):
                self.builder.write_text(builder + change)
                subprocess.run(['/usr/bin/git','-c','user.name=fixture','-c','user.email=fixture@localhost',
                                'commit','-qam',case],cwd=self.source,check=True)
                commit = subprocess.check_output(['/usr/bin/git','rev-parse','HEAD'],cwd=self.source,text=True).strip()
                with mock.patch.object(desktop,'resolve_owned_node',return_value=node), \
                        mock.patch('validation_network.deny_build_arguments',side_effect=inherited_policy):
                    with self.assertRaisesRegex(ValueError,'Unexpected Personal browser output'):
                        desktop.build_personal_assets(self.source,self.release,commit,self.expected)
                self.assertFalse((self.release/'personal-dist').exists())

    def test_excluded_builder_resolves_only_private_measured_dependencies(self):
        import desktop_release as desktop
        import shutil
        node = os.environ.get('ZEROOS_QUALIFICATION_NODE') or shutil.which('node')
        self.assertTrue(node, 'The fixture requires the routine runner Node.')
        binary = self.release/'caddy-input'
        binary.write_bytes(b'fixture')
        (self.release/'.zeroos-runtime').mkdir()
        profile = dict(schema=3, identity=PRODUCTION, personalAccess={'schema':1,'address':'127.0.0.1'},
                       productCommit=self.commit, productTree='b'*40, productInventorySha256='c'*64)
        def build():
            desktop.build_personal_assets(self.source,self.release,self.commit,self.expected)
        # Routine tests already run under Seatbelt. Verify the exact production policy and
        # run this synthetic, filesystem-only module in the inherited sandbox.
        from validation_network import deny_build_arguments
        def inherited_policy(args):
            launch = deny_build_arguments(args)
            self.assertEqual(launch[:2], ['/usr/bin/sandbox-exec','-p'])
            self.assertIn('(deny network*)', launch[2])
            return launch[3:]
        with mock.patch.object(desktop,'resolve_owned_node',return_value=node), \
                mock.patch('validation_network.deny_build_arguments',side_effect=inherited_policy):
            pp.assemble_access(self.release,profile,binary,build,expected_caddy=pp.sha(binary))
        marker = json.loads((self.release/pp.ACCESS_MARKER).read_bytes())
        # The builder must still emit its import audit, but only the three browser files ship.
        self.assertEqual({p.name for p in (self.release/'personal-dist').iterdir()},set(pp.ASSETS))
        for name in pp.ASSETS:
            asset = self.release/'personal-dist'/name
            self.assertEqual(asset.read_bytes(),b'measured offline asset')
            self.assertEqual(marker['assets'][name],pp.sha(asset))
        self.assertTrue(desktop.excluded_from_runtime('scripts/build-personal.mjs'))
        self.assertFalse((self.release/'scripts/build-personal.mjs').exists())
        self.assertFalse((self.source/'node_modules').exists())

class PersonalStylesTests(unittest.TestCase):
    def test_parent_postcss_configuration_is_ignored(self):
        import shutil
        import subprocess
        scripts = pathlib.Path(__file__).resolve().parent
        node = pathlib.Path(os.environ.get('ZEROOS_QUALIFICATION_NODE') or shutil.which('node')).resolve()
        # The routine checkout or the release containing the pinned Node supplies the tools.
        roots = [scripts.parent, *node.parents]
        modules = next(root/'node_modules' for root in roots if (root/'node_modules/vite').is_dir())
        with tempfile.TemporaryDirectory() as tmp:
            workspace = pathlib.Path(tmp).resolve()
            project = workspace/'project'
            personal = project/'personal'
            personal.mkdir(parents=True)
            (workspace/'pnpm-workspace.yaml').write_text('packages: [project]\n')
            # Inert JSON deliberately fails parsing if Vite consults this parent.
            (workspace/'.postcssrc.json').write_text('invalid parent configuration')
            (project/'package.json').write_text('{"private":true,"type":"module"}')
            (project/'node_modules').symlink_to(modules)
            (project/'scripts').mkdir()
            for name in ('build-personal.mjs','offline-build-preload.mjs','offline-tooling.mjs'):
                shutil.copyfile(scripts/name,project/'scripts'/name)
            (personal/'main.ts').write_text('export const name = "fixture";')
            (personal/'index.html').write_text('<main>fixture</main>')
            (personal/'shared.css').write_text('.personal-fixture { color: red }')
            output = project/'personal-dist'
            result = subprocess.run([node,project/'scripts/build-personal.mjs',output],
                                    cwd=project, capture_output=True, text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('.personal-fixture',(output/'personal.css').read_text())


class AccessTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name).resolve()
  self.profile={'schema':1,'address':'127.0.0.1'}
 def fixture(self,profile=None):
  assets=self.root/'personal-dist';assets.mkdir();hashes={}
  for name in pp.ASSETS:(assets/name).write_text('synthetic '+name);hashes[name]=pp.sha(assets/name)
  inv={'server/index.ts':'a'*64};(self.root/'product-source-inventory.json').write_text(json.dumps(inv))
  marker={**(profile or self.profile),'productCommit':'b'*40,'productTree':'c'*40,'productInventorySha256':pp.inventory_digest(inv),'assets':hashes}
  (self.root/pp.ACCESS_MARKER).write_text(json.dumps(marker))
  return marker,{'personalAccessSha256':pp.sha(self.root/pp.ACCESS_MARKER)}
 def test_frozen_shape_is_closed(self):
  self.assertEqual(pp.validate_access(self.profile,PRODUCTION),self.profile)
  self.assertEqual(pp.validate_access({**self.profile,'personalReplies':True},PRODUCTION)['personalReplies'],True)
  for bad in ({},{'schema':1},{**self.profile,'schema':2},{**self.profile,'schema':True},{**self.profile,'address':'10.0.0.1'},{**self.profile,'address':'0.0.0.0'},
              {**self.profile,'enabled':True},{**self.profile,'personalReplies':False},{**self.profile,'personalReplies':1},{**self.profile,'personalReplies':'true'},
              {**self.profile,'personalReplies':None},[],None):
   with self.assertRaises(ValueError,msg=repr(bad)):pp.validate_access(bad,PRODUCTION)
 def test_production_scope_only(self):
  for identity in (PREVIEW,{},{'scope':'production','namespace':'zeroos-p2-preview-test'}):
   with self.assertRaises(ValueError):pp.validate_access(self.profile,identity)
  # The preview validator still refuses production (unchanged).
  with self.assertRaises(ValueError):pp.validate(self.profile,PRODUCTION)
 def test_absent_unbound_and_selected(self):
  self.assertIsNone(pp.select_access(self.root,PRODUCTION,{}))
  marker,backend=self.fixture()
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,{})
  selected=pp.select_access(self.root,PRODUCTION,backend)
  self.assertEqual(selected['address'],'127.0.0.1');self.assertEqual(selected['markerSha256'],backend['personalAccessSha256']);self.assertEqual(selected['release'],str(self.root))
  self.assertNotIn('nativeInventoryRequired',selected)
  self.assertIs(pp.select_access(self.root,PRODUCTION,{**backend,'ownedPython':{}})['nativeInventoryRequired'],True)
  self.assertNotIn('personalReplies',selected)
  with self.assertRaises(ValueError):pp.select_access(self.root,PREVIEW,backend)
 def test_replies_marker_literal(self):
  marker,backend=self.fixture({**self.profile,'personalReplies':True})
  self.assertIs(pp.select_access(self.root,PRODUCTION,backend)['personalReplies'],True)
  marker['personalReplies']=False;(self.root/pp.ACCESS_MARKER).write_text(json.dumps(marker));backend['personalAccessSha256']=pp.sha(self.root/pp.ACCESS_MARKER)
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,backend)
 def test_drift_refuses(self):
  marker,backend=self.fixture()
  (self.root/'personal-dist/personal.js').write_text('changed')
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,backend)
 def test_inventory_drift_refuses(self):
  marker,backend=self.fixture();(self.root/'product-source-inventory.json').write_text('{}')
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,backend)
 def test_extra_marker_key_refuses(self):
  marker,backend=self.fixture();marker['enabled']=True;(self.root/pp.ACCESS_MARKER).write_text(json.dumps(marker));backend['personalAccessSha256']=pp.sha(self.root/pp.ACCESS_MARKER)
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,backend)
 def test_both_markers_refuse(self):
  marker,backend=self.fixture()
  (self.root/'personal-preview.json').write_text('{}')
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,backend)
  (self.root/'personal-preview.json').unlink()
  with self.assertRaises(ValueError):pp.select_access(self.root,PRODUCTION,{**backend,'personalPreviewSha256':'a'*64})
 def test_assembly_writes_only_the_access_marker(self):
  binary=self.root/'input-caddy';binary.write_text('synthetic binary');(self.root/'.zeroos-runtime').mkdir()
  identity={'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':WORKSPACE}
  profile={'schema':3,'identity':identity,'personalAccess':self.profile,'productCommit':'b'*40,'productTree':'c'*40,'productInventorySha256':'d'*64}
  with self.assertRaises(ValueError):pp.assemble_access(self.root,profile,binary,mock.Mock())
  with self.assertRaises(ValueError):pp.assemble(self.root,{**profile,'personalPreview':self.profile},binary,mock.Mock())
  def bundle():
   (self.root/'personal-dist').mkdir()
   for name in pp.ASSETS:(self.root/'personal-dist'/name).write_text('synthetic '+name)
  with mock.patch.object(pp,'CADDY_SHA',pp.sha(binary)):
   with self.assertRaises(ValueError):pp.assemble_access(self.root,{**profile,'personalPreview':self.profile},binary,mock.Mock())
   with self.assertRaises(ValueError):pp.assemble_access(self.root,profile,binary,mock.Mock(),expected_caddy='a'*64)
   pp.assemble_access(self.root,profile,binary,bundle)
  self.assertFalse((self.root/'personal-preview.json').exists())
  marker=json.loads((self.root/pp.ACCESS_MARKER).read_text());self.assertEqual(set(marker),{'schema','address','productCommit','productTree','productInventorySha256','assets'})
  self.assertEqual(marker['assets'],{n:pp.sha(self.root/'personal-dist'/n) for n in pp.ASSETS})

def release_profile(scope='production',**extra):
 identity=({'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':WORKSPACE} if scope=='production' else
           {'schema':1,'mode':'production-required','scope':scope,'account':'synthetic','uid':os.getuid(),'home':'/synthetic','namespace':'zeroos-p2-preview-test'})
 return {'schema':3,'releaseID':'synthetic-prod','productCommit':'a'*40,'productTree':'b'*40,'frontendDigest':'a'*64,'launcherSha256':'d'*64,'controllerIntentsSha256':'e'*64,'productInventorySha256':'f'*64,'buildVersion':'69118','qualifiedInventorySha256':'1'*64,'frontendHelperSha256':'2'*64,'identity':identity,**extra}

class ReleaseProfileTests(unittest.TestCase):
 def test_schema3_production_profile_with_and_without_access(self):
  import desktop_release as dr
  for extra in ({},{'personalAccess':{'schema':1,'address':'127.0.0.1'}},{'personalAccess':{'schema':1,'address':'127.0.0.1','personalReplies':True}}):
   p=release_profile(**extra);self.assertEqual(dr.validate_profile(p),p)
 def test_access_refusals(self):
  import desktop_release as dr
  a={'schema':1,'address':'127.0.0.1'}
  for p in (release_profile('preview',personalAccess=a),release_profile(personalAccess=a,personalPreview=a),release_profile(personalAccess={**a,'personalReplies':False}),
            {**release_profile(personalAccess=a),'schema':2},release_profile(personalAccess=a,extra=1)):
   with self.assertRaises(ValueError):dr.validate_profile(p)
 def test_preview_profile_unchanged(self):
  import desktop_release as dr
  p=release_profile('preview',personalPreview={'schema':1,'address':'127.0.0.1'});self.assertEqual(dr.validate_profile(p),p)
  with self.assertRaises(ValueError):dr.validate_profile(release_profile(personalPreview={'schema':1,'address':'127.0.0.1'}))

class SelectionTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.base=pathlib.Path(self.temp.name).resolve();self.home=self.base/'home';self.home.mkdir();self.release=self.base/'release';self.release.mkdir();self.account={'uid':os.getuid(),'username':'synthetic','home':str(self.home)}
  import identity_selection as m;self.m=m
  self.policy_value={'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':WORKSPACE}
  self.bind_workspace(WORKSPACE)
  self.backend={};self.write_policy()
  self.workspace=self.home/'zeroos-qualification';self.workspace.mkdir();config=self.workspace/'.zeroos';config.mkdir();self.root=self.workspace/'data';self.root.mkdir();(config/'config.json').write_text(json.dumps({'dataRoot':str(self.root),'layoutVersion':1}))
 def bind_workspace(self, workspace):
  with installation_lock(self.home,os.getuid()):
   bind_login(expected_record(self.account,workspace))
 def write_policy(self,**changes):
  raw=json.dumps({**self.policy_value,**changes}).encode();(self.release/'identity-build.json').write_bytes(raw)
  self.backend['identityPolicySha256']=hashlib.sha256(raw).hexdigest();(self.release/'backend-release.json').write_text(json.dumps(self.backend))
 def marker(self,name='personal-access.json',key='personalAccessSha256'):
  assets=self.release/'personal-dist';assets.mkdir(exist_ok=True)
  for n in pp.ASSETS:(assets/n).write_text('synthetic '+n)
  inv={'server/index.ts':'a'*64};(self.release/'product-source-inventory.json').write_text(json.dumps(inv))
  value={'schema':1,'address':'127.0.0.1','productCommit':'b'*40,'productTree':'c'*40,'productInventorySha256':pp.inventory_digest(inv),'assets':{n:pp.sha(assets/n) for n in pp.ASSETS}}
  (self.release/name).write_text(json.dumps(value));self.backend[key]=pp.sha(self.release/name);(self.release/'backend-release.json').write_text(json.dumps(self.backend))
 def test_production_without_access_has_no_personal_selection(self):
  s=self.m.select(self.release,account=self.account)
  self.assertEqual(s['scope'],'production');self.assertNotIn('personalAccess',s);self.assertNotIn('personalPreview',s)
 def test_production_access_flows_through_real_selector(self):
  self.marker();s=self.m.select(self.release,account=self.account)
  self.assertEqual(s['personalAccess']['markerSha256'],self.backend['personalAccessSha256']);self.assertNotIn('personalPreview',s);self.assertFalse((self.root/'identity').exists())
 def test_preview_marker_on_production_refuses(self):
  self.marker('personal-preview.json','personalPreviewSha256')
  with self.assertRaises(ValueError):self.m.select(self.release,account=self.account)
 def test_both_markers_refuse(self):
  self.marker();self.marker('personal-preview.json','personalPreviewSha256')
  with self.assertRaises(ValueError):self.m.select(self.release,account=self.account)

class ProductionRootBindingTests(SelectionTests):
 """RB3 phone B1 (audit 4e6e914; the lead's call, AppArchitect): schema-3 production takes its root from the profile workspace, never ~/.zeroos."""
 def test_binding_derived_workspace(self):
  self.marker();s=self.m.select(self.release,account=self.account)
  self.assertEqual(s['workspaceParent'],str(self.workspace));self.assertEqual(s['configurationDirectory'],str(self.workspace/'.zeroos'));self.assertEqual(s['root'],str(self.root))
  import qualification
  self.assertEqual(self.workspace,self.home/s['workspace']);self.assertEqual(s['workspace'],WORKSPACE)
 def test_canonical_zeroos_is_never_read(self):
  (self.home/'.zeroos').mkdir();(self.home/'.zeroos/config.json').write_text('canonical sentinel, must not read')
  s=self.m.select(self.release,account=self.account);self.assertNotEqual(s['configurationDirectory'],str(self.home/'.zeroos'))
 def test_no_fallback_to_canonical_zeroos(self):
  import shutil;shutil.rmtree(self.workspace)
  (self.home/'.zeroos').mkdir();(self.home/'.zeroos/config.json').write_text(json.dumps({'dataRoot':str(self.home/'ZeroOS'),'layoutVersion':1}));(self.home/'ZeroOS').mkdir()
  with self.assertRaisesRegex(ValueError,'no default is permitted'):self.m.select(self.release,account=self.account)
 def test_symlinked_workspace_refuses(self):
  import shutil;shutil.move(str(self.workspace),str(self.home/'elsewhere'));self.workspace.symlink_to(self.home/'elsewhere')
  with self.assertRaises(ValueError):self.m.select(self.release,account=self.account)
 def test_root_outside_workspace_refuses(self):
  (self.home/'ZeroOS').mkdir();(self.workspace/'.zeroos/config.json').write_text(json.dumps({'dataRoot':str(self.home/'ZeroOS'),'layoutVersion':1}))
  with self.assertRaisesRegex(ValueError,'escapes'):self.m.select(self.release,account=self.account)
 def test_unbound_process_refuses(self):
  self.marker();(self.release/'identity-build.json').unlink();self.backend.pop('identityPolicySha256');(self.release/'backend-release.json').write_text(json.dumps(self.backend))
  with self.assertRaises(ValueError):self.m.select(self.release,account=self.account)
  self.backend.pop('personalAccessSha256');(self.release/'backend-release.json').write_text(json.dumps(self.backend))
  with self.assertRaisesRegex(ValueError,'Unbound Personal access'):self.m.select(self.release,account=self.account)
 def test_r23_development_route_recall_approval_location_is_the_u28_one(self):
  # 205 S6 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D2/D3): a mapped release reads no approval file;
  # this guard covers the development and qualification route only.
  # R23: on that route Recall is ON by default because U28 setup writes the approval to ~/zeroos-qualification/.zeroos/semantic-recall-approval.json;
  # the server reads it next to the bound config.json (semanticExecution.ts). Production must select that same folder.
  s=self.m.select(self.release,account=self.account);mjs=(pathlib.Path(__file__).parent/'qualification-setup.mjs').read_text()
  self.assertIn("const SHOWN_APPROVAL='~/zeroos-qualification/.zeroos/'+APPROVAL;",mjs)
  self.assertEqual(pathlib.Path(s['configurationDirectory']).relative_to(self.home).as_posix(),'zeroos-qualification/.zeroos')
 def test_profile_workspace_drives_selection(self):
  # B1: another profile value selects another workspace; the policy, not a constant, decides. Missing or invalid values refuse.
  self.marker();import shutil
  with tempfile.TemporaryDirectory() as scratch:
   home=pathlib.Path(scratch).resolve()
   alt={'uid':os.getuid(),'username':'synthetic','home':str(home)}
   shutil.move(str(self.workspace),str(home/'other-root'))
   config=home/'other-root/.zeroos/config.json'
   config.write_text(json.dumps({'dataRoot':str(home/'other-root/data'),'layoutVersion':1}))
   with installation_lock(home,os.getuid()):
    bind_login(expected_record(alt,'other-root'))
   self.write_policy(workspace='other-root');s=self.m.select(self.release,account=alt)
   self.assertEqual(s['workspaceParent'],str(home/'other-root'));self.assertEqual(s['configurationDirectory'],str(home/'other-root/.zeroos'))
  for bad in (None,'','.zeroos','../x','a/b','zeroos-p2-preview-x',7):
   with self.assertRaises(ValueError,msg=repr(bad)):self.m.validate_policy({**self.policy_value,'workspace':bad})
  with self.assertRaises(ValueError):self.m.validate_policy({k:v for k,v in self.policy_value.items() if k!='workspace'})
 def test_unbound_configuration_directory_refuses_in_installed_release(self):
  # B1: an unselected installed Identity release never yields ~/.zeroos (qualification.configuration_directory).
  import qualification as q, identity_selection as ids
  (self.home/'.zeroos').mkdir();(self.home/'.zeroos/config.json').write_text('canonical sentinel, must not read')
  before=ids._selected
  try:
   ids._selected=None
   with mock.patch.object(q,'installed_identity_release',return_value=True):
    with self.assertRaisesRegex(ValueError,'no ~/.zeroos default'):q.configuration_directory(self.home)
   self.assertTrue(q.installed_identity_release(self.release),'a release with identity-build.json is an installed Identity release')
   self.assertFalse(q.installed_identity_release(self.base),'an unpackaged tree is not')
  finally:ids._selected=before
 def test_preview_namespace_unchanged(self):
  self.assertEqual(self.m.validate_policy({'schema':1,'mode':'production-required','scope':'preview','account':'a','uid':1,'home':'/h','namespace':'zeroos-p2-preview-x'})['namespace'],'zeroos-p2-preview-x')

class SetupLifecycleTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);b=pathlib.Path(self.temp.name).resolve()
  self.config=b/'config';self.config.mkdir();self.root=b/'data';self.root.mkdir();(self.config/'config.json').write_text(json.dumps({'dataRoot':str(self.root),'layoutVersion':1}))
 def selected(self,scope,**extra):return {'scope':scope,'root':str(self.root),'configurationDirectory':str(self.config),**extra}
 def test_fresh_first_use(self):
  try:import identity_setup as s
  except Exception as error:self.skipTest('identity_setup not importable here: '+str(error))
  for sel in (self.selected('production',personalAccess={'x':1}),self.selected('preview',personalPreview={'x':1})):
   self.assertEqual(s.setup_lifecycle(sel,'initialize-local-identity'),{'kind':'first-use','markerAbsent':True})
  for sel in (self.selected('production'),self.selected('production',personalPreview={'x':1}),self.selected('preview',personalAccess={'x':1}),
              self.selected('production',personalAccess={'x':1},personalPreview={'x':1})):
   with self.assertRaises(ValueError):s.setup_lifecycle(sel,'initialize-local-identity')
  with self.assertRaises(ValueError):s.setup_lifecycle(self.selected('production',personalAccess={'x':1}),'other')
  (self.root/'identity').mkdir()
  with self.assertRaises(ValueError):s.setup_lifecycle(self.selected('production',personalAccess={'x':1}),'initialize-local-identity')

if __name__=='__main__':unittest.main()
