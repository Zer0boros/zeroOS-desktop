"""U28 FIX-B1 (lead binding spec 22:05 CET): the schema-3 production create step writes personal data FRESH at layout 2.

Synthetic homes only, real product writers and readers: the data root and Identity store come from the product's own
dataRoot.create and initializeIdentityStore (run through tsx); the layout is read back through content_layout.read_layout,
assert_selected_layout and identity_selection.select. Schema 2 stays byte-for-byte layout 1 (qualification.py :101, :134).
"""
import hashlib,json,os,shutil,subprocess,tempfile,unittest
from pathlib import Path
from unittest import mock
import content_layout as content
import identity_selection as ids
from login_binding import create as bind_login, expected_record
from native_installation import installation_lock
import qualification as q

REPO=Path(__file__).resolve().parents[1]
WORKSPACE='zeroos-qualification'
CREATE="""const [{create},{initializeIdentityStore}]=await Promise.all([import('./server/dataRoot.ts'),import('./server/identity.ts')]);
const fs=await import('node:fs/promises');const path=await import('node:path');const root=process.argv[1];
await create(root);for(const d of ['coding','continuity','deployment','knowledge','permissions'])await fs.mkdir(path.join(root,d),{recursive:true});
await initializeIdentityStore(path.join(root,'identity'));"""

def product_create(root):
    """The same steps qualification-setup.mjs runs between prepare and finish (dataRoot.create, service dirs, Identity)."""
    subprocess.run(['node','--import','tsx','--input-type=module','--eval',CREATE,str(root)],cwd=REPO,check=True,timeout=120,
                   env={**os.environ,'HOME':str(Path(root).parents[2])})

def tree(path):
    out={}
    for d,folders,files in os.walk(path):
        for n in folders+files:
            p=Path(d)/n;out[str(p.relative_to(path))]=None if p.is_dir() else p.read_bytes()
    return out

class Base(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory(prefix='u28-fresh-');self.addCleanup(t.cleanup);top=Path(t.name).resolve()
        self.home=top/'home';self.home.mkdir(mode=0o700);self.release=top/'release';self.release.mkdir()
        self.account={'uid':os.getuid(),'username':'synthetic','home':str(self.home)}
        canonical=self.home/'.zeroos';canonical.mkdir();(canonical/'config.json').write_text('canonical sentinel, never read')
        self.saved=(q._selected,ids._selected);self.addCleanup(self.restore);q._selected=None;ids._selected=None
    def restore(self):q._selected,ids._selected=self.saved
    def production(self,workspace=WORKSPACE):
        policy={'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':workspace}
        with installation_lock(self.home,os.getuid()):
            bind_login(expected_record(self.account,workspace))
        raw=json.dumps(policy).encode();(self.release/'identity-build.json').write_bytes(raw)
        (self.release/'backend-release.json').write_text(json.dumps({'identityPolicySha256':hashlib.sha256(raw).hexdigest()}))
    def qualification(self):
        self.account={**self.account,'username':'zeroos-qualification'}
        (self.release/'qualification-build.json').write_text(json.dumps({'schema':2,'account':'zeroos-qualification','uid':os.getuid(),'home':str(self.home)}))
    def canonical_untouched(self):self.assertEqual((self.home/'.zeroos/config.json').read_text(),'canonical sentinel, never read')
    def fresh(self):
        root=Path(q.prepare(self.release,account=self.account));product_create(root);return root,q.finish(self.release,account=self.account)

class FreshLayout2(Base):
    def test_a_schema3_fresh_create_is_layout2_bound_to_the_new_identity_store(self):
        self.production();self.assertEqual(q.plan(self.release,account=self.account)['layoutVersion'],2)
        root,record=self.fresh();self.assertEqual(record,{'schema':3,'workspace':WORKSPACE,'root':str(root),'configurationDirectory':str(self.home/WORKSPACE/'.zeroos'),'layoutVersion':2})
        store=json.loads((root/'identity/store.json').read_text())
        layout=content.read_layout(root,2);self.assertEqual((layout['storeId'],layout['epoch'],layout['partitions']),(store['storeId'],store['epoch'],[]))
        self.assertEqual(json.loads((root/'content-layout.json').read_text()),{'version':1,'kind':'zeroos-content-layout','layoutVersion':2,'storeId':store['storeId'],'revision':1,'partitions':[]})
        self.assertEqual(json.loads((root/'.zeroos-root.json').read_text())['layoutVersion'],2)
        self.assertEqual(json.loads((self.home/WORKSPACE/'.zeroos/config.json').read_text()),{'dataRoot':str(root),'layoutVersion':2})
        self.assertEqual(list((root/'personal').iterdir()),[]);self.assertFalse((self.home/WORKSPACE/'.zeroos/qualification.json').exists())
        with mock.patch.object(ids,'actual_account',return_value=self.account):selected=ids.select(self.release,account=self.account)
        self.assertEqual((selected['root'],selected['scope'],selected['workspace']),(str(root),'production',WORKSPACE))  # select runs assert_selected_layout(root,2)
        self.assertEqual(sorted(p.name for p in root.iterdir() if p.name.startswith('.zeroos-root.json')),['.zeroos-root.json'])
        self.canonical_untouched()
    def test_a_workspace_comes_from_identity_workspace(self):
        self.production('lab-fresh');root,_=self.fresh();self.assertEqual(root,self.home/'lab-fresh'/'data');self.assertFalse((self.home/WORKSPACE).exists())
        self.assertEqual(content.read_layout(root,2)['layoutVersion'],2);self.canonical_untouched()
    def test_b_schema2_is_byte_for_byte_layout1(self):
        self.qualification();parent=self.home/'zeroos-qualification'
        self.assertEqual(q.plan(self.release,account=self.account)['layoutVersion'],1)
        root=Path(q.prepare(self.release,account=self.account));product_create(root);record=q.finish(self.release,account=self.account)
        config=parent/'.zeroos'
        self.assertEqual((config/'config.json').read_bytes(),('{"dataRoot": '+json.dumps(str(root))+', "layoutVersion": 1}').encode())
        self.assertEqual((config/'qualification.json').read_bytes(),json.dumps(record).encode())
        self.assertEqual(content.read_layout(root,1),{'layoutVersion':1});self.assertFalse((root/'content-layout.json').exists());self.assertFalse((root/'personal').exists())
        self.assertEqual(q.select(self.release,account=self.account)['root'],str(root))
        self.assertEqual(json.loads((root/'.zeroos-root.json').read_text())['layoutVersion'],1)
    def test_c_existing_layout1_root_is_refused_and_unchanged(self):
        self.production();parent=self.home/WORKSPACE
        old=parent/'data';old.mkdir(parents=True);(parent/'.zeroos').mkdir();product_create(old)
        (parent/'.zeroos/config.json').write_text(json.dumps({'dataRoot':str(old),'layoutVersion':1}))
        before=tree(parent)
        with self.assertRaisesRegex(ValueError,'already exists; a fresh layout-2 setup never reuses or converts'):q.prepare(self.release,account=self.account)
        with self.assertRaises(ValueError):q.finish(self.release,account=self.account)
        self.assertEqual(tree(parent),before);self.assertEqual(content.read_layout(old,1),{'layoutVersion':1});self.canonical_untouched()
    def test_c_empty_or_linked_workspace_is_refused(self):
        self.production();(self.home/WORKSPACE).mkdir()
        with self.assertRaisesRegex(ValueError,'already exists'):q.prepare(self.release,account=self.account)
        self.assertEqual(list((self.home/WORKSPACE).iterdir()),[]);(self.home/WORKSPACE).rmdir();(self.home/WORKSPACE).symlink_to(self.home/'elsewhere')
        with self.assertRaisesRegex(ValueError,'already exists'):q.prepare(self.release,account=self.account)
        self.assertFalse((self.home/'elsewhere').exists())
    def finish_refuses(self,mutate,message):
        self.production();root=Path(q.prepare(self.release,account=self.account));product_create(root);mutate(root)
        before=tree(self.home/WORKSPACE)
        with self.assertRaisesRegex(ValueError,message):q.finish(self.release,account=self.account)
        self.assertEqual(tree(self.home/WORKSPACE),before)
    def test_non_empty_store_refuses_before_any_change(self):
        cases=[
            (lambda r:(r/'conversations/admin.json').write_text('{}'),'not empty \\(unexpected entry conversations/admin.json\\)'),
            (lambda r:(r/'personal').mkdir(),'layout-2 content already present'),
            (lambda r:(r/'content-layout.json').write_text('{}'),'unexpected entry content-layout.json'),
            (lambda r:(r/'notes').symlink_to(r/'coding'),'unexpected entry notes'),
            (lambda r:self.edit(r,lambda s:s['accounts'].append(dict(s['accounts'][0],id='second'))),'not the empty store'),
            (lambda r:self.edit(r,lambda s:s.update(revision=2)),'not the empty store'),
            (lambda r:self.edit(r,lambda s:s.update(remote={'version':1})),'not the empty store'),
            (lambda r:self.edit(r,lambda s:s['activity'].append(dict(s['activity'][0],kind='account-held'))),'not the empty store'),
            (lambda r:self.edit(r,lambda s:s['authRun'].update(generation=1)),'not the empty store'),
            (lambda r:self.evidence(r),'not the empty store'),
            (lambda r:(r.parent/'.zeroos/config.json').write_text('{}'),'configuration is not empty'),
            (lambda r:shutil.rmtree(r/'identity'),'Identity store is missing'),
        ]
        for mutate,message in cases:
            with self.subTest(message=message):
                shutil.rmtree(self.home/WORKSPACE,ignore_errors=True);self.finish_refuses(mutate,message)
    def edit(self,root,change):
        p=root/'identity/store.json';s=json.loads(p.read_text());change(s);p.write_text(json.dumps(s))
    def evidence(self,root):
        p=root/'identity/restore-promotion.json';v=json.loads(p.read_text());v.update(epoch=1,operationId='0'*8+'-0000-4000-8000-'+'0'*12);p.write_text(json.dumps(v))
    def test_rerun_after_success_refuses_and_changes_nothing(self):
        self.production();root,_=self.fresh();before=tree(self.home/WORKSPACE)
        with self.assertRaisesRegex(ValueError,'already exists'):q.prepare(self.release,account=self.account)
        with self.assertRaises(ValueError):q.finish(self.release,account=self.account)
        self.assertEqual(tree(self.home/WORKSPACE),before)
    def test_wrong_account_refuses(self):
        self.production()
        for field,value,message in [('uid',os.getuid()+1,'actual Mac login'),('username','other','confirm its setup'),
                                    ('home','/synthetic-other','confirm its setup')]:
            with self.assertRaisesRegex(ValueError,message):q.prepare(self.release,account={**self.account,field:value})
        self.assertFalse((self.home/WORKSPACE).exists())
    def test_linked_fresh_file_is_refused(self):
        # A link in place of a file the create step makes (.zeroos-root) is refused by the walk, before any reader.
        def link(r):
            (r.parent/'marker-copy').write_bytes((r/'.zeroos-root').read_bytes());(r/'.zeroos-root').unlink();(r/'.zeroos-root').symlink_to(r.parent/'marker-copy')
        self.finish_refuses(link,'unexpected entry \\.zeroos-root\\)')
    def test_preview_scope_is_not_the_production_path(self):
        policy={'schema':1,'mode':'production-required','scope':'preview','account':'synthetic','uid':os.getuid(),'home':str(self.home),'namespace':'zeroos-p2-preview-x'}
        raw=json.dumps(policy).encode();(self.release/'identity-build.json').write_bytes(raw)
        (self.release/'backend-release.json').write_text(json.dumps({'identityPolicySha256':hashlib.sha256(raw).hexdigest()}))
        self.assertIsNone(q.production_policy(self.release))
        for action in (q.plan,q.prepare):
            with self.assertRaisesRegex(ValueError,'explicitly bound qualification package'):action(self.release,account=self.account)
        with self.assertRaises(TypeError):q.finish(self.release,account=self.account)  # the unchanged schema-1/2 finish body (:98)
        self.assertFalse((self.home/WORKSPACE).exists())
    def test_plan_is_read_only(self):
        self.production();before=tree(self.home);q.plan(self.release,account=self.account);self.assertEqual(tree(self.home),before)
        with self.assertRaises(ValueError):q.plan(Path(self.release).parent/'missing-release',account=self.account)

if __name__=='__main__':unittest.main()
