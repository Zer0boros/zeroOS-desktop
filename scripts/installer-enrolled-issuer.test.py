"""Exercise the attended issuer and its signed, read-only planning action with synthetic inputs."""
from contextlib import ExitStack
from dataclasses import replace
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch
import uuid

import installer_checkpoint_set as checkpoints
import installed_controller_handoff as locks
import installer_cutover as entry
import installer_enrollment as enrollment
import installer_maintenance_engine as maintenance
import installer_plan as planner
import installer_production_issuer as issuer
import installer_transaction as publication
import native_installation as installer
import release_preflight
import restore_promotion

FIXTURES = runpy.run_path(str(Path(__file__).with_name('installer-legacy-evidence.test.py')))
PLANNER = runpy.run_path(str(Path(__file__).with_name('installer-plan.test.py')))
HELPER = 'f'*64 + ':' + 'e'*40


class Credentials:
    def __init__(self):
        self.key = os.urandom(32)
        self.reads = 0
        self.plans = []

    def receipt_key(self, *, create=False):
        if create:
            raise AssertionError('The issuer must only read the existing key.')
        self.reads += 1
        return self.key

    def confirm(self, proposal):
        self.plans.append(proposal)
        return maintenance.digest(maintenance.canonical(proposal.__dict__))


class Staged(Exception):
    """Test boundary reached after native enrollment and immediately before app staging."""


class IssuerTests(unittest.TestCase):
    def setUp(self):
        # Both the installed app evidence and rollback metadata are fabricated for this test.
        self.old = FIXTURES['LegacyEvidence']()
        self.old.setUp()
        self.addCleanup(self.old.doCleanups)
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        src = self.old.driver
        self.auth = Credentials()
        self.prior = {'releaseID':'step_one','releaseProfile':{'buildVersion':'69199'}}
        self.offer = {'releaseID':'incoming','releaseProfile':{'buildVersion':'69200'}}
        self.request = entry.SignedUpdateRequest('update',str(uuid.uuid4())+'.json',
            (src.home/'package-new','d'*64,HELPER),(src.home/'package-old','a'*64,HELPER))
        self.selection = self.old.scope
        self.driver = issuer.InstalledDriver(self.request,src.home,src.applications,self.offer,self.prior,
            self.selection,self.auth,self.auth.key)
        self.root = self.driver.root
        self.private = self.root/'maintenance-history'
        self.private.mkdir(mode=0o700)
        # Create only the fixture's existing lock files, exactly as earlier installed releases do.
        for release in (src.home/installer.SUPPORT/'releases').iterdir():
            if release.is_dir():
                (release/'.zeroos-runtime').mkdir(mode=0o700)
        self.paths = locks.installation_lock_paths(src.home/installer.SUPPORT,src.config,src.data,reserve_candidate=True)
        with locks.lock_descriptions(self.paths):
            pass
        self.history()
        for owner,name,func in (
            (issuer,'LIVE_UPDATES_ENABLED',True),
            (issuer,'_ordinary_selected',lambda runtime: {'root':str(src.data),'configurationDirectory':str(src.config)}),
            (issuer.InstalledDriver,'assert_quiet',lambda driver: True),
            (issuer.InstalledDriver,'facts',lambda driver,**kwargs: {k:'7'*64 for k in ('identity','pairings','schema','routes','trust','vpn')}),
            (release_preflight,'installed_release',lambda home,apps,trusted: (dict(releaseID=trusted['releaseID']),None,None)),
            (restore_promotion,'require_clean_off',lambda home: None),
        ):
            self.stack.enter_context(patch.object(owner,name,func))

    def history(self):
        # Synthesize records in the original byte formats with the same old, mount-local device ID.
        before = self.old.dev
        src = self.driver
        original = {r:[before,p.stat().st_ino] for r,p in (
            ('data',src.data),('config',src.config),('releases',src.old_slots['runtime'].parent))}
        root_id = [before,self.root.stat().st_ino]
        for tx, item in self.old.maintenance.items():
            committed = tx == self.old.tx1.hex
            previous = 'b'*64
            target = ('a' if committed else 'c')*64
            plan = maintenance.Plan(tx,previous,target,*[n*64 for n in '1234de'],0)
            approval = maintenance.digest(maintenance.canonical(plan.__dict__))
            cp_hash = None
            if committed:
                path = self.root/'checkpoints'/tx/'receipt.json'
                receipt = json.loads(path.read_bytes())
                for name,slot in receipt['slots'].items():
                    slot['originalID'] = original[name]
                publication._write(path,receipt)
                cp_hash = checkpoints.checkpoint_binding_digest(receipt)
            stamp = '7'*64
            events = list(maintenance.FORWARD) if committed else [*maintenance.FORWARD[:6],'aborted']
            journal = {'schema':1,'approval':approval,'root':root_id,'scope':original,'plan':plan.__dict__,
                       'events':events,'reason':'handoff' if committed else 'checkpoint','stamp':stamp,'checkpoint':cp_hash}
            journal['binding'] = maintenance.digest(maintenance.canonical([plan.__dict__,root_id,approval,stamp]))
            journal['mac'] = issuer.InstalledCutover(src,self.auth.key)._journal_mac(journal)
            maintenance.place_record(self.private/(tx+'.json'),journal)
            issue = replace(self.request,receipt=str(uuid.UUID(hex=tx))+'.json',
                            incoming=(None,target,HELPER),previous=(None,previous,HELPER))
            issuer._authenticated_context(self.root,issue,self.auth.key,self.selection)

    def issue(self, action):
        return issuer._bootstrap(replace(self.request,action=action),self.driver.home,self.driver.applications,
                                 self.offer,self.prior,self.auth)

    def test_newer_model_store_refuses_before_the_enrolled_issuer_builds_a_plan(self):
        library = self.driver.config/'model-library.json'
        library.write_bytes(b'{"version":2}')
        before = library.stat()
        with patch.object(issuer.InstalledDriver, 'facts', side_effect=AssertionError('unexpected plan inputs')) as facts, \
                patch.object(installer, 'stage_installation', side_effect=AssertionError('unexpected staging')) as stage:
            with self.assertRaisesRegex(issuer.CutoverRefusal, 'can.t read'):
                self.issue('update')
        facts.assert_not_called()
        stage.assert_not_called()
        self.assertEqual(self.auth.plans, [])
        self.assertFalse(enrollment.seal_path(self.root).exists())
        self.assertEqual(library.read_bytes(), b'{"version":2}')
        self.assertEqual((library.stat().st_ino, library.stat().st_mtime_ns), (before.st_ino, before.st_mtime_ns))

    def test_native_readonly_review_then_normal_enrollment_with_one_existing_approval(self):
        before = {p:p.read_bytes() for p in self.private.iterdir()}
        proof = self.issue('review-history')
        self.assertEqual(proof['state'],'history-verified')
        self.assertEqual(self.auth.plans,[])
        self.assertFalse((self.root/'v2').exists())
        self.assertEqual({p:p.read_bytes() for p in self.private.iterdir()},before)
        with patch.object(installer,'stage_installation',side_effect=Staged),self.assertRaises(Staged):
            self.issue('update')
        self.assertEqual(len(self.auth.plans),1)
        self.assertIsInstance(self.auth.plans[0],enrollment.EnrollmentApproval)
        self.assertEqual(self.auth.plans[0].enrollment,proof['enrollment'])
        self.assertEqual(self.auth.reads,2)
        self.assertTrue(enrollment.seal_path(self.root).is_file())
        self.assertTrue((self.root/'v2/maintenance-history'/(self.driver.tx+'.scope')).is_file())
        self.assertEqual({p:p.read_bytes() for p in before},before)

    def test_changed_legacy_bytes_refuse_without_prompt_or_new_state(self):
        path = self.private/(self.old.tx1.hex+'.scope')
        row = maintenance.read_object(path)
        row['mac'] = '0'*64
        maintenance.replace_record(path,row)
        for action in ('review-history','update'):
            with self.assertRaises(ValueError):
                self.issue(action)
        self.assertFalse(self.auth.plans)
        self.assertFalse(enrollment.seal_path(self.root).exists())

    def test_missing_existing_lock_stays_missing_on_history_review(self):
        self.paths[2].unlink()
        with self.assertRaises(FileNotFoundError):
            self.issue('review-history')
        self.assertFalse(self.paths[2].exists())
        self.assertEqual(self.auth.plans,[])

    def test_readonly_frame_is_rejected_by_the_mutation_decoder(self):
        req = replace(self.request,action='review-history')
        raw = issuer._request_bytes(req)
        with self.assertRaises(ValueError):
            entry.read_signed_update_request(io.BytesIO(raw))
        self.assertEqual(entry.read_signed_update_request(io.BytesIO(raw),history_review=True),req)

    def test_readonly_settlement_detects_orphan_new_format_artifacts(self):
        # A report with no scope can say not-started only when no work can be observed.
        with patch('installer_enrolled_cutover.layout',side_effect=Staged),self.assertRaises(Staged):
            self.issue('update')
        report_args = (self.request,self.driver.home,self.driver.applications,self.offer,self.prior,self.auth)
        self.assertEqual(issuer._settled_read(*report_args)['state'],'not-started')
        path = self.root/'v2'/'publications'/self.request.receipt
        path.parent.mkdir(mode=0o700,parents=True)
        path.write_text('synthetic orphan')
        with self.assertRaises(ValueError):
            issuer._settled_read(*report_args)

    def test_seal_only_interruption_resumes_in_one_login(self):
        with patch('installer_enrolled_cutover.layout',side_effect=Staged),self.assertRaises(Staged):
            self.issue('update')
        seal = enrollment.seal_path(self.root).read_bytes()
        self.assertFalse((self.root/'v2').exists())
        base = self.root/'v2'
        base.mkdir(mode=0o700)
        (base/'publications').mkdir(mode=0o700)
        self.assertEqual(self.issue('review-history')['state'],'history-verified')
        with patch.object(installer,'stage_installation',side_effect=Staged),self.assertRaises(Staged):
            self.issue('update')
        self.assertEqual(enrollment.seal_path(self.root).read_bytes(),seal)
        self.assertTrue((base/'maintenance-history'/(self.driver.tx+'.scope')).is_file())

    def test_same_path_different_owner_is_refused_after_enrollment(self):
        with patch.object(installer,'stage_installation',side_effect=Staged),self.assertRaises(Staged):
            self.issue('update')
        # The first candidate hasn't staged anything yet; its authorized scope is unrelated to this check.
        self.driver.data.rename(self.driver.data.with_name('old-data'))
        self.driver.data.mkdir(mode=0o700)
        with self.assertRaisesRegex(ValueError,'current workspace folders'):
            self.issue('review-history')
        self.assertEqual(len(self.auth.plans),1)

    def parked_attempt(self):
        class StagingInterrupted(Exception):
            pass
        original = self.request
        apps_stage, runtime_stage = (self.driver.staged[role].parent for role in ('controller','runtime'))
        def partially_copied(*args, **kwargs):
            apps_stage.mkdir(mode=0o700)
            runtime_stage.mkdir(mode=0o700)
            (apps_stage/'copy-in-progress').write_bytes(b'fixture staging')
            (apps_stage/'previous').mkdir(mode=0o700)
            raise StagingInterrupted()
        with patch.object(installer,'stage_installation',side_effect=partially_copied),self.assertRaises(StagingInterrupted):
            self.issue('update')
        self.request = replace(self.request,receipt=str(uuid.uuid4())+'.json')
        return original,apps_stage

    def test_staging_interruption_preserves_old_files_and_allows_new_update_and_report(self):
        original,stage = self.parked_attempt()
        args=(original,self.driver.home,self.driver.applications,self.offer,self.prior,self.auth)
        report = issuer._settled_read(*args)
        self.assertEqual(report['state'],'not-started')
        self.assertEqual(self.issue('review-history')['state'],'history-verified')
        with patch.object(installer,'stage_installation',side_effect=Staged),self.assertRaises(Staged):
            self.issue('update')
        self.assertEqual((stage/'copy-in-progress').read_bytes(),b'fixture staging')
        self.assertEqual(len(self.auth.plans),2)
        self.assertEqual(issuer._settled_read(*args),report)

    def test_scope_only_with_contrary_evidence_or_live_issuer_cannot_be_declared_abandoned(self):
        original,stage = self.parked_attempt()
        args=(original,self.driver.home,self.driver.applications,self.offer,self.prior,self.auth)
        tx=uuid.UUID(original.receipt[:-5]).hex
        with locks.lock_descriptions((self.driver.root.parent/'installation.lock',)):
            with self.assertRaises(OSError):
                issuer._settled_read(*args)
        for contrary in (stage/'previous'/'unexpected',self.driver.data/('.zeroos-maintenance-door-'+tx),
                self.driver.config.parent/('.zeroos-maintenance-'+tx+'-config'),
                self.root/'v2'/'publications'/original.receipt,
                self.root/'v2'/'checkpoints'/tx,self.root/'v2/maintenance-history'/(tx+'.api')):
            with self.subTest(resource=contrary.name):
                contrary.touch()
                with self.assertRaises(ValueError):
                    self.issue('review-history')
                with self.assertRaises(ValueError):
                    issuer._settled_read(*args)
                contrary.unlink()
        scope=self.root/'v2/maintenance-history'/(tx+'.scope')
        raw=maintenance.read_object(scope)
        raw['mac']='0'*64
        maintenance.replace_record(scope,raw)
        with self.assertRaises(ValueError):
            self.issue('review-history')

    def test_cancel_at_either_pre_journal_point_exits_as_preparation(self):
        class CancelOnPoll:
            def __init__(self, boundary):
                self.boundary = boundary
                self.polls = 0

            def poll(self):
                self.polls += 1
                return self.polls == self.boundary

        for boundary in (1, 2):
            with self.subTest(boundary=boundary):
                original = self.request
                progress = CancelOnPoll(boundary)

                def stage(*_args, **_kwargs):
                    slots = installer.staging_slots(self.root.parent, self.driver.applications,
                                                     self.offer['releaseID'], original.receipt[:-5])
                    for path in {slots['runtime'], slots['controller'].parent}:
                        path.mkdir(mode=0o700, parents=True, exist_ok=True)

                with patch.object(installer, 'stage_installation', side_effect=stage) as staging:
                    result = issuer._bootstrap(original,self.driver.home,self.driver.applications,
                        self.offer,self.prior,self.auth,update_progress=progress)
                self.assertEqual(result['state'], 'not-started')
                self.assertEqual(progress.polls, boundary)
                self.assertEqual(staging.call_count, boundary-1)
                settled = issuer._settled_read(original,self.driver.home,self.driver.applications,
                                              self.offer,self.prior,self.auth)
                self.assertEqual((settled['state'], settled['reason']),
                                 ('not-started', None if boundary == 1 else 'preparation'))
                self.request = replace(original, receipt=str(uuid.uuid4())+'.json')

    def test_unenrolled_modern_updates_refuse_before_consent_or_boot_bound_storage(self):
        self.offer['releaseProfile']['buildVersion'] = '69201'
        self.prior['releaseProfile']['buildVersion'] = '69200'
        legacy = {p: p.read_bytes() for p in self.private.iterdir()}
        # A seal observed before custody but missing under the lock must never widen
        # the single 69199 history bridge to other installations.
        with self.assertRaisesRegex(maintenance.CutoverRefusal, 'starting point'):
            issuer._bootstrap_locked(self.request, self.driver.home, self.driver.applications,
                self.offer, self.prior, self.auth, None, object())
        # Exercise both a genuinely absent maintenance store and one containing old journals.
        for existing in (True, False):
            with self.subTest(existing=existing):
                if not existing:
                    self.root.rename(self.root.with_name('other-fixture-root'))
                with self.assertRaisesRegex(maintenance.CutoverRefusal, 'starting point'):
                    self.issue('update')
                self.assertEqual(self.auth.plans, [])
                self.assertEqual(self.auth.reads, 0)
                if existing:
                    self.assertEqual({p: p.read_bytes() for p in self.private.iterdir()}, legacy)
                    self.assertFalse((self.root/'v2').exists())
                else:
                    self.assertFalse(self.root.exists())

    def test_planner_blocks_future_unenrolled_update(self):
        case = next(value for value in PLANNER.values() if isinstance(value,type) and
                    'installed_69194_pair' in value.__dict__)()
        case.setUp()
        self.addCleanup(case.doCleanups)
        case.pair()
        case.incoming['cutover'] = {}
        case.outgoing['releaseProfile']['buildVersion'] = '69200'
        case.incoming['releaseProfile']['buildVersion'] = '69201'
        case.installed.return_value = ({'status':'PASS','releaseID':'fixture-69193','buildVersion':'69200'},
                                       None, case.old_runtime)
        with patch.object(planner.installer_update_policy, 'allows_scoped_update', return_value=True):
            report = case.matched()
        self.assertEqual(report['blockers'], ['MAINTENANCE_ENROLLMENT_REQUIRED'])
        self.assertEqual(report['status'], 'blocked')

    def test_planner_requires_signed_observation_and_surfaces_external_volume(self):
        case = next(value for value in PLANNER.values() if isinstance(value,type) and
                    'installed_69194_pair' in value.__dict__)()
        case.setUp()
        self.addCleanup(case.doCleanups)
        case.pair()
        case.incoming['cutover'] = {}
        case.outgoing['releaseProfile']['buildVersion'] = '69199'
        case.incoming['releaseProfile']['buildVersion'] = '69200'
        case.installed.return_value=({'status':'PASS','releaseID':'fixture-69193','buildVersion':'69199'},None,case.old_runtime)
        with patch.object(planner.installer_update_policy,'allows_scoped_update',return_value=True):
            for proof,expected in ((None,['MAINTENANCE_HISTORY_UNAVAILABLE']),('unsupported-volume',['MAINTENANCE_EXTERNAL_VOLUME']),('d'*64,[])):
                with self.subTest(proof=proof),patch.object(issuer,'review_history',return_value=proof) as observer:
                    report = case.matched()
                    self.assertEqual(report['blockers'],expected)
                    if not expected:
                        self.assertIn('starting point for future updates',planner.render_html(report))
                    observer.assert_called_once()


if __name__ == '__main__':
    unittest.main()
