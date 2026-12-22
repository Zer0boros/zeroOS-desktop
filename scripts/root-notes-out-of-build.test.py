"""Root working notes out of build (CR LOW on 7e50e32; same R20 OK, Coordinator 2026-11-17).

ZEROOS-DECISIONS.md and ZEROOS-STATE.md at the repo root hold a private home path. They stay in git but never reach a
release copy, its pinned product inventory, its runtime byte inventory or a source package. The rule is exact
repo-root paths, not prefixes: same-named files elsewhere and longer names still ship. The notes are synthetic tracked
files here (not on this base) with placeholder text only. Reuses the real copy loop and inventory functions through
reports-out-of-build.test.py's fixture. No toolchain, signing, network, services or installed data.
"""
import importlib.util,unittest.mock,json,os,shutil,subprocess,sys,tempfile,unittest,zipfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import desktop_release as dr
import release_profile_mint as mint
spec=importlib.util.spec_from_file_location('reports_out_of_build',HERE/'reports-out-of-build.test.py');rob=importlib.util.module_from_spec(spec);spec.loader.exec_module(rob)
review2=importlib.util.spec_from_file_location('review2_l7',HERE/'review2-l7-package-source.test.py');l7=importlib.util.module_from_spec(review2);review2.loader.exec_module(l7)

NOTES=['ZEROOS-DECISIONS.md','ZEROOS-STATE.md']
MARK='SYNTHETIC-ROOT-NOTE'
NEIGHBOURS=['docs/ZEROOS-STATE.md','server/ZEROOS-DECISIONS.md','ZEROOS-STATE.md.txt','ZEROOS-DECISIONS-OLD.md','README-ZEROOS-STATE.md']
def notes_in(paths):return sorted(p for p in paths if p.lower() in {n.lower() for n in NOTES})

class Predicate(unittest.TestCase):
    def test_exact_root_paths_only(self):
        for p in NOTES+['zeroos-state.md','ZeroOS-Decisions.md']:self.assertTrue(dr.not_shipped(p),p);self.assertTrue(dr.excluded_from_product_inventory(p),p)
        for p in NEIGHBOURS:self.assertFalse(dr.not_shipped(p),p);self.assertFalse(dr.excluded_from_product_inventory(p),p)
        for p in rob.REPORTS:self.assertTrue(dr.not_shipped(p),p)

class Assembly(unittest.TestCase):
    profile=rob.Assembly.profile
    assemble=rob.Assembly.assemble
    def setUp(self):
        rob.Assembly.setUp(self)
        for n in NOTES+NEIGHBOURS:
            f=self.source/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_text((MARK if n in NOTES else 'synthetic')+' '+n+'\n')
        g=lambda *a:subprocess.run(['git',*a],cwd=self.source,env=rob.ENV,check=True,capture_output=True)
        g('add','.');g('commit','-q','-m','synthetic root notes')
        self.commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=self.source,text=True).strip()
        self.tree=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=self.source,text=True).strip()
        self.tracked=set(subprocess.check_output(['git','ls-files'],cwd=self.source,text=True).split())
        self.assertTrue(set(NOTES)<=self.tracked,'fixture tracks the notes (kept in git)')
    def test_notes_never_reach_the_copy_or_either_inventory_and_neighbours_ship(self):
        minted=mint.product_hashes(self.source,self.commit)
        self.assertEqual(notes_in(minted),[],'pinned product file list')
        profile=self.profile(minted)
        verified=dr.verify_product_source(self.source,profile)
        self.assertEqual(verified,minted)
        self.assertEqual(set(verified),self.tracked-set(rob.REPORTS)-set(NOTES)-set(rob.PACKAGING))
        destination,binding=self.assemble(profile)
        shipped=json.loads((destination/'product-source-inventory.json').read_text())
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        built=rob.inventory_paths(rows)
        self.assertEqual(notes_in(built),[]);self.assertEqual(notes_in(shipped),[]);self.assertEqual(notes_in(binding['sourceHashes']),[])
        for n in NOTES:self.assertFalse((destination/n).exists(),n)
        for p in destination.rglob('*'):
            if p.is_file():self.assertNotIn(MARK.encode(),p.read_bytes(),str(p.relative_to(destination)))
        for n in NEIGHBOURS:self.assertIn(n,built,n);self.assertIn(n,shipped,n)
    def test_negative_control_without_the_rule_the_notes_ship(self):
        with unittest.mock.patch.object(dr,'not_shipped',return_value=False):
            destination,_=self.assemble(self.profile(mint.product_hashes(self.source,self.commit)))
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        self.assertEqual(notes_in(rob.inventory_paths(rows,'file')),sorted(NOTES))
    def test_product_inventory_entry_for_a_note_refuses(self):
        hashes=mint.product_hashes(self.source,self.commit);profile=self.profile(hashes)
        bad={**hashes,'ZEROOS-STATE.md':dr.sha(self.source/'ZEROOS-STATE.md')}
        with unittest.mock.patch.object(dr,'verify_product_source',return_value=bad),self.assertRaisesRegex(ValueError,'Not-shipped source in the product inventory'):
            self.assemble(profile)

class SourcePackage(unittest.TestCase):
    def test_package_source_leaves_the_root_notes_out_and_keeps_neighbours(self):
        with tempfile.TemporaryDirectory(prefix='root-notes-out-') as d:
            work=Path(d);repo=work/'repo';shims=work/'bin';shims.mkdir()
            kept=['server/index.ts','scripts/package-source.sh']+NEIGHBOURS
            for rel in NOTES+kept:
                p=repo/rel;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(MARK+'\n' if rel in NOTES else 'source\n')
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
            z=zipfile.ZipFile(out);names={n for n in z.namelist() if not n.endswith('/')}
            for rel in kept:self.assertIn('zeroOS/'+rel,names)
            for rel in NOTES:self.assertNotIn('zeroOS/'+rel,names)
            for n in names:self.assertNotIn(MARK.encode(),z.read(n),n)

if __name__=='__main__':unittest.main()
