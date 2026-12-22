from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile
import re
import time
import unittest
from unittest.mock import patch

from installer_privacy_census import check_zip_branch

def pin(raw):
    return sha256(raw).hexdigest()

def archive(rows):
    stream = BytesIO()
    with ZipFile(stream, 'w') as bundle:
        for name, raw in rows:
            bundle.writestr(name, raw)
    return stream.getvalue()

class ExactEncodingTests(unittest.TestCase):
    body = b'generic nested binary fixture'
    terms = (b'unrelated-marker',)

    def fixture(self, *, mode=0o600, extra=b'', central_extra=b'', deflated=False):
        from struct import pack_into
        from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipInfo
        stream = BytesIO()
        entry = ZipInfo('payload.bin')
        entry.external_attr = mode << 16
        entry.extra = central_extra
        with ZipFile(stream, 'w') as bundle:
            bundle.writestr(entry, self.body, compress_type=ZIP_DEFLATED if deflated else ZIP_STORED)
        data = bytearray(stream.getvalue())
        # Insert a local-only extra independently of the production reconstructor.
        central = data.index(b'PK\x01\x02')
        end = data.index(b'PK\x05\x06')
        pack_into('<I', data, end + 16, central + len(extra))
        pack_into('<H', data, 28, len(central_extra) + len(extra))
        start = 30 + len(entry.filename)
        data[start:start] = extra
        return bytes(data)

    def sizes(self, size=None, compressed=None):
        from struct import pack
        return pack('<HHQQ', 1, 16, len(self.body) if size is None else size,
                    len(self.body) if compressed is None else compressed)

    def check(self, data, *, outer=None, inner=None, terms=None):
        patterns = self.terms if terms is None else terms
        return check_zip_branch(data,outer or pin(data),{('payload.bin',):('binary',inner or pin(self.body))},
                                {(len(t),pin(t)) for t in patterns},patterns=patterns)

    def test_generic_encodings_and_original(self):
        for mode in (0o600,0o100600):
            for extra in (b'',self.sizes()):
                with self.subTest(mode=mode,extra=bool(extra)):
                    self.assertEqual(self.check(self.fixture(mode=mode,extra=extra)),1)

    def test_deflated_redundant_sizes_are_distinct(self):
        with ZipFile(BytesIO(self.fixture(deflated=True))) as bundle:
            compressed = bundle.getinfo('payload.bin').compress_size
        self.assertNotEqual(compressed,len(self.body))
        self.assertEqual(self.check(self.fixture(deflated=True,extra=self.sizes(compressed=compressed))),1)

    def test_extra_field_near_misses(self):
        valid = self.sizes()
        for other in (valid+valid, b'\x02\x00'+valid[2:], valid[:-1], self.sizes(size=0),
                      self.sizes(compressed=0), valid+b'\x55\x58\x00\x00'):
            with self.subTest(extra=other),self.assertRaises(ValueError):
                self.check(self.fixture(extra=other))
        with self.assertRaises(ValueError):
            self.check(self.fixture(central_extra=valid))

    def test_regular_type_does_not_authorize_other_mode_bits(self):
        for mode in (0o120600,0o040600,0o10600,0o100644,0o104600):
            with self.subTest(mode=mode),self.assertRaises(ValueError):
                self.check(self.fixture(mode=mode,extra=self.sizes()))

    def test_physical_container_and_digests_still_bound(self):
        from struct import pack_into
        valid = self.fixture(mode=0o100600,extra=self.sizes())
        inconsistent = bytearray(valid)
        pack_into('<I',inconsistent,22,len(self.body)+1)
        for data in (valid+b'extra',bytes(inconsistent)):
            with self.assertRaises(ValueError): self.check(data)
        for pins in ({'outer':pin(b'wrong')},{'inner':pin(b'wrong')}):
            with self.assertRaises(ValueError): self.check(valid,**pins)

    def test_term_scan_on_extended_encoding(self):
        valid = self.fixture(extra=self.sizes(),deflated=False)
        with self.assertRaisesRegex(ValueError,'identity-exact'):
            self.check(valid,terms=(b'nested binary',))


class CensusTests(unittest.TestCase):
    def setUp(self):
        self.body = b'upstream@example.invalid'
        self.inner = archive([('NOTICE',self.body)])
        self.outer = archive([('component.zip',self.inner)])
        self.rows = {('component.zip',): ('zip',pin(self.inner)),
                     ('component.zip','NOTICE'): ('upstream-notice',pin(self.body))}
        self.marker = b'fixture-pass'
        self.terms = {(len(self.marker),pin(self.marker))}
    def check(self):
        return check_zip_branch(self.outer,pin(self.outer),self.rows,self.terms,patterns=(self.marker,))
    def test_exact_nested_notice(self):
        self.assertEqual(self.check(),2)
    def test_missing_extra_or_changed_inventory(self):
        for rows in ({}, {('extra',):('text',pin(b'x'))}, {('component.zip',):('zip',pin(b'x'))}):
            with self.subTest(count=len(rows)),self.assertRaises(ValueError):
                check_zip_branch(self.outer,pin(self.outer),rows,self.terms,patterns=(self.marker,))
    def test_unaccounted_prefix_and_trailer_refuse_even_with_correct_hash(self):
        for raw in (b'unlisted'+self.outer, self.outer+b'unlisted'):
            with self.subTest(length=len(raw)), self.assertRaises(ValueError):
                check_zip_branch(raw,pin(raw),self.rows,self.terms,patterns=(self.marker,))

    def test_nested_trailer_refuses_when_both_digests_match(self):
        self.inner += b'unlisted'
        self.outer = archive([('component.zip',self.inner)])
        self.rows[('component.zip',)] = ('zip',pin(self.inner))
        with self.assertRaises(ValueError):
            self.check()

    def test_member_header_metadata_must_be_accounted_for(self):
        from zipfile import ZipInfo
        stream = BytesIO()
        with ZipFile(stream,'w') as bundle:
            info = ZipInfo('NOTICE')
            info.internal_attr = 27
            bundle.writestr(info,self.body)
        raw = stream.getvalue()
        with self.assertRaises(ValueError):
            check_zip_branch(raw,pin(raw),{('NOTICE',):('upstream-notice',pin(self.body))},self.terms,patterns=(self.marker,))

    def test_default_deflated_writer_preserves_the_physical_representation(self):
        from zipfile import ZIP_DEFLATED
        stream = BytesIO()
        with ZipFile(stream,'w',compression=ZIP_DEFLATED) as bundle:
            bundle.writestr('NOTICE',self.body)
        raw = stream.getvalue()
        self.assertEqual(check_zip_branch(raw,pin(raw),{('NOTICE',):('upstream-notice',pin(self.body))},self.terms,patterns=(self.marker,)),1)

    def test_extra_bytes_between_local_members_refuse(self):
        from struct import pack_into
        raw = bytearray(archive([('a',b'one'),('b',b'two')]))
        second = raw.index(b'PK\x03\x04',4)
        central = raw.index(b'PK\x01\x02')
        next_header = raw.index(b'PK\x01\x02',central+4)
        end = raw.index(b'PK\x05\x06')
        gap = b'unlisted'
        pack_into('<I',raw,next_header+42,second+len(gap))
        pack_into('<I',raw,end+16,central+len(gap))
        data = bytes(raw[:second]+gap+raw[second:])
        rows = {('a',):('text',pin(b'one')),('b',):('text',pin(b'two'))}
        with self.assertRaises(ValueError):
            check_zip_branch(data,pin(data),rows,self.terms,patterns=(self.marker,))

    def test_digest_binds_whole_container(self):
        with self.assertRaises(ValueError):
            check_zip_branch(self.outer,pin(self.inner),self.rows,self.terms,patterns=(self.marker,))
    def test_fingerprint_in_name_or_bytes_including_notice(self):
        # N234: preserve the hold and check its exact safe diagnostic.
        for name,data in [('fixture-pass',b'x'),('NOTICE',b'prefix-fixture-pass-suffix')]:
            raw=archive([(name,data)])
            with self.assertRaisesRegex(ValueError, rf'Rule identity-exact, byte {raw.index(self.marker)}, layer archive-member[.]$'):
                check_zip_branch(raw,pin(raw),{(name,):('upstream-notice',pin(data))},self.terms,patterns=(self.marker,))
    def test_only_a_listed_email_in_ordinary_text_refuses(self):
        # L141: generic addresses are allowed; listing that same address must hold.
        self.rows[('component.zip','NOTICE')]=('text',pin(self.body))
        self.assertEqual(self.check(),2)
        self.marker=self.body
        self.terms={(len(self.marker),pin(self.marker))}
        with self.assertRaises(ValueError):
            self.check()
    def test_unclassified_notes_and_binary_content_hold(self):
        for kind,data in [('private-note',b'plain'),('text',b'\x00\xff')]:
            raw=archive([('item',data)])
            with self.assertRaises(ValueError):
                check_zip_branch(raw,pin(raw),{('item',):(kind,pin(data))},self.terms,patterns=(self.marker,))
    def test_invalid_utf8_requires_a_binary_role(self):
        data = bytes([255,254,128])
        raw = archive([('fixture.bin',data)])
        for kind in ('text','upstream-notice'):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                check_zip_branch(raw,pin(raw),{('fixture.bin',):(kind,pin(data))},self.terms,patterns=(self.marker,))
        self.assertEqual(check_zip_branch(raw,pin(raw),{('fixture.bin',):('binary',pin(data))},
                                         self.terms,patterns=(self.marker,)),1)

    def test_empty_fingerprint_set_holds(self):
        with self.assertRaises(ValueError):
            check_zip_branch(self.outer,pin(self.outer),self.rows,set())

    def test_byte_budget_includes_container_names_and_content(self):
        import installer_privacy_census as census
        raw = archive([('NOTICE', self.body)])
        rows = {('NOTICE',): ('upstream-notice', pin(self.body))}
        with patch.object(census, '_MAX_SCAN_BYTES', len(raw) + len(self.body), create=True):
            with self.assertRaisesRegex(ValueError, '^Release privacy check incomplete or blocked[.]$'):
                check_zip_branch(raw, pin(raw), rows, self.terms, patterns=(self.marker,))
        self.assertEqual(check_zip_branch(raw, pin(raw), rows, self.terms, patterns=(self.marker,)), 1)

    def test_128_mib_zip_and_32_pattern_lengths_complete_within_one_minute(self):
        body = b'x' * (128 * 1024 * 1024)
        raw = archive([('NOTICE', body)])
        rows = {('NOTICE',): ('text', pin(body))}
        patterns = tuple(b'x' * (width - 1) + b'z' for width in range(12, 44))
        terms = {(len(pattern), pin(pattern)) for pattern in patterns}
        start = time.monotonic()
        self.assertEqual(check_zip_branch(raw, pin(raw), rows, terms, patterns=patterns), 1)
        elapsed = time.monotonic() - start
        print(f'Synthetic ZIP: {len(raw)} bytes, 32 lengths, {elapsed:.3f}s', flush=True)
        self.assertLess(elapsed, 60.0)

    def test_every_pattern_matches_its_exact_sha_pin(self):
        cases = ((), (b'different',), (self.marker, b'extra'), (self.marker, self.marker))
        for patterns in cases:
            with self.subTest(count=len(patterns)), self.assertRaisesRegex(ValueError,
                    '^Release privacy check incomplete or blocked[.]$'):
                check_zip_branch(self.outer, pin(self.outer), self.rows, self.terms, patterns=patterns)

    def test_exact_byte_guard_keeps_boundaries_and_offsets(self):
        import installer_privacy_census as census
        # Common final byte, NUL, no shared byte, one-byte terms and punctuation.
        for patterns in ((b'xyz', b'xyyz'), (b'xy\0', b'q\0'), (b'abc', b'xyz'),
                         (b'q',), (b'ab@d', b'q@rs')):
            pins = {(len(t), pin(t)) for t in patterns}
            matcher = census._ExactMatcher(pins, patterns)
            scanner = census.MountedContentScanner(patterns)
            for pattern in patterns:
                data = b'77' + pattern + b'7'
                for split in range(1, len(data)):
                    with self.subTest(patterns=patterns, split=split, pattern=pattern):
                        with patch.object(census, '_CHUNK', split), self.assertRaisesRegex(
                                ValueError, r'Rule identity-exact, byte 2, layer archive-member[.]$'):
                            matcher.screen(data, time.monotonic() + 2)
                        observe = scanner.stream(layer='archive-member')
                        with self.assertRaisesRegex(ValueError, r'Rule identity-exact, byte 2, layer archive-member[.]$'):
                            observe(data[:split])
                            observe(data[split:])
                            observe.finish()

    def test_absent_exact_marker_still_checks_deadline_and_folded_forms(self):
        import installer_privacy_census as census
        patterns = (b'windowsZ', b'blindsZ')
        pins = {(len(t), pin(t)) for t in patterns}
        matcher = census._ExactMatcher(pins, patterns)
        with self.assertRaises(ValueError):
            matcher.screen(b'no final byte', time.monotonic() - 1)
        observe = census.MountedContentScanner(patterns).stream(layer='archive-member')
        with self.assertRaisesRegex(ValueError, 'identity-utf-8'):
            observe(b'wInd')
            observe(b'owsz')
            observe.finish()

    def test_failure_suffix_keeps_nested_match(self):
        import installer_privacy_census as census
        first, second = b'xabcy', b'abc'
        terms = {(len(term), pin(term)) for term in (first, second)}
        matcher = census._ExactMatcher(terms, (first, second))
        with self.assertRaises(ValueError):
            matcher.screen(b'xxabc', time.monotonic()+2)

    def test_failure_transition_finds_overlapping_private_pattern(self):
        # N234: preserve the overlapping match and its exact original offset.
        pattern = b'aab'
        raw = archive([('member', b'aaab')])
        rows = {('member',): ('text', pin(b'aaab'))}
        with self.assertRaisesRegex(ValueError, rf'Rule identity-exact, byte {raw.index(pattern)}, layer archive-member[.]$'):
            check_zip_branch(raw, pin(raw), rows, {(len(pattern), pin(pattern))},
                             patterns=(pattern,))

    def test_raw_budget_is_bounded_before_parsing(self):
        import installer_privacy_census as census
        self.assertEqual(census._LIMIT, 256 * 1024 * 1024)
        with patch.object(census, '_LIMIT', len(self.outer) - 1):
            with self.assertRaisesRegex(ValueError, '^Release privacy check incomplete or blocked[.]$'):
                self.check()

    def test_matcher_budget_uses_reviewed_multiplier(self):
        import installer_privacy_census as census
        self.assertEqual(census._MAX_SCAN_BYTES, 3 * census._LIMIT)

    def test_compressed_member_cannot_exceed_expansion_budget(self):
        import installer_privacy_census as census
        from zipfile import ZIP_DEFLATED
        stream = BytesIO()
        body = b'x' * 4096
        with ZipFile(stream, 'w', compression=ZIP_DEFLATED) as bundle:
            bundle.writestr('member', body)
        raw = stream.getvalue()
        rows = {('member',): ('text', pin(body))}
        self.assertLess(len(raw), len(body) - 1)
        with patch.object(census, '_LIMIT', len(body) - 1):
            with self.assertRaisesRegex(ValueError, '^Release privacy check incomplete or blocked[.]$'):
                check_zip_branch(raw, pin(raw), rows, self.terms, patterns=(self.marker,))
        self.assertEqual(check_zip_branch(raw, pin(raw), rows, self.terms, patterns=(self.marker,)), 1)

    def test_deflated_secret_only_in_expanded_body(self):
        from zipfile import ZIP_DEFLATED
        stream = BytesIO()
        data = b'leading text ' + self.marker + b' trailing text'
        with ZipFile(stream,'w',compression=ZIP_DEFLATED) as bundle:
            bundle.writestr('NOTICE',data)
        raw = stream.getvalue()
        self.assertNotIn(self.marker, raw)
        with self.assertRaises(ValueError):
            check_zip_branch(raw,pin(raw),{('NOTICE',):('upstream-notice',pin(data))},
                             self.terms,patterns=(self.marker,))

    def test_private_term_never_enters_a_refusal_or_console_output(self):
        # N234: typed diagnostics disclose location only.
        from contextlib import redirect_stderr, redirect_stdout
        from io import StringIO
        import traceback

        planted = pin(b'synthetic non-distributed private term').encode('ascii')
        fingerprint = {(len(planted), pin(planted))}
        for name, body in ((planted.decode(), b'data'), ('data', b'prefix-'+planted+b'-suffix')):
            raw = archive([(name, body)])
            output = StringIO()
            with redirect_stdout(output), redirect_stderr(output):
                try:
                    check_zip_branch(raw, pin(raw), {(name,):('text', pin(body))}, fingerprint,
                                     patterns=(planted,))
                except ValueError as error:
                    diagnostic = ''.join(traceback.format_exception_only(type(error), error))
                    self.assertFalse(planted.decode() in diagnostic, 'Private term appeared in refusal')
                    self.assertEqual(str(error), f'Release privacy check incomplete or blocked. Rule identity-exact, byte {raw.index(planted)}, layer archive-member.')
                else:
                    self.fail('Private term was accepted')
            self.assertFalse(planted.decode() in output.getvalue())
            self.assertEqual(output.getvalue(), '')

    def test_listed_email_is_held_even_inside_a_notice(self):
        # L141: an upstream notice receives the same listed-term check.
        raw = archive([('NOTICE',self.body)])
        rows = {('NOTICE',):('upstream-notice',pin(self.body))}
        self.assertEqual(check_zip_branch(raw,pin(raw),rows,self.terms,patterns=(self.marker,)),1)
        with self.assertRaisesRegex(ValueError, rf'Rule identity-exact, byte {raw.index(self.body)}, layer archive-member[.]$'):
            check_zip_branch(raw,pin(raw),rows,{(len(self.body),pin(self.body))},patterns=(self.body,))

    def test_elapsed_deadline_holds_even_below_work_budget(self):
        from unittest.mock import patch
        import installer_privacy_census as census
        with patch.object(census, 'monotonic', side_effect=[1000, 1300], create=True):
            with self.assertRaisesRegex(ValueError, '^Release privacy check incomplete or blocked[.]$'):
                self.check()


if __name__=='__main__':
    unittest.main()
