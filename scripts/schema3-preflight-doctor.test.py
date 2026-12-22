"""RB3 phone Q6: release-preflight and Doctor history accept a schema-3 production install through Identity selection.

Synthetic homes only. The bound configuration is <home>/<identity.workspace>/.zeroos (PROFILE-SCHEMA3-FROZEN v2); a canonical
~/.zeroos sentinel is planted in every home and must never be selected, read or changed.
"""
import hashlib,json,os,subprocess,tempfile,unittest
from pathlib import Path
from unittest import mock
import doctor_history as history
import doctor_ready
import identity_selection as ids
import native_installation
import qualification as q
import release_preflight as p

from login_binding import create as bind_login, expected_record

RELEASE='zeroos-rb3-phone-synthetic'
WORKSPACE='zeroos-qualification'

class Schema3Fixture(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.home=Path(t.name).resolve()/'home';self.home.mkdir(mode=0o700)
        self.account={'uid':os.getuid(),'username':'synthetic','home':str(self.home)}
        self.policy={'schema':2,'mode':'production-required','scope':'production','binding':'login-record-v1','namespace':None,'workspace':WORKSPACE}
        with native_installation.installation_lock(self.home,os.getuid()):
            bind_login(expected_record(self.account,WORKSPACE))
        self.runtime=self.home/native_installation.SUPPORT/'releases'/RELEASE;self.runtime.mkdir(parents=True)
        raw=json.dumps(self.policy).encode();(self.runtime/'identity-build.json').write_bytes(raw)
        (self.runtime/'backend-release.json').write_text(json.dumps({'identityPolicySha256':hashlib.sha256(raw).hexdigest()}))
        self.workspace=self.home/WORKSPACE;self.bound=self.workspace/'.zeroos';self.bound.mkdir(parents=True);(self.workspace/'data').mkdir()
        (self.bound/'config.json').write_text(json.dumps({'dataRoot':str(self.workspace/'data'),'layoutVersion':1}))
        (self.bound/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean','sessionId':'bound','cleanShutdownAt':'2026-10-31T20:00:00.000Z'}))
        canonical=self.home/'.zeroos';canonical.mkdir()
        self.sentinel={n:'canonical sentinel, must not read' for n in ('config.json','last-session.json','lifecycle-audit.log','recovery.log')}
        for n,v in self.sentinel.items():(canonical/n).write_text(v)
        self.saved=(q._selected,ids._selected);self.addCleanup(self.restore)
        q._selected={'previous':'qualification'};ids._selected=None
        patcher=mock.patch.object(ids,'actual_account',return_value=self.account);patcher.start();self.addCleanup(patcher.stop)
    def restore(self):q._selected,ids._selected=self.saved
    def canonical_untouched(self):
        for n,v in self.sentinel.items():self.assertEqual((self.home/'.zeroos'/n).read_text(),v)

class PreflightTests(Schema3Fixture):
    verified=dict(entries=2,inventoryDigest='a'*64,operationalArtifacts={})
    def run_preflight(self,*,trusted=None,observe=None):
        absent=mock.patch.object(doctor_ready,'observe_listener',side_effect=doctor_ready.ObservationError('LISTENER_ABSENT'))
        ps=mock.patch.object(p.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'',''))
        kwargs={}
        patches=[mock.patch.object(p,'installed_release',return_value=(dict(status='PASS'),self.verified,self.runtime)),
                 mock.patch.object(p,'source_identity',return_value=dict(status='PASS')),absent,ps]
        if trusted is not None:
            patches.append(mock.patch.object(p.native_installation,'verify_package',return_value=trusted))
            kwargs=dict(package='/synthetic/package',package_sha='a'*64)
        if observe is not None:patches.append(mock.patch.object(p,'observe_off',side_effect=observe))
        for x in patches:x.start()
        try:return p.inspect_release_preflight(home=self.home,applications=self.home/'Applications',**kwargs)
        finally:
            for x in reversed(patches):x.stop()
    def test_schema3_production_observes_off_in_the_bound_workspace(self):
        seen=[]
        real_observe=p.observe_off
        def observe(home):
            seen.append(q.configuration_directory(home));return real_observe(home)
        result=self.run_preflight(observe=observe)
        self.assertEqual(seen,[self.bound]);self.assertNotIn(self.home/'.zeroos',seen)
        off=result['authoritativeOFF'];self.assertEqual(off['status'],'PASS',off);self.assertEqual(off['configurationScope'],'identity-production')
        self.assertEqual(off['markerSha256'],hashlib.sha256((self.bound/'last-session.json').read_bytes()).hexdigest())
        self.assertEqual((q._selected,ids._selected),({'previous':'qualification'},None),'selection contexts are restored')
        self.canonical_untouched()
    def test_trusted_package_must_carry_the_same_identity(self):
        ok=self.run_preflight(trusted={'releaseProfile':{'schema':3,'identity':dict(self.policy)}})
        self.assertEqual(ok['authoritativeOFF']['status'],'PASS')
        for identity in (dict(self.policy,workspace='other-root'),{k:v for k,v in self.policy.items() if k!='workspace'},None):
            result=self.run_preflight(trusted={'releaseProfile':{'schema':3,'identity':identity}},observe=AssertionError('no observation without the verified binding'))
            self.assertEqual(result['authoritativeOFF']['code'],'OFF_NOT_PROVEN')
        self.canonical_untouched()
    def test_missing_workspace_or_other_account_never_falls_back_to_canonical(self):
        import shutil;shutil.rmtree(self.workspace)
        result=self.run_preflight(observe=AssertionError('canonical fallback forbidden'))
        self.assertEqual(result['authoritativeOFF']['code'],'OFF_NOT_PROVEN')
        self.setUp_workspace_again()
        with mock.patch.object(ids,'actual_account',return_value=dict(self.account,username='other')):
            result=self.run_preflight(observe=AssertionError('wrong account observed'))
        self.assertEqual(result['authoritativeOFF']['code'],'OFF_NOT_PROVEN')
        self.canonical_untouched()
    def setUp_workspace_again(self):
        self.bound.mkdir(parents=True);(self.workspace/'data').mkdir()
        (self.bound/'config.json').write_text(json.dumps({'dataRoot':str(self.workspace/'data'),'layoutVersion':1}))
    def test_unclean_bound_marker_is_not_off_even_if_canonical_is_clean(self):
        (self.bound/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'running'}))
        (self.home/'.zeroos/last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean'}))
        self.sentinel['last-session.json']=(self.home/'.zeroos/last-session.json').read_text()
        result=self.run_preflight()
        self.assertEqual(result['authoritativeOFF']['code'],'OFF_NOT_PROVEN');self.canonical_untouched()
    def test_runtime_without_identity_keeps_the_existing_path(self):
        (self.runtime/'identity-build.json').unlink();(self.runtime/'backend-release.json').write_text('{}')
        seen=[]
        with mock.patch.object(q,'select',return_value=None):
            result=self.run_preflight(observe=lambda home:seen.append(home) or dict(status='PASS'))
        self.assertEqual(result['authoritativeOFF']['configurationScope'],'ordinary');self.assertEqual(seen,[self.home])
    def test_unbound_identity_marker_refuses(self):
        (self.runtime/'backend-release.json').write_text('{}')
        result=self.run_preflight(observe=AssertionError('unbound marker observed'))
        self.assertEqual(result['authoritativeOFF']['code'],'OFF_NOT_PROVEN')

    # BA audit 45c16b0 N5. Q7: the selection must be a production binding (mode, scope and namespace each checked).
    def test_q7_selection_that_is_not_a_production_binding_refuses(self):
        real_select=ids.select
        for label,change in (('mode',{'mode':'qualification'}),('scope',{'scope':'preview'}),('namespace',{'namespace':'zeroos-preview-x'})):
            with self.subTest(label):
                with mock.patch.object(ids,'select',side_effect=lambda r,**k:dict(real_select(r,**k),**change)):
                    result=self.run_preflight(observe=AssertionError('a non-production selection must not be observed as production OFF'))
                self.assertEqual(result['authoritativeOFF']['code'],'OFF_NOT_PROVEN',label)
        self.assertEqual(self.run_preflight()['authoritativeOFF']['configurationScope'],'identity-production','control: the real selection passes')
        self.canonical_untouched()
    # Q11: a stale Identity selection from an earlier inspection is never reused; the ordinary path observes its own ~/.zeroos.
    def test_q11_stale_identity_selection_is_reset_before_observation(self):
        (self.runtime/'identity-build.json').unlink();(self.runtime/'backend-release.json').write_text('{}')
        stale=self.home/'stale-workspace'/'.zeroos';stale.mkdir(parents=True)
        (stale/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean','sessionId':'stale','cleanShutdownAt':'2026-10-31T19:00:00.000Z'}))
        ids._selected={'home':str(self.home),'configurationDirectory':str(stale)}
        seen=[]
        with mock.patch.object(q,'select',return_value=None):
            result=self.run_preflight(observe=lambda home:seen.append(q.configuration_directory(home)) or dict(status='PASS'))
        self.assertEqual(seen,[self.home/'.zeroos'],'the stale Identity selection is not used for this inspection')
        self.assertEqual(result['authoritativeOFF']['configurationScope'],'ordinary')
        self.assertEqual(ids._selected,{'home':str(self.home),'configurationDirectory':str(stale)},'the previous context is restored afterwards')

class HistoryTests(Schema3Fixture):
    def inspect(self):
        with mock.patch.object(history.environment_contract,'validate_contract',return_value={'releaseID':RELEASE}):
            return history.inspect_history('installed',home=str(self.home),uid=os.getuid(),contract={})
    def test_configuration_parts(self):
        self.assertEqual(history.configuration_parts(self.home,RELEASE),(WORKSPACE,'.zeroos'))
        self.assertEqual(history.configuration_parts(self.home,'zeroos-other-release'),('.zeroos',),'ordinary installs are unchanged')
        self.assertIsNone(ids._selected,'selection context restored')
    def test_history_reads_only_the_bound_workspace(self):
        (self.bound/'recovery.log').write_text('2026-10-31T20:00:00.000Z Supervisor startup completed · zeroOS READY\n')
        result=self.inspect();checks=result['checks']
        self.assertEqual(checks['session']['status'],'PASS',checks['session']);self.assertEqual(checks['session']['marker']['state'],'clean')
        self.assertEqual(checks['recovery']['readyCount'],1)
        self.assertEqual(checks['audit']['code'],'HISTORY_MISSING','the canonical audit log is never used')
        self.canonical_untouched()
    def test_missing_workspace_is_unavailable_never_canonical(self):
        import shutil;shutil.rmtree(self.workspace)
        result=self.inspect()
        self.assertEqual((result['status'],result['code']),('UNKNOWN','IDENTITY_BINDING_UNAVAILABLE'));self.assertNotIn('checks',result)
        with mock.patch.object(ids,'actual_account',return_value=dict(self.account,username='other')):
            self.setUp_workspace()
            self.assertEqual(self.inspect()['code'],'IDENTITY_BINDING_UNAVAILABLE')
        self.canonical_untouched()
    def setUp_workspace(self):
        self.bound.mkdir(parents=True);(self.workspace/'data').mkdir()
        (self.bound/'config.json').write_text(json.dumps({'dataRoot':str(self.workspace/'data'),'layoutVersion':1}))
    def test_unbound_marker_is_unavailable(self):
        (self.runtime/'backend-release.json').write_text('{}')
        self.assertEqual(self.inspect()['code'],'IDENTITY_BINDING_UNAVAILABLE');self.canonical_untouched()

if __name__=='__main__':unittest.main()
