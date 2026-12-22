"""Measure the raw UDZO data fork at the release producers' verification boundaries."""
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import json
import plistlib
import runpy
import struct
import subprocess
import tempfile
import unittest

import installer_release_freeze as freeze
from installer_release_command import AppleTools
from rollback_kit import inventory


MARKER = b'Synthetic-N646-ordinary-content'


def unreferenced_bytes(image):
    with image.open('rb') as stream:
        stream.seek(-512, 2)
        trailer = stream.read()
        if trailer[:4] != b'koly':
            raise ValueError('Missing UDIF trailer')
        fork, size = struct.unpack_from('>QQ', trailer, 24)
        offset, length = struct.unpack_from('>QQ', trailer, 216)
        stream.seek(offset)
        tables = plistlib.loads(stream.read(length))['resource-fork']['blkx']
    spans = []
    for table in tables:
        data = table['Data']
        count, = struct.unpack_from('>I', data, 200)
        if data[:4] != b'mish' or len(data) != 204 + count * 40:
            raise ValueError('Invalid UDIF block map')
        base, = struct.unpack_from('>Q', data, 24)
        for _, _, _, _, start, extent in struct.iter_unpack('>IIQQQQ', data[204:]):
            if extent:
                spans.append((fork + base + start, extent))
    if not spans:
        raise ValueError('Empty UDIF block map')
    cursor = fork
    unused = 0
    for start, extent in sorted(spans):
        if start < cursor or start + extent > fork + size:
            raise ValueError('Invalid data-fork extent')
        unused += start - cursor
        cursor = start + extent
    return unused + fork + size - cursor


class ImageRepackTests(unittest.TestCase):
    def dependency_image(self, root):
        qualified = root/'qualified'
        qualified.mkdir(mode=0o755)
        qualified.chmod(0o755)
        (qualified/'node_modules').mkdir()
        (qualified/'runtime').mkdir()
        (qualified/'runtime/fixture.txt').write_bytes(MARKER * 100000)
        rows = inventory(qualified)
        raw = json.dumps({'files': rows}).encode()
        (root/'release-inventory.json').write_bytes(raw)
        release = SimpleNamespace(workspace=root, tools=AppleTools,
                                  inputs={'qualifiedRuntime': 'qualified',
                                          'qualifiedInventorySha256': sha256(raw).hexdigest()})
        work = root/'work'
        work.mkdir()
        images = []

        class ReachedInspection(Exception):
            pass

        def inspect(image, pin, *args, **kwargs):
            self.assertEqual(sha256(image.read_bytes()).hexdigest(), pin)
            images.append(image)
            raise ReachedInspection

        with patch.object(freeze, 'load_roles', return_value=({}, {}, {})), \
                patch('installer_release_image.inspect_final_members', side_effect=inspect), \
                self.assertRaises(ReachedInspection):
            freeze.check_dependencies(release, qualified, rows, {'generated': []}, work)
        return images[0]

    def test_dependency_image_has_no_unused_bytes(self):
        with tempfile.TemporaryDirectory() as work:
            self.assertEqual(unreferenced_bytes(self.dependency_image(Path(work))), 0)

    def test_delivery_image_has_no_unused_bytes(self):
        fixture = runpy.run_path(str(Path(__file__).with_name('installer-official-package.test.py')))
        case = fixture['UnsignedImageTests']()
        self.addCleanup(case.doCleanups)
        case.setUp()
        (case.installer/'payload/releases/fixture/data').write_bytes(MARKER * 100000)
        case.pins = case.approved_fixture()
        case.build_test_image()
        self.assertEqual(unreferenced_bytes(case.out), 0)


if __name__ == '__main__':
    unittest.main()
