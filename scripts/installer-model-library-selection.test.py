"""Model store selection under the actual config lock, with inert publication/start boundaries."""
import codecs
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import installer_production_issuer as issuer


class SelectionTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.config = self.root/'selected'
        self.config.mkdir(mode=0o700)
        lock = self.config/'identity-maintenance.lock'
        fd = os.open(lock, os.O_CREAT | os.O_RDWR, 0o600)
        self.addCleanup(os.close, fd)
        self.driver = object.__new__(issuer.InstalledDriver)
        self.driver.config = self.config
        self.driver.held = {lock:fd}
        self.driver.new_hash, self.driver.old_hash = 'b'*64,'a'*64
        self.driver.incoming, self.driver.prior = {}, {}
        self.driver.records = object()
        self.driver.app_publication = Mock()
        self.engine = object.__new__(issuer.InstalledCutover)
        self.engine.driver = self.driver
        self.store = self.config/'model-library.json'

    def test_selected_target_owns_readability_for_both_directions(self):
        reader = {'path':'Contents/Helpers/EnrollmentReader.app/Contents/MacOS/EnrollmentReader', 'type':'file'}
        self.write_observed_store(b'{"version":2}')
        for target, attribute in [(self.driver.new_hash, 'incoming'), (self.driver.old_hash, 'prior')]:
            for number, members, readable in [('69209',[reader],True),('69208',[reader],False),('69209',[],False)]:
                with self.subTest(target=target, build=number, present=bool(members)):
                    setattr(self.driver, attribute, {'releaseProfile':{'buildVersion':number},
                                                     'apps':{'zeroOS.app':members}})
                    if readable:
                        self.driver.require_readable_model_library(target)
                    else:
                        with self.assertRaisesRegex(issuer.CutoverRefusal, 'can’t read'):
                            self.driver.require_readable_model_library(target)

    def publish(self):
        self.engine._select(self.driver.old_hash, self.driver.new_hash)

    def write_observed_store(self, raw):
        self.store.write_bytes(raw)
        os.utime(self.store, ns=(1_600_000_000_000_000_000,) * 2)
        return self.store_snapshot()

    def store_snapshot(self):
        info = self.store.stat()
        return (self.store.read_bytes(), info.st_dev, info.st_ino, info.st_mtime_ns)

    def test_one_leading_utf8_bom_is_readable_but_two_are_unreadable(self):
        store = b'{"version":1,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,"research":null},"overrides":[],"autoPick":false}'
        before = self.write_observed_store(codecs.BOM_UTF8 + store)
        self.publish()
        self.driver.app_publication.publish_closed.assert_called_once()
        self.assertEqual(self.store_snapshot(), before)
        self.driver.app_publication.reset_mock()
        before = self.write_observed_store(codecs.BOM_UTF8 * 2 + store)
        with self.assertRaisesRegex(issuer.CutoverRefusal, 'could not verify'):
            self.publish()
        self.driver.app_publication.begin.assert_not_called()
        self.driver.app_publication.publish_closed.assert_not_called()
        self.assertEqual(self.store_snapshot(), before)

    def test_incompatible_version_refuses_before_publication(self):
        for version in (2, 3, 9007199254740991):
            with self.subTest(version=version):
                raw = json.dumps({'version':version}).encode()
                before = self.write_observed_store(raw)
                with self.assertRaisesRegex(issuer.CutoverRefusal, 'can.t read'):
                    self.publish()
                self.driver.app_publication.begin.assert_not_called()
                self.driver.app_publication.publish_closed.assert_not_called()
                self.assertEqual(self.store_snapshot(), before)

    def test_unreadable_or_unversioned_store_does_not_authorize_selection(self):
        for raw in (b'{', b'{}', b'{"version":true}', b'{"version":0}', b'{"version":1,"extra":NaN}', b'{"version":1,"version":2}'):
            with self.subTest(raw=raw):
                before = self.write_observed_store(raw)
                with self.assertRaises(issuer.CutoverRefusal):
                    self.publish()
                self.driver.app_publication.begin.assert_not_called()
                self.assertEqual(self.store_snapshot(), before)

    def test_verified_absence_and_current_version_allow_normal_publication(self):
        self.publish()
        self.store.write_text('{"version":1,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,"research":null},"overrides":[],"autoPick":false}')
        self.publish()
        self.assertEqual(self.driver.app_publication.publish_closed.call_count,2)

    def test_integral_json_number_matches_the_live_readers_version(self):
        for literal in ('1.0', '1e0'):
            self.store.write_text('{"version":'+literal+'}')
            self.publish()
        self.assertEqual(self.driver.app_publication.publish_closed.call_count, 2)

    def test_archive_file_and_kept_temp_are_not_selected(self):
        self.root.joinpath('model-library.json').write_text('{"version":3}')
        self.config.joinpath('model-library.json.tmp-old').write_text('{"version":2}')
        self.publish()
        self.driver.app_publication.publish_closed.assert_called_once()

    def test_lack_of_selected_config_lock_refuses(self):
        self.driver.held = {}
        with self.assertRaises(issuer.CutoverRefusal):
            self.publish()
        self.driver.app_publication.begin.assert_not_called()

    def test_reader_requires_the_selected_config_lock_even_with_other_custody(self):
        other = self.root/'installation.lock'
        fd = os.open(other, os.O_CREAT | os.O_RDWR, 0o600)
        self.addCleanup(os.close, fd)
        lock = self.config/'identity-maintenance.lock'
        before = self.write_observed_store(b'{"version":1}')
        for held in ({other: fd}, {lock: fd}):
            with self.subTest(observed_lock=list(held)):
                self.driver.held = held
                with self.driver.require_custody():
                    with self.assertRaisesRegex(issuer.CutoverRefusal, 'could not verify'):
                        self.publish()
                self.driver.app_publication.begin.assert_not_called()
                self.driver.app_publication.publish_closed.assert_not_called()
                self.assertEqual(self.store_snapshot(), before)

    def test_missing_apps_publication_rechecks_v2_before_staging_or_publishing(self):
        import installer_missing_apps_writer as placement
        from installer_maintenance_engine import place_record
        before = self.write_observed_store(b'{"version":2}')
        self.driver.data = self.root/'data'
        self.driver.data.mkdir()
        self.driver.request = object()
        row = {'events': ['apps-swapping']}
        marker = {'transaction': 'synthetic'}
        engine = Mock(driver=self.driver, pending=self.root/'pending.json')
        engine._marker.return_value = marker
        for location in (engine.pending, self.driver.data/placement.MARKER):
            place_record(location, marker)
        for action in ('place-apps', 'update-apps-absent'):
            with self.subTest(action=action):
                plan = SimpleNamespace(action=action, target=self.driver.new_hash)
                engine.read_missing_apps_journal.return_value = (row, plan)
                prepared = object.__new__(placement._Preparation)
                prepared.plan, prepared.driver, prepared.engine = plan, self.driver, engine
                prepared.private_stage = Mock()
                with self.assertRaisesRegex(issuer.CutoverRefusal, 'can.t read'):
                    prepared.publish(plan, row)
                prepared.private_stage.verify_for_publication.assert_not_called()
                self.driver.app_publication.begin.assert_not_called()
                self.driver.app_publication.publish_closed.assert_not_called()
                self.assertEqual(self.store_snapshot(), before)

    def test_incompatible_store_blocks_both_launch_paths(self):
        before = self.write_observed_store(b'{"version":2}')
        with patch.object(self.driver, 'assert_quiet'), patch('installer_previous_api.check_previous_api') as launch:
            with self.assertRaisesRegex(issuer.CutoverRefusal, 'can.t read'):
                self.driver.start_closed(None, b'stamp')
            self.assertEqual(self.store_snapshot(), before)
            with self.assertRaisesRegex(issuer.CutoverRefusal, 'can.t read'):
                self.driver.check_previous_start()
            launch.assert_not_called()
            self.assertEqual(self.store_snapshot(), before)

    def test_matched_reverse_can_restore_its_original_config(self):
        self.store.write_text('{"version":2}')
        self.engine._select(self.driver.new_hash, self.driver.old_hash)
        self.driver.app_publication.reverse.assert_called_once()


if __name__ == '__main__':
    unittest.main()
