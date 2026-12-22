import base64
import bz2
from io import BytesIO
import lzma
import gzip
from hashlib import sha256
from zipfile import ZipFile
import subprocess
from unittest.mock import patch
import os
from pathlib import Path
import tempfile
import unittest
import zlib

from installer_image_privacy import MountedContentScanner, PrivacyHold, document_reader
from reportlab.pdfgen.canvas import Canvas

TERM = b'fictional-river-286'

class Budget:
    def __init__(self):
        self.remaining = 32 * 1024 * 1024

    def check(self):
        return 20

    def charge(self, length):
        self.remaining -= length
        if self.remaining < 0:
            raise PrivacyHold('scan-work-limit', None, 'budget-counter')

def pdf(text):
    stream = BytesIO()
    canvas = Canvas(stream, pageCompression=1, invariant=True)
    canvas.drawString(40, 750, text)
    canvas.save()
    return stream.getvalue()

def inspect(data, name='fixture.txt', *, mounted=False, term=TERM):
    layer = 'mounted-document' if mounted else 'archive-document'
    reader = document_reader(layer)
    budget = Budget()
    watch = MountedContentScanner((term,), budget=budget).documentary_fields()
    options = dict(binary=True, shortest_term=reader.shortest_encoded_term((term,)))
    if mounted:
        with tempfile.TemporaryFile() as f:
            f.write(data)
            f.flush()
            f.seek(2)
            reader.inspect_document(name, f.fileno(), len(data), budget, watch, **options)
            assert f.tell() == 2
    else:
        reader.inspect_stream(name, BytesIO(data), len(data), budget, watch, **options)

class Controls(unittest.TestCase):
    def test_decoded_pdf_identity(self):
        data = pdf(TERM.decode())
        self.assertNotIn(TERM.lower(), data.lower())
        for mounted in (False, True):
            with self.subTest(mounted=mounted), self.assertRaises(PrivacyHold) as caught:
                inspect(data, 'untitled', mounted=mounted)
            self.assertTrue(caught.exception.rule.startswith('identity-'), caught.exception.rule)
            self.assertNotIn(TERM.decode(), str(caught.exception))

    def test_clean_pdf(self):
        inspect(pdf('Public reading copy'), 'fixture.pdf', mounted=True)

    def test_bad_pdf_holds(self):
        with self.assertRaises(PrivacyHold) as caught:
            inspect(b'ordinary notes', 'damaged.pdf')
        self.assertEqual(caught.exception.rule, 'document-unreadable')

    def test_transforms(self):
        for data in (TERM.hex().encode(), bz2.compress(TERM), lzma.compress(TERM), zlib.compress(TERM),
                     base64.b64encode(base64.b64encode(TERM)),
                     b''.join(('%%%02X' % c).encode() for c in TERM)):
            with self.subTest(length=len(data)), self.assertRaises(PrivacyHold) as caught:
                inspect(data)
            self.assertTrue(caught.exception.rule.startswith('identity-'))

    def test_short_wrapped_and_clean(self):
        token = base64.b64encode(b'abc')
        with self.assertRaises(PrivacyHold) as caught:
            inspect(token[:2]+b'\n'+token[2:], term=b'abc')
        self.assertTrue(caught.exception.rule.startswith('identity-'))
        inspect(base64.b64encode(b'a'*64+b'/node_modules/public'), term=b'xyz')
        inspect(b'BZh')
        inspect(b'ordinary@example.invalid')

    def test_archive_dispatch(self):
        from installer_privacy_census import check_zip_branch
        for contents in ('public sheet', TERM.decode()):
            body = pdf(contents)
            stream = BytesIO()
            with ZipFile(stream, 'w') as archive:
                archive.writestr('page.pdf', body)
            packed = stream.getvalue()
            pins = {(len(TERM), sha256(TERM).hexdigest())}
            rows = {('page.pdf',): ('binary', sha256(body).hexdigest())}
            if contents == 'public sheet':
                self.assertEqual(check_zip_branch(packed,sha256(packed).hexdigest(),rows,pins,patterns=(TERM,)), 1)
            else:
                with self.assertRaises(PrivacyHold) as caught:
                    check_zip_branch(packed,sha256(packed).hexdigest(),rows,pins,patterns=(TERM,))
                self.assertTrue(caught.exception.rule.startswith('identity-'))

    def test_encrypted_pdf_holds(self):
        from pypdf import PdfWriter
        writer = PdfWriter()
        writer.add_blank_page(80, 80)
        writer.encrypt('public-test-password')
        stream = BytesIO()
        writer.write(stream)
        with self.assertRaises(PrivacyHold) as caught:
            inspect(stream.getvalue(), 'fixture.pdf')
        self.assertEqual(caught.exception.rule,'document-unreadable')

    def test_build_codecs(self):
        for codec in ('zstd', 'lz4'):
            for payload in (TERM, b'an ordinary unrelated digest '+b'd'*64):
                data = subprocess.check_output(['/opt/homebrew/bin/'+codec, '-q', '-c'], input=payload)
                if payload == TERM:
                    with self.assertRaises(PrivacyHold) as caught:
                        inspect(data)
                    self.assertTrue(caught.exception.rule.startswith('identity-'))
                else:
                    inspect(data)
                inspect(data[:4])
                with self.assertRaises(PrivacyHold) as damaged:
                    inspect(data[:-2])
                self.assertEqual(damaged.exception.rule, 'document-unreadable')

    def test_gzip_and_per_line_fields(self):
        for data in (gzip.compress(TERM), b'comment: public\n'+base64.b64encode(TERM)+b'\nother: public',
                     zlib.compress(base64.b64encode(TERM))):
            with self.assertRaises(PrivacyHold) as caught:
                inspect(data)
            self.assertTrue(caught.exception.rule.startswith('identity-'))

    def test_mounted_failure_keeps_position(self):
        with tempfile.TemporaryFile() as f:
            f.write(b'not a document')
            f.seek(3)
            with self.assertRaises(PrivacyHold) as caught:
                document_reader('mounted-document').inspect_document(
                    'bad.pdf', f.fileno(), 14, Budget(), lambda data: None, binary=False, shortest_term=1)
            self.assertEqual((caught.exception.rule, caught.exception.layer), ('document-unreadable','mounted-document'))
            self.assertEqual(f.tell(), 3)

    def test_bounded_larger_mounted_binary_keeps_document_checks(self):
        reader = document_reader('mounted-document')
        self.assertEqual(reader._MAX_FIELD, 128 * 1024**2)
        with patch.object(reader, '_MAX_FIELD', 32), \
                patch.object(reader, '_MAX_MOUNTED_BINARY_INPUT', 64, create=True):
            clean = b'\0' * 40
            inspect(clean, 'fixture.metallib', mounted=True)

            hidden = clean[:33] + base64.b64encode(TERM)
            with self.assertRaises(PrivacyHold) as caught:
                inspect(hidden, 'fixture.metallib', mounted=True)
            self.assertTrue(caught.exception.rule.startswith('identity-'))

            with self.assertRaisesRegex(PrivacyHold, 'document-unreadable'):
                inspect(clean)
            with self.assertRaisesRegex(PrivacyHold, 'document-unreadable'):
                inspect(b'\0' * 65, 'fixture.metallib', mounted=True)
            with tempfile.TemporaryFile() as f:
                f.write(clean)
                f.flush()
                with self.assertRaisesRegex(PrivacyHold, 'document-unreadable'):
                    reader.inspect_document('text', f.fileno(), len(clean), Budget(),
                                            lambda data: None, binary=False, shortest_term=1)

    def test_reader_absence(self):
        with patch.dict('sys.modules', {'installer_release_document':None}):
            for layer in ('mounted-document','archive-document'):
                with self.assertRaises(PrivacyHold) as caught:
                    document_reader(layer)
                self.assertEqual((caught.exception.rule,caught.exception.layer), ('document-reader-unavailable',layer))

if __name__ == '__main__':
    unittest.main()
