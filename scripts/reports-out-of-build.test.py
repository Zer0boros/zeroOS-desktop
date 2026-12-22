"""Reports out of build (69183, R20 guard): docs/reports stays in git but never reaches a release copy, its product
inventory or its runtime byte inventory; the P3 Go notices and ordinary docs still ship. A real git fixture repo, the
real copy loop, real verify_product_source / release_profile_mint.product_hashes / write_release_inventory. Only the
independently qualified closure, frontend, compilers and node resolution are synthetic boundaries (as p3-artifacts.test.py).
No toolchain, signing, network, services or installed data."""
import ast,contextlib,importlib.util,json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
from unittest import mock
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import desktop_release as dr
import release_profile_mint as mint
ENV={**os.environ,'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_AUTHOR_NAME':'fixture','GIT_AUTHOR_EMAIL':'f@zeroos.invalid','GIT_COMMITTER_NAME':'fixture','GIT_COMMITTER_EMAIL':'f@zeroos.invalid'}
R='docs/'+'reports/'
# Exercise case folding on a real directory with one spelling on both kinds of macOS volume.
FIXTURE_REPORTS='docs/RePoRtS/'
REPORTS=[FIXTURE_REPORTS+n for n in ('README.md','engineering/2026-11-14-appstore-backend/sdk-handoff/build-tailscalekit-privacy.patch',
         'engineering/x/evidence/service-main/dependency-notices/tailscale.com@v1/LICENSE','case-variant.md')]
SHIPPED=['docs/third-party/p3-go/dependency-notices/Go1.27.4-LICENSE','docs/third-party/p3-go/dependency-notices/tailscale.com@v1/LICENSE',
         'docs/security/INVARIANTS.md','docs/CONNECT-AN-IPHONE.md','docs/reportsish.md','docs/engineering/reports/kept.md']
# 206 (Owner L301): docs/INCIDENTS.md left this list; it is an internal paper now (internal-papers-out-of-build.test.py).
PRODUCT=['scripts/launcher.py','scripts/controller_intents.py','scripts/bundle_signing.py','package-lock.json','runtime-manifest.json',
         'native/zer0/FrontendServer.swift','native/zer0/FrontendServiceMain.swift','server/native/coding-check-helper.c','scripts/release-profiles/synthetic.json']
PACKAGING=['scripts/desktop_release.py']

def inventory_paths(rows,kind=None):return {row['path'] for row in rows if row['path']!='.' and (kind is None or row['type']==kind)}
def reports_in(paths):return sorted(p for p in paths if p.lower()==R[:-1] or p.lower().startswith(R))

class Predicate(unittest.TestCase):
    def test_rule(self):
        for p in REPORTS+[R[:-1],'DOCS/REPORTS/x']:self.assertTrue(dr.not_shipped(p),p);self.assertTrue(dr.excluded_from_product_inventory(p),p)
        for p in SHIPPED+PRODUCT+['docs/report.md','server/docs/reports/x','reports/x.md']:self.assertFalse(dr.not_shipped(p),p);self.assertFalse(dr.excluded_from_product_inventory(p),p)
        for p in dr.PACKAGING_PATHS:self.assertFalse(dr.not_shipped(p),p);self.assertTrue(dr.excluded_from_product_inventory(p),p)
        # Deliberate R20 rule change (B1 harness out of build), OK'd by Coordinator 2026-11-17 11:05 at Release Manager's
        # request: not a test edited to pass. Any further widening is again a new R20 removal.
        self.assertEqual(dr.NOT_SHIPPED_PREFIXES,('docs/reports/','server/codingHarness/'),'widening the rule is a new R20 removal')

class Assembly(unittest.TestCase):
    def setUp(self):
        Assembly.create_tracked_source(self, REPORTS+SHIPPED+PRODUCT+PACKAGING)
        self.assertTrue(set(REPORTS)<=self.tracked,'fixture tracks the reports (kept in git)')
    def create_tracked_source(self,paths):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.base=Path(t.name).resolve();self.source=self.base/'source'
        for n in paths:
            f=self.source/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_text('synthetic '+n+'\n')
        g=lambda *a:subprocess.run(['git',*a],cwd=self.source,env=ENV,check=True,capture_output=True)
        g('init','-q');g('add','.');g('commit','-q','-m','synthetic')
        self.commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=self.source,text=True).strip()
        self.tree=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=self.source,text=True).strip()
        self.tracked=set(subprocess.check_output(['git','ls-files'],cwd=self.source,text=True).split())
    def profile(self,hashes):
        return dict(schema=3,releaseID='public-assembly',productCommit=self.commit,productTree=self.tree,frontendDigest='3'*64,
                    launcherSha256=hashes['scripts/launcher.py'],controllerIntentsSha256=hashes['scripts/controller_intents.py'],
                    productInventorySha256=dr.source_inventory_digest(hashes),buildVersion='69183',qualifiedInventorySha256='4'*64,
                    frontendHelperSha256='5'*64,identity={'schema':1,'mode':'production-required','scope':'production','account':'synthetic',
                    'uid':os.getuid(),'home':str(self.base/'home'),'namespace':None,'workspace':'zeroos-qualification'})
    def assemble(self,profile):
        qualified=self.base/'closure/release';frontend=self.base/'frontend';destination=self.base/'pair/releases'/profile['releaseID']
        for n in ['package-lock.json','runtime-manifest.json','native/zer0/FrontendServer.swift','native/zer0/FrontendServiceMain.swift']:
            f=qualified/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes((self.source/n).read_bytes())
        for n in ['runtime','node_modules','.zeroos-runtime']:(qualified/n).mkdir(parents=True,exist_ok=True)
        (qualified/'.zeroos-runtime'/('coding-recovery-observer-'+dr.sha(self.source/'server/native/coding-check-helper.c'))).write_text('observer')
        helper=qualified/'native/frontend/zeroos-frontend';helper.parent.mkdir(parents=True,exist_ok=True);helper.write_text('helper')
        (qualified.parent/'release-inventory.json').write_text('{}');frontend.mkdir(exist_ok=True);(frontend/'index.html').write_text('x')
        with contextlib.ExitStack() as stack:
            for patch in [mock.patch.object(dr,'verify_qualified',return_value=qualified),mock.patch.object(dr,'verify_frontend',return_value={'digest':'3'*64}),
                          mock.patch.object(dr,'resolve_owned_node'),mock.patch.object(dr,'resolve_frontend'),
                          mock.patch.object(dr,'compile_build_gate',return_value={}),mock.patch.object(dr,'compile_volume_identity',return_value={})]:
                stack.enter_context(patch)
            binding=dr.assemble_release(self.source,qualified,frontend,destination,profile['releaseID'],profile=profile)
        return destination,binding
    def test_reports_never_reach_the_copy_or_either_inventory_and_all_inventory_functions_agree(self):
        minted=mint.product_hashes(self.source,self.commit)
        profile=self.profile(minted)
        verified=dr.verify_product_source(self.source,profile)
        self.assertEqual(verified,minted,'verify_product_source and release_profile_mint.product_hashes use the same set')
        expected=self.tracked-set(REPORTS)-set(PACKAGING)
        self.assertEqual(set(verified),expected)
        destination,binding=self.assemble(profile)
        shipped=json.loads((destination/'product-source-inventory.json').read_text())
        self.assertEqual(shipped,verified)
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        built=inventory_paths(rows)
        # R20 guard: docs/reports must not reappear in a built inventory, product or runtime.
        self.assertEqual(reports_in(built),[]);self.assertEqual(reports_in(shipped),[]);self.assertEqual(reports_in(binding['sourceHashes']),[])
        self.assertFalse((destination/R).exists());self.assertFalse((destination/FIXTURE_REPORTS).exists())
        for n in SHIPPED:self.assertIn(n,built,n);self.assertIn(n,shipped,n)
        for n in PACKAGING:self.assertIn(n,built,'packaging paths still ship');self.assertNotIn(n,shipped,'and stay out of the product inventory')
        self.assertEqual(json.loads((self.base/'pair/release-inventory.json').read_text())['files'],rows)
    def test_negative_control_without_the_rule_the_guard_fires(self):
        with mock.patch.object(dr,'not_shipped',return_value=False):
            profile=self.profile(mint.product_hashes(self.source,self.commit))
            destination,_=self.assemble(profile)
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        self.assertEqual(reports_in(inventory_paths(rows,'file')),sorted(REPORTS))
    def test_product_inventory_entry_under_reports_refuses(self):
        hashes=mint.product_hashes(self.source,self.commit);profile=self.profile(hashes)
        bad={**hashes,R+'README.md':dr.sha(self.source/(R+'README.md'))}
        with mock.patch.object(dr,'verify_product_source',return_value=bad),self.assertRaisesRegex(ValueError,'Not-shipped source in the product inventory'):
            self.assemble(profile)
    def test_old_release_inventory_is_unchanged_by_the_rule(self):
        # Rollback to 69181: inventory() over an older release that shipped docs/reports still lists them (the rule is packaging-only; each release verifies against its own inventory).
        old=self.base/'old';old.mkdir()
        for n in REPORTS+['scripts/launcher.py']:f=old/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_text('old '+n)
        rows=dr.inventory(old);self.assertEqual(reports_in(inventory_paths(rows,'file')),sorted(REPORTS))

class Callers(unittest.TestCase):
    def test_qualification_package_uses_the_shared_rule(self):
        file=HERE/'qualification-package.py';text=file.read_text();tree=ast.parse(text)
        self.assertNotIn('PACKAGING_PATHS',text)
        comps=[n for n in ast.walk(tree) if isinstance(n,ast.DictComp)]
        self.assertTrue(any(any(isinstance(c,ast.Call) and getattr(c.func,'id',None)=='excluded_from_product_inventory' for i in g.ifs for c in ast.walk(i)) for n in comps for g in n.generators))
    def test_no_other_packaging_exclusion_bypasses_the_rule(self):
        for name in ('release_profile_mint.py','qualification-package.py'):
            self.assertNotRegex((HERE/name).read_text(),r'(?<!excluded_from_product_inventory)\bPACKAGING_PATHS\b',name)
        text=(HERE/'desktop_release.py').read_text()
        self.assertEqual(text.count("if excluded_from_product_inventory(path,source_helper_only=int(profile['buildVersion'])>=69204):continue"),1)
        self.assertEqual(text.count('paths={p for p in paths if not excluded_from_runtime(p,source_helper_only=public_dependencies)}'),1)

class CodingReleaseConstants(unittest.TestCase):
    def test_digest_module_and_all_consumers_are_bound(self):
        import installer_release_native as native
        server = HERE.parent/'server'
        constants = server/'releaseNodeDigest.ts'
        self.assertEqual(constants.read_bytes(),native.constants(native.NODE_INPUT,native.ESBUILD_INPUT,native.PACKAGE_INPUT))
        for file in server.rglob('*.ts'):
            if file != constants:
                text = file.read_text()
                for pin in (native.NODE_INPUT,native.ESBUILD_INPUT,native.PACKAGE_INPUT):
                    self.assertNotIn(pin,text,str(file))
        guards = {
            'codingCheckRunner.ts':('fileHash(job.executable)!==RELEASE_NODE_SHA256',
                                    "fileHash(fileURLToPath(new URL('./releaseNodeDigest.ts',import.meta.url)))"),
            'codingBuildRun.ts':('BUILD_NODE_SHA256 = RELEASE_NODE_SHA256','fileHash(node) === BUILD_NODE_SHA256'),
            'codingProjectChecks.ts':('QUALIFIED_NODE_SHA256=RELEASE_NODE_SHA256',
                                      'input.runtime.sha256!==QUALIFIED_NODE_SHA256'),
            'codingWorkspaceCheckSnapshot.ts':("const sourceImages = ['releaseNodeDigest.ts'",
                                               'tools.node.sha256 === RELEASE_NODE_SHA256'),
            'codingTsxProfile.ts':('digest:RELEASE_ESBUILD_PACKAGE_SHA256','ESBUILD_SHA256=RELEASE_ESBUILD_SHA256')
        }
        for file,checks in guards.items():
            text = (server/file).read_text()
            self.assertRegex(text,r"import \{[^}]*RELEASE_[^}]*\} from '\./releaseNodeDigest\.[jt]s'")
            for check in checks:
                self.assertIn(check,text,file)


if __name__=='__main__':unittest.main()
