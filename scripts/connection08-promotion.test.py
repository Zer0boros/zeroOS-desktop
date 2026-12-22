"""Connection08 promotion boundary (C08-Q6 route B, C08-Q10, C08-Q17) and v5 Python readers. Synthetic roots only.
_publish renames with the platform no-replace primitive (renamex_np); on Linux run through c08 evidence linux_shim.py."""
import importlib.util, json, os, stat, sys, unittest
from pathlib import Path
from unittest import mock
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import restore_promotion as rp
import content_layout
spec = importlib.util.spec_from_file_location('layout_promotion_harness', HERE / 'layout-promotion.test.py')
harness = importlib.util.module_from_spec(spec); spec.loader.exec_module(harness)


def journal(operation):
    return json.loads(rp.journal_path(operation).read_text())


class Promotion(harness.LayoutConfigTests):
    # Only the Connection08 tests run here (load_tests); the inherited harness tests run in their own file.
    def write_bits(self, root):
        found = [] if not os.lstat(root).st_mode & 0o222 else ['.']
        for current, directories, files in os.walk(root):
            for name in directories + files:
                path = Path(current) / name
                if not path.is_symlink() and os.lstat(path).st_mode & 0o222: found.append(str(path.relative_to(root)))
        return found

    def assert_refused_before_swap(self, operation, record, live_identity, stage_identity, config):
        state = journal(operation)
        self.assertEqual(state['state'], 'abandoned')
        self.assertNotIn('retaining', [row['state'] for row in state['history']])
        self.assertEqual([p.name for p in self.home.iterdir() if 'retained' in p.name], [])
        self.assertEqual(rp.identity(self.live), live_identity); self.assertEqual(rp.identity(self.stage), stage_identity)
        self.assertEqual(self.config.read_bytes(), config)

    def test_c08_t21_inventory_failure_refuses_before_the_swap(self):
        operation, retained, record = self.publication(); live, staged, config = rp.identity(self.live), rp.identity(self.stage), self.config.read_bytes()
        real = rp.tree_inventory
        def unreadable(root):
            if Path(root) == self.live: raise PermissionError('synthetic unreadable entry')
            return real(root)
        with mock.patch.object(rp, 'tree_inventory', unreadable):
            with self.assertRaisesRegex(rp.PromotionError, 'cannot be inventoried before promotion; nothing was moved'):
                rp._publish(record, operation, self.live, retained, self.stage, staged, self.home, (), None)
        self.assert_refused_before_swap(operation, record, live, staged, config)

    def test_c08_t23_inventory_save_failure_refuses_before_the_swap_and_leaves_no_temp(self):
        operation, retained, record = self.publication(); live, staged, config = rp.identity(self.live), rp.identity(self.stage), self.config.read_bytes()
        real = os.fsync
        calls = []
        def failing(fd):
            calls.append(fd)
            if len(calls) == 1: raise OSError(28, 'synthetic disk full')
            return real(fd)
        with mock.patch.object(rp.os, 'fsync', failing):
            with self.assertRaisesRegex(rp.PromotionError, 'inventory cannot be saved before promotion; nothing was moved'):
                rp._publish(record, operation, self.live, retained, self.stage, staged, self.home, (), None)
        self.assert_refused_before_swap(operation, record, live, staged, config)
        self.assertEqual([p.name for p in operation.iterdir() if p.name.startswith('.' + rp.RETAINED_INVENTORY)], [])

    def test_c08_q17_completed_retained_copy_is_wholly_read_only_and_forward_restore_returns_it(self):
        operation, retained, record = self.publication(); before = rp.tree_inventory(self.live); root_mode = os.lstat(self.live).st_mode & 0o7777
        result = rp._publish(record, operation, self.live, retained, self.stage, rp.identity(self.stage), self.home, (), None)
        self.assertEqual(result['state'], 'completed'); self.assertIs(result['retained'].get('readOnly'), True)
        self.assertEqual(self.write_bits(retained), [], 'every directory and file in the retained copy is read-only')
        self.assertEqual(journal(operation)['retainedInventory']['digest'], before['digest'])
        self.assertEqual(rp.tree_inventory(retained)['digest'], rp.read_only_inventory(before['rows'])['digest'])
        self.assertEqual(rp.retained_fingerprint(result), before['digest'])
        if os.getuid() != 0:
            with self.assertRaises(PermissionError): (retained / '.zeroos-root.json').open('a')
            with self.assertRaises(PermissionError): (retained / 'new-file').write_text('x')
        self.assertEqual(rp.restore_retained_modes(operation, result), before['digest'])
        self.assertEqual(rp.tree_inventory(retained)['digest'], before['digest']); self.assertEqual(os.lstat(retained).st_mode & 0o7777, root_mode)

    def test_c08_q17_changed_retained_copy_fails_fingerprint_and_forward_restore(self):
        operation, retained, record = self.publication()
        result = rp._publish(record, operation, self.live, retained, self.stage, rp.identity(self.stage), self.home, (), None)
        target = retained / '.zeroos-root.json'; os.chmod(target, 0o600); target.write_text('{}'); os.chmod(target, 0o400)
        with self.assertRaisesRegex(rp.PromotionError, 'does not match its sealed fingerprint'): rp.retained_fingerprint(result)
        with self.assertRaisesRegex(rp.PromotionError, 'modes were not restored'): rp.restore_retained_modes(operation, result)

    def test_c08_q17_interrupted_seal_completes_on_recovery(self):
        operation, retained, record = self.publication(); before = rp.tree_inventory(self.live)
        real, calls = os.chmod, []
        def interrupted(path, mode, *args, **kwargs):
            calls.append(path)
            if len(calls) == 2: raise RuntimeError('crash during seal')
            return real(path, mode, *args, **kwargs)
        with mock.patch.object(rp.os, 'chmod', interrupted):
            with self.assertRaisesRegex(RuntimeError, 'crash during seal'):
                rp._publish(record, operation, self.live, retained, self.stage, rp.identity(self.stage), self.home, (), None)
        self.assertEqual(journal(operation)['state'], 'promoting')
        result = rp.recover(live=self.live, operation_id=record['operationId'], home=self.home, ports=(), authorize=lambda row: (lambda: None))
        self.assertEqual(result['state'], 'completed'); self.assertEqual(self.write_bits(retained), [])
        self.assertEqual(rp.retained_fingerprint(result), before['digest'])

    def test_c08_q17_pre_c08_journal_is_left_as_it_was(self):
        operation, retained, record = self.publication(); retained.mkdir(); (retained / 'f').write_text('x')
        record['retained']['path'] = str(retained)
        self.assertIsNone(rp.seal_retained(operation, record)); self.assertNotEqual(self.write_bits(retained), [])


class Readers(unittest.TestCase):
    def staged(self, version, extra=None):
        import tempfile
        temp = tempfile.TemporaryDirectory(prefix='c08-evidence-'); self.addCleanup(temp.cleanup)
        root = Path(temp.name); (root / 'identity').mkdir()
        (root / 'identity/store.json').write_text(json.dumps({'schemaVersion': version, 'kind': 'zeroos-identity', 'storeId': 'synthetic', 'epoch': 1, **(extra or {})}))
        (root / 'identity/restore-promotion.json').write_text(json.dumps({'schemaVersion': 1, 'kind': 'zeroos-identity-restore', 'storeId': 'synthetic', 'epoch': 0, 'operationId': None}))
        return root

    def test_c08_v5_restore_evidence_reader_and_newer_refusal(self):
        self.assertEqual(rp.identity_evidence(self.staged(5))[0]['schemaVersion'], 5)
        with self.assertRaisesRegex(rp.PromotionError, 'unsupported; no migration'): rp.identity_evidence(self.staged(6))

    def test_c08_q10_failed_evidence_replace_leaves_no_temp(self):
        root = self.staged(5); before = sorted(p.name for p in (root / 'identity').iterdir())
        def fault(point):
            if point == 'identity-before-replace': raise RuntimeError(point)
        with self.assertRaisesRegex(RuntimeError, 'identity-before-replace'):
            rp.establish_identity_restore_evidence(root, '12345678-1234-4234-8234-123456789abc', fault)
        self.assertEqual(sorted(p.name for p in (root / 'identity').iterdir()), before)

    def test_c08_content_layout_reads_v5_and_ties_registered_to_management(self):
        base = harness.LayoutConfigTests('test_prepare_is_inert_and_exact_upgrade'); base.setUp(); self.addCleanup(base.temp.cleanup)
        store = base.stage / 'identity/store.json'
        for version, management, ok in [(5, False, True), (5, True, False), (6, False, False), (4, False, False)]:
            with self.subTest(version=version, management=management):
                value = {'schemaVersion': version, 'kind': 'zeroos-identity', 'storeId': 'synthetic', 'epoch': 0, **({'management': {}} if management else {})}
                store.write_text(json.dumps(value))
                if ok: content_layout.assert_selected_layout(base.stage, 2)
                else:
                    with self.assertRaises(ValueError): content_layout.assert_selected_layout(base.stage, 2)


def load_tests(loader, tests, pattern):
    suite = unittest.TestSuite()
    for case in (Promotion, Readers):
        for name in loader.getTestCaseNames(case):
            if 'c08' in name: suite.addTest(case(name))
    return suite


if __name__ == '__main__':
    unittest.main()
