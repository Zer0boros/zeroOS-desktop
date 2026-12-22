"""Generate disposable format controls through pipes; no key data leaves process memory."""
from base64 import b64encode
import os
import secrets
from subprocess import DEVNULL, PIPE, run
import unittest

from installer_private_pem import LIMIT, MAX_OPEN, MAX_TEXT, PemStream, UNQUALIFIED, MARKER


def openssl(args, data=b''):
    env = {'PATH':'/usr/bin:/bin', 'N243_OPENSSL_PASS':secrets.token_urlsafe(24)}
    return run(['/usr/bin/openssl', *args], input=data, stdout=PIPE, stderr=DEVNULL,
               env=env, check=True, timeout=20).stdout


def results(raw, width):
    stream = PemStream()
    findings = []
    for pos in range(0, len(raw), width):
        findings.extend(stream.feed(raw[pos:pos+width]))
    return findings+stream.finish()


def marker(label, end=False):
    return b'-'*5 + (b'END ' if end else b'BEGIN ') + label + b'-'*5


def _unsupported(header):
    return any(s in header for s in (b'PGP ', b'OPENSSH ', b'PuTTY-'))

class PrivateEnvelopeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        key = openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'])
        cls.traditional = openssl(['rsa'], key)
        cls.ec = openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout'])
        cls.plain = openssl(['pkcs8','-topk8','-nocrypt'],key)
        cls.encrypted = openssl(['pkcs8','-topk8','-v2','aes-256-cbc','-passout','env:N243_OPENSSL_PASS'],key)
        cls.legacy = openssl(['rsa','-aes256','-passout','env:N243_OPENSSL_PASS'],key)
        cls.public = openssl(['pkey','-pubout'], key)
        cls.certificate = openssl(['req','-new','-x509','-days','1','-subj','/CN=Disposable','-key','/dev/stdin'],key)

    @classmethod
    def tearDownClass(cls):
        for name in ('traditional','ec','plain','encrypted','legacy','public','certificate'):
            delattr(cls, name)

    def test_complete_private_envelopes_report_first_original_byte(self):
        for kind in ('traditional','ec','plain','encrypted','legacy'):
            for width in (1,19,65536):
                with self.subTest(kind=kind, width=width):
                    self.assertEqual(results(b'ordinary\n'+getattr(self,kind),width), [('credential-header',9)])

    def test_matching_public_key_and_certificate_are_admitted(self):
        self.assertEqual(results(self.public+self.certificate,17), [])
        self.assertEqual(results(b64encode(self.public+self.certificate),11), [])

    def test_header_fragment_and_unsupported_envelopes_remain_unqualified(self):
        for header in (marker(b'RSA PRIVATE KEY'), marker(b'PGP PRIVATE KEY BLOCK'),
                       marker(b'OPENSSH PRIVATE KEY'), b'PuTTY-User-Key-File-3:'):
            self.assertEqual(results(b'context '+header,1), [(UNQUALIFIED if _unsupported(header) else MARKER,8)])
        self.assertEqual(results(self.traditional.splitlines()[0]+b'\nshort\n',5),[(UNQUALIFIED,0)])

    def test_labels_payload_and_canonical_encoding_must_agree(self):
        def substitute(raw, before, after):
            return raw.replace(before, after)
        fixtures = [substitute(self.traditional, b'RSA PRIVATE KEY', b'EC PRIVATE KEY'),
                    substitute(self.encrypted, b'ENCRYPTED PRIVATE KEY', b'PRIVATE KEY'),
                    substitute(self.public, b'PUBLIC KEY', b'PRIVATE KEY'),
                    substitute(self.plain, marker(b'PRIVATE KEY', True), marker(b'EC PRIVATE KEY', True)),
                    b'\n'.join([marker(b'PRIVATE KEY'), b'ZT==', marker(b'PRIVATE KEY',True)]),
                    substitute(self.legacy, b'DEK-Info: AES-256-CBC,', b'DEK-Info: UNKNOWN-CBC,')]
        for index, content in enumerate(fixtures):
            with self.subTest(index=index):
                self.assertEqual(results(content,13), [(MARKER if index == 2 else UNQUALIFIED,0)])

    def test_utf16_and_utf32_envelopes_preserve_offsets_across_splits(self):
        for encoding in ('utf-16le','utf-16be','utf-32le','utf-32be'):
            raw = b'123'+self.ec.decode('ascii').encode(encoding)
            for width in (1,7,65536):
                with self.subTest(encoding=encoding, width=width):
                    self.assertEqual(results(raw,width), [('credential-header',3)])

    def test_outer_base64_envelopes_handle_all_prefix_alignments_and_spaces(self):
        for prefix_length in range(3):
            text = b64encode(b'x'*prefix_length+self.ec)
            raw = b'...'+b' '.join(text[i:i+1] for i in range(len(text)))
            expected = 3+2*(prefix_length*8//6)
            for width in (1,17,65536):
                with self.subTest(prefix_length=prefix_length,width=width):
                    self.assertEqual(results(raw,width), [('credential-wrapped-header',expected)])

    def test_nested_or_large_unresolved_envelopes_fail_closed_with_capped_work(self):
        start = marker(b'PRIVATE KEY')
        findings = results(start+b'\n'+b'A'*MAX_TEXT,2048)
        self.assertEqual(findings,[(LIMIT,0)])
        findings = results((start+b'\n')*(MAX_OPEN+1),127)
        self.assertEqual(len(findings),MAX_OPEN+1)
        self.assertEqual(sum(rule==LIMIT for rule, offset in findings),1)

    def test_multiple_independent_keys_keep_their_own_offsets(self):
        separate = b'public\n'
        self.assertEqual(results(self.ec+separate+self.traditional,43), [
            ('credential-header',0),('credential-header',len(self.ec)+len(separate))])


if __name__ == '__main__':
    unittest.main()
