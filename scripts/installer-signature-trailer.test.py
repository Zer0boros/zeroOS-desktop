"""205 X11: the UDIF koly trailer header size is pinned to 512 bytes.

Synthetic bytes only: no certificate, key or cryptography package is needed, so this runs in
the routine group even where the certificate-name fixture cannot.
"""
import os
from pathlib import Path
import struct
import tempfile
import unittest

from installer_signature_names import _udif_signature_cms

CMS = b'synthetic detached CMS body'


def image(size=512, version=4, magic=b'koly'):
    start = 4096
    wrapper = struct.pack('>II', 0xfade0b01, 8+len(CMS)) + CMS
    blob = struct.pack('>III', 0xfade0cc0, 20+len(wrapper), 1) + struct.pack('>II', 0x10000, 20) + wrapper
    trailer = bytearray(512)
    struct.pack_into('>4sII', trailer, 0, magic, version, size)
    for field, offset, extent in ((24, 0, start), (40, 0, 0), (216, 0, 0)):
        struct.pack_into('>QQ', trailer, field, offset, extent)
    struct.pack_into('>QQ', trailer, 296, start, len(blob))
    return bytes(start) + blob + bytes(trailer), start+20+8


class KolyTrailer(unittest.TestCase):
    def read(self, data, hit):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'image.dmg'
            path.write_bytes(data)
            fd = os.open(path, os.O_RDONLY)
            try:
                return _udif_signature_cms(fd, hit)
            finally:
                os.close(fd)

    def test_exact_trailer_reaches_the_signature(self):
        data, hit = image()
        self.assertEqual(self.read(data, hit), (hit, CMS))

    def test_any_header_size_other_than_512_is_refused(self):
        for size in (0, 511, 513, 1024, 0xffffffff):
            data, hit = image(size=size)
            with self.subTest(size=size), self.assertRaises(ValueError):
                self.read(data, hit)
        for change in (dict(version=5), dict(magic=b'kolx')):
            data, hit = image(**change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.read(data, hit)


if __name__ == '__main__':
    unittest.main()
