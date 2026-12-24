"""Fresh placement at the approved coordinator boundary on an offline Setup fixture."""
from contextlib import contextmanager
import json
import os
from types import SimpleNamespace
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

import desktop_release
import installer_fresh as fresh
import installer_fresh_coordinator as coordinator
import installer_transaction as tx
import installer_runtime_fresh_stage as stage
import native_installation as native
from rollback_kit import encoded, inventory, inventory_digest

here = Path(__file__).parent
coordinator_fixture = runpy.run_path(str(here/'installer-fresh-coordinator.test.py'))
assembly_fixture = runpy.run_path(str(here/'installer-runtime-assembly.test.py'))
prepared_package = runpy.run_path(str(here/'installer-joined-package.fixture.py'))['prepared_package']

class MappedFreshTests(unittest.TestCase):
    def setUp(self):
        self.legacy_release_reader = desktop_release.verify_release
        self.joined = coordinator_fixture['FreshCoordinatorTests']()
        self.addCleanup(self.joined.doCleanups)
        self.joined.setUp()
        self.runtime = assembly_fixture['BuildWorkspace'](self)
        self.runtime.assemble()
        self.descriptor = json.loads(self.runtime.description.read_bytes())

    @contextmanager
    def admitted(self):
        j = self.joined
        f = j.fixture
        self.addCleanup(assembly_fixture['restore_writable_directories'], f.root)
        prior = {'buildVersion': '69203', 'productCommit': '1'*40, 'productTree': '2'*40}
        with prepared_package(f.root/'joined', j.manifest['releaseProfile']['identity'],
                              previous_digest='1'*64, previous_profile=prior,
                              mapped_release=self.runtime.release) as built:
            incoming, manifest, raw, members = built
            fresh.place_record(fresh.offer_path(f.home, incoming), {
                'version': 1, 'token': j.token, 'created': int(fresh.time.time()),
            })
            service = coordinator._FreshCoordinator(f.home, f.apps, incoming, manifest, raw, j.volume,
                                                    j.authority, j.reverify, running_issuer=j.running_issuer,
                                                    sealed_members=members)
            with patch.object(fresh.installer_apply, '_open_package', j.real_package_opener):
                yield service, incoming, manifest

    @contextmanager
    def stage_parent(self, location):
        location.mkdir(mode=0o700)
        parent = os.open(location, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            yield parent, self.joined.volume.identity(parent)
        finally:
            os.close(parent)

    @contextmanager
    def prepared_mapped_slots(self):
        with self.admitted() as (service, package, manifest):
            with self.staged_mapped_slots(service, package, manifest) as scoped:
                yield scoped

    @contextmanager
    def staged_mapped_slots(self, service, package, manifest):
        import shutil
        j = self.joined
        f = j.fixture
        with fresh._unified_prepared_attempt_with_guard(
                package, f.home, f.apps, manifest, service.manifest_bytes, j.token,
                j.volume, j.authority, reverify_payload=j.reverify) as ((attempt, name, fence_id), guard):
            with native.installation_lock(f.home, os.getuid()):
                fresh.require_unified_attempt(j.support, attempt)
                self.assertEqual(j.volume.identity_at(j.fence), fence_id)
                (j.support/'runtimes').mkdir(mode=0o700)
                runtime_parent = j.support/'runtimes'/'mlx'
                with self.stage_parent(runtime_parent) as (parent, expected):
                    stage._stage_digest(package[0], manifest, parent, attempt['attemptNonce'], j.volume, expected)
                staged = native.staging_slots(j.support, f.apps, manifest['releaseID'], Path(name).stem)
                with self.stage_parent(staged['runtime'].parent) as (parent, expected):
                    stage._stage_shell(package[0], manifest, parent, j.volume, expected)
                staged['controller'].parent.mkdir(mode=0o700)
                for role in ('controller', 'viewer'):
                    shutil.copytree(package[0]/staged[role].name, staged[role])
                shutil.copyfile(package[0]/'release-inventory.json', staged['inventory'])
                (j.support/'releases').mkdir(mode=0o700, exist_ok=True)
                (j.support/'installer-history').mkdir(mode=0o700)
            yield service, (attempt, fence_id), j.support/'installer-history'/name, guard


    def test_mapped_new_receipt_and_fence_bind_actual_six_anchors_before_publication(self):
        from hashlib import sha256
        with self.prepared_mapped_slots() as (service, before, path, guard):
            from installer_mapped_fresh_publication import publication
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                body = records.read(path)
                fence = json.loads(self.joined.fence.read_bytes())
                self.assertEqual((fence['schema'], body['version'], body['state']), (3, 3, 'prepared'))
                self.assertEqual(body['placement'], fence['placement'])
                self.assertEqual(body['placementSHA256'], sha256(encoded(fence['placement'])).hexdigest())
                self.assertEqual(body['binding'], tx._bound(moves, anchors))
                self.assertEqual(body['identities'], [self.joined.volume.identity_at(move.source) for move in moves])
                self.assertTrue(all(not move.destination.exists() for move in moves))
                self.assertEqual(path.read_bytes(), encoded(body))
                self.assertEqual({k:v for k,v in fence.items() if k not in ('schema','placement','placementSHA256')},
                                 {k:v for k,v in before[0].items() if k != 'schema'})
                self.assertEqual(len(os.listdir(path.parent)), 1)
            with publication(service, finder_guard=guard) as (reopened, _, _):
                self.assertEqual(reopened.read(path), body)

    def test_mapped_pending_recovery_rebuilds_stable_ids_from_live_selection(self):
        import identity_selection
        with self.prepared_mapped_slots() as (service, before, path, guard):
            from installer_mapped_fresh_publication import publication, recover_pending
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                original = records.read(path)
                tx.publish_closed(path, moves, anchors=anchors, records=records)
            # The selection reader supplies current-mount pairs separately from
            # the volume observer used to rebuild the persisted v3 identities.
            original_select = identity_selection.select
            local_observations = []
            def selected_on_later_mount(*args, **kwargs):
                selected = dict(original_select(*args, **kwargs))
                for key in ('configIdentity', 'rootIdentity'):
                    mount, file_id = selected[key]
                    selected[key] = [mount+991, file_id]
                    local_observations.append((key, file_id))
                return selected
            with (patch.object(identity_selection, 'select', side_effect=selected_on_later_mount),
                  patch.object(service.volume, 'identity_at', wraps=service.volume.identity_at) as measured):
                result = recover_pending(service, finder_guard=guard, verify_approval=lambda *args: True)
            selection = before[0]['applyAnchor']['selection']
            self.assertEqual(set(local_observations), {('configIdentity', selection['configIdentity'][1]),
                                                       ('rootIdentity', selection['workspaceIdentity'][1])})
            measured_paths = {call.args[0] for call in measured.call_args_list}
            self.assertTrue({self.joined.settings, self.joined.data, *(m.destination for m in moves)} <= measured_paths)
            self.assertEqual(result['state'], 'rolled-back')
            restored = json.loads(path.read_bytes())
            self.assertEqual(restored['identities'], original['identities'])
            self.assertEqual(restored['binding'], original['binding'])
            self.assertTrue(all(move.source.exists() and not move.destination.exists() for move in moves))

    def _require_changed_runtime_file_refusal(self, committed):
        from installer_mapped_fresh_publication import publication, committed_snapshot
        with self.prepared_mapped_slots() as (service, before, path, guard):
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                if committed:
                    tx.publish(path, moves, anchors=anchors, records=records, verify_originals=records.recheck,
                               check_startup=self.joined.fixture.checked)
                else:
                    tx.publish_closed(path, moves, anchors=anchors, records=records)
            receipt, fence = path.read_bytes(), self.joined.fence.read_bytes()
            row = json.loads(receipt)['placement']['target']
            leaf = service.support/'runtimes'/'mlx'/row['installedDigest']/assembly_fixture['SITE']/'installed.py'
            original_id = service.volume.identity_at(leaf)
            mode = leaf.stat().st_mode & 0o777
            contents = leaf.read_bytes()
            leaf.chmod(0o600)
            try:
                # The ordinary fixture module, its name, size and original file ID remain stable.
                leaf.write_bytes(contents.replace(b'disposable', b'documented'))
            finally:
                leaf.chmod(mode)
            self.assertNotEqual(contents, leaf.read_bytes())
            self.assertEqual(len(contents), leaf.stat().st_size)
            self.assertEqual(original_id, service.volume.identity_at(leaf))
            with self.assertRaisesRegex(ValueError, 'runtime file differs from the signed inventory'):
                if committed:
                    committed_snapshot(service, finder_guard=guard)
                else:
                    with publication(service, finder_guard=guard):
                        self.fail('Changed runtime content was admitted.')
            self.assertEqual((path.read_bytes(), self.joined.fence.read_bytes()), (receipt, fence))

    def test_changed_runtime_document_refuses_pending_reopen(self):
        self._require_changed_runtime_file_refusal(False)

    def test_changed_runtime_document_refuses_committed_snapshot(self):
        self._require_changed_runtime_file_refusal(True)

    def test_legacy_readers_refuse_the_real_mapped_receipt_and_fence(self):
        from installer_mapped_fresh_publication import publication
        with self.prepared_mapped_slots() as (service, before, path, guard):
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                self.assertEqual(records.read(path)['version'], 3)
                original = path.read_bytes(), self.joined.fence.read_bytes()
                with self.assertRaises(ValueError):
                    tx.report(path)
                with self.assertRaises(ValueError):
                    tx._validated_record(path, json.loads)
                with (self.assertRaises(ValueError),
                      tx._fresh_pending_publication(path, moves, service.volume, records.parents)):
                    self.fail('The v2 pending reader accepted a mapped receipt.')
                with self.assertRaises(ValueError):
                    fresh.read_unified_attempt(service.support)
                with self.assertRaises(ValueError):
                    fresh.require_unified_attempt(service.support, json.loads(original[1]))
                self.assertEqual((path.read_bytes(), self.joined.fence.read_bytes()), original)

    def test_mapped_census_holds_unowned_rewrite_residue_before_reopening(self):
        with self.prepared_mapped_slots() as (service, before, path, guard):
            from installer_mapped_fresh_publication import publication
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                prepared = path.read_bytes()
            residue = path.parent/(path.name+'.tmp-fixture')
            residue.write_bytes(b'disposable interruption record')
            with self.assertRaises(ValueError), publication(service, finder_guard=guard):
                pass
            self.assertEqual(path.read_bytes(), prepared)
            self.assertTrue(residue.is_file())
            self.assertTrue(all(not move.destination.exists() for move in moves))

    def test_mapped_pending_reopens_under_original_config_and_identity_store(self):
        with self.prepared_mapped_slots() as (service, before, path, guard):
            from installer_mapped_fresh_publication import publication
            with publication(service, finder_guard=guard, create_from=before):
                pass
            original = path.read_bytes()
            store = self.joined.data/'identity'/'store.json'
            store.write_bytes(store.read_bytes()+b'\n')
            with self.assertRaises(ValueError), publication(service, finder_guard=guard):
                pass
            self.assertEqual(path.read_bytes(), original)

    def test_mapped_first_receipt_interruption_keeps_unpublished_scratch(self):
        class PowerLoss(BaseException):
            pass
        with self.prepared_mapped_slots() as (service, before, path, guard):
            from installer_mapped_fresh_publication import publication
            rename = tx._rename_restore_exclusive
            def stop_before_receipt(parent, source, target, dest):
                if dest == path.name and source.startswith(path.name+'.tmp-'):
                    raise PowerLoss()
                return rename(parent, source, target, dest)
            with (patch.object(tx, '_rename_restore_exclusive', side_effect=stop_before_receipt),
                  self.assertRaises(PowerLoss), publication(service, finder_guard=guard, create_from=before)):
                pass
            scratch, = path.parent.iterdir()
            self.assertTrue(scratch.name.startswith(path.name+'.tmp-'))
            self.assertFalse(path.exists())
            self.assertEqual(json.loads(scratch.read_bytes())['state'], 'prepared')
            with self.assertRaises(ValueError), publication(service, finder_guard=guard):
                pass
            self.assertEqual(json.loads(self.joined.fence.read_bytes())['schema'], 3)
            self.assertFalse(any(slot.exists() for slot in service.driver.old_slots.values()))
            self.assertTrue(scratch.is_file())

    def test_mapped_interrupted_rewrite_holds_prior_bytes_and_scratch(self):
        from installer_mapped_fresh_publication import publication, recover_pending, committed_snapshot
        class PowerLoss(BaseException):
            pass
        with self.prepared_mapped_slots() as (service, before, path, guard):
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                prepared = path.read_bytes()
                replace = os.replace
                def stop_before_rewrite(source, dest, **kwargs):
                    if dest == path.name and source.startswith(path.name+'.tmp-'):
                        raise PowerLoss()
                    return replace(source, dest, **kwargs)
                with patch.object(os, 'replace', side_effect=stop_before_rewrite), self.assertRaises(PowerLoss):
                    tx.publish_closed(path, moves, anchors=anchors, records=records)
            saved = {p.name:p.read_bytes() for p in path.parent.iterdir()}
            self.assertEqual(len(saved), 2)
            self.assertEqual(saved[path.name], prepared)
            with self.assertRaises(ValueError):
                recover_pending(service, finder_guard=guard, verify_approval=lambda *args:True)
            with self.assertRaises(ValueError):
                committed_snapshot(service, finder_guard=guard)
            self.assertEqual(saved, {p.name:p.read_bytes() for p in path.parent.iterdir()})
            self.assertTrue(all(not move.destination.exists() for move in moves))

    def test_mapped_pending_checks_both_selected_file_ids_volume_and_approval(self):
        from installer_mapped_fresh_publication import publication, recover_pending
        apply = fresh.installer_apply
        with self.prepared_mapped_slots() as (service, before, path, guard):
            with publication(service, finder_guard=guard, create_from=before):
                pass
            original = path.read_bytes()
            select = apply._fresh_apply_selection
            for key in ('configIdentity', 'workspaceIdentity'):
                def changed_observation(*args, **kwargs):
                    selection = select(*args, **kwargs)
                    uuid, file_id = selection[key]
                    selection[key] = [uuid, file_id+1]
                    return selection
                with (self.subTest(selection=key), patch.object(apply, '_fresh_apply_selection', changed_observation),
                      self.assertRaises(ValueError), publication(service, finder_guard=guard)):
                    pass
            uuid, root = service.volume.mount_identity()
            with (patch.object(service.volume, 'mount_identity', return_value=[uuid+1, root]),
                  self.assertRaises(ValueError), publication(service, finder_guard=guard)):
                pass
            with self.assertRaises(ValueError):
                recover_pending(service, finder_guard=guard, verify_approval=lambda *args:False)
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_mapped_committed_read_after_normal_store_change_pins_final_bytes(self):
        from hashlib import sha256
        from installer_mapped_fresh_publication import publication, committed_snapshot
        with self.prepared_mapped_slots() as (service, before, path, guard):
            with publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                tx.publish(path, moves, anchors=anchors, records=records, verify_originals=records.recheck,
                           check_startup=self.joined.fixture.checked)
                self.joined.fixture.checked.assert_called_once()
            final = path.read_bytes()
            store = self.joined.data/'identity'/'store.json'
            store.write_bytes(store.read_bytes()+b'\n')
            log = service.driver.old_slots['runtime']/'.zeroos-runtime'/'api-startup.log'
            log.write_bytes(b'ordinary operational fixture')
            finished = committed_snapshot(service, finder_guard=guard)
            self.assertEqual(log.read_bytes(), b'ordinary operational fixture')
            self.assertEqual(finished['receiptSHA256'], sha256(final).hexdigest())
            self.assertEqual(finished['receiptIdentity'], service.volume.identity_at(path))
            self.assertIn('passed the isolated startup check', finished['result']['message'])
            self.assertEqual(list(path.parent.iterdir()), [path])
            unexpected = log.with_name('unlisted-fixture')
            unexpected.write_bytes(b'unknown fixture')
            with self.assertRaises(ValueError):
                committed_snapshot(service, finder_guard=guard)
            self.assertEqual(unexpected.read_bytes(), b'unknown fixture')
            unexpected.unlink()
            (path.parent/'unrelated-fixture').write_bytes(b'disposable')
            with self.assertRaises(ValueError):
                committed_snapshot(service, finder_guard=guard)
            self.assertEqual(final, path.read_bytes())

    def test_finder_mapped_install_reaches_approval_and_decline_leaves_no_pair(self):
        from installer_official_actions import _fresh_install, _install_cleanup

        j = self.joined
        j.authority.approve_fresh.return_value = False
        with self.admitted() as (service, package, manifest), patch.object(tx, 'publish') as publish:
            path = fresh.offer_path(j.fixture.home, package)
            delivery = SimpleNamespace(
                home=service.home, applications=service.applications, package=package,
                checked_manifest=lambda selected: manifest if selected == package else None,
                target_manifest_bytes=lambda: service.manifest_bytes, running_issuer=service.running_issuer,
                sealed_members=service.sealed_members, signing=None, _admission_stamp=None,
            )
            offer = (path, fresh.read_object(path))
            with self.assertRaisesRegex(ValueError, 'installation was not approved'):
                try:
                    _fresh_install(delivery, j.volume, j.authority, offer)
                finally:
                    # F5: the caller's one Finder-mutex cleanup removes the offer (gate 2026-12-07 §4.1).
                    _install_cleanup(service.support, offer, [], j.volume, j.authority)
            j.authority.approve_fresh.assert_called_once()
            self.assertEqual(j.authority.approve_fresh.call_args.args[0], 'install')
            publish.assert_not_called()
            self.assertFalse(path.exists())
            self.assertFalse(any((j.fixture.apps/name).exists() for name in native.APPS))
            self.assertFalse(j.fence.exists())
            self.assertFalse(j.workspace.exists())
            self.assertFalse((j.support/'runtimes').exists())
            self.assertFalse((j.support/'installer-history').exists())

    def test_approved_mapped_install_enrolls_and_clears_the_fence(self):
        import installer_startup
        from installer_enrollment import seal_path
        import release_preflight

        j = self.joined
        with (self.admitted() as (service, _, _),
              patch.object(installer_startup, 'check_verified_startup', return_value=None)):
            release_preflight.installed_release.return_value = (
                {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {}, service.driver.old_slots['runtime'])
            receipt = service.install(j.token)
            row = json.loads(receipt.read_bytes())
            self.assertEqual((row['version'], row['state']), (3, 'committed'))
            self.assertEqual(row['identities'], [j.volume.identity_at(service.driver.old_slots[step.removeprefix('publish-')])
                                                for step in row['steps']])
            target = row['placement']['target']
            runtime = j.support/'runtimes'/'mlx'/target['installedDigest']
            self.assertEqual(j.volume.identity_at(runtime), [target['volumeUUID'], target['digestFileID']])
            self.assertTrue(seal_path(service.driver.root).is_file())
            self.assertFalse(j.fence.exists())

    def test_mapped_install_reports_real_staged_copy_progress_before_verification(self):
        import installer_startup
        import release_preflight

        j = self.joined
        with (self.admitted() as (service, _, _),
              patch.object(installer_startup, 'check_verified_startup', return_value=None),
              patch.object(fresh, '_progress') as progress):
            release_preflight.installed_release.return_value = (
                {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {}, service.driver.old_slots['runtime'])
            service.install(j.token, progress_enabled=True)
        codes = [call.args[1] for call in progress.call_args_list if call.args[0]]
        self.assertEqual([code for code in codes if code >= 0xe5], [0xe5, 0xe6, 0xe7, 0xe8, 0xe9])
        counts = [code - 0x80 for code in codes if 0x80 <= code <= 0xe4]
        self.assertEqual(counts, sorted(set(counts)))
        self.assertGreater(len(counts), 2)
        self.assertEqual(counts[-1], 100)
        self.assertLess(codes.index(5), codes.index(0xe5))
        self.assertLess(codes.index(0xe4), codes.index(0xe9))
        self.assertLess(codes.index(0xe9), codes.index(6))

    def _launcher_check(self, service, release=None, media_host=None):
        from contextlib import ExitStack, nullcontext
        import installer_mapped_fresh_launch as launch_receipt
        import installer_volume_identity
        import launcher

        j = self.joined
        release = release or service.driver.old_slots['runtime']
        with (ExitStack() as stack,
              patch.object(launch_receipt, '_APPLICATIONS', service.applications),
              patch.object(installer_volume_identity, 'system_data_volume', side_effect=lambda: nullcontext(j.volume)),
              (release/'.zeroos-runtime'/'launcher.lock').open('ab') as lock):
            return launcher.hold_layer_one_locks(stack, home=service.home, configuration=j.config,
                                                 own_lock=lock, data=j.data, media_host=media_host,
                                                 mapped_release=(release, service.manifest['runtimeInventorySha256']))

    def _installed_fresh(self, service):
        import installer_startup
        import release_preflight

        j = self.joined
        startup = patch.object(installer_startup, 'check_verified_startup', return_value=None)
        startup.start()
        self.addCleanup(startup.stop)
        release_preflight.installed_release.return_value = (
            {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {}, service.driver.old_slots['runtime'])
        receipt = service.install(j.token)
        return receipt, json.loads(receipt.read_bytes())['placement']['target']

    def test_start_parent_policy_and_both_signed_inventories(self):
        import installer_mapped_fresh_launch as launch
        from contextlib import ExitStack
        from unittest.mock import call

        for uid, gid, mode in [(0,80,0o775), (0,80,0o755), (501,80,0o775), (0,20,0o775), (0,80,0o777)]:
            info = SimpleNamespace(st_uid=uid, st_gid=gid, st_mode=mode)
            if uid == 0 and gid == 80 and mode != 0o777:
                launch._require_system_parent(info)
            else:
                with self.assertRaises(ValueError):
                    launch._require_system_parent(info)
        manifest = dict(signing={}, apps={name:[name] for name in launch.installer.APPS})
        with ExitStack() as stack:
            def mock(name, **kwargs):
                return stack.enter_context(patch(name, **kwargs))
            mock('installer_public_signing.public_signing_line', return_value='expected')
            mock('installer_signing_trust.read_manifest_signing', return_value='candidate')
            signed = mock('installer_signing_trust.verify_official_artifact')
            hashes = mock('installed_controller_handoff.code_directory_hash', return_value='fixed')
            contents = mock('rollback_kit.inventory', side_effect=lambda app:[app.name])
            launch._verify_pair(manifest)
            self.assertEqual(signed.call_args_list, [
                call('expected','candidate',name,launch._APPLICATIONS/name) for name in launch.installer.APPS])
            hashes.side_effect = ['a','a','b','c']
            with self.assertRaises(ValueError):
                launch._verify_pair(manifest)
            hashes.side_effect = None
            contents.side_effect = lambda app:['changed'] if app.name == 'ZER0.app' else [app.name]
            with self.assertRaises(ValueError):
                launch._verify_pair(manifest)

    def test_start_only_with_authenticated_replacement_parent(self):
        from hashlib import sha256
        from installer_enrollment import seal_path
        import installer_mapped_fresh_launch as launch

        j = self.joined
        with self.admitted() as (s, _, _), patch.object(launch, '_APPLICATIONS', s.applications):
            receipt, target = self._installed_fresh(s)
            raw = receipt.read_bytes()
            seal = seal_path(s.driver.root)
            original = seal.read_bytes()
            args = dict(home=s.home, release=s.driver.old_slots['runtime'],
                        inventory_pin=target['inventorySHA256'], volume=j.volume)
            def start():
                return launch.verify_replaced_parent(receipt, raw, data=j.data, config=j.config, **args)
            baseline = launch.observe_committed(receipt, raw, **args)
            root = s.applications
            old = root.with_name('old-app-parent')
            root.rename(old)
            root.mkdir()
            for child in old.iterdir():
                child.rename(root/child.name)
            with self.assertRaises(ValueError):
                launch.observe_committed(receipt, raw, **args)
            with self.assertRaises(ValueError):
                start()
            with patch.object(launch, '_require_system_parent'), patch.object(
                    launch, '_reader_digest', return_value=sha256(original).hexdigest()) as reader, patch.object(
                    launch, '_verify_pair') as pair:
                for _ in range(2):
                    interpreter, proof = start()
                    self.assertEqual(interpreter, baseline)
                    self.assertEqual(len(proof), 4)
                self.assertEqual(pair.call_count, 2)
                import launcher
                host = SimpleNamespace(media_workspace=None)
                self.assertEqual(self._launcher_check(s, media_host=host)[1], baseline)
                self.assertEqual(host.media_workspace, proof)
                with self.assertRaises(launcher.InstallationCheckRequired):
                    self._launcher_check(s)
                reader.return_value = '0'*64
                with self.assertRaises(launcher.InstallationCheckRequired):
                    self._launcher_check(s, media_host=SimpleNamespace())
                with self.assertRaises(ValueError):
                    start()
                reader.return_value = sha256(original).hexdigest()
                j.fence.mkdir()
                try:
                    with self.assertRaises(ValueError):
                        start()
                finally:
                    j.fence.rmdir()
                pair.side_effect = ValueError('invalid signature')
                with self.assertRaises(ValueError):
                    start()
                def change_child(*args):
                    app = root/'ZER0.app'
                    app.rename(old/app.name)
                    app.mkdir()
                pair.side_effect = change_child
                with self.assertRaises(ValueError):
                    start()
                self.assertEqual(seal.read_bytes(), original)
                self.assertEqual(receipt.read_bytes(), raw)

    def test_media_workspace_requires_exact_authenticated_fresh_archive_and_current_roots(self):
        from hashlib import sha256
        from installer_enrollment import seal_path
        import installer_mapped_fresh_launch as launch

        j = self.joined
        with self.admitted() as (service, _, _), patch.object(launch, '_APPLICATIONS', service.applications):
            receipt, target = self._installed_fresh(service)
            raw = receipt.read_bytes()
            seal = seal_path(service.driver.root)
            original = seal.read_bytes()
            arguments = dict(home=service.home, release=service.driver.old_slots['runtime'],
                             inventory_pin=target['inventorySHA256'], data=j.data, config=j.config,
                             volume=j.volume, authenticated_digest=sha256(original).hexdigest())
            def check(**changes):
                return launch.observe_media_workspace(receipt, raw, **{**arguments, **changes})
            self.assertEqual(check(), {'data':j.volume.identity_at(j.data), 'config':j.volume.identity_at(j.config)})
            for changes in ({'authenticated_digest':'0'*64}, {'inventory_pin':'0'*64}, {'data':j.config},
                            {'config':j.data}, {'authenticated_digest':None}):
                with self.subTest(changes=list(changes)), self.assertRaises((ValueError,TypeError)):
                    check(**changes)
            for path in (receipt.parent/'extra', service.driver.root/'v2', j.fence):
                path.mkdir()
                try:
                    with self.assertRaises(ValueError):
                        check()
                finally:
                    path.rmdir()
            self.assertEqual(seal.read_bytes(), original)
            self.assertEqual(receipt.read_bytes(), raw)

    def _apps_update(self, service, fresh, current, previous, name, tx, *, events=None, stamp=True, rename=True,
                     reason='handoff'):
        """Records of an apps-only Update (lead decision A1) that selected a release with the same runtime digest."""
        from hashlib import sha256
        import installer_maintenance_engine as engine
        from installer_enrolled_cutover import layout
        from installer_maintenance_transport import persist_selected_door_stamp

        j = self.joined
        kept = j.support/'installer-starting'
        manifest = json.loads((kept/(previous+'.json')).read_bytes())
        raw = engine.canonical({**manifest, 'releaseID': name, 'fixtureUpdate': tx})
        target = sha256(raw).hexdigest()
        (kept/(target+'.json')).write_bytes(raw)
        (kept/(target+'.json')).chmod(0o600)
        releases = j.support/'releases'
        release = releases/name
        if rename:
            current.rename(release)
            current.with_name(current.name+'.inventory.json').rename(releases/(name+'.inventory.json'))
        root = service.driver.root
        history = layout(root, create=True)/'maintenance-history'
        plan = engine.Plan(tx, previous, target, *['a'*64]*6, migration_bytes=0, action='update-apps')
        door = engine.canonical({'transaction': tx, 'release': name, 'token': 'b'*64})
        root_id = j.volume.identity_at(root)
        approval = 'c'*64
        row = {'schema': 2, 'approval': approval, 'root': root_id, 'plan': plan.__dict__,
               'scope': {'data': j.volume.identity_at(j.data), 'config': j.volume.identity_at(j.config),
                         'releases': j.volume.identity_at(releases)},
               'events': list(events or engine.APPS_ONLY_FORWARD), 'reason': reason,
               'stamp': engine.digest(door), 'checkpoint': None, 'warnings': [], 'mac': 'd'*64,
               'binding': engine.digest(engine.canonical([plan.__dict__, root_id, approval, engine.digest(door)]))}
        engine.place_record(history/(tx+'.json'), row)
        placement = {key: fresh[key] for key in ('inventorySHA256', 'installedDigest', 'volumeUUID',
                                                 'parentFileID', 'digestFileID')}
        body = {'schema': 4, 'transaction': tx, 'action': 'update-apps',
                'packages': [[target, '1'*64+':'+'2'*40], [previous, '1'*64+':'+'2'*40]],
                'selected': {'data': str(j.data), 'config': str(j.config), 'zvid': [False, None],
                             'dataIdentity': row['scope']['data'], 'dataStore': 'fixture-store',
                             'configSha256': '9'*64},
                'runtime': {'prior': {**placement, 'manifestSHA256': previous},
                            'target': {**placement, 'manifestSHA256': target}}, 'targetVersion': '1.2.0'}
        engine.place_record(history/(tx+'.scope'), {'body': body, 'mac': 'e'*64})
        if stamp:
            (root/'doors').mkdir(mode=0o700, exist_ok=True)
            persist_selected_door_stamp(root/'doors', tx, door)
        return release, target

    def test_launcher_follows_committed_apps_only_updates_from_a_to_b_to_c(self):
        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, fresh = self._installed_fresh(service)
            raw = receipt.read_bytes()
            interpreter = j.support/'runtimes'/'mlx'/fresh['installedDigest']/self.descriptor['interpreter']
            a = service.driver.old_slots['runtime']
            b, pin_b = self._apps_update(service, fresh, a, fresh['manifestSHA256'], 'fixture-b', '1'*32)
            _, selected = self._launcher_check(service, b)
            self.assertEqual(selected, interpreter)
            c, _ = self._apps_update(service, fresh, b, pin_b, 'fixture-c', '2'*32)
            _, selected = self._launcher_check(service, c)
            self.assertEqual(selected, interpreter)
            # The superseded Fresh receipt is read, never rewritten.
            self.assertEqual(receipt.read_bytes(), raw)

    def test_launcher_refuses_unproven_apps_only_update_evidence(self):
        import installer_maintenance_engine as engine
        import launcher

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, fresh = self._installed_fresh(service)
            raw = receipt.read_bytes()
            a = service.driver.old_slots['runtime']
            b, pin_b = self._apps_update(service, fresh, a, fresh['manifestSHA256'], 'fixture-b', '1'*32)
            self._launcher_check(service, b)
            history = service.driver.root/'v2'/'maintenance-history'
            stamp = service.driver.root/'doors'/('.zeroos-maintenance-door-'+'1'*32)

            def refused(change, undo):
                change()
                try:
                    with self.assertRaises(launcher.LayerOneRefusal):
                        self._launcher_check(service, b)
                finally:
                    undo()
                self._launcher_check(service, b)

            def swap(path, value):
                original = path.read_bytes()
                def change():
                    path.chmod(0o600)
                    path.write_bytes(engine.canonical(value(json.loads(original))))
                return change, lambda: path.write_bytes(original)

            def moved(path):
                return (lambda: path.rename(path.with_name('held')), lambda: path.with_name('held').rename(path))

            journal, scope = history/('1'*32+'.json'), history/('1'*32+'.scope')
            refused(*moved(stamp))
            refused(*swap(stamp, lambda row: {**row, 'token': 'f'*64}))
            refused(*swap(journal, lambda row: {**row, 'events': row['events'][:-1]}))
            # Review R4 (mutant M19): without a MAC the exact forward grammar is the launcher's only
            # structural check, so a list that merely ends in committed is not a committed Update.
            refused(*swap(journal, lambda row: {**row, 'events': [event for event in row['events']
                                                                  if event != 'checks-passed']}))
            refused(*swap(journal, lambda row: {**row, 'events': ['approved', 'committed']}))
            refused(*swap(journal, lambda row: {**row, 'binding': '9'*64}))
            refused(*swap(journal, lambda row: {**row, 'plan': {**row['plan'], 'action': 'update'}}))
            refused(*swap(scope, lambda row: {**row, 'body': {**row['body'], 'runtime': {
                **row['body']['runtime'], 'target': {**row['body']['runtime']['target'], 'digestFileID': 1}}}}))
            refused(*swap(scope, lambda row: {**row, 'body': {**row['body'], 'schema': 3}}))
            refused(*swap(scope, lambda row: {**row, 'body': {**row['body'], 'selected': {
                **row['body']['selected'], 'dataIdentity': [1, 1]}}}))
            refused(*moved(scope))
            refused(*swap(receipt, lambda row: {**row, 'state': 'checking-startup'}))
            # A rolled-back attempt never selects its target.
            events = [*engine.APPS_ONLY_FORWARD[:6], *engine.APPS_ONLY_REVERSE]
            refused(*swap(journal, lambda row: {**row, 'events': events}))
            # A second committed update from the same release, or a later one past B, supersedes B.
            for tx in ('3'*32, '4'*32):
                previous = fresh['manifestSHA256'] if tx == '3'*32 else pin_b
                self._apps_update(service, fresh, b, previous, 'fixture-x', tx, rename=False)
                with self.assertRaises(launcher.LayerOneRefusal):
                    self._launcher_check(service, b)
                for suffix in ('.json', '.scope'):
                    (history/(tx+suffix)).unlink()
                self._launcher_check(service, b)
            # The mapped runtime bytes still have to match the running inventory.
            interpreter = (j.support/'runtimes'/'mlx'/fresh['installedDigest']/self.descriptor['interpreter']).resolve()
            original = interpreter.read_bytes()
            interpreter.chmod(0o755)
            interpreter.write_bytes(b'x'*len(original))
            with self.assertRaises(launcher.LayerOneRefusal):
                self._launcher_check(service, b)
            interpreter.write_bytes(original)
            interpreter.chmod(0o555)
            self._launcher_check(service, b)
            self.assertEqual(receipt.read_bytes(), raw)

    def test_launcher_refuses_a_pending_apps_only_update_and_starts_after_cancel(self):
        """A4 guard: the pending record blocks ordinary start; a cancelled attempt leaves A startable."""
        import installer_maintenance_engine as engine
        import launcher

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, fresh = self._installed_fresh(service)
            raw = receipt.read_bytes()
            a = service.driver.old_slots['runtime']
            _, interpreter = self._launcher_check(service)
            tx = '5'*32
            events = [*engine.APPS_ONLY_FORWARD[:6], *engine.APPS_ONLY_REVERSE]
            self._apps_update(service, fresh, a, fresh['manifestSHA256'], 'fixture-b', tx, events=events,
                              rename=False, reason='interrupted')
            row = json.loads((service.driver.root/'v2'/'maintenance-history'/(tx+'.json')).read_bytes())
            pending = service.driver.root/'pending.json'
            engine.place_record(pending, {'scope': 'installed-cutover-v2', 'transaction': tx,
                                          'binding': row['binding']})
            with self.assertRaises(launcher.LayerOneRefusal):
                self._launcher_check(service)
            pending.unlink()
            self.assertEqual(self._launcher_check(service)[1], interpreter)
            self.assertEqual(receipt.read_bytes(), raw)

    def test_prior_release_starts_beside_a_placed_target_runtime_after_rollback(self):
        """B3b (A2): rollback after the runtime move leaves the target digest and a partial; A still starts."""
        import installer_maintenance_engine as engine

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, fresh = self._installed_fresh(service)
            raw = receipt.read_bytes()
            a = service.driver.old_slots['runtime']
            _, interpreter = self._launcher_check(service)
            mlx = j.support/'runtimes'/'mlx'
            tx = '6'*32
            for name in ('f'*64, '.partial-'+tx):
                (mlx/name).mkdir(mode=0o700)
                (mlx/name/'module.py').write_bytes(b'# another runtime\n')
                (mlx/name).chmod(0o555)
            self.addCleanup(lambda: [(mlx/name).chmod(0o700) for name in ('f'*64, '.partial-'+tx)
                                     if (mlx/name).exists()])
            swap = engine.APPS_ONLY_FORWARD.index('apps-swapping')+1
            events = [*engine.APPS_ONLY_FORWARD[:swap], *engine.APPS_ONLY_REVERSE]
            self._apps_update(service, fresh, a, fresh['manifestSHA256'], 'fixture-b', tx, events=events,
                              rename=False, reason='attestation', stamp=False)
            self.assertEqual(self._launcher_check(service)[1], interpreter)
            self.assertEqual(receipt.read_bytes(), raw)

    def test_ordinary_launcher_accepts_completed_mapped_install_history(self):
        import installer_startup
        import release_preflight
        import launcher

        j = self.joined
        with (self.admitted() as (service, _, _),
              patch.object(installer_startup, 'check_verified_startup', return_value=None)):
            release_preflight.installed_release.return_value = (
                {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {}, service.driver.old_slots['runtime'])
            receipt = service.install(j.token)
            raw = receipt.read_bytes()
            digest = json.loads(raw)['placement']['target']['installedDigest']
            runtime = j.support/'runtimes'/'mlx'/digest
            interpreter = runtime/self.descriptor['interpreter']
            _, selected_python = self._launcher_check(service)
            self.assertEqual(selected_python, interpreter)
            receipt.rename(receipt.with_suffix('.preserved'))
            with self.assertRaises(launcher.LayerOneRefusal):
                self._launcher_check(service)
            descriptor = service.driver.old_slots['runtime']/'ai-runtime.json'
            descriptor.rename(descriptor.with_suffix('.preserved'))
            with self.assertRaises(launcher.LayerOneRefusal):
                self._launcher_check(service)
            descriptor.with_suffix('.preserved').rename(descriptor)
            receipt.with_suffix('.preserved').rename(receipt)
            original = interpreter.resolve().read_bytes()
            interpreter.resolve().chmod(0o755)
            interpreter.resolve().write_bytes(b'x'*len(original))
            interpreter.resolve().chmod(0o555)
            with self.assertRaises(launcher.LayerOneRefusal):
                self._launcher_check(service)
            interpreter.resolve().chmod(0o755)
            interpreter.resolve().write_bytes(original)
            interpreter.resolve().chmod(0o555)
            for change in ({'state': 'checking-startup'}, {'binding': '9'*64}):
                replacement = encoded({**json.loads(raw), **change})
                receipt.write_bytes(replacement)
                with self.assertRaises(launcher.LayerOneRefusal):
                    self._launcher_check(service)
                self.assertEqual(receipt.read_bytes(), replacement)
            receipt.write_bytes(raw)
            runtime.rename(runtime.with_name('preserved-fixture-runtime'))
            runtime.mkdir(mode=0o555)
            with self.assertRaises(launcher.LayerOneRefusal):
                self._launcher_check(service)
            self.assertEqual(receipt.read_bytes(), raw)
            with self.assertRaises(ValueError):
                tx.report(receipt)

    def _history_reader(self, service):
        """INST-206: the one history reader exactly as Check, Install keeping data, the installed screen and
        the Update path call it (no launcher observation), on the system volume the fixture stands in for."""
        from contextlib import nullcontext
        import installer_mapped_fresh_launch as launch_receipt
        import installer_volume_identity

        j = self.joined
        with (patch.object(launch_receipt, '_APPLICATIONS', service.applications),
              patch.object(installer_volume_identity, 'system_data_volume',
                           side_effect=lambda: nullcontext(j.volume))):
            tx.assert_no_pending(j.support/'installer-history')

    def test_inst206_one_reader_reads_a_real_finished_fresh_install_with_the_lock_free_or_held(self):
        import fcntl

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, _ = self._installed_fresh(service)
            raw = receipt.read_bytes()
            self.assertEqual((json.loads(raw)['version'], json.loads(raw)['state']), (3, 'committed'))
            before = sorted(str(path) for path in j.support.rglob('*'))
            self._history_reader(service)
            # zeroOS running: its launcher holds installation.lock for its whole life. The reader takes no lock.
            with (j.support/'installation.lock').open('rb') as held:
                fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self._history_reader(service)
            self.assertEqual(receipt.read_bytes(), raw)
            self.assertEqual(sorted(str(path) for path in j.support.rglob('*')), before)

    def test_inst206_check_on_a_real_finished_install_never_says_recovery_with_the_lock_free_or_held(self):
        # The real Check (lock-free double read) over the real admission on a real finished Fresh install.
        # This fixture's install is on the local qualification signing line, so after the history reader and
        # the seal the admission stops at the kept-release line check (START_UNSUPPORTED). It must reach that
        # comparison with the installed tip, never report "an earlier installation needs recovery".
        import fcntl
        from contextlib import nullcontext
        import installer_apps_update_admission as admission
        import installer_mapped_fresh_launch as launch_receipt
        import installer_production_issuer as issuer
        import installer_volume_identity
        from installer_public_chooser import CheckResult

        class HeldDelivery(issuer._AuthenticatedEnrolledDelivery):
            """The live verified carrier is the platform boundary; the fixture supplies its checked manifest."""
            def __init__(self, service):
                self.package, self.home, self.applications = service.package, service.home, service.applications
                self.signing, self._manifest = None, service.manifest

            def _check_live(self):
                pass

            def checked_manifest(self, package):
                assert package == self.package
                return self._manifest

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, target = self._installed_fresh(service)
            raw = receipt.read_bytes()
            reached = []
            real_kept_prior = admission._kept_prior

            def kept_prior(home, tip, line):
                reached.append(tip)
                return real_kept_prior(home, tip, line)

            delivery = HeldDelivery(service)
            with (patch.object(issuer, '_AuthenticatedEnrolledDelivery', HeldDelivery),
                  patch.object(admission, '_kept_prior', kept_prior),
                  patch.object(launch_receipt, '_APPLICATIONS', service.applications),
                  patch.object(installer_volume_identity, 'system_data_volume',
                               side_effect=lambda: nullcontext(j.volume))):
                self.assertIs(admission.check_result(delivery, j.volume, j.authority, j.running_issuer),
                              CheckResult.START_UNSUPPORTED)
                with (j.support/'installation.lock').open('rb') as held:
                    fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.assertTrue(admission.installation_in_use(service.home))
                    self.assertIs(admission.check_result(delivery, j.volume, j.authority, j.running_issuer),
                                  CheckResult.START_UNSUPPORTED)
            self.assertEqual(reached, [target['manifestSHA256']]*4)
            self.assertEqual(receipt.read_bytes(), raw)
            j.authority.confirm.assert_not_called()

    def test_inst206_check_on_a_real_finished_mapped_install_is_up_to_date_and_still_sees_a_changed_runtime(self):
        # Review finding 1: from a real finished version-3 mapped install through the real Check to its result.
        # Real: receipt, seal, enrollment, records, kept manifest, selection, the history reader, Check's double
        # read and lock handling, verify_installed, the shared mapped verifier and the mapped runtime bytes.
        # Stand-ins, as in installer-apps-runtime.test.py (B4c): this fixture is built on the local qualification
        # signing line, so the Developer ID line reading and the codesign probes are replaced; and the
        # app-signature and release-profile half of release_preflight.installed_release is replaced (the
        # fixture's apps and release shell are stand-ins without signatures or a release profile). Its
        # runtime half stays the real reader's: the inline post-use reader without a mapped verifier, the
        # caller's mapped verifier otherwise.
        import fcntl
        from hashlib import sha256
        from contextlib import ExitStack, nullcontext
        import installer_apps_update_admission as admission
        import installer_mapped_fresh_launch as launch_receipt
        import installer_production_issuer as issuer
        import installer_signing_trust as trust
        import installer_starting_release as starting
        import installer_volume_identity
        from installer_public_chooser import CheckResult

        def release_line(manifest):
            # A Developer ID line naming the installed apps' own bundle identifiers.
            roles = dict(manifest['localSigning']['applications'], helper='fixture.helper', issuer='fixture.issuer',
                         carrier='fixture.carrier', outer='fixture.outer')
            return trust.read_manifest_signing({'schema': 3, 'signing': {
                'schema': 2, 'kind': 'developer-id', 'team': 'FIXTUREABC', 'identifiers': roles,
                'entitlementProfile': '0'*64}})

        class HeldDelivery(issuer._AuthenticatedEnrolledDelivery):
            def __init__(self, service):
                self.package, self.home, self.applications = service.package, service.home, service.applications
                self.signing, self._manifest = line, service.manifest

            def _check_live(self):
                pass

            def checked_manifest(self, package):
                assert package == self.package
                return self._manifest

        def helper_pin(manifest, expected_signing):
            self.assertIs(expected_signing, line)
            return manifest['keyHelper']['sha256']+':'+manifest['keyHelper']['cdhash']

        reads = []

        def installed_reader(home, applications, *, trusted=None, expected_signing=None, _mapped_verifier=None):
            from zeroos_doctor import preflight_runtime, proof_rows
            self.assertIs(expected_signing, line)
            reads.append('mapped' if _mapped_verifier is not None else 'inline')
            binding = json.loads((applications/'zeroOS.app/Contents/Resources/zeroos-controller.json').read_bytes())
            release = binding['releaseID']
            base = Path(home)/native.SUPPORT/'releases'
            runtime, proof = base/release, base/(release+'.inventory.json')
            raw = proof.read_bytes()
            if not sha256(raw).hexdigest() == binding['runtimeInventorySha256'] == trusted['runtimeInventorySha256']:
                raise ValueError('Inventory anchor')
            if _mapped_verifier is None:
                preflight_runtime(runtime, proof_rows(raw))
                native.immutable_runtime(runtime, proof)
            else:
                _mapped_verifier(runtime, proof)
            return {'status': 'PASS', 'releaseID': release}, {}, runtime

        j = self.joined
        with self.admitted() as (service, _, _):
            line = release_line(service.manifest)
            receipt, target = self._installed_fresh(service)
            raw = receipt.read_bytes()
            delivery = HeldDelivery(service)

            def check():
                return admission.check_result(delivery, j.volume, j.authority, j.running_issuer)

            with ExitStack() as stack:
                for owner, name, value in (
                        (issuer, '_AuthenticatedEnrolledDelivery', HeldDelivery),
                        (launch_receipt, '_APPLICATIONS', service.applications),
                        (trust, 'read_manifest_signing', lambda manifest, **_: line),
                        (trust, 'verify_official_artifact', lambda *args, **kwargs: None),
                        (starting, '_require_signing', lambda expected, manifest: None),
                        (starting, '_validate_manifest', helper_pin),
                        (starting, '_verify_official_helper', lambda *args: None),
                        (starting, 'installed_release', installed_reader),
                        # The fixture login (as in installer-apps-update-admission): not the real account name.
                        (admission, '_login_account', lambda home: dict(j.account))):
                    stack.enter_context(patch.object(owner, name, value))
                stack.enter_context(patch.object(installer_volume_identity, 'system_data_volume',
                                                 side_effect=lambda: nullcontext(j.volume)))
                self.assertIs(check(), CheckResult.UP_TO_DATE)
                with (j.support/'installation.lock').open('rb') as held:  # zeroOS running
                    fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.assertIs(check(), CheckResult.UP_TO_DATE)

                # A really changed installation is still named: one byte of the mapped runtime.
                interpreter = (j.support/'runtimes'/'mlx'/target['installedDigest']/self.descriptor['interpreter']).resolve()
                original = interpreter.read_bytes()
                interpreter.chmod(0o755)
                interpreter.write_bytes(b'x'*len(original))
                interpreter.chmod(0o555)
                self.assertEqual(check(), (CheckResult.INSTALLATION_CHANGED, 'zeroOS'))
                self.assertEqual(set(reads), {'mapped'})
                interpreter.chmod(0o755)
                interpreter.write_bytes(original)
                interpreter.chmod(0o555)
                self.assertIs(check(), CheckResult.UP_TO_DATE)
            self.assertEqual(receipt.read_bytes(), raw)
            j.authority.confirm.assert_not_called()

    def test_inst206_a_finished_install_leaves_no_empty_stage_folders(self):
        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, _ = self._installed_fresh(service)
            name = '.zeroos-stage-'+receipt.stem
            self.assertFalse(os.path.lexists(j.support/name))
            self.assertFalse(os.path.lexists(service.applications/name))
            self.assertEqual([entry for entry in os.listdir(service.applications) if entry.startswith('.zeroos-stage-')],
                             [])
            self._history_reader(service)

    def test_inst206_a_launcher_without_its_release_pin_still_refuses_a_finished_mapped_install(self):
        from contextlib import ExitStack, nullcontext
        import installer_mapped_fresh_launch as launch_receipt
        import installer_volume_identity
        import launcher

        j = self.joined
        with self.admitted() as (service, _, _):
            self._installed_fresh(service)
            self._history_reader(service)
            release = service.driver.old_slots['runtime']
            with (ExitStack() as stack,
                  patch.object(launch_receipt, '_APPLICATIONS', service.applications),
                  patch.object(installer_volume_identity, 'system_data_volume',
                               side_effect=lambda: nullcontext(j.volume)),
                  (release/'.zeroos-runtime'/'launcher.lock').open('ab') as lock):
                with self.assertRaises(launcher.LayerOneRefusal):
                    launcher.hold_layer_one_locks(stack, home=service.home, configuration=j.config, own_lock=lock,
                                                  data=j.data, mapped_release=None)

    def test_inst206_a_too_deeply_nested_receipt_is_refused_cleanly_by_the_launcher(self):
        # Review finding 2: the reader re-raises read errors to the launcher's observer, so a damaged receipt
        # that is nested too deeply to read (RecursionError) must still end in the launcher's own refusal.
        from contextlib import ExitStack
        import uuid
        import launcher

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, _ = self._installed_fresh(service)
            history = receipt.parent
            os.replace(receipt, j.support/'finished-receipt-set-aside.json')
            damaged = history/(str(uuid.uuid4())+'.json')
            nested = b'['*4000 + b']'*4000
            damaged.write_bytes(nested)
            damaged.chmod(0o600)
            # Some CPython C JSON scanners accept this depth within the 8 KiB
            # receipt bound. Use the standard Python scanner for this payload
            # to exercise the launcher's RecursionError boundary on every host.
            decoder = json.JSONDecoder()
            decoder.scan_once = json.scanner.py_make_scanner(decoder)
            normal_loads = json.loads

            def loads(raw, *args, **kwargs):
                if raw == nested:
                    return decoder.decode(raw.decode('ascii'))
                return normal_loads(raw, *args, **kwargs)

            with patch.object(tx.json, 'loads', side_effect=loads):
                with self.assertRaises(RecursionError):
                    tx.assert_no_pending(history, observe_mapped_launch=lambda path, raw: None)
                with self.assertRaises(launcher.LayerOneRefusal) as mapped:
                    self._launcher_check(service)
                release = service.driver.old_slots['runtime']
                with ExitStack() as stack, (release/'.zeroos-runtime'/'launcher.lock').open('ab') as lock:
                    with self.assertRaises(launcher.LayerOneRefusal) as unmapped:
                        launcher.hold_layer_one_locks(stack, home=service.home, configuration=j.config, own_lock=lock,
                                                      data=j.data, mapped_release=None)
            for refused in (mapped, unmapped):
                self.assertIsInstance(refused.exception.__cause__, RecursionError)

    def test_inst206_a_changed_runtime_is_not_an_unfinished_install(self):
        # The receipt is finished; whether the apps and runtime still match is the later "changed" check,
        # so that real warning keeps its own message instead of "an earlier installation needs recovery".
        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, target = self._installed_fresh(service)
            interpreter = (j.support/'runtimes'/'mlx'/target['installedDigest']/self.descriptor['interpreter']).resolve()
            original = interpreter.read_bytes()
            interpreter.chmod(0o755)
            interpreter.write_bytes(b'x'*len(original))
            interpreter.chmod(0o555)
            self._history_reader(service)

    def test_inst206_one_reader_refuses_unfinished_forged_or_unknown_fresh_receipts(self):
        from installer_enrollment import seal_path

        j = self.joined
        with self.admitted() as (service, _, _):
            receipt, _ = self._installed_fresh(service)
            raw = receipt.read_bytes()
            self._history_reader(service)
            for change in ({'state': 'checking-startup'}, {'binding': '9'*64}, {'version': 4}):
                replacement = encoded({**json.loads(raw), **change})
                receipt.write_bytes(replacement)
                with self.assertRaises(ValueError):
                    self._history_reader(service)
                self.assertEqual(receipt.read_bytes(), replacement)
            receipt.write_bytes(raw)
            seal = seal_path(j.support/'installer-cutover')
            seal.rename(seal.with_suffix('.preserved'))
            with self.assertRaises(ValueError):  # no seal: the install never finished
                self._history_reader(service)
            seal.with_suffix('.preserved').rename(seal)
            j.fence.write_bytes(b'{}')
            j.fence.chmod(0o600)
            with self.assertRaises(ValueError):  # an attempt marker: Finish has first claim
                self._history_reader(service)
            j.fence.unlink()
            self._history_reader(service)
            self.assertEqual(receipt.read_bytes(), raw)

    def test_committed_finder_probe_refuses_changed_receipt_then_finish_reuses_publication(self):
        import installer_startup
        import installer_enrollment
        import release_preflight

        j = self.joined
        with (self.admitted() as (service, _, _),
              patch.object(installer_startup, 'check_verified_startup', return_value=None)):
            release_preflight.installed_release.return_value = (
                {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {}, service.driver.old_slots['runtime'])
            with (patch.object(installer_enrollment, 'publish_fresh_enrollment', side_effect=InterruptedError),
                  self.assertRaises(InterruptedError)):
                service.install(j.token)
            receipt, = (j.support/'installer-history').iterdir()
            raw, fence = receipt.read_bytes(), j.fence.read_bytes()
            self._launcher_check(service)
            with fresh.single_finder_writer(j.support) as guard:
                with patch.object(native, 'installation_lock', side_effect=AssertionError('Check must stay read-only')):
                    self.assertEqual(service.inspect_finish(finder_guard=guard)['receipt'], receipt.name)
                    replacement = json.loads(raw)
                    replacement['placement']['target']['digestFileID'] += 1
                    receipt.write_bytes(encoded(replacement))
                    with self.assertRaises(ValueError):
                        service.inspect_finish(finder_guard=guard)
                    self.assertEqual((receipt.read_bytes(), j.fence.read_bytes()), (encoded(replacement), fence))
                    receipt.write_bytes(raw)
            j.authority.reset_mock()
            self.assertEqual(service.finish(), receipt)
            j.authority.approve_fresh.assert_called_once()
            self.assertEqual(j.authority.approve_fresh.call_args.args[0], 'finish')
            self.assertFalse(j.fence.exists())
            self.assertEqual(receipt.read_bytes(), raw)

    def test_interrupted_mapped_preparation_keeps_fence_and_refuses_finish(self):
        j = self.joined
        with self.admitted() as (service, _, _):
            with patch.object(tx, 'begin', side_effect=InterruptedError), self.assertRaises(InterruptedError):
                service.install(j.token)
            fence = j.fence.read_bytes()
            self.assertEqual(json.loads(fence)['schema'], 3)
            with fresh.single_finder_writer(j.support) as guard, self.assertRaises((ValueError, FileNotFoundError)):
                service.inspect_finish(finder_guard=guard)
            j.authority.reset_mock()
            with self.assertRaises((ValueError, FileNotFoundError)):
                service.finish()
            j.authority.approve_fresh.assert_not_called()
            self.assertEqual(j.fence.read_bytes(), fence)
            self.assertFalse(any((j.fixture.apps/name).exists() for name in native.APPS))

    def test_older_fresh_entry_refuses_mapped_input_before_offer_or_setup(self):
        j = self.joined
        f = j.fixture
        with self.admitted() as (_, package, manifest):
            taken = fresh.offer_path(f.home, package)
            original = taken.read_bytes()
            for action in ('check', 'install'):
                with (self.subTest(action=action),
                      patch.object(fresh, 'verified_inputs', return_value=(f.home, f.apps, manifest)),
                      patch.object(fresh, 'fresh_plan', return_value=({'path':'fresh', 'status':'plan-only'}, True)),
                      patch.object(fresh, 'run_setup') as setup,
                      patch.object(fresh.installer_apply, 'apply') as publication):
                    with self.assertRaisesRegex(ValueError, 'AI runtime requires a newer installer'):
                        fresh.coordinate(action, j.token, package)
                    setup.assert_not_called()
                    publication.assert_not_called()
                    self.assertEqual(taken.read_bytes(), original)
                    self.assertFalse(j.fence.exists())
                    self.assertFalse(j.workspace.exists())

    def test_direct_legacy_fresh_apply_refuses_mapped_before_destination_setup(self):
        j = self.joined
        f = j.fixture
        with (self.admitted() as (_, package, manifest),
              patch.object(fresh.installer_apply, '_open_package', return_value=manifest),
              patch.object(native, 'qualification_destination') as destination,
              patch.object(fresh.installer_apply, '_apply_legacy') as publication):
            with self.assertRaisesRegex(ValueError, 'AI runtime requires a newer installer'):
                fresh.installer_apply.apply(f.home, f.apps, package, confirm_off=True)
            destination.assert_not_called()
            publication.assert_not_called()
            self.assertFalse(j.workspace.exists())

    def test_anchored_fresh_apply_refuses_mapped_package_before_lock_or_publication(self):
        j = self.joined
        f = j.fixture
        with (self.admitted() as (service, package, _),
              patch.object(native, 'installation_lock', side_effect=AssertionError('Mapped package reached the lock')) as lock,
              patch.object(native, 'stage_installation') as stage_installation):
            with self.assertRaisesRegex(ValueError, 'AI runtime requires a newer installer'):
                fresh.installer_apply.apply_fresh_anchored(
                    f.home, f.apps, package, new_receipt_name='2809f86a-9628-4c79-8abc-09a517c11454.json',
                    attempt=None, volume=j.volume, reverify_payload=j.reverify, sealed_members=service.sealed_members)
            lock.assert_not_called()
            stage_installation.assert_not_called()
            self.assertFalse((j.support/'installer-history').exists())
            self.assertFalse(any((f.apps/name).exists() for name in native.APPS))
            self.assertFalse(j.fence.exists())

    def test_copied_shell_is_verified_before_private_selection(self):
        j = self.joined
        path = j.fixture.root/'private-shell'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            shell = path/manifest['releaseID']
            copy = stage._copy_rows
            def change_after_copy(*args, **kwargs):
                copy(*args, **kwargs)
                selected = shell/'scripts/launcher.py'
                selected.chmod(0o644)
                selected.write_bytes(b'changed test fixture')
            with patch.object(stage, '_copy_rows', side_effect=change_after_copy), self.assertRaises(ValueError):
                stage._stage_shell(package[0], manifest, parent, j.volume, expected)
            self.assertEqual((shell/'scripts/launcher.py').read_bytes(), b'changed test fixture')
            self.assertFalse((j.support/'runtimes').exists())
            self.assertFalse((j.support/'installer-history').exists())
            self.assertFalse(any((j.fixture.apps/app).exists() for app in native.APPS))

    def test_private_stage_mode_and_owner_are_checked_before_creation(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            path.chmod(0o755)
            with self.assertRaisesRegex(ValueError, 'private runtime stage is unsafe'):
                stage._stage_digest(package[0], manifest, parent, '1'*32, j.volume, expected)
            self.assertEqual(os.listdir(parent), [])
            path.chmod(0o700)
            with patch.object(os, 'getuid', return_value=os.getuid()+1):
                with self.assertRaisesRegex(ValueError, 'private runtime stage is unsafe'):
                    stage._stage_digest(package[0], manifest, parent, '1'*32, j.volume, expected)
            self.assertEqual(os.listdir(parent), [])

    def test_replaced_digest_directory_after_private_rename_is_held(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            rename = stage._rename_restore_exclusive
            original = path/'displaced-fixture'
            def replace_after_rename(src, name, dst, digest):
                rename(src, name, dst, digest)
                (path/digest).rename(original)
                (path/digest).mkdir()
            with (patch.object(stage, '_rename_restore_exclusive', side_effect=replace_after_rename),
                  self.assertRaisesRegex(ValueError, 'copied runtime changed during its private rename')):
                stage._stage_digest(package[0], manifest, parent, '1'*32, j.volume, expected)
            self.assertEqual(inventory(original), inventory(self.runtime.shipped))
            self.assertEqual(list((path/self.descriptor['installedDigest']).iterdir()), [])
            self.assertFalse((j.support/'runtimes').exists())

    def test_s1_tree_and_independently_verified_shell_in_private_stage_after_real_setup(self):
        j = self.joined
        f = j.fixture
        with self.admitted() as (service, package, manifest):
            with fresh._unified_prepared_attempt(
                    package, f.home, f.apps, manifest, service.manifest_bytes, j.token,
                    j.volume, j.authority, reverify_payload=j.reverify) as (attempt, name, fence_id):
                with native.installation_lock(f.home, os.getuid()):
                    self.assertEqual(j.volume.identity_at(j.fence), fence_id)
                    self.assertEqual(attempt['applyAnchor']['receipt'], name)
                    fresh.require_unified_attempt(j.support, attempt)
                    self.assertTrue(j.settings.is_file())
                    self.assertTrue(j.reverify())
                    private = f.root/'private-projection'
                    with self.stage_parent(private) as (parent, expected):
                        selected = stage._stage_digest(package[0], manifest, parent, attempt['attemptNonce'],
                                                      j.volume, expected)
                    digest = self.descriptor['installedDigest']
                    self.assertEqual(j.volume.identity_at(private/digest), selected)
                    self.assertEqual(inventory(private/digest), inventory(self.runtime.shipped))
                    self.assertEqual(sorted(os.listdir(private)), [digest])
                    shell_parent = f.root/'private-shell'
                    with self.stage_parent(shell_parent) as (parent, expected):
                        selected_shell = stage._stage_shell(package[0], manifest, parent, j.volume, expected)
                    shell = shell_parent/manifest['releaseID']
                    self.assertEqual(j.volume.identity_at(shell), selected_shell)
                    self.assertEqual((shell/'ai-runtime.json').read_bytes(), self.runtime.description.read_bytes())
                    self.assertFalse(os.path.lexists(shell/'ai-runtime'))
                    self.assertTrue((shell/'scripts/launcher.py').is_file())
                    self.assertFalse(any((f.apps/app).exists() for app in native.APPS))
                    self.assertFalse((j.support/'installer-history').exists())
                    self.assertFalse(j.seal.exists())
                    self.assertFalse((j.support/'runtimes').exists())

    def test_semantically_invalid_but_pinned_descriptor_creates_no_partial(self):
        self.runtime.description.chmod(0o644)
        self.runtime.description.write_bytes(encoded({**self.descriptor, 'installedDigest':'0'*64}))
        j = self.joined
        with self.admitted() as (service, package, manifest):
            with self.assertRaisesRegex(ValueError, 'digest or totals differ'):
                service.install(j.token)
            path = j.fixture.root/'private-stage'
            with self.stage_parent(path) as (parent, expected):
                with self.assertRaisesRegex(ValueError, 'digest or totals differ'):
                    stage._stage_digest(package[0], manifest, parent, '1'*32, j.volume, expected)
            self.assertEqual(list(path.iterdir()), [])
            self.assertFalse(j.fence.exists())
            j.authority.approve_fresh.assert_not_called()

    def test_existing_unowned_staging_entry_never_reused_or_removed(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            original = path/self.descriptor['installedDigest']
            original.write_bytes(b'preserve')
            with self.assertRaisesRegex(ValueError, 'stage changed or is occupied'):
                stage._stage_digest(package[0], manifest, parent, '1'*32, j.volume, expected)
            self.assertEqual(original.read_bytes(), b'preserve')
            self.assertEqual(list(path.iterdir()), [original])

    def test_space_refusal_creates_no_partial(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            with patch.object(os, 'fstatvfs', return_value=SimpleNamespace(f_bavail=0, f_frsize=4096)):
                with self.assertRaisesRegex(ValueError, 'insufficient space'):
                    stage._stage_digest(package[0], manifest, parent, '1'*32, j.volume, expected)
            self.assertEqual(os.listdir(parent), [])

    def test_copy_failure_preserves_private_partial_and_never_renames_or_publishes(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        nonce = '1'*32
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            with patch.object(os, 'fsync', side_effect=OSError('interrupted')):
                with self.assertRaisesRegex(OSError, 'interrupted'):
                    stage._stage_digest(package[0], manifest, parent, nonce, j.volume, expected)
            self.assertEqual(os.listdir(parent), ['.partial-'+nonce])
            with self.assertRaisesRegex(ValueError, 'stage changed or is occupied'):
                stage._stage_digest(package[0], manifest, parent, nonce, j.volume, expected)
            self.assertFalse(any((j.fixture.apps/app).exists() for app in native.APPS))

    def test_wrong_parent_identity_or_nonissuer_nonce_creates_nothing(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            for nonce, observed in [('1'*32, [expected[0], expected[1]+1]), ('wrong', expected)]:
                with self.subTest(nonce=nonce), self.assertRaises(ValueError):
                    stage._stage_digest(package[0], manifest, parent, nonce, j.volume, observed)
            self.assertEqual(os.listdir(parent), [])

    def test_runtime_source_is_verified_by_the_copy_without_a_separate_tree_read(self):
        import installer_runtime_package as reader

        j = self.joined
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            with (patch.object(reader, '_check_tree', wraps=reader._check_tree) as source_readback,
                  patch.object(stage, '_check_tree', wraps=stage._check_tree) as staged_readback):
                stage._stage_digest(package[0], manifest, parent, '4'*32, j.volume, expected)
            source_readback.assert_not_called()
            staged_readback.assert_called_once()
            self.assertEqual(os.listdir(parent), [self.descriptor['installedDigest']])

    def test_runtime_changed_since_admission_is_refused_by_the_copy(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        nonce = '5'*32
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            leaf = package[0]/'releases'/manifest['releaseID']/'ai-runtime'/assembly_fixture['INTERPRETER']
            original = leaf.read_bytes()
            mode = leaf.stat().st_mode & 0o777
            leaf.chmod(0o600)
            leaf.write_bytes(bytes([original[0] ^ 1]) + original[1:])
            leaf.chmod(mode)
            with self.assertRaisesRegex(ValueError, 'packaged file changed during staging'):
                stage._stage_digest(package[0], manifest, parent, nonce, j.volume, expected)
            self.assertEqual(os.listdir(parent), ['.partial-'+nonce])
            self.assertFalse((j.support/'runtimes').exists())

    def test_interrupted_verification_preserves_completed_partial_without_selecting_it(self):
        j = self.joined
        path = j.fixture.root/'private-stage'
        nonce = '2'*32
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            # Source admission still uses the real package verifier. Simulate an interrupted
            # independent readback after all destination files were copied and synced.
            with patch.object(stage, '_check_tree', side_effect=OSError('readback unavailable')):
                with self.assertRaisesRegex(OSError, 'readback unavailable'):
                    stage._stage_digest(package[0], manifest, parent, nonce, j.volume, expected)
            self.assertEqual(os.listdir(parent), ['.partial-'+nonce])
            self.assertEqual(inventory(path/('.partial-'+nonce)), inventory(self.runtime.shipped))
            self.assertFalse(any((j.fixture.apps/app).exists() for app in native.APPS))
            self.assertFalse((j.support/'runtimes').exists())

    def test_venv_alias_is_copied_with_its_original_spelling_and_verified(self):
        j = self.joined
        other = assembly_fixture['BuildWorkspace'](self)
        interpreter = other.runtime/assembly_fixture['INTERPRETER']
        other.runtime.chmod(0o755)
        directory = other.runtime/'bin'
        directory.mkdir(mode=0o755)
        interpreter.parent.chmod(0o755)
        interpreter.rename(directory/'python3.12')
        interpreter.parent.chmod(0o555)
        (directory/'python').symlink_to('python3.12')
        os.lchmod(directory/'python', 0o777)
        directory.chmod(0o555)
        other.runtime.chmod(0o555)
        other.manifest['descriptor'].update(layout='venv', interpreter='bin/python')
        other.manifest['treeDigest'] = inventory_digest(inventory(other.runtime))
        other.seal()
        other.assemble()
        self.runtime = other
        digest = json.loads(other.description.read_bytes())['installedDigest']
        path = j.fixture.root/'private-stage'
        with self.admitted() as (_, package, manifest), self.stage_parent(path) as (parent, expected):
            stage._stage_digest(package[0], manifest, parent, '3'*32, j.volume, expected)
            self.assertEqual(os.readlink(path/digest/'bin/python'), 'python3.12')
            self.assertEqual(inventory(path/digest), inventory(other.shipped))

    def test_legacy_reader_refuses_shell_with_no_inline_runtime(self):
        j = self.joined
        with self.admitted() as (_, package, manifest):
            shell_parent = j.fixture.root/'private-shell'
            with self.stage_parent(shell_parent) as (parent, expected):
                stage._stage_shell(package[0], manifest, parent, j.volume, expected)
            shell = shell_parent/manifest['releaseID']
            with self.assertRaisesRegex(ValueError, 'Release byte/mode/link inventory mismatch'):
                self.legacy_release_reader(shell, package[0]/'release-inventory.json', profile=manifest['releaseProfile'])

    # X21 (docs/architecture-gates/2026-12-07-205-fresh-light-snapshot.md): full content checks only where
    # custody changes (F0-F3); Light snapshots everywhere else on the read-only committed path.
    @contextmanager
    def mapped_install(self):
        """The real mapped fixture; installed_release calls the mapped verifier twice, as release_preflight.py does."""
        import installer_startup
        import release_preflight

        with (self.admitted() as (service, _, _),
              patch.object(installer_startup, 'check_verified_startup', return_value=None)):
            slots = service.driver.old_slots

            def installed(*args, _mapped_verifier=None, **kwargs):
                if _mapped_verifier is not None:
                    _mapped_verifier(slots['runtime'], slots['inventory'])
                    _mapped_verifier(slots['runtime'], slots['inventory'])
                return {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {}, slots['runtime']

            with patch.object(release_preflight, 'installed_release', side_effect=installed):
                yield service

    @contextmanager
    def unsealed(self):
        """A mapped Install stopped in _seal before enrollment: committed receipt and fence, no seal."""
        import installer_enrollment

        with self.mapped_install() as service:
            with (patch.object(installer_enrollment, 'publish_fresh_enrollment', side_effect=InterruptedError),
                  self.assertRaises(InterruptedError)):
                service.install(self.joined.token)
            yield service

    @contextmanager
    def custody_log(self, service):
        """One order log of snapshots (Light or Full), every P and the custody steps around the seal and clear."""
        import installer_enrollment as enrollment
        import installer_mapped_fresh_publication as mapped

        events = []
        history = self.joined.support/'installer-history'
        snapshot, projection = service._snapshot, mapped._projection

        def logged_snapshot(*args, **kwargs):
            events.append(('snapshot', kwargs.get('content', True)))
            return snapshot(*args, **kwargs)

        def logged_projection(owner, moves, attempt, *, committed):
            states = tuple(json.loads(p.read_bytes())['state'] for p in sorted(history.iterdir())
                           if p.suffix == '.json') if history.is_dir() else ()
            events.append(('P', all(os.path.lexists(m.destination) for m in moves), states))
            return projection(owner, moves, attempt, committed=committed)

        def around(name, original):
            def logged(*args, **kwargs):
                events.append((name+'>',))
                result = original(*args, **kwargs)
                events.append((name,))
                return result
            return logged

        def before(name, original):
            def logged(*args, **kwargs):
                events.append((name,))
                return original(*args, **kwargs)
            return logged

        key = self.joined.authority.receipt_key
        key.side_effect = lambda **kwargs: (events.append(('receipt_key',)), b'k'*32)[1]
        floor = coordinator._FreshEngineFloor
        try:
            with (patch.object(service, '_snapshot', logged_snapshot),
                  patch.object(mapped, '_projection', logged_projection),
                  patch.object(floor, 'prepare', around('prepare', floor.prepare)),
                  patch.object(floor, 'settle', around('settle', floor.settle)),
                  patch.object(floor, 'reread', around('reread', floor.reread)),
                  patch.object(enrollment, 'place_record', before('place_record', enrollment.place_record)),
                  patch.object(fresh, 'clear_unified_attempt', before('clear', fresh.clear_unified_attempt))):
                yield events
        finally:
            key.side_effect = None

    def light(self, service, guard):
        from installer_mapped_fresh_publication import read_completion_attempt

        return service._snapshot(read_completion_attempt(service.support), service._login(), guard, content=False)

    def content_targets(self, service):
        slots = service.driver.old_slots
        digest = json.loads(self.joined.fence.read_bytes())['placement']['target']['installedDigest']
        return {'runtime': self.joined.support/'runtimes'/'mlx'/digest/assembly_fixture['SITE']/'installed.py',
                'shell': slots['runtime']/'scripts'/'launcher.py',
                'controller': slots['controller']/'Contents'/'Resources'/'zeroos-controller.json',
                'viewer': slots['viewer']/'Contents'/'Resources'/'zer0-release.json'}

    def tamper_in_place(self, path):
        """Change one byte; the file keeps its inode, size and mode. Returns the undo."""
        import stat

        info, original = path.lstat(), path.read_bytes()
        index = len(original)//2
        changed = original[:index]+bytes([original[index] ^ 1])+original[index+1:]

        def write(raw):
            path.chmod(stat.S_IMODE(info.st_mode) | 0o200)
            with path.open('r+b') as stream:
                stream.write(raw)
            path.chmod(stat.S_IMODE(info.st_mode))
            now = path.lstat()
            self.assertEqual((now.st_ino, now.st_size, now.st_mode), (info.st_ino, info.st_size, info.st_mode))
        write(changed)
        self.assertNotEqual(path.read_bytes(), original)
        return lambda: write(original)

    def refusal(self, call, kinds=(ValueError,)):
        """Return the names of the frames that raised; assertRaises would clear them."""
        import traceback
        try:
            call()
        except kinds as error:
            return [frame.name for frame in traceback.extract_tb(error.__traceback__)]
        self.fail('The changed installation was not refused.')

    def renew(self):
        """A new disposable fixture for the next case; the previous one's patches are released first."""
        self.doCleanups()
        self.setUp()

    @staticmethod
    def reverify_site(frames):
        """Name the custody step that asked for one full package check (R)."""
        names = [(Path(f.filename).name, f.name) for f in frames if Path(f.filename).name.startswith('installer_')]
        if ('installer_mapped_fresh_publication.py', 'publish_install') in names:
            return 'publish_install'
        if any(module == 'installer_fresh_engine_floor.py' for module, _ in names):
            return 'engine_floor'
        if ('installer_enrollment.py', 'publish_fresh_enrollment') in names:
            return 'publish_fresh_enrollment'
        if names[-1][0] == 'installer_fresh.py':
            return 'installer_fresh'
        if names[-1] == ('installer_fresh_coordinator.py', '_seal'):
            return '_seal'
        if ('installer_fresh_coordinator.py', 'check_attempt') in names:
            return 'check_attempt'
        return names[-1][1]

    def moment(self, when, action):
        """Run action once: after publication, after the floor witness, or after the seal write."""
        import installer_enrollment as enrollment
        import installer_mapped_fresh_publication as mapped

        done = []
        def once():
            if not done:
                done.append(True)
                action()
        if when == 'published':
            original = mapped.publish_install
            def hooked(*args, **kwargs):
                result = original(*args, **kwargs)
                once()
                return result
            return patch.object(mapped, 'publish_install', hooked)
        if when == 'prepared':
            original = coordinator._FreshEngineFloor.prepare
            def hooked(*args, **kwargs):
                original(*args, **kwargs)
                once()
            return patch.object(coordinator._FreshEngineFloor, 'prepare', hooked)
        self.assertEqual(when, 'sealed')
        original = enrollment.place_record
        def hooked(*args, **kwargs):
            result = original(*args, **kwargs)
            once()
            return result
        return patch.object(enrollment, 'place_record', hooked)

    def require_held_before_seal(self, service, frames, *, sealed=False):
        from installer_enrollment import seal_path

        j = self.joined
        self.assertIn('_projection', frames)
        receipt, = (j.support/'installer-history').iterdir()
        self.assertEqual(json.loads(receipt.read_bytes())['state'], 'committed')
        self.assertTrue(j.fence.is_file())
        self.assertEqual(seal_path(service.driver.root).exists(), sealed)

    def test_mapped_install_verifies_contents_at_most_four_times(self):
        import traceback
        import installer_mapped_fresh_publication as mapped

        j = self.joined
        trees, apps, sites = [], [], []
        check_tree, inventory_of = mapped._check_tree, mapped.inventory

        def counted_tree(parent, name, *args, **kwargs):
            trees.append(name)
            return check_tree(parent, name, *args, **kwargs)

        def counted_inventory(app):
            apps.append(app.name)
            return inventory_of(app)

        def reverify():
            sites.append(self.reverify_site(traceback.extract_stack()))
            return True

        j.reverify.side_effect = reverify
        with (self.mapped_install() as service,
              patch.object(mapped, '_check_tree', counted_tree), patch.object(mapped, 'inventory', counted_inventory)):
            receipt = service.install(j.token)
        digest = json.loads(receipt.read_bytes())['placement']['target']['installedDigest']
        counts = (trees.count(digest), len(trees), len(apps), len(sites))
        print(f'X21 per mapped Install: digest-tree checks, mapped _check_tree, mapped inventory, R = {counts}')
        self.assertLessEqual(counts[0], 4, counts)
        self.assertLessEqual(counts[1], 8, counts)
        self.assertLessEqual(counts[2], 8, counts)
        self.assertEqual(sites, ['installer_fresh', 'publish_install', '_seal', 'publish_fresh_enrollment',
                                 'check_attempt'], counts)

    def test_full_checks_sit_at_the_four_custody_points(self):
        import installer_enrollment as enrollment

        for floor in (True, False):
            with self.subTest(engine_floor=floor):
                if not floor:
                    self.renew()
                j = self.joined
                with self.mapped_install() as service, self.custody_log(service) as events:
                    if floor:
                        service.install(j.token)
                    else:
                        original = enrollment.publish_fresh_enrollment
                        def without_floor(*args, **kwargs):
                            return original(*args, **dict(kwargs, engine_floor=None))
                        with (patch.object(enrollment, 'publish_fresh_enrollment', without_floor),
                              patch.object(coordinator._FreshEngineFloor, 'reread',
                                           lambda floor_, reference: events.append(('reread',)))):
                            service.install(j.token)
                print(f'X21 custody order (engine floor {floor}): {events}')
                projections = [i for i, event in enumerate(events) if event[0] == 'P']
                full = [i for i, event in enumerate(events) if event == ('snapshot', True)]
                self.assertEqual((len(projections), len(full)), (4, 2), events)
                f0, f1, _, _ = projections
                f2, f3 = full
                # F0 before the moves; F1 after the moves, before the receipt commits.
                self.assertEqual(events[f0][1:], (False, ()))
                self.assertTrue(events[f1][1])
                self.assertNotIn('committed', events[f1][2])
                self.assertLess(f1, events.index(('receipt_key',)))
                # F2: after the key callback, the witness and the last Light; then only the seal write.
                place = events.index(('place_record',))
                self.assertEqual(events[f2+1:place+1], [events[f2+1], ('place_record',)])
                self.assertEqual(events[f2+1][0], 'P')
                self.assertLess(events.index(('receipt_key',)), f2)
                if floor:
                    self.assertLess(events.index(('prepare',)), f2)
                    self.assertEqual(events.count(('snapshot', True)) + events.count(('snapshot', False)), 29)
                else:
                    self.assertNotIn(('prepare>',), events)
                # F3: after the floor re-read, then nothing but the fence clear.
                clear = events.index(('clear',))
                self.assertLess(events.index(('reread',)), f3)
                self.assertEqual(events[f3+1][0], 'P')
                self.assertEqual(clear, f3+2)
                self.assertFalse(j.fence.exists())

    def test_in_place_tamper_between_seal_steps_is_refused(self):
        first = True
        for when in ('published', 'prepared', 'sealed'):
            for target in ('runtime', 'shell', 'controller', 'viewer'):
                with self.subTest(moment=when, target=target):
                    if not first:
                        self.renew()
                    first = False
                    j = self.joined
                    with self.mapped_install() as service:
                        changed = []
                        def tamper():
                            changed.append(self.tamper_in_place(self.content_targets(service)[target]))
                        with self.moment(when, tamper):
                            frames = self.refusal(lambda: service.install(j.token))
                        self.assertEqual(len(changed), 1)
                        # The Owner is not told Done: the fence and committed receipt stay.
                        self.require_held_before_seal(service, frames, sealed=when == 'sealed')

    def test_nested_replacement_before_seal_is_refused(self):
        import shutil
        import stat

        def replaced_file(service):
            path = self.content_targets(service)['runtime']
            parent_mode, info = stat.S_IMODE(path.parent.stat().st_mode), path.lstat()
            raw = bytearray(path.read_bytes())
            raw[len(raw)//2] ^= 1
            path.parent.chmod(parent_mode | 0o200)
            path.unlink()
            path.write_bytes(bytes(raw))
            path.chmod(stat.S_IMODE(info.st_mode))
            path.parent.chmod(parent_mode)
            self.assertNotEqual(path.lstat().st_ino, info.st_ino)

        def symlinked_file(service):
            path = self.content_targets(service)['controller']
            copy = self.joined.fixture.root/'nested-fixture-copy.json'
            shutil.copy2(path, copy)
            path.unlink()
            path.symlink_to(copy)

        def replaced_directory(service):
            resources = self.content_targets(service)['viewer'].parent
            copy = self.joined.fixture.root/'nested-fixture-resources'
            shutil.copytree(resources, copy, symlinks=True)
            self.tamper_in_place(copy/'zer0-release.json')
            resources.rename(self.joined.fixture.root/'nested-fixture-original')
            copy.rename(resources)

        for index, change in enumerate((replaced_file, symlinked_file, replaced_directory)):
            with self.subTest(change=change.__name__):
                if index:
                    self.renew()
                j = self.joined
                with self.mapped_install() as service:
                    with self.moment('prepared', lambda: change(service)):
                        frames = self.refusal(lambda: service.install(j.token), (ValueError, OSError, RuntimeError))
                    self.require_held_before_seal(service, frames)

    def replace_identically(self, service, item):
        """Put identical bytes or an identical tree in place under a new file ID."""
        import shutil

        j = self.joined
        if item in ('fence', 'receipt'):
            path = j.fence if item == 'fence' else next((j.support/'installer-history').iterdir())
            info = path.lstat()
            copy = path.with_name('.fixture-identical')
            copy.write_bytes(path.read_bytes())
            copy.chmod(info.st_mode & 0o777)
            os.replace(copy, path)
        else:
            if item == 'slot':
                path = service.driver.old_slots['controller']
            else:
                digest = json.loads(j.fence.read_bytes())['placement']['target']['installedDigest']
                path = j.support/'runtimes'/'mlx'/digest
            info = path.lstat()
            # A read-only directory keeps its parent when renamed aside.
            aside = path.with_name('identical-fixture-'+item) if item == 'digest' else j.fixture.root/'identical-fixture-slot'
            path.rename(aside)
            shutil.copytree(aside, path, symlinks=True)
        self.assertNotEqual(path.lstat().st_ino, info.st_ino)

    def test_replaced_fence_receipt_slot_or_digest_between_light_checks_is_refused(self):
        from installer_enrollment import seal_path

        for index, item in enumerate(('fence', 'receipt', 'slot', 'digest')):
            with self.subTest(item=item):
                if index:
                    self.renew()
                j = self.joined
                with self.mapped_install() as service:
                    calls, replaced = [], []
                    original = service._snapshot

                    def observed(*args, **kwargs):
                        content = kwargs.get('content', True)
                        try:
                            result = original(*args, **kwargs)
                        except (OSError, ValueError) as error:
                            calls.append((content, error))
                            raise
                        calls.append((content, result))
                        return result

                    def key(**kwargs):
                        self.replace_identically(service, item)
                        replaced.append(len(calls))
                        return b'k'*32

                    j.authority.receipt_key.side_effect = key
                    with patch.object(service, '_snapshot', observed), self.assertRaises(ValueError):
                        service.install(j.token)
                    j.authority.receipt_key.side_effect = None
                    approved = calls[0][1]
                    self.assertEqual(len(replaced), 1)
                    # Refused at the very next check, which is Light.
                    self.assertEqual(len(calls), replaced[0]+1, calls)
                    content, outcome = calls[-1]
                    self.assertIs(content, False)
                    self.assertTrue(isinstance(outcome, Exception) or outcome != approved)
                    self.assertFalse(seal_path(service.driver.root).exists())
                    self.assertTrue(j.fence.is_file())

    def test_symlink_to_moved_original_is_refused_by_light(self):
        j = self.joined
        with self.unsealed() as service, fresh.single_finder_writer(j.support) as guard:
            approved = self.light(service, guard)
            for moved in (service.driver.old_slots['controller'], j.support/'runtimes'):
                with self.subTest(moved=moved.name):
                    aside = j.fixture.root/('moved-fixture-'+moved.name)
                    identity = j.volume.identity_at(moved)
                    moved.rename(aside)
                    moved.symlink_to(aside)
                    self.assertEqual(j.volume.identity_at(aside), identity)
                    with self.assertRaises((ValueError, OSError)):
                        self.light(service, guard)
                    moved.unlink()
                    aside.rename(moved)
                    self.assertEqual(self.light(service, guard), approved)

    def test_light_checks_mode_proof_and_double_slot(self):
        j = self.joined
        with self.unsealed() as service, fresh.single_finder_writer(j.support) as guard:
            approved = self.light(service, guard)
            mlx = j.support/'runtimes'/'mlx'
            mlx.chmod(0o755)
            with self.subTest(change='mlx mode'), self.assertRaises(ValueError):
                self.light(service, guard)
            mlx.chmod(0o700)
            self.assertEqual(self.light(service, guard), approved)
            undo = self.tamper_in_place(service.driver.old_slots['inventory'])
            with self.subTest(change='proof inventory'), self.assertRaises(ValueError):
                self.light(service, guard)
            undo()
            self.assertEqual(self.light(service, guard), approved)
            receipt, = (j.support/'installer-history').iterdir()
            source = native.staging_slots(j.support, j.fixture.apps, service.manifest['releaseID'],
                                          receipt.stem)['controller']
            created = [p for p in (source.parent, source) if not p.exists()]
            for path in created:
                path.mkdir(mode=0o700)
            with self.subTest(change='double slot'), self.assertRaises(ValueError):
                self.light(service, guard)
            for path in reversed(created):
                path.rmdir()
            self.assertEqual(self.light(service, guard), approved)

    def test_interrupted_after_commit_check_and_finish_verify_contents(self):
        from installer_enrollment import seal_path

        j = self.joined
        with self.unsealed() as service:
            receipt, = (j.support/'installer-history').iterdir()
            undo = self.tamper_in_place(self.content_targets(service)['runtime'])
            with fresh.single_finder_writer(j.support) as guard:
                self.assertIn('_projection', self.refusal(lambda: service.inspect_finish(finder_guard=guard)))
            self.require_held_before_seal(service, self.refusal(service.finish))
            undo()
            with self.custody_log(service) as events:
                self.assertEqual(service.finish(), receipt)
            self.assertTrue(seal_path(service.driver.root).is_file())
            self.assertFalse(j.fence.exists())
            # Finish's entry Full is the Check (inspect_finish); inside Finish: F2 before the seal, F3 before the clear.
            full = [i for i, event in enumerate(events) if event == ('snapshot', True)]
            self.assertEqual(len(full), 2, events)
            self.assertEqual(events[full[0]+2], ('place_record',))
            self.assertEqual(events[full[1]+2], ('clear',))

    def test_finish_with_seal_present_verifies_contents(self):
        from installer_enrollment import seal_path

        j = self.joined
        with self.mapped_install() as service:
            with (patch.object(coordinator._FreshEngineFloor, 'settle', side_effect=InterruptedError),
                  self.assertRaises(InterruptedError)):
                service.install(j.token)
            seal = seal_path(service.driver.root)
            sealed = seal.read_bytes()
            undo = self.tamper_in_place(self.content_targets(service)['runtime'])
            with self.custody_log(service) as events:
                frames = self.refusal(service.finish)
            self.require_held_before_seal(service, frames, sealed=True)
            self.assertNotIn(('settle>',), events)
            self.assertNotIn(('clear',), events)
            self.assertEqual(seal.read_bytes(), sealed)
            undo()
            with self.custody_log(service) as events:
                service.finish()
            self.assertFalse(j.fence.exists())
            self.assertEqual(seal.read_bytes(), sealed)
            full = [i for i, event in enumerate(events) if event == ('snapshot', True)]
            self.assertEqual(len(full), 2, events)
            self.assertNotIn(('place_record',), events)
            # F2 on the prior path sits immediately before the floor settle; F3 immediately before the clear.
            self.assertEqual(events[full[0]+2], ('settle>',))
            self.assertLess(events.index(('reread',)), full[1])
            self.assertEqual(events[full[1]+2], ('clear',))

    def test_recovery_and_publication_cannot_run_light(self):
        import inspect
        import installer_mapped_fresh_publication as mapped

        for public in (mapped.publication, mapped.publish_install, mapped.recover_pending):
            self.assertNotIn('content', inspect.signature(public).parameters)
        self.assertIs(inspect.signature(mapped._publication).parameters['content'].default, True)
        self.assertIs(inspect.signature(mapped.committed_snapshot).parameters['content'].default, True)
        j = self.joined
        with self.prepared_mapped_slots() as (service, before, path, guard):
            j.reverify.reset_mock()
            for options, content in (({}, False), ({'committed': True}, False), ({'read_only': True}, False),
                                     ({'create_from': before, 'stage_new': True}, False),
                                     ({'committed': True, 'read_only': True}, None)):
                with self.subTest(options=sorted(options), content=content), self.assertRaises(ValueError):
                    with mapped._publication(service, finder_guard=guard, content=content, **options):
                        self.fail('A Light publication was opened outside the read-only committed path.')
            with self.assertRaises(ValueError):
                mapped.committed_snapshot(service, finder_guard=guard, content=False)
            j.reverify.assert_not_called()
            self.assertFalse(path.exists())
            with mapped.publication(service, finder_guard=guard, create_from=before) as (records, moves, anchors):
                tx.publish_closed(path, moves, anchors=anchors, records=records)
            order = []
            projection, recover = mapped._projection, tx.recover
            with (patch.object(mapped, '_projection', lambda *a, **k: (order.append('P'), projection(*a, **k))[1]),
                  patch.object(tx, 'recover', lambda *a, **k: (order.append('recover'), recover(*a, **k))[1])):
                self.assertEqual(mapped.recover_pending(service, finder_guard=guard,
                                                        verify_approval=lambda *args: True)['state'], 'rolled-back')
            self.assertEqual(order, ['P', 'recover'])
            self.assertEqual(j.reverify.call_count, 2)
        self.renew()
        j = self.joined
        inside = []
        projection = mapped._projection
        def counted(*args, **kwargs):
            import traceback
            inside.append(any(f.name == 'publish_install' for f in traceback.extract_stack()))
            return projection(*args, **kwargs)
        with self.mapped_install() as service, patch.object(mapped, '_projection', counted):
            service.install(j.token)
        self.assertEqual(inside.count(True), 2)



class EmptyStageCleanupTests(unittest.TestCase):
    """206 item 16: only this attempt's two stage folders, only when empty, never through a link."""

    def setUp(self):
        import tempfile
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-stage-cleanup-')
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name).resolve()
        self.support, self.applications = root/'support', root/'Applications'
        for folder in (self.support, self.applications):
            folder.mkdir(mode=0o700)
        self.token = '33666377-e6e3-4efe-8c0e-e33800b11303'
        self.name = '.zeroos-stage-'+self.token

    def test_removes_both_empty_stage_folders_of_this_attempt_only(self):
        other = '.zeroos-stage-44666377-e6e3-4efe-8c0e-e33800b11303'
        for parent in (self.support, self.applications):
            (parent/self.name).mkdir(mode=0o700)
            (parent/other).mkdir(mode=0o700)
        self.assertEqual(native.remove_empty_stages(self.support, self.applications, self.token), [])
        for parent in (self.support, self.applications):
            self.assertFalse(os.path.lexists(parent/self.name))
            self.assertTrue((parent/other).is_dir())

    def test_a_stage_folder_with_contents_or_a_link_is_left_alone(self):
        keep = self.support/self.name/'release'
        keep.mkdir(parents=True)
        (keep/'file').write_bytes(b'kept')
        target = self.support/'target'
        target.mkdir()
        (self.applications/self.name).symlink_to(target)
        left = native.remove_empty_stages(self.support, self.applications, self.token)
        self.assertEqual(left, ['support', 'applications'])
        self.assertEqual((keep/'file').read_bytes(), b'kept')
        self.assertTrue((self.applications/self.name).is_symlink())
        self.assertTrue(target.is_dir())

    def test_absent_folders_a_linked_parent_or_a_bad_token_change_nothing_and_never_raise(self):
        self.assertEqual(native.remove_empty_stages(self.support, self.applications, self.token), [])
        linked = self.support.with_name('linked-support')
        linked.symlink_to(self.support)
        (self.support/self.name).mkdir()
        self.assertEqual(native.remove_empty_stages(linked, self.applications, self.token), ['support'])
        self.assertTrue((self.support/self.name).is_dir())
        self.assertEqual(native.remove_empty_stages(self.support, self.applications, '../'+self.token),
                         ['support', 'applications'])
        self.assertTrue((self.support/self.name).is_dir())

if __name__ == '__main__':
    unittest.main()
