"""Runtime REV4 v1 descriptor and signed-inventory subset regressions."""
from copy import deepcopy
from hashlib import sha256
import unittest

import installer_runtime_contents as runtime
from rollback_kit import encoded, inventory_digest


def directory(path):
    return {'path': path, 'type': 'directory', 'mode': 0o555, 'bytes': 0}


def regular(path, raw=b'fixture', mode=0o444):
    return {'path': path, 'type': 'file', 'mode': mode, 'bytes': len(raw), 'sha256': sha256(raw).hexdigest()}


def alias(path, target):
    raw = target.encode()
    return {'path': path, 'type': 'symlink', 'mode': 0o777, 'bytes': len(raw),
            'sha256': sha256(raw).hexdigest(), 'target': target}


def runtime_rows():
    return [directory('.'), directory('bin'), regular('bin/python3.12', mode=0o555),
            directory('lib'), directory('lib/site-packages'), regular('lib/site-packages/fixture.py'),
            directory('notices'), regular('notices/fixture-LICENSE')]


def rebase(rows):
    return [dict(row, path='ai-runtime' if row['path'] == '.' else 'ai-runtime/'+row['path']) for row in rows]


def descriptor(rows, **changes):
    rows = sorted(rows, key=lambda row: row['path'])
    files = [row for row in rows if row['type'] == 'file']
    return {
        'format': 'zeroos-ai-runtime', 'version': 1, 'contentDigest': 'a'*64,
        'installedDigest': inventory_digest(rows), 'architecture': 'arm64', 'minimumMacOS': '26.2',
        'python': '3.12.14', 'layout': 'plain', 'interpreter': 'bin/python3.12',
        'sitePackages': 'lib/site-packages', 'parts': ['chat', 'structured-coding'],
        'packages': {'llguidance': '1.2.3', 'mlx': '0.32.4'},
        'files': len(files), 'bytes': sum(row['bytes'] for row in files), 'spaceMarginBytes': 100000000,
        **changes,
    }


def release_rows(rows, raw):
    return [directory('.'), *rebase(rows), regular('ai-runtime.json', raw, 0o644)]


class FreshPlacementTests(unittest.TestCase):
    def setUp(self):
        self.target = dict(manifestSHA256='a'*64, inventorySHA256='b'*64, installedDigest='c'*64,
                           volumeUUID=2**125+7, parentFileID=2**63+5, digestFileID=2**63+6)
        self.value = dict(version=1, attempt='d'*32, uid=501, target=self.target, prior=None)

    def verify(self, value=None, *, raw=None, **changes):
        if raw is None:
            raw = encoded(self.value if value is None else value)
        expected = dict(digest=sha256(raw).hexdigest(), attempt='d'*32, uid=501,
                        target=self.target.copy())
        return runtime.verify_fresh_placement(raw, **(expected | changes))

    def test_exact_fresh_proof_round_trip(self):
        self.assertEqual(self.verify(), self.value)
        self.assertEqual(self.verify(target=dict(reversed(list(self.target.items())))), self.value)

    def test_observed_entry_and_issuer_attempt_are_independent(self):
        for key in self.target:
            changed = self.target.copy()
            changed[key] = 'f'*64 if isinstance(changed[key], str) else changed[key]+1
            with self.subTest(key=key), self.assertRaises(runtime.RuntimeContentsError):
                self.verify(target=changed)
        for override in [dict(attempt='a'*32), dict(uid=502), dict(digest='0'*64)]:
            with self.assertRaises(runtime.RuntimeContentsError):
                self.verify(**override)

    def test_invalid_fresh_placement_even_when_expectations_match(self):
        for field, val in [('volumeUUID',0),('volumeUUID',2**128),('digestFileID',True),
                           ('parentFileID',2**64),('manifestSHA256','A'*64),('localPath','extra')]:
            target = self.target | {field:val}
            with self.subTest(field=field), self.assertRaises(runtime.RuntimeContentsError):
                self.verify(self.value | {'target':target}, target=target)
        for val in [dict(prior=self.target),dict(version=True),dict(extra=None)]:
            with self.assertRaises(runtime.RuntimeContentsError):
                self.verify(self.value | val)
        for key, val in [('uid',True), ('uid',-1), ('attempt','short')]:
            with self.assertRaises(runtime.RuntimeContentsError):
                self.verify(self.value | {key:val}, **{key:val})

    def test_recovered_placement_requires_distinct_parent_and_digest_file_ids(self):
        aliased = {**self.target, 'digestFileID': self.target['parentFileID']}
        with self.assertRaises(runtime.RuntimeContentsError):
            self.verify({**self.value, 'target': aliased}, target=aliased)

    def test_durable_object_requires_canonical_bytes(self):
        raw = encoded(self.value)
        for invalid in [raw[:-1], raw.replace(b'"uid":501',b'"uid":501,"uid":501')]:
            with self.assertRaises(runtime.RuntimeContentsError):
                self.verify(raw=invalid)


class FreshRuntimeReceiptTests(unittest.TestCase):
    def setUp(self):
        fixture = FreshPlacementTests()
        fixture.setUp()
        self.target, self.value = fixture.target, fixture.value
        from installer_transaction import STEPS
        self.slots = {step: [self.target['volumeUUID'], 101+index]
                      for index, step in enumerate(STEPS[2:])}
        self.body = dict(version=3, state='prepared', steps=list(self.slots), intent=0, undone=0,
                         failure=None, binding='e'*64, identities=list(self.slots.values()),
                         placement=self.value, placementSHA256=sha256(encoded(self.value)).hexdigest())

    def receipt(self, body=None, raw=None, **changes):
        from installer_fresh_runtime_receipt import verify_receipt
        data = encoded(self.body if body is None else body) if raw is None else raw
        facts = dict(receipt_sha256=sha256(data).hexdigest(), placement_sha256=self.body['placementSHA256'],
                     binding=self.body['binding'], attempt=self.value['attempt'], uid=501,
                     target=self.target, slots=self.slots)
        return verify_receipt(data, **(facts | changes))

    def test_receipt_requires_its_own_placement_digest_to_match_the_fence(self):
        with self.assertRaises(ValueError):
            self.receipt({**self.body, 'placementSHA256': '9'*64})

    def test_prepared_and_committed_bind_the_same_four_stable_ids(self):
        self.assertEqual(self.receipt(), self.body)
        complete = self.body | dict(state='committed', intent=len(self.slots))
        self.assertEqual(self.receipt(complete), complete)
        self.assertEqual(self.receipt(complete, slots=dict(reversed(list(self.slots.items())))), complete)

    def test_each_publication_identity_is_independently_rechecked(self):
        for step in self.slots:
            for field in (0, 1):
                changed = deepcopy(self.slots)
                changed[step][field] += 1
                with self.subTest(step=step, changed=field), self.assertRaises(ValueError):
                    self.receipt(slots=changed)
        with self.assertRaises(ValueError):
            self.receipt(slots={**self.slots, 'retain-controller': [self.target['volumeUUID'], 201]})

    def test_matching_untrusted_placement_digest_cannot_replace_the_fence_pin(self):
        changed = dict(self.value, attempt='0'*32)
        new_pin = sha256(encoded(changed)).hexdigest()
        body = self.body | dict(placement=changed, placementSHA256=new_pin)
        with self.assertRaises(ValueError):
            self.receipt(body)
        with self.assertRaises(ValueError):
            self.receipt(body, placement_sha256=new_pin)
        for override in [dict(binding='0'*64), dict(uid=502), dict(receipt_sha256='0'*64)]:
            with self.assertRaises(ValueError):
                self.receipt(**override)

    def test_versions_unknown_fields_ambiguous_bytes_and_bad_state_refused(self):
        for changed in [dict(version=2), dict(extra=True), dict(intent=1), dict(state='committed'),
                        dict(failure='preparation'), dict(steps=list(reversed(self.slots)))]:
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                self.receipt(self.body | changed)
        raw = encoded(self.body)
        for value in [raw[:-1], raw.replace(b'"version":3', b'"version":3,"version":3')]:
            with self.assertRaises(ValueError):
                self.receipt(raw=value)

    def test_wrong_volume_numeric_alias_and_repeated_file_id_refused(self):
        for values in [[True, 101], [self.target['volumeUUID'], True],
                       [self.target['volumeUUID'] + 1, 101], list(self.slots.values())[1]]:
            modified = deepcopy(self.slots)
            modified[next(iter(modified))] = values
            with self.assertRaises(ValueError):
                self.receipt(self.body | dict(identities=list(modified.values())), slots=modified)


class RuntimeContentsTests(unittest.TestCase):
    def assertInvalid(self, raw, rows):
        with self.assertRaises(runtime.RuntimeContentsError):
            runtime.decode_descriptor(raw, rows)

    def test_project_sorted_subset_and_verify_independently_bound_descriptor(self):
        rows = runtime_rows()
        value = descriptor(rows)
        raw = encoded(value)
        full = release_rows(rows, raw)+[regular('ai-runtime-test'), regular('scripts/launcher.py')]
        self.assertEqual(runtime.project_runtime_rows(list(reversed(full))), rows)
        self.assertEqual(runtime.decode_descriptor(raw, rows), value)
        self.assertEqual(runtime.verified_descriptor(raw, full), value)
        self.assertNotEqual(value['contentDigest'], value['installedDigest'])

    def test_matching_inventory_descriptor_row_cannot_hide_wrong_subset_digest_n10(self):
        rows = runtime_rows()
        raw = encoded(descriptor(rows, installedDigest='f'*64))
        full = release_rows(rows, raw)
        self.assertEqual(full[-1]['sha256'], sha256(raw).hexdigest())
        with self.assertRaises(runtime.RuntimeContentsError):
            runtime.verified_descriptor(raw, full)

    def test_descriptor_inventory_row_is_exact_unique_and_regular(self):
        rows = runtime_rows()
        raw = encoded(descriptor(rows))
        full = release_rows(rows, raw)
        for alternate in (
            full[:-1], full + full[-1:], full[:-1]+[directory('ai-runtime.json')],
            full[:-1]+[alias('ai-runtime.json', 'ai-runtime/descriptor.json')],
            full[:-1]+[dict(full[-1], bytes=len(raw)+1)],
            full[:-1]+[dict(full[-1], sha256='f'*64)],
            full[:-1]+[dict(full[-1], target='ai-runtime/descriptor.json')],
        ):
            with self.subTest(row=alternate[-1]), self.assertRaises(runtime.RuntimeContentsError):
                runtime.verified_descriptor(raw, alternate)

    def test_half_present_and_invalid_runtime_root_refuse(self):
        rows = runtime_rows()
        raw = encoded(descriptor(rows))
        for full in (
            [directory('.'), regular('ai-runtime.json', raw)],
            [*rebase(rows[1:]), regular('ai-runtime.json', raw)],
            [regular('ai-runtime'), *rebase(rows[1:]), regular('ai-runtime.json', raw)],
        ):
            with self.subTest(full=full[0]), self.assertRaises(runtime.RuntimeContentsError):
                runtime.verified_descriptor(raw, full)

    def test_exact_keys_and_canonical_utf8_json(self):
        rows = runtime_rows()
        value = descriptor(rows)
        raw = encoded(value)
        for alternate in (
            raw[:-1], raw+b'\n', b' '+raw, raw.replace(b':', b': ', 1), b'[]\n', b'null\n', b'\xff', b'',
            raw.replace(b'"version":1', b'"version":1,"version":1', 1),
            raw.replace(b'"version":1', b'"version":true,"version":1', 1),
        ):
            with self.subTest(raw=alternate[:80]):
                self.assertInvalid(alternate, rows)
        for key in value:
            invalid = value.copy()
            del invalid[key]
            with self.subTest(missing=key):
                self.assertInvalid(encoded(invalid), rows)
        self.assertInvalid(encoded({**value, 'unrecognized': 1}), rows)

    def test_oversized_decimal_refuses_with_runtime_contents_error(self):
        rows = runtime_rows()
        value = descriptor(rows)
        count = b'"files":' + str(value['files']).encode('ascii') + b','
        raw = encoded(value).replace(count, b'"files":' + b'9'*5_000 + b',', 1)
        self.assertIn(b'9'*5_000, raw)
        self.assertLess(len(raw), 16*1024)
        self.assertInvalid(raw, rows)

    def test_refuses_bad_version_architecture_layout_and_hashes(self):
        rows = runtime_rows()
        for key, invalid in (
            ('format', 'another-format'), ('version', True), ('version', 0), ('version', 2),
            ('version', '1'), ('architecture', 'x86_64'), ('minimumMacOS', '26'),
            ('minimumMacOS', '26.02'), ('minimumMacOS', '26.1000'), ('minimumMacOS', '26.2.3.4'),
            ('minimumMacOS', '26.2\n'), ('python', '3.12'), ('python', '03.12.14'),
            ('python', '3.12.14rc1'), ('layout', 'other'), ('contentDigest', 'A'*64),
            ('contentDigest', 'f'*63), ('installedDigest', 'g'*64),
        ):
            with self.subTest(key=key, invalid=invalid):
                self.assertInvalid(encoded(descriptor(rows, **{key: invalid})), rows)
        value = descriptor(rows, minimumMacOS='26.2.0')
        self.assertEqual(runtime.decode_descriptor(encoded(value), rows), value)

    def test_parts_and_distribution_fields_are_bounded_and_exact(self):
        rows = runtime_rows()
        for key, invalid in (
            ('parts', []), ('parts', ['structured-coding', 'chat']), ('parts', ['chat', 'chat']),
            ('parts', ['chat', 'x'*65]), ('parts', ['chat', 'ümlx']), ('parts', ['chat', 'mlx-']),
            ('parts', [f'x{number:02}' for number in range(33)]),
            ('packages', {}), ('packages', []), ('packages', {'MLX':'1.0'}), ('packages', {'mlx_core':'1.0'}),
            ('packages', {'mlx':'>=1.0'}), ('packages', {'mlx':'1.0,2.0'}),
            ('packages', {'mlx':'x'*129}), ('packages', {'mlx':True}),
            ('packages', {f'x{number:03}':'1' for number in range(257)}),
        ):
            with self.subTest(key=key, invalid=str(invalid)[:60]):
                self.assertInvalid(encoded(descriptor(rows, **{key: invalid})), rows)

    def test_descriptor_size_refuses_oversized_valid_json_shape(self):
        rows = runtime_rows()
        packages = {f'p{number:03}':'x'*128 for number in range(115)}
        value = descriptor(rows, packages=packages)
        short = len(encoded(value))
        self.assertLess(short, 16*1024)
        boundary_value = deepcopy(value)
        boundary_value['packages']['padding'] = 'x'
        while 16*1024-len(encoded(boundary_value)) > 127:
            related = len(boundary_value['packages'])
            boundary_value['packages'][f'p{related:03}'] = 'x'*32
            self.assertLess(len(encoded(boundary_value)), 16*1024)
        remaining = 16*1024-len(encoded(boundary_value))
        self.assertGreaterEqual(remaining, 0)
        boundary_value['packages']['padding'] += 'x'*remaining
        exact = encoded(boundary_value)
        self.assertEqual(len(exact), 16*1024)
        self.assertEqual(runtime.decode_descriptor(exact, rows), boundary_value)
        boundary_value['packages']['padding'] += 'x'
        self.assertEqual(len(encoded(boundary_value)), 16*1024+1)
        self.assertLessEqual(len(boundary_value['packages']['padding']), 128)
        self.assertInvalid(encoded(boundary_value), rows)

    def test_file_count_logical_bytes_margin_and_resource_cap(self):
        rows = runtime_rows()
        value = descriptor(rows)
        for field in ('files', 'bytes', 'spaceMarginBytes'):
            for invalid in (True, -1, 0.5):
                with self.subTest(field=field, invalid=invalid):
                    self.assertInvalid(encoded(descriptor(rows, **{field: invalid})), rows)
        for changes in ({'files':value['files']+1}, {'bytes':value['bytes']-1},
                        {'spaceMarginBytes':4*1024**3+1}):
            self.assertInvalid(encoded(descriptor(rows, **changes)), rows)
        large = [directory('.'), regular('python', mode=0o555), directory('site')]
        large[1]['bytes'] = 4*1024**3
        args = {'interpreter':'python', 'sitePackages':'site', 'spaceMarginBytes':4*1024**3}
        exact = descriptor(large, **args)
        self.assertEqual(runtime.decode_descriptor(encoded(exact), large), exact)
        large[1]['bytes'] += 1
        self.assertInvalid(encoded(descriptor(large, **args)), large)

    def test_rejects_duplicate_wrong_parent_and_case_collision(self):
        rows = runtime_rows()
        for extras in (
            [directory('bin')], [regular('bin/../hidden')], [regular('missing/child')],
            [directory('BIN')], [regular('bin/PYTHON3.12')], [regular('bin/python3.12/child')],
        ):
            with self.subTest(extras=extras), self.assertRaises(runtime.RuntimeContentsError):
                runtime.project_runtime_rows(rebase(rows+extras))

    def test_projected_row_count_limit(self):
        template = regular('file')
        files = [dict(template, path=f'f{number:05}') for number in range(60_000)]
        full = rebase([directory('.'), *files])
        self.assertEqual(len(runtime.project_runtime_rows(full[:-1])), 60_000)
        with self.assertRaises(runtime.RuntimeContentsError):
            runtime.project_runtime_rows(full)

    def test_strict_semantic_paths_and_row_shape(self):
        rows = runtime_rows()
        bad_paths = ('/absolute', 'lib//empty', 'lib/./dot', 'lib/../up', 'lib/ends/',
                     'lib/back\\slash', 'lib/nul\0text', 'lib/control\x1f', 'lib/line\nfeed', 'lib/e\u0301',
                     'lib/'+'x'*256, '/'.join(['x'*240]*5))
        for path in bad_paths:
            with self.subTest(path=path[:40]), self.assertRaises(runtime.RuntimeContentsError):
                runtime.project_runtime_rows(rebase(rows)+[regular('ai-runtime/'+path)])
        for bad in (
            dict(directory('extra'), mode=True), dict(directory('extra'), bytes=1),
            dict(regular('extra'), mode=0o644), dict(regular('extra'), bytes=True),
            dict(regular('extra'), sha256='0'*63), dict(regular('extra'), unexpected='field'),
            {'path':'extra', 'type':'character-device', 'mode':0o444, 'bytes':0},
        ):
            with self.subTest(row=bad), self.assertRaises(runtime.RuntimeContentsError):
                runtime.project_runtime_rows(rebase(rows+[bad]))

    def test_executable_and_real_site_directory_required(self):
        rows = runtime_rows()
        for overrides in ({'interpreter':'bin'}, {'interpreter':'lib/site-packages/fixture.py'},
                          {'interpreter':'../python'}, {'sitePackages':'notices/fixture-LICENSE'},
                          {'sitePackages':'missing/site'}, {'sitePackages':'/lib/site-packages'}):
            self.assertInvalid(encoded(descriptor(rows, **overrides)), rows)

    def test_venv_aliases_resolve_only_to_the_inventoried_interpreter(self):
        rows = sorted([*runtime_rows(), alias('bin/python', 'python3'), alias('bin/python3', 'python3.12')],
                      key=lambda row:row['path'])
        self.assertInvalid(encoded(descriptor(rows)), rows)
        for interpreter in ('bin/python3.12', 'bin/python'):
            with self.subTest(interpreter=interpreter):
                value = descriptor(rows, layout='venv', interpreter=interpreter)
                self.assertEqual(runtime.decode_descriptor(encoded(value), rows), value)

    def test_venv_relative_parent_may_stay_inside_runtime(self):
        rows = sorted([*runtime_rows(), directory('base'), regular('base/python', mode=0o555),
                       alias('bin/python', '../base/python')], key=lambda row:row['path'])
        value = descriptor(rows, layout='venv', interpreter='bin/python')
        self.assertEqual(runtime.decode_descriptor(encoded(value), rows), value)

    def test_venv_parent_segment_cannot_skip_unavailable_preceding_directory(self):
        base = runtime_rows()
        for target in ('missing/../python3.12', 'python3.12/../python3.12'):
            rows = sorted([*base, alias('bin/python', target)], key=lambda row:row['path'])
            with self.subTest(target=target):
                self.assertInvalid(encoded(descriptor(rows, layout='venv')), rows)

    def test_venv_bad_link_target_hash_loop_or_extra_alias_refuses(self):
        base = runtime_rows()
        for invalid_links in (
            [alias('bin/python', '/usr/bin/python3')],
            [alias('bin/python', '../../outside')],
            [alias('bin/python', 'missing')],
            [alias('bin/python', 'python3'), alias('bin/python3', 'python')],
            [alias('lib/alias', '../bin/python3.12')],
            [alias('bin/python', 'python3.12'), regular('bin/python/child')],
            [alias('bin/python', '../lib/site-packages')],
            [alias('bin/python', '../python'), regular('python', mode=0o555)],
            [dict(alias('bin/python', 'python3.12'), sha256='0'*64)],
            [dict(alias('bin/python', 'python3.12'), bytes=1)],
        ):
            rows = sorted(base+invalid_links, key=lambda row:row['path'])
            with self.subTest(links=invalid_links):
                self.assertInvalid(encoded(descriptor(rows, layout='venv')), rows)


if __name__ == '__main__':
    unittest.main()
