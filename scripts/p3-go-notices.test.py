"""Reports out of build (69183), notices guard: the P3 Go dependency licence notices keep a shipped home outside docs/reports.
Read committed Git blobs, or the shipped files of an extracted source package."""
import hashlib,json,pathlib,runpy,subprocess,sys,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import desktop_release as dr
SHIPPED='docs/third-party/p3-go/dependency-notices/'
EVIDENCE='docs/reports/engineering/2026-11-29-ts-2026-013-p3-rebuild/evidence/dependency-notices/'
GO_LICENSE='Go1.27.4-LICENSE'  # TS-2026-013 rebuild: Go 1.27.4 toolchain, Tailscale v1.104.7
def in_git():
    # An extracted source package has no .git. Read the shipped files from disk instead of failing.
    meta=ROOT/'.git'
    if meta.is_symlink():raise ValueError('redirected Git metadata')
    if meta.exists():return True
    marker=ROOT/'.zeroos-source-package'
    if marker.is_symlink() or not marker.is_file() or marker.read_bytes()!=b'{"sourcePackage":1}\n':
        raise ValueError('expected a checkout or extracted zeroOS source package')
    return False
def tracked(prefix):
    rows={}
    if in_git():
        out=subprocess.check_output(['git','ls-tree','-r','HEAD','--',prefix],cwd=ROOT,text=True)
        for line in out.splitlines():
            meta,path=line.split('\t',1);mode,kind,blob=meta.split();rows[path[len(prefix):]]=(mode,blob)
        return rows
    base=ROOT
    for part in pathlib.Path(prefix).parts:
        base=base/part
        if base.is_symlink():raise ValueError('redirected notice directory')
    if not base.is_dir():return rows
    for path in sorted(base.rglob('*')):
        if path.is_symlink():raise ValueError('unexpected notice link')
        if path.is_dir():continue
        if not path.is_file():raise ValueError('unexpected notice entry')
        rel=path.relative_to(base).as_posix()
        mode='100755' if path.stat().st_mode & 0o111 else '100644'
        rows[rel]=(mode,str(path))
    return rows
def blob(oid):
    if in_git():return subprocess.check_output(['git','cat-file','blob',oid],cwd=ROOT)
    return pathlib.Path(oid).read_bytes()
class P3GoNoticesTests(unittest.TestCase):
    def test_shipped_copy_is_complete_and_matches_its_inventory(self):
        shipped=tracked(SHIPPED)
        self.assertIn(GO_LICENSE,shipped);self.assertIn('inventory.json',shipped)
        inv=json.loads(blob(shipped['inventory.json'][1]))
        self.assertEqual(inv['kind'],'selected-package-ancestor-notices')
        self.assertEqual(hashlib.sha256(blob(shipped[GO_LICENSE][1])).hexdigest(),inv['go_license_sha256'])
        listed=set()
        for module,record in inv['modules'].items():
            for f in record['files']:
                rel=f"{module}@{record['version']}/{f['path']}";listed.add(rel)
                self.assertIn(rel,shipped,'notice missing from the shipped copy: '+rel)
                self.assertEqual(hashlib.sha256(blob(shipped[rel][1])).hexdigest(),f['sha256'],rel)
        self.assertEqual(set(shipped),listed|{GO_LICENSE,'inventory.json'},'no unlisted file in the shipped notices')
        self.assertTrue(all(mode=='100644' for mode,_ in shipped.values()))
    def test_shipped_copy_is_byte_identical_to_the_evidence_record_while_it_is_in_git(self):
        evidence=tracked(EVIDENCE)
        if not evidence:self.skipTest('evidence record not in this checkout')
        self.assertEqual(tracked(SHIPPED),evidence)
    def test_shipped_copy_is_shipped_and_the_evidence_copy_is_not(self):
        for rel in tracked(SHIPPED):
            self.assertFalse(dr.not_shipped(SHIPPED+rel));self.assertFalse(dr.excluded_from_product_inventory(SHIPPED+rel))
        for rel in tracked(EVIDENCE):self.assertTrue(dr.not_shipped(EVIDENCE+rel))

    def test_assembled_notice_bytes_and_nearby_go_tests(self):
        rules = runpy.run_path(str(ROOT/'scripts/reports-out-of-build.test.py'))
        assembly = rules['Assembly']()
        self.addCleanup(assembly.doCleanups)
        expected = {SHIPPED+name: blob(oid) for name, (_, oid) in tracked(SHIPPED).items()}
        notice = SHIPPED+'tailscale.com@v1.104.7/license_test.go'
        controls = [notice.replace('v1.104.7','v1.104.0'), notice.replace('license_test','ordinary_test'),
                    'native/p3-sidecar/license_test.go', 'docs/reports/'+notice]
        assembly.create_tracked_source(rules['PRODUCT']+rules['PACKAGING']+list(expected)+controls)
        for name, data in expected.items():
            (assembly.source/name).write_bytes(data)
            # Reproduce tracked notice permissions even under a private test umask.
            (assembly.source/name).chmod(0o644)
        subprocess.run(['git','commit','-qam','Exact supplier notice fixture'], cwd=assembly.source,
                       env=rules['ENV'], check=True)
        assembly.commit = subprocess.check_output(['git','rev-parse','HEAD'], cwd=assembly.source, text=True).strip()
        assembly.tree = subprocess.check_output(['git','rev-parse','HEAD^{tree}'], cwd=assembly.source, text=True).strip()
        hashes = rules['mint'].product_hashes(assembly.source, assembly.commit)
        destination, binding = assembly.assemble(assembly.profile(hashes))
        rows = {row['path']:row for row in dr.write_release_inventory(destination,assembly.base/'inventory.json')['files']}
        for name, data in expected.items():
            self.assertEqual((destination/name).read_bytes(), data, name)
            digest = hashlib.sha256(data).hexdigest()
            self.assertEqual(rows[name]['sha256'], digest, name)
            self.assertEqual(rows[name]['mode'], 0o644, name)
            for index in (hashes, binding['productSourceHashes'], binding['sourceHashes']):
                self.assertEqual(index[name], digest, name)
        from installer_public_signing import require_runtime_members, SigningTrustError
        # The incoming release verifies the measured row. Name-only contexts such as the issuer still reject it.
        require_runtime_members(rows, rows=rows)
        with self.assertRaises(SigningTrustError):
            require_runtime_members([notice])
        for changed in ({'sha256':'0'*64}, {'mode':0o755}, {'type':'symlink'}, {'bytes':0}, {'bytes':3429.0}):
            with self.subTest(changed=changed), self.assertRaises(SigningTrustError):
                require_runtime_members([notice], rows={notice:{**rows[notice], **changed}})
        for name in controls:
            self.assertFalse((destination/name).exists(), name)
            self.assertNotIn(name, rows)
            self.assertNotIn(name, hashes)

    def test_a_changed_notice_at_its_expected_path_cannot_enter_the_copy(self):
        rules = runpy.run_path(str(ROOT/'scripts/reports-out-of-build.test.py'))
        assembly = rules['Assembly']()
        self.addCleanup(assembly.doCleanups)
        path = SHIPPED+'tailscale.com@v1.104.7/license_test.go'
        assembly.create_tracked_source(rules['PRODUCT']+rules['PACKAGING']+[path])
        # The fixture commits ordinary substitute text. A valid new product inventory cannot approve those bytes.
        hashes = rules['mint'].product_hashes(assembly.source, assembly.commit)
        with self.assertRaisesRegex(ValueError, 'differs from the pinned documentation'):
            assembly.assemble(assembly.profile(hashes))
        self.assertFalse((assembly.base/'pair/releases/public-assembly'/path).exists())

    def test_set_aside_exemption_still_covers_every_shipped_notice(self):
        # The installer set-aside exempts a path only under a docs/**/dependency-notices/ component (REPORTS-OUT-OF-BUILD plan §1).
        for rel in tracked(SHIPPED):
            parts=(SHIPPED+rel).split('/')
            self.assertTrue('dependency-notices' in parts and 'docs' in parts[:parts.index('dependency-notices')],rel)
if __name__=='__main__':unittest.main()
