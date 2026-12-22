"""Synthetic release-input checks. No real key or user data is read."""
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
from io import BytesIO, StringIO
import unittest

from installer_image_privacy import check_private_key_markers


from installer_image_privacy import PrivacyHold


class ImagePrivacyTests(unittest.TestCase):
    def check(self, data, name='public/file', expected=None):
        check_private_key_markers(name, BytesIO(data), expected or sha256(data).hexdigest())

    def test_canonically_equivalent_document_labels_in_both_spelling_forms(self):
        from unicodedata import normalize
        from installer_image_privacy import MountedContentScanner
        for term_form, text_form in [('NFC', 'NFD'), ('NFD', 'NFC')]:
            term = normalize(term_form, 'Café Almanac').encode()
            text = normalize(text_form, 'CAFÉ ALMANAC')
            scanner = MountedContentScanner((term,))
            for encoding in ('utf-8', 'utf-16be', 'utf-32le'):
                observe = scanner.stream()
                body = text.encode(encoding)
                with self.subTest(term_form=term_form, encoding=encoding), self.assertRaises(ValueError):
                    for byte in body:
                        observe(bytes([byte]))
                with self.assertRaises(ValueError):
                    scanner.attribute(b'com.example.caption')(body)

    def test_constructor_and_document_hold_send_no_terms_to_diagnostics(self):
        from installer_image_privacy import MountedContentScanner
        term = b'wholly synthetic documentary caption'
        out, err = StringIO(), StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            scanner = MountedContentScanner((term,))
            with self.assertRaises(ValueError) as caught:
                scanner.field(term)
        self.assertEqual((out.getvalue(), err.getvalue()), ('', ''))
        self.assertNotIn(term.decode(), str(caught.exception))

    def test_der_private_container_shapes_hold_and_public_document_continues(self):
        from installer_image_privacy import MountedContentScanner
        from io import BytesIO
        # These are inert documentary tag layouts. No private number or key is generated.
        def tlv(tag, body):
            return bytes((tag, len(body))) + body
        sequence = lambda raw: tlv(48, raw)
        version = tlv(2, b'\0')
        algorithm = sequence(tlv(6, b'\x2a\x03\x04'))
        inert = tlv(4, b'document only')
        forms = (sequence(version + algorithm + inert),
                 sequence(algorithm + inert),
                 sequence(tlv(2, b'\x01') + inert),
                 sequence(version + tlv(2, b'\x01' * 24) + tlv(2, b'\x01')))
        for index, value in enumerate(forms):
            with self.subTest(layout=index):
                observe = MountedContentScanner((b'documentation fixture marker',)).stream()
                if index in (0, 2):
                    # An unsupported private-format wrapper warrants inspection, without
                    # asserting these invented fields form a valid private key.
                    with self.assertRaises(PrivacyHold) as held:
                        self.check(value)
                    self.assertEqual(held.exception.rule, 'unqualified-der-container')
                    with self.assertRaises(PrivacyHold) as streamed:
                        for byte in b'prefix' + value:
                            observe(bytes((byte,)))
                        observe.finish()
                    self.assertEqual(streamed.exception.offset, 6)
                else:
                    self.check(value)
                    for byte in b'prefix' + value:
                        observe(bytes((byte,)))
                    observe.finish()
        public = sequence(algorithm + tlv(3, b'\0document only'))
        check_private_key_markers('public-document', BytesIO(public), sha256(public).hexdigest())
        serial_one = sequence(tlv(2, b'\x01') + algorithm + sequence(tlv(12, b'public issuer')))
        check_private_key_markers('public-certificate-layout', BytesIO(serial_one), sha256(serial_one).hexdigest())

    def test_hash_digest_info_split_at_every_byte_is_public(self):
        from hashlib import sha1, sha256, sha512
        from installer_image_privacy import MountedContentScanner
        for oid, digest in (
                ('2b 0e 03 02 1a', sha1),
                ('60 86 48 01 65 03 04 02 01', sha256),
                ('60 86 48 01 65 03 04 02 03', sha512)):
            identifier = bytes.fromhex(oid)
            oid_field = bytes((6, len(identifier))) + identifier
            result = digest(b'ordinary public test input').digest()
            for parameters in (b'', bytes((5, 0))):
                algorithm = bytes((48, len(oid_field) + len(parameters))) + oid_field + parameters
                content = algorithm + bytes((4, len(result))) + result
                value = bytes((48, len(content))) + content
                self.check(value)
                for split in range(len(value) + 1):
                    scan = MountedContentScanner((b'fixture name',)).stream(layer='mounted-file')
                    scan(value[:split])
                    scan(value[split:])

    def test_digest_info_preserves_independent_checks_and_rejects_malformed_shape(self):
        from installer_image_privacy import MountedContentScanner
        oid = bytes.fromhex('06 09 60 86 48 01 65 03 04 02 01')
        algorithm = bytes((48, len(oid) + 2)) + oid + bytes((5, 0))
        def object_with(data, extra=b''):
            fields = algorithm + bytes((4, len(data))) + data + extra
            return bytes((48, len(fields))) + fields
        # Fixed-size legacy and modern digests use the same schema.
        # The values are invented digest-sized fields, never key material.
        for hex_oid, width in [('55 08 03 65', 16), ('2b 24 03 02 01', 20),
                               ('60 86 48 01 65 03 04 02 08', 32)]:
            ident = bytes.fromhex(hex_oid)
            fields = bytes((48, len(ident) + 2, 6, len(ident))) + ident + bytes((4, width)) + bytes(width)
            self.check(bytes((48, len(fields))) + fields)
        # Public hash syntax does not shadow a configured name in those bytes.
        term = b'public unit name'
        candidate = object_with(term.ljust(32, b'.'))
        with self.assertRaises(PrivacyHold) as private:
            MountedContentScanner((term,)).stream(layer='mounted-file')(candidate)
        self.assertEqual((private.exception.rule, private.exception.offset,
                          private.exception.layer), ('identity-exact', candidate.index(term), 'mounted-file'))
        self.assertNotIn(term.decode(), str(private.exception))
        from installer_image_privacy import _HEADERS
        header = _HEADERS[0].encode()
        notes = []
        check_private_key_markers('public/file', BytesIO(object_with(header.ljust(32,b'.'))),
                                  sha256(object_with(header.ljust(32,b'.'))).hexdigest(),
                                  information=lambda *note: notes.append(note))
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0][0], 'unqualified-key-envelope')
        # A malformed hash representation alone still does not describe a private key.
        for value in (object_with(bytes(31)), object_with(bytes(32), bytes((5, 0)))):
            self.check(value)

    def test_generated_private_keys_hold_and_matching_public_objects_pass(self):
        from subprocess import run, PIPE, DEVNULL
        from installer_image_privacy import MountedContentScanner

        def openssl(arguments, data=b''):
            return run(['/usr/bin/openssl', *arguments], input=data, stdout=PIPE, stderr=DEVNULL,
                       check=True, timeout=15).stdout

        # Generated keys stay in memory and anonymous pipes. Report only fixed categories.
        rsa = openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'])
        ec = openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout'])
        inputs = (
            ('credential-der-integers', openssl(['rsa', '-outform', 'DER'], rsa)),
            ('credential-der-scalar', openssl(['ec', '-outform', 'DER'], ec)),
            ('credential-der-container', openssl(['pkcs8', '-topk8', '-nocrypt', '-outform', 'DER'], rsa)),
            ('credential-der-container', openssl(['pkcs8', '-topk8', '-v2', 'aes-256-cbc',
                                                  '-passout', 'pass:local-unit', '-outform', 'DER'], ec)),
        )
        prefix = b'an ordinary fixture: '
        for expected, value in inputs:
            for terms in ((), (b'absent public term',)):
                for step in (1, 23, len(value) + len(prefix)):
                    with self.subTest(rule=expected, step=step, uses_identity_terms=bool(terms)), self.assertRaises(PrivacyHold) as held:
                        observe = MountedContentScanner(terms).stream(layer='mounted-file')
                        stream = prefix + value
                        for i in range(0, len(stream), step):
                            observe(stream[i:i + step])
                    self.assertEqual((held.exception.rule, held.exception.offset, held.exception.layer),
                                     (expected, len(prefix), 'mounted-file'))
        for key in (rsa, ec):
            self.check(openssl(['pkey', '-pubout', '-outform', 'DER'], key))
            self.check(openssl(['req', '-new', '-x509', '-key', '/dev/stdin', '-days', '1',
                                '-subj', '/CN=public.example.invalid', '-outform', 'DER'], key))

    def test_wide_document_identity_casefolds_at_every_byte_alignment(self):
        from installer_image_privacy import MountedContentScanner
        term = 'BüchEr'
        scanner = MountedContentScanner((term.encode(),))
        for encoding in ('utf-16le', 'utf-16be', 'utf-32le', 'utf-32be'):
            for offset in range(4):
                with self.subTest(encoding=encoding, offset=offset):
                    data = b'.' * offset + term.upper().encode(encoding)
                    stream = scanner.stream()
                    with self.assertRaisesRegex(ValueError, 'blocked'):
                        for byte in data:
                            stream(bytes((byte,)))
        scanner.field('A second documentary note'.encode('utf-32le'))

    def test_public_key_and_certificate_remain_distinct(self):
        self.check(b'-----BEGIN PUBLIC KEY-----\n-----BEGIN CERTIFICATE-----')
        self.check(b'')

    def test_private_headers_in_all_supported_encodings(self):
        for kind in ('PRIVATE KEY','RSA PRIVATE KEY','EC PRIVATE KEY','DSA PRIVATE KEY',
                     'OPENSSH PRIVATE KEY','ENCRYPTED PRIVATE KEY','PGP PRIVATE KEY BLOCK'):
            for encoding in ('ascii','utf-16le','utf-16be'):
                raw=('-----BEGIN '+kind+'-----').encode(encoding)
                with self.subTest(kind=kind,encoding=encoding):
                    if kind.startswith(('OPENSSH','PGP')):
                        with self.assertRaises(PrivacyHold):
                            self.check(raw)
                    else:
                        notes=[]
                        check_private_key_markers('public/file',BytesIO(raw),sha256(raw).hexdigest(),
                                                  information=lambda *note: notes.append(note))
                        self.assertEqual(notes,[('unqualified-key-envelope',0,'raw-stream')])

    def test_private_key_header_in_member_name_is_recorded(self):
        name='fixture/-----BEGIN RSA PRIVATE KEY-----'
        notes=[]
        check_private_key_markers(name,BytesIO(b'public'),sha256(b'public').hexdigest(),
                                  information=lambda *note:notes.append(note))
        self.assertEqual(notes,[('unqualified-key-envelope',8,'member-name')])

    def test_marker_split_across_short_reads_refuses(self):
        data = ('abc' + '-----BEGIN OPENSSH PRIVATE KEY-----').encode('utf-16be')
        class Slow(BytesIO):
            def read(self, n):
                return super().read(min(n, 3))
        with self.assertRaises(ValueError):
            check_private_key_markers('public/path', Slow(data), sha256(data).hexdigest())

    def test_ssh2_and_putty_private_headers_refuse_but_ssh2_public_is_distinct(self):
        for header in ('---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----',
                       '---- BEGIN SSH2 PRIVATE KEY ----',
                       'PuTTY-User-Key-File-1: ssh-rsa', 'PuTTY-User-Key-File-2: ssh-rsa',
                       'PuTTY-User-Key-File-3: ssh-ed25519'):
            with self.subTest(header=header), self.assertRaisesRegex(PrivacyHold, 'unqualified-key-envelope'):
                self.check(header.encode('ascii') + b'\nfixture placeholder')
        self.check(b'---- BEGIN SSH2 PUBLIC KEY ----\nfixture placeholder')

    def test_utf32_private_header_split_between_bytes_refuses(self):
        for endian in ('utf-32le', 'utf-32be'):
            raw = ('fixture\n-----BEGIN PRIVATE KEY-----\nplaceholder').encode(endian)
            class Small(BytesIO):
                def read(self, n):
                    return super().read(min(n, 5))
            with self.subTest(endian=endian), self.assertRaisesRegex(PrivacyHold, 'unqualified-key-envelope'):
                check_private_key_markers('public/path', Small(raw), sha256(raw).hexdigest())

    def test_wrapped_base64_private_marker_refuses_for_each_triple_alignment(self):
        from base64 import b64encode
        for offset in range(3):
            raw = b64encode(b'a'*offset + b'-----BEGIN EC PRIVATE KEY-----\nplaceholder')
            wrapped = b'\r\n '.join(raw[i:i+7] for i in range(0, len(raw), 7))
            class Small(BytesIO):
                def read(self, n):
                    return super().read(min(n, 5))
            with self.subTest(offset=offset), self.assertRaisesRegex(PrivacyHold, 'unqualified-key-envelope'):
                check_private_key_markers('public/path', Small(wrapped), sha256(wrapped).hexdigest())
        self.check(b64encode(b'-----BEGIN PUBLIC KEY-----\nplaceholder'))

    def test_mounted_fields_and_streams_hold_wide_markers_without_leaking_bytes(self):
        from base64 import b64encode
        from installer_image_privacy import MountedContentScanner

        scanner = MountedContentScanner((b'an-unrelated-fixture-term',))
        marker = b64encode(b'x-----BEGIN PRIVATE KEY-----\nfixture placeholder')
        stream = scanner.attribute(b'com.example.fixture')
        stream(marker[:12])
        with self.assertRaises(PrivacyHold):
            stream(marker[12:])
            stream.finish()
        with self.assertRaises(PrivacyHold):
            scanner.field('PuTTY-User-Key-File-3: fixture'.encode('utf-32le'))

    def test_folded_identity_terms_in_mount_names_and_chunks_hold_without_leaking(self):
        from installer_image_privacy import MountedContentScanner

        # L141: retain the folded account-path control using an existing synthetic account.
        terms = (b'/Users/synthetic', b'fixture.name@example.invalid', b'Fixture-Login')
        scanner = MountedContentScanner(terms)
        for value in (b'/USERS/SYNTHETIC/public', b'Fixture.Name@EXAMPLE.INVALID'):
            out = StringIO()
            with (self.subTest(value=value), redirect_stdout(out), redirect_stderr(out),
                  self.assertRaises(PrivacyHold)):
                scanner.field(value)
            self.assertEqual(out.getvalue(), '')
        observe = scanner.attribute(b'com.example.fixture')
        observe(b'prefix fixture-')
        with self.assertRaises(PrivacyHold):
            observe(b'LOGIN suffix')

    def test_utf8_identity_fold_spans_split_codepoints_and_expanding_characters(self):
        from installer_image_privacy import MountedContentScanner

        for term, sample in [('Fixtürstraße', 'FIXTÜRSTRASSE'), ('FIXTÜRSTRASSE', 'Fixtürstraße')]:
            scanner = MountedContentScanner((term.encode('utf8'),))
            observe = scanner.stream()
            raw = sample.encode('utf8')
            with self.subTest(sample=sample):
                for byte in raw[:-1]:
                    observe(bytes([byte]))
                with self.assertRaises(PrivacyHold):
                    observe(raw[-1:])

    def test_folding_preserves_exact_opaque_bytes_and_keeps_streams_separate(self):
        from installer_image_privacy import MountedContentScanner

        scanner = MountedContentScanner((b'fixture-secret', b'\xfe\xffopaque'))
        scanner.field(b'FIXTURE-')
        scanner.field(b'SECRET')
        scanner.field(b'\xfd\xffopaque')
        observe = scanner.stream()
        observe(b'\xfe')
        with self.assertRaises(PrivacyHold):
            observe(b'\xffopaque')

    def test_stream_must_match_expected_member(self):
        with self.assertRaises(ValueError):
            self.check(b'clean copy', expected=sha256(b'different clean copy').hexdigest())

    def test_unreadable_member_refuses_without_disclosing_the_name_or_error(self):
        class Failed:
            def read(self, n):
                raise OSError('synthetic private diagnostic')
        out = StringIO()
        with redirect_stdout(out), redirect_stderr(out), self.assertRaises(ValueError) as found:
            check_private_key_markers('synthetic-private-member', Failed(), 'a'*64)
        self.assertEqual(str(found.exception), 'Release member could not be inspected.')
        self.assertEqual(out.getvalue(), '')

    def test_invalid_reader_response_and_invalid_digest_refuse(self):
        class Invalid:
            def read(self, n):
                return None
        for stream, pin in [(Invalid(), 'a'*64), (BytesIO(b''), True), (BytesIO(b''), '0')]:
            with self.assertRaises(ValueError):
                check_private_key_markers('public', stream, pin)


if __name__ == '__main__':
    unittest.main()
