"""B1 harness out of build (R20 rule change, Coordinator OK 2026-11-17 11:05 at Release Manager's request).

server/codingHarness/ (benchmark fixtures, hidden tests, reference solutions) stays in git but never reaches a
release copy, its pinned product inventory, its runtime byte inventory or a source package. Runtime files next to
it still ship, including B4's server/codingBuildTestReporter.mjs (Build RUN loads it). Reuses the real copy loop and
inventory functions through reports-out-of-build.test.py's fixture; the harness files are synthetic tracked files
(the harness is not on this base). No toolchain, signing, network, services or installed data.
"""
import importlib.util,unittest.mock,json,os,shutil,subprocess,sys,tempfile,unittest,zipfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import desktop_release as dr
import release_profile_mint as mint
spec=importlib.util.spec_from_file_location('reports_out_of_build',HERE/'reports-out-of-build.test.py');rob=importlib.util.module_from_spec(spec);spec.loader.exec_module(rob)
review2=importlib.util.spec_from_file_location('review2_l7',HERE/'review2-l7-package-source.test.py');l7=importlib.util.module_from_spec(review2);review2.loader.exec_module(l7)

H='server/'+'CoDiNgHaRnEsS/'  # One physical spelling works on both Mac filesystem modes.
HARNESS=[H+'harness.ts',H+'fixtures/repairs.ts',H+'fixtures/shared.ts',H+'harness.test.ts',H+'case-variant.ts']
RUNTIME=['server/codingBuildTestReporter.mjs','server/codingBuildRun.ts','server/codingHarnessNotes.md','server/codingHarness.ts','docs/codingHarness/readme.md',
         'server/modelTester.ts','server/modelTesterFixtures.ts','server/codingBenchmark/runFixture.ts','server/codingBenchmark/engineAgent.ts']
def harness_in(paths):return sorted(p for p in paths if p.lower()==H[:-1].lower() or p.lower().startswith(H.lower()))

class Predicate(unittest.TestCase):
    def test_recall_and_stop_support_are_build_only(self):
        for stem in ('se88Harness', 'se88Case6Child', 'are217sendAfterStop63'):
            matches = list((HERE.parent / 'server').glob(stem + '.*ts'))
            self.assertEqual(len(matches), 1, stem)
            name = matches[0].relative_to(HERE.parent).as_posix()
            self.assertTrue(dr.build_only_member(name), name)
            self.assertTrue(dr.excluded_from_runtime(name), name)
            self.assertTrue(dr.excluded_from_product_inventory(name), name)

    def test_rule(self):
        for p in HARNESS+[H[:-1],'SERVER/CODINGHARNESS/x']:self.assertTrue(dr.not_shipped(p),p);self.assertTrue(dr.excluded_from_product_inventory(p),p)
        for p in RUNTIME:self.assertFalse(dr.not_shipped(p),p);self.assertFalse(dr.excluded_from_product_inventory(p),p)
        for p in rob.REPORTS:self.assertTrue(dr.not_shipped(p),p)

class Assembly(unittest.TestCase):
    """Same fixture (and copy/assemble helpers) as the R20 reports test, plus tracked harness files and runtime neighbours.
    Composition, not inheritance, so the reports test's own cases are not re-run on this wider fixture."""
    profile=rob.Assembly.profile
    assemble=rob.Assembly.assemble
    def setUp(self):
        rob.Assembly.setUp(self)
        for n in HARNESS+RUNTIME:
            f=self.source/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_text('synthetic '+n+'\n')
        g=lambda *a:subprocess.run(['git',*a],cwd=self.source,env=rob.ENV,check=True,capture_output=True)
        g('add','.');g('commit','-q','-m','synthetic harness')
        self.commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=self.source,text=True).strip()
        self.tree=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=self.source,text=True).strip()
        self.tracked=set(subprocess.check_output(['git','ls-files'],cwd=self.source,text=True).split())
        self.assertTrue(set(HARNESS)<=self.tracked,'fixture tracks the harness (kept in git)')
    def test_harness_never_reaches_the_copy_or_either_inventory_and_the_reporter_ships(self):
        minted=mint.product_hashes(self.source,self.commit)
        profile=self.profile(minted)
        verified=dr.verify_product_source(self.source,profile)
        self.assertEqual(verified,minted)
        self.assertEqual(set(verified),self.tracked-set(rob.REPORTS)-set(HARNESS)-set(rob.PACKAGING))
        destination,binding=self.assemble(profile)
        shipped=json.loads((destination/'product-source-inventory.json').read_text())
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        built=rob.inventory_paths(rows)
        self.assertEqual(harness_in(built),[]);self.assertEqual(harness_in(shipped),[]);self.assertEqual(harness_in(binding['sourceHashes']),[])
        self.assertFalse((destination/H).exists())
        self.assertEqual([p.name for p in destination.iterdir() if p.name.casefold()=='server'], ['server'])
        for n in RUNTIME:self.assertIn(n,built,n);self.assertIn(n,shipped,n)
        self.assertEqual((destination/'server/codingBuildTestReporter.mjs').read_text(),'synthetic server/codingBuildTestReporter.mjs\n')
    def test_negative_control_without_the_rule_the_harness_ships(self):
        # Both the historic source-archive exclusion and the public runtime policy cover this harness.
        with unittest.mock.patch.object(dr,'not_shipped',return_value=False), \
                unittest.mock.patch.object(dr,'build_only_member',return_value=False):
            destination,_=self.assemble(self.profile(mint.product_hashes(self.source,self.commit)))
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        self.assertEqual(harness_in(rob.inventory_paths(rows,'file')),sorted(HARNESS))
    def test_product_inventory_entry_under_the_harness_refuses(self):
        hashes=mint.product_hashes(self.source,self.commit);profile=self.profile(hashes)
        bad={**hashes,H+'harness.ts':dr.sha(self.source/(H+'harness.ts'))}
        with unittest.mock.patch.object(dr,'verify_product_source',return_value=bad),self.assertRaisesRegex(ValueError,'Not-shipped source in the product inventory'):
            self.assemble(profile)

class SourcePackage(unittest.TestCase):
    def test_package_source_leaves_the_harness_out_and_keeps_the_reporter(self):
        with tempfile.TemporaryDirectory(prefix='harness-out-') as d:
            work=Path(d);repo=work/'repo';shims=work/'bin';shims.mkdir()
            kept=['server/index.ts','scripts/package-source.sh',*RUNTIME]
            for rel in [H+'harness.ts',H+'fixtures/repairs.ts']+kept:
                p=repo/rel;p.parent.mkdir(parents=True,exist_ok=True);p.write_text('harness\n' if rel.startswith(H) else 'source\n')
            shutil.copy2(l7.SCRIPT,repo/'scripts/package-source.sh')
            for scanner in ('repository-privacy-gate.mjs', 'repository-privacy.mjs', 'repository-privacy-fixtures.json'):
                shutil.copy2(l7.SCRIPT.parent / scanner, repo / 'scripts' / scanner)
            for name,body in (('rsync',l7.RSYNC_SHIM),('zip',l7.ZIP_SHIM)):
                if shutil.which(name) is None:(shims/name).write_text(body);(shims/name).chmod(0o755)
            out=work/'out'/'source.zip'
            env=dict(os.environ,PATH=f'{shims}{os.pathsep}{os.environ.get("PATH","")}',TMPDIR=str(work))
            (repo/'.zeroos-source-package').write_text('{"sourcePackage":1}\n')
            r=subprocess.run(['/bin/sh',str(repo/'scripts/package-source.sh'),'--reviewed-snapshot',str(out)],env=env,capture_output=True,text=True,timeout=60)
            self.assertEqual(r.returncode,0,r.stderr)
            names={n for n in zipfile.ZipFile(out).namelist() if not n.endswith('/')}
            for rel in kept:self.assertIn('zeroOS/'+rel,names)
            self.assertEqual(sorted(n for n in names if '/server/codingHarness/' in n),[])

if __name__=='__main__':unittest.main()
