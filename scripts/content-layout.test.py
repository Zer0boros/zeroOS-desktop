"""Disposable metadata-reader vectors. Owning content/Identity parsing is Node's job."""
import copy,json,tempfile,unittest,uuid
from pathlib import Path
from content_layout import read_layout,assert_selected_layout

class ContentLayoutTests(unittest.TestCase):
    def setUp(self):
        # Owner ruling 21: a fresh install has no content foundation slot; partitions are registered people only.
        self.temp=tempfile.TemporaryDirectory(prefix='content-layout-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();(self.root/'personal').mkdir();(self.root/'identity').mkdir()
        self.store={'schemaVersion':2,'kind':'zeroos-identity','storeId':str(uuid.uuid4()),'epoch':1}
        self.descriptor={'version':1,'kind':'zeroos-content-layout','layoutVersion':2,'storeId':self.store['storeId'],'revision':1,'partitions':[]}
        self.write('.zeroos-root.json',{'product':'zeroOS','layoutVersion':2,'createdAt':'2026-10-25T00:00:00Z'})
        (self.root/'.zeroos-root').write_bytes(b'');self.write('identity/store.json',self.store)
        self.write('content-layout.json',self.descriptor)
    def registered(self):
        pid=str(uuid.uuid4());person='person_'+'a'*32;admin=chr(115)+'tud'+'io'
        self.part={'principal':person,'relativePath':'personal/'+pid,'partitionId':pid,'profile':'personal-text-projects-v1'}
        self.personal=self.root/'personal'/pid;self.personal.mkdir()
        self.store=dict(self.store,schemaVersion=4,accounts=[{'id':admin},{'id':person,'template':'User','displayName':'Synthetic','lifecycle':'active','reason':None,'hold':None,'revision':1,'partitionId':pid,'remote':{}}])
        self.descriptor=dict(self.descriptor,version=2,partitions=[self.part])
        self.write('identity/store.json',self.store);self.write('content-layout.json',self.descriptor)
        self.write('personal/'+pid+'/partition.json',{'version':2,'kind':'zeroos-content-partition','principal':person,'storeId':self.store['storeId'],'partitionId':pid})
    def write(self,n,v):(self.root/n).write_text(json.dumps(v))
    def test_coherent_metadata_only(self):
        self.assertEqual(read_layout(self.root,2)['partitions'],[])
        self.assertNotIn('partitionId',read_layout(self.root,2))
        with self.assertRaises(ValueError):assert_selected_layout(self.root,1)
    def test_fresh_install_refuses_a_foundation_slot(self):
        # Owner ruling 21: the removed slot shape (any partition before the registered-people foundation) is refused.
        legacy='-'.join(['owner','personal']);pid=str(uuid.uuid4());(self.root/'personal'/legacy).mkdir()
        self.write('personal/'+legacy+'/partition.json',{'version':1,'kind':'zeroos-content-partition','principal':legacy,'storeId':self.store['storeId'],'partitionId':pid})
        self.write('content-layout.json',dict(self.descriptor,partitions=[{'principal':legacy,'relativePath':'personal/'+legacy,'partitionId':pid,'profile':'personal-text-projects-v1'}]))
        with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_registered_partition_reads(self):
        self.registered();self.assertEqual(read_layout(self.root,2)['partitions'],[self.part])
    def test_remote_identity_v3_header_supported_but_unknown_version_refused(self):
        self.write('identity/store.json',dict(self.store,schemaVersion=3))
        self.assertEqual(read_layout(self.root,2)['storeId'],self.store['storeId'])
        self.write('identity/store.json',dict(self.store,schemaVersion=4))
        with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_closed_descriptor(self):
        for key,value in [('version',True),('revision',True),('layoutVersion',True),('storeId','other'),('unknown',1)]:
            with self.subTest(key=key):
                v=copy.deepcopy(self.descriptor);v[key]=value;self.write('content-layout.json',v)
                with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_closed_partition(self):
        self.registered()
        for key,value in [('relativePath','../outside'),('profile','future'),('principal','test-personal-1'),('partitionId','invalid')]:
            with self.subTest(key=key):
                v=copy.deepcopy(self.descriptor);v['partitions'][0][key]=value;self.write('content-layout.json',v)
                with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_pending_marker(self):
        for n in ['.zeroos-layout-incomplete.json','.zeroos-relocation-incomplete.json']:
            self.write(n,{})
            with self.assertRaises(ValueError):read_layout(self.root,2)
            (self.root/n).unlink()
    def test_missing_and_linked_manifest(self):
        self.registered()
        p=self.personal/'partition.json';p.rename(self.personal/'retained')
        with self.assertRaises(OSError):read_layout(self.root,2)
        p.symlink_to(self.personal/'retained')
        with self.assertRaises(OSError):read_layout(self.root,2)
    def test_parent_symlink(self):
        p=self.root/'personal';p.rename(self.root/'retained');p.symlink_to(self.root/'retained')
        with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_undeclared_partition(self):
        (self.root/'personal/other').mkdir()
        with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_manifest_bool_version(self):
        self.registered()
        p=self.personal/'partition.json';v=json.loads(p.read_text());v['version']=True;p.write_text(json.dumps(v))
        with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_identity_header(self):
        for key,value in [('schemaVersion',True),('epoch',True),('epoch',-1),('storeId','wrong')]:
            v=dict(self.store);v[key]=value;self.write('identity/store.json',v)
            with self.assertRaises(ValueError):read_layout(self.root,2)
    def test_bad_creation_time(self):
        self.write('.zeroos-root.json',{'product':'zeroOS','layoutVersion':2,'createdAt':'invalid'})
        with self.assertRaises(ValueError):read_layout(self.root,2)

if __name__=='__main__':unittest.main()
