# RB3 phone FROZEN v3 (audit AUDIT-RB3-PHONE-PROD-RECHECK-e6ff190 N-R2; the lead's call, AppArchitect): identity.workspace never names
# a folder the Owner's home already uses (case-insensitive, APFS), nor any dot-prefixed name. Selection, minter and installer.
# Pure validation; no file, git or home is touched (the minter refuses before resolving its source).
# 206 fix 8 (gate 2026-12-08-206-data-folder-name): the one exception is the data folder ZeroOS, in exactly that spelling.
import os,sys,unittest
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import identity_selection as ids,release_profile_mint as rpm,native_installation as ni
RESERVED=['zeroos','ZEROOS','zeroOS','ZeroOs','Library','library','Applications','Desktop','Documents','Downloads','Movies','Music','Pictures','Public','Sites','.Trash','.trash']
OTHER_BAD=['.zeroos','.x','..','../x','a/b','','zeroos-p2-preview-x','ZeroOS-P2-Preview-x','x'*65,'name\n',7,None]
GOOD=['ZeroOS','zeroos-qualification','zeroos-home','Work_2','a','ZeroOS2','LibraryX']
def policy(w):return {'schema':1,'mode':'production-required','scope':'production','account':'synthetic','uid':501,'home':'/synthetic-home','namespace':None,'workspace':w}
def profile(w):return {'schema':3,'identity':policy(w)}
class ReservedWorkspaceTests(unittest.TestCase):
    def test_reserved_set(self):
        self.assertEqual(ids.RESERVED_WORKSPACES,frozenset({'zeroos','library','applications','desktop','documents','downloads','movies','music','pictures','public','sites','.trash'}))
    def test_selection_refuses_reserved_and_dot_prefixed(self):
        for w in RESERVED+OTHER_BAD:
            with self.subTest(w=w):
                self.assertFalse(ids.valid_workspace(w))
                with self.assertRaisesRegex(ValueError,'Invalid production workspace binding'):ids.validate_policy(policy(w))
    def test_zeroos_qualification_and_ordinary_names_stay_accepted(self):
        for w in GOOD:
            with self.subTest(w=w):self.assertTrue(ids.valid_workspace(w));self.assertEqual(ids.validate_policy(policy(w))['workspace'],w)
    def test_minter_refuses_before_any_work(self):
        for w in RESERVED+OTHER_BAD:
            with self.subTest(w=w),self.assertRaisesRegex(ValueError,'Invalid production workspace binding'):
                rpm.mint('/nonexistent-source','HEAD','/nonexistent-qualified','r1','1',w)
    def test_installer_does_not_install_reserved(self):
        for w in RESERVED+OTHER_BAD:
            with self.subTest(w=w):self.assertFalse(ni.installable_profile(profile(w)))
        self.assertTrue(ni.installable_profile(profile('zeroos-qualification')))
        self.assertTrue(ni.installable_profile(profile('ZeroOS')))
if __name__=='__main__':unittest.main()
