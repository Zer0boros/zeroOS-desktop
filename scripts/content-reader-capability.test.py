"""Read-only package capability checks on disposable source-only fixtures."""
import hashlib,json,os,shutil,tempfile,unittest
from pathlib import Path
import content_layout as c
LEGACY_CONTRACT_SHA='02123b1575c0636a9569ca909df2b9855a4472750b8f3d1c80fd8f568f0ad85d'
def legacy_metadata(root):
 contract=json.loads((root/'shared/contracts/contentLayout.json').read_bytes())
 contract['version']=1;contract.pop('inventoryVersion');contract.pop('lazyLocalStores');contract.pop('personalConversationBytes')
 for name in ('shared/contracts/personalReply.ts','server/personalChatEdit.ts','server/personalLibrary.ts','shared/contracts/personalLibrary.ts','server/personalMemory.ts','shared/contracts/personalMemory.ts',
              'server/personalJsonFile.ts','server/personalBioVault.ts','shared/contracts/personalBioVault.ts','shared/contracts/weight.ts',
              'server/personalImagine.ts','shared/contracts/personalImagine.ts','server/imagePrompt.ts','scripts/personal_imagine_content.py',
              'server/identityMobileInvitations.ts','server/identityMobileApprovals.ts','server/identityMobileRecords.ts','server/p3MobileProtocol.ts','server/p3HttpProtocol.ts','shared/contracts/p3Mobile.ts','shared/contracts/p3Http.ts',
              'server/deviceKeyCrypto.ts','server/identityFormat.ts','server/identityBrowserProof.ts','shared/contracts/identityProof.ts','server/enrolledAuthority.ts'):
  contract['readerFiles'].remove(name)
 raw=(json.dumps(contract,indent=2)+'\n').encode()
 if hashlib.sha256(raw).hexdigest()!=LEGACY_CONTRACT_SHA:raise AssertionError('Legacy fixture must reproduce the exact historical pinned contract')
 (root/'shared/contracts/contentLayout.json').write_bytes(raw)
 capability=json.loads((root/'content-layout-capabilities.json').read_bytes())
 capability['version']=1;capability.pop('inventoryVersions');capability['backupSchemas']=[2,3]
 (root/'content-layout-capabilities.json').write_text(json.dumps(capability,indent=2)+'\n')

class CapabilityTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name).resolve()
  for name in [*c.CONTRACT['readerFiles'],'content-layout-capabilities.json']:
   target=self.root/name;target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(c.BASE/name,target)
 def test_exact_source_fingerprint_and_source_drift(self):
  original=c.reader_capability(c.BASE);self.assertEqual(c.reader_capability(self.root),original)
  with (self.root/'server/projects.ts').open('a') as out:out.write('\n// changed reader\n')
  self.assertNotEqual(c.reader_capability(self.root)['readerFingerprint'],original['readerFingerprint'])
 def test_missing_unknown_boolean_and_linked_metadata_refuse(self):
  p=self.root/'content-layout-capabilities.json';raw=p.read_bytes()
  for change in [lambda v:v.update(version=True),lambda v:v.update(profiles=['anything']),lambda v:v.update(extra=True)]:
   v=json.loads(raw);change(v);p.write_text(json.dumps(v))
   with self.assertRaises(ValueError):c.reader_capability(self.root)
  p.unlink()
  with self.assertRaises(OSError):c.reader_capability(self.root)
  other=self.root/'other';other.write_bytes(raw);p.symlink_to(other)
  with self.assertRaises(OSError):c.reader_capability(self.root)
 def test_reader_cannot_select_an_unlisted_owner(self):
  p=self.root/'shared/contracts/contentLayout.json';v=json.loads(p.read_text());v['readerFiles']=[];p.write_text(json.dumps(v))
  with self.assertRaises(ValueError):c.reader_capability(self.root)
 def test_exact_legacy_contract_is_recognized_and_fingerprints_target_owners(self):
  legacy_metadata(self.root)
  result=c.reader_capability(self.root)
  contract=json.loads((self.root/'shared/contracts/contentLayout.json').read_bytes())
  rows=[[name,hashlib.sha256((self.root/name).read_bytes()).hexdigest()] for name in contract['readerFiles']]
  self.assertEqual(result['readerFingerprint'],hashlib.sha256(json.dumps(rows,separators=(',',':'),ensure_ascii=False).encode()).hexdigest())
  self.assertEqual(result['capabilitySha256'],'91ee43f2c49ced22ee878cb51945ebdcaf4ab236c2815ccc1ae00bd59d977d43')
 def test_pinned_contract_and_capability_pairs_cannot_be_mixed_or_forged(self):
  contract=self.root/'shared/contracts/contentLayout.json';capability=self.root/'content-layout-capabilities.json'
  current_contract=contract.read_bytes();current_capability=capability.read_bytes();legacy_metadata(self.root)
  old_contract=contract.read_bytes();old_capability=capability.read_bytes()
  for contract_bytes,capability_bytes in [(current_contract,old_capability),(old_contract,current_capability),(old_contract+b' ',old_capability)]:
   contract.write_bytes(contract_bytes);capability.write_bytes(capability_bytes)
   with self.assertRaises(ValueError):c.reader_capability(self.root)
  contract.write_bytes(old_contract)
  for change in [lambda v:v.update(version=True),lambda v:v.update(backupSchemas=[2,3,4]),lambda v:v.update(extra=True)]:
   value=json.loads(old_capability);change(value);capability.write_text(json.dumps(value))
   with self.assertRaises(ValueError):c.reader_capability(self.root)
 def test_recognized_contract_still_requires_regular_unlinked_custody(self):
  legacy_metadata(self.root);contract=self.root/'shared/contracts/contentLayout.json';raw=contract.read_bytes();other=self.root/'other-contract';other.write_bytes(raw);contract.unlink()
  contract.symlink_to(other)
  with self.assertRaises(OSError):c.reader_capability(self.root)
  contract.unlink();os.link(other,contract)
  with self.assertRaises(ValueError):c.reader_capability(self.root)
class DoctorCapabilityTests(unittest.TestCase):
 def test_inventory_verified_content_capability_and_refusal(self):
  # The historical installed contract is not rewritten. This seam supplies only
  # its accepted anchor; immutable runtime and capability parsing remain real.
  import importlib.util
  from unittest.mock import patch
  spec=importlib.util.spec_from_file_location('doctor_fixture',c.BASE/'scripts/zeroos-doctor.test.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
  fixture=module.DoctorTests('test_valid_anchored_inventory_and_internal_links');fixture.setUp();self.addCleanup(fixture.doCleanups)
  for name in [*c.CONTRACT['readerFiles'],'content-layout-capabilities.json']:
   target=fixture.runtime/name;target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(c.BASE/name,target)
  def inspect():
   fixture.seal_fixture()
   anchor={'releaseID':module.RELEASE,'runtimeInventorySha256':fixture.contract['anchors']['runtimeInventorySha256']}
   with patch.object(fixture.doctor.environment_contract,'validate_contract',return_value=anchor):return fixture.inspect()
  result=inspect();self.assertEqual(result['status'],'PASS',result);self.assertEqual(result['contentReader'],c.reader_capability(c.BASE))
  legacy_metadata(fixture.runtime)
  result=inspect();self.assertEqual(result['status'],'PASS',result);self.assertEqual(result['contentReader'],c.reader_capability(fixture.runtime))
  (fixture.runtime/'content-layout-capabilities.json').write_text('{}')
  result=inspect();self.assertNotEqual(result['status'],'PASS',result)
if __name__=='__main__':unittest.main()
