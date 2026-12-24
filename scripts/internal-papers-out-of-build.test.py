"""Internal papers out of the installer (206; Owner L301, 8 Dec 2026: 206 may go public, so the internal papers come
out of the installer).

The AI working rules, review hand-overs, working notes and patches at the repo root, the incident records
(docs/INCIDENTS.md and docs/incidents/) and the architecture gate papers (docs/architecture-gates/) stay in git and in a
package-source.sh source package (review exports keep the incident history), but never reach a release copy, its pinned
product inventory or its runtime byte inventory. User-facing docs, notices, README, CHANGELOG and the security
invariants still ship. Exact repo-root paths and anchored folders, case-insensitive like not_shipped. Reuses the real
copy loop and inventory functions through reports-out-of-build.test.py's fixture. No toolchain, signing, network,
services or installed data.
"""
import importlib.util,json,subprocess,sys,unittest,unittest.mock
from pathlib import Path
HERE=Path(__file__).resolve().parent;ROOT=HERE.parent
sys.path.insert(0,str(HERE))
import desktop_release as dr
import release_profile_mint as mint
spec=importlib.util.spec_from_file_location('reports_out_of_build',HERE/'reports-out-of-build.test.py');rob=importlib.util.module_from_spec(spec);spec.loader.exec_module(rob)

ROOT_PAPERS=['AGENTS.md','A6-STOP-CODES.md','CR-HANDOFF.md','SERVER-AUTOSAVE-REMOVAL.md',
             'UIP-ConversationWorkspace.patch','UIP-ConversationWorkspace.d994e46.patch','docs/INCIDENTS.md',
             'docs/PRODUCT-BLUEPRINT.md','docs/architecture-change-gate.md']
FOLDERS=['docs/incidents/','docs/architecture-gates/']
MARK='SYNTHETIC-INTERNAL-PAPER'
PAPERS=ROOT_PAPERS+['docs/incidents/ongoing/X-01.md','docs/incidents/fixed/Y-02.md','docs/incidents/legacy.md',
                    'docs/architecture-gates/2026-12-08-synthetic.md']
# Same-named or similar files elsewhere still ship: a ZER0 project's AGENTS.md is a product input, not ours.
NEIGHBOURS=['LICENSE','README.md','CHANGELOG.md','THIRD-PARTY-NOTICES.md','docs/CONNECT-AN-IPHONE.md','docs/security/INVARIANTS.md',
            'docs/PRODUCT-BLUEPRINT.md.txt','docs/nested/architecture-change-gate.md','docs/third-party/python-runtime/README.md',
            'docs/third-party/node-24.19.0/LICENSE',
            'docs/third-party/libarchive-3.8.9/COPYING',
            'docs/third-party/libarchive-3.8.9/COMPONENTS.txt',
            'server/AGENTS.md','native/zer0/AGENTS.md','docs/AGENTS.md','AGENTS.md.txt','docs/incidents-index.md',
            'server/docs/incidents/a.md','docs/architecture-gates-notes.md','src/zer0/CR-HANDOFF.md',
            'server/codingProjectInstructions.ts','server/knowledge.ts']
def papers_in(paths):return sorted(p for p in paths if dr.internal_paper(p))

class Predicate(unittest.TestCase):
    def test_tuples_are_equality_pinned(self):
        self.assertEqual(dr.INTERNAL_PAPER_PATHS,tuple(ROOT_PAPERS))
        self.assertEqual(dr.INTERNAL_PAPER_FOLDERS,tuple(FOLDERS))
    def test_papers_out_of_runtime_and_product_but_kept_for_source_packages(self):
        for p in PAPERS+['agents.md','cr-handoff.MD','DOCS/INCIDENTS/x.md','docs/Architecture-Gates/a.md',
                         'docs/incidents','AGENTS.md/inner.md','DOCS/PRODUCT-blueprint.md',
                         'Docs/Architecture-Change-Gate.md/inner.md']:
            self.assertTrue(dr.internal_paper(p),p)
            self.assertTrue(dr.excluded_from_runtime(p),p);self.assertTrue(dr.excluded_from_product_inventory(p),p)
            self.assertTrue(dr.excluded_from_runtime(p,source_helper_only=False),p)
            self.assertFalse(dr.not_shipped(p),p+' stays in a package-source.sh source package')
        for p in NEIGHBOURS:
            self.assertFalse(dr.internal_paper(p),p)
            self.assertFalse(dr.excluded_from_runtime(p),p);self.assertFalse(dr.excluded_from_product_inventory(p),p)

class RealTree(unittest.TestCase):
    def setUp(self):
        try:self.files=[f for f in subprocess.check_output(['git','ls-files','-z'],cwd=ROOT).decode().split('\0') if f]
        except (OSError,subprocess.CalledProcessError) as e:self.skipTest(f'git ls-files unavailable: {e}')
    def test_every_listed_paper_is_real_and_the_folders_hold_papers(self):
        for p in ROOT_PAPERS:self.assertIn(p,self.files,p+' is tracked (a stale entry fails)')
        for folder in FOLDERS:self.assertTrue(any(f.startswith(folder) for f in self.files),folder)
        hits=set(papers_in(self.files))
        self.assertEqual(hits,set(ROOT_PAPERS)|{f for f in self.files if f.startswith(tuple(FOLDERS))})
        for f in hits:self.assertTrue(f.startswith('docs/') or '/' not in f,f+' is a paper, not runtime')
    def test_no_runtime_file_opens_a_paper(self):
        # Runtime code may name a gate in a comment; it must never read a paper from the installed release.
        # Project Knowledge (server/knowledge.ts) is the one reader of docs/INCIDENTS.md: on an installed release its first
        # sync already stops at docs/security/THREAT-MODEL-v0.1.md, which is not in the repository (asked of the Owner).
        allowed={'scripts/desktop_release.py','server/knowledge.ts','server/knowledgeIncidentSources.ts'}  # the rule itself; the reader
        for f in self.files:
            if f in allowed or dr.excluded_from_runtime(f) or not f.endswith(('.ts','.tsx','.py','.mjs','.js','.swift')):continue
            text=(ROOT/f).read_text(errors='replace')
            for line in text.splitlines():
                code=line.split('//',1)[0].split('#',1)[0].strip()
                if code.startswith(('*','/*','"""','Gate ','See ','changes the')):continue
                for name in ROOT_PAPERS[1:]+['docs/incidents','docs/architecture-gates']:
                    self.assertNotIn(name,code,f'{f}: {line.strip()[:120]}')

class Assembly(unittest.TestCase):
    profile=rob.Assembly.profile
    assemble=rob.Assembly.assemble
    def setUp(self):
        rob.Assembly.create_tracked_source(self,rob.PRODUCT+rob.PACKAGING+PAPERS+NEIGHBOURS)
        for n in PAPERS:(self.source/n).write_text(MARK+' '+n+'\n')
        g=lambda *a:subprocess.run(['git',*a],cwd=self.source,env=rob.ENV,check=True,capture_output=True)
        g('add','.');g('commit','-q','-m','synthetic papers')
        self.commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=self.source,text=True).strip()
        self.tree=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=self.source,text=True).strip()
        self.assertTrue(set(PAPERS)<=self.tracked,'fixture tracks the papers (kept in git)')
    def test_papers_never_reach_the_copy_or_either_inventory_and_neighbours_ship(self):
        minted=mint.product_hashes(self.source,self.commit)
        self.assertEqual(papers_in(minted),[])
        profile=self.profile(minted)
        self.assertEqual(dr.verify_product_source(self.source,profile),minted)
        destination,binding=self.assemble(profile)
        shipped=json.loads((destination/'product-source-inventory.json').read_text())
        built=rob.inventory_paths(dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files'])
        self.assertEqual(papers_in(built),[]);self.assertEqual(papers_in(shipped),[]);self.assertEqual(papers_in(binding['sourceHashes']),[])
        for p in destination.rglob('*'):
            if p.is_file():self.assertNotIn(MARK.encode(),p.read_bytes(),str(p.relative_to(destination)))
        for n in NEIGHBOURS:self.assertIn(n,built,n);self.assertIn(n,shipped,n)
    def test_negative_control_without_the_rule_the_papers_ship(self):
        with unittest.mock.patch.object(dr,'internal_paper',return_value=False):
            destination,_=self.assemble(self.profile(mint.product_hashes(self.source,self.commit)))
        rows=dr.write_release_inventory(destination,self.base/'pair/release-inventory.json')['files']
        self.assertEqual(papers_in(rob.inventory_paths(rows,'file')),sorted(PAPERS))

if __name__=='__main__':unittest.main()
