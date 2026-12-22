"""Public, invented terms and a standalone format-header spelling without key material."""
import unittest
from time import monotonic
from unittest.mock import patch

import installer_image_privacy as privacy


class Diagnostics(unittest.TestCase):
    def result(self, chunks, *, terms=(b'Mira Rowan',), layer='raw-stream'):
        scan = privacy.MountedContentScanner(terms).stream(layer=layer)
        with self.assertRaises(ValueError) as caught:
            for chunk in chunks:
                scan(chunk)
            scan.finish()
        e = caught.exception
        self.assertNotIn('Mira', str(e))
        return e.rule, e.offset, e.layer

    def test_literal_and_boundary_chunks(self):
        value = b'public---Mira Rowan absent later'
        for split in (0, 3, 10, 15, len(value)):
            self.assertEqual(self.result([value[:split],value[split:]]), ('identity-exact',9,'raw-stream'))

    def test_format_markers_and_whitespace_keep_source_offsets(self):
        import base64
        from subprocess import run, PIPE, DEVNULL
        key = run(['/usr/bin/openssl', 'ecparam', '-name', 'prime256v1', '-genkey', '-noout'],
                  stdout=PIPE, stderr=DEVNULL, check=True, timeout=15).stdout
        raw = b'public text ' + key
        for step in (1, 7, len(raw)):
            self.assertEqual(self.result([raw[i:i+step] for i in range(0,len(raw),step)]),
                             ('credential-header',12,'raw-stream'))
        wrapped = base64.b64encode(key)
        raw = b'..'+b' '.join(wrapped[i:i+1] for i in range(len(wrapped)))
        for step in (1, 9, len(raw)):
            self.assertEqual(self.result([raw[i:i+step] for i in range(0,len(raw),step)]),
                             ('credential-wrapped-header',2,'raw-stream'))

    def test_folded_stream_and_fields_map_to_original_bytes(self):
        term = ('mÙre sol'.encode(),)
        for encoding in ('utf-8','utf-16le','utf-16be','utf-32le','utf-32be'):
            source = b'\xf1\xa0!prefix:'+ 'MU\u0300RE SOL'.encode(encoding)
            for split in (2, 11, 14, len(source)):
                with self.subTest(encoding=encoding, split=split):
                    self.assertEqual(self.result([source[:split],source[split:]],terms=term,layer='document-field'),
                                     ('identity-'+encoding,10,'document-field'))

    def test_non_secret_pass_and_child_diagnostic(self):
        scanner = privacy.MountedContentScanner((b'Mira Rowan',))
        scanner.stream()(b'an unrelated name')
        budget = privacy.ImageBudget({'rawBytes':1024,'workBytes':2048,'seconds':5}, monotonic())
        with self.assertRaises(ValueError) as caught:
            budget.run(lambda: scanner.field(b'example Mira Rowan'))
        e = caught.exception
        self.assertEqual((e.rule,e.offset,e.layer), ('identity-exact',8,'field'))
        self.assertLess(budget.remaining,0)
        self.assertNotIn('Rowan', str(e))


    def expect_refusal(self, work, rule, offset, layer):
        with self.assertRaises(ValueError) as caught:
            work()
        self.assertIsInstance(caught.exception, privacy.PrivacyHold)
        self.assertEqual((caught.exception.rule, caught.exception.offset, caught.exception.layer), (rule, offset, layer))
        self.assertNotIn('private-example', str(caught.exception))

    def test_metadata_role_set_and_digest(self):
        # 205 X22: the release member check binds metadata without a content scanner.
        from installer_release_members import verify_mounted_metadata_and_members
        from hashlib import sha256
        import os, tempfile
        with tempfile.TemporaryDirectory() as root:
            with open(root+'/leaf','wb') as f:f.write(b'ordinary')
            fd=os.open(root,os.O_DIRECTORY)
            try:
                rows={'leaf':('file',0o644,sha256(b'ordinary').hexdigest())}
                with self.assertRaisesRegex(ValueError,'metadata set differs'):
                    verify_mounted_metadata_and_members(fd,rows,{})
                with self.assertRaisesRegex(ValueError,'metadata differs from its approval'):
                    verify_mounted_metadata_and_members(fd,rows,{'.':'f'*64,'leaf':'f'*64})
            finally:os.close(fd)

    def test_archive_approval_and_unlocated_parser_refusal_from_worker(self):
        from installer_privacy_census import check_zip_branch
        from hashlib import sha256
        term=b'private-example'
        raw=b'ordinary bytes'
        pins=[(len(term),sha256(term).hexdigest())]
        inventory={('leaf',):('text','0'*64)}
        args=(inventory,pins)
        self.expect_refusal(lambda:check_zip_branch(raw,'0'*64,*args,patterns=(term,)),
                            'archive-digest',0,'archive-approval')
        budget=privacy.ImageBudget({'rawBytes':512,'workBytes':1024,'seconds':5},monotonic())
        self.expect_refusal(lambda:budget.run(lambda:check_zip_branch(raw,sha256(raw).hexdigest(),*args,patterns=(term,))),
                            'archive-open',None,'archive-parser')
        self.assertEqual(budget.remaining,-1)

    def test_budget_plan_raw_extent_and_elapsed_timer(self):
        limits={'rawBytes':4,'workBytes':8,'seconds':2}
        self.expect_refusal(lambda:privacy.ImageBudget({},monotonic()),'budget-plan',0,'budget-plan')
        b=privacy.ImageBudget(limits,monotonic())
        self.expect_refusal(lambda:b.require_image(5),'budget-raw-extent',4,'image-bytes')
        self.expect_refusal(lambda:privacy.ImageBudget(limits,monotonic()-8),'scan-deadline',None,'budget-clock')
        self.expect_refusal(lambda:b.charge(9),'scan-work-limit',None,'budget-counter')
        with self.assertRaises(ValueError):
            privacy.PrivacyHold('credential-header',None,'mounted-file')


if __name__ == '__main__':
    unittest.main()
