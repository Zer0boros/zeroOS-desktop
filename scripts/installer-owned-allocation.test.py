"""Measure the supplier-content gate using Apple allocation and removal, without a key."""
from hashlib import sha256
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

from installer_owned_native_paths import RELEASE_NATIVE
from installer_owned_python import FRAMEWORK
from installer_owned_signed_python import _signed_pins, _verify_stripped

# N624 measured the helper reservation less its CodeDirectory. Round to the
# 16-byte alignment used by the allocator after adding it to the seed reservation.
HELPER_OVERHEAD = 18233


def layout(data):
    pos = 32
    for _ in range(struct.unpack_from('<I', data, 16)[0]):
        op, size = struct.unpack_from('<II', data, pos)
        if op == 25 and data[pos+8:pos+24].rstrip(b'\0') == b'__LINKEDIT':
            vm = pos+32
        if op == 29:
            sig = pos+8
        pos += size
    return vm, sig


class Allocation(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.seed = Path(os.environ['ZEROOS_OWNED_PYTHON_SEED'])/FRAMEWORK

    def allocate(self, member):
        source = self.seed/member
        data = source.read_bytes()
        _, sig = layout(data)
        size = struct.unpack_from('<I', data, sig+4)[0]
        path = self.root/member
        path.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(['/usr/bin/codesign_allocate','-i',source,'-a','arm64',
                        str((size+HELPER_OVERHEAD+15)//16*16),'-o',path], check=True)
        return path

    def test_real_reservations(self):
        self.assertEqual(len(RELEASE_NATIVE), 68)
        for member in RELEASE_NATIVE:
            with self.subTest(member=member):
                self.allocate(member)
                # The separate Apple trust check requires a live certificate. Only
                # stand in for that executable; run the production readback intact.
                self.assertIn(member, _signed_pins(self.root,[member],'fixture','/usr/bin/true'))

    def test_supplier_and_invalid_layouts(self):
        pinfile = Path(__file__).with_name('installer_owned_unsigned_native.json')
        pins = json.loads(pinfile.read_text())
        self.assertEqual(set(pins), set(RELEASE_NATIVE))
        for name in RELEASE_NATIVE:
            path = self.seed/name
            with self.subTest(supplier=name):
                self.assertEqual(_signed_pins(self.seed, [name], 'fixture', '/usr/bin/true')[name],
                                 sha256(path.read_bytes()).hexdigest())

        path = self.allocate('Python')
        signed = path.read_bytes()
        vm, sig = layout(signed)
        subprocess.run(['/usr/bin/codesign','--remove-signature',path], check=True)
        stripped = path.read_bytes()
        start, allocation = struct.unpack_from('<II', signed, sig)
        pin = pins['Python']
        for field, offset, fmt, value in [
            ('architecture', 4, 'I', 7), ('fat', 0, 'I', 0xcafebabe),
            ('segment extent', vm, 'Q', pin['linkeditVMSize']),
            ('terminal file range', vm+16, 'Q', 0),
            ('signature offset alignment', sig, 'I', start+1),
            ('signature length', sig+4, 'I', allocation-16),
            ('duplicate signature', 32, 'I', 29),
        ]:
            with self.subTest(field=field):
                changed = bytearray(signed)
                struct.pack_into('<'+fmt, changed, offset, value)
                with self.assertRaises(ValueError):
                    _verify_stripped(changed, stripped, pin)
        with self.assertRaises(ValueError):
            _verify_stripped(signed, stripped, pins['bin/python3.12'])

    def test_command_order_architecture_padding_and_extent(self):
        path = self.allocate('Python')
        signed = path.read_bytes()
        vm, sig = layout(signed)
        subprocess.run(['/usr/bin/codesign', '--remove-signature', path], check=True)
        stripped = path.read_bytes()
        pins = json.loads(Path(__file__).with_name('installer_owned_unsigned_native.json').read_text())
        pin = pins['Python']
        _verify_stripped(signed, stripped, pin)

        count, command_bytes = struct.unpack_from('<II', signed, 16)
        end = 32 + command_bytes
        last = sig - 8
        self.assertEqual(last + 16, end)
        late_command = bytearray(signed)
        # Exchange the last two complete commands, keeping the header size fixed.
        self.assertEqual(struct.unpack_from('<II', signed, last-16), (0x29, 16))
        late_command[last-16:end] = signed[last:end] + signed[last-16:last]

        late_segment = bytearray(signed)
        # Insert a zero-length segment immediately before the final signature
        # command, using existing header padding. Leave __LINKEDIT at its offset.
        self.assertEqual(signed[end:end+72], bytes(72))
        late_segment[last+72:end+72] = signed[last:end]
        late_segment[last:last+72] = struct.pack('<II16s4Q4I', 0x19, 72, b'__EXTRA', *([0]*8))
        struct.pack_into('<II', late_segment, 16, count+1, command_bytes+72)

        arm64e = bytearray(signed)
        struct.pack_into('<I', arm64e, 8, 2)
        fat_header = struct.pack('>7I', 0xcafebabe, 1, 0x0100000c, 0, 16384, len(signed), 14)
        fat = fat_header.ljust(16384, b'\0') + signed
        padding = bytearray(signed)
        start, = struct.unpack_from('<I', signed, sig)
        self.assertGreater(start, len(stripped))
        self.assertEqual(signed[len(stripped):start], bytes(start-len(stripped)))
        padding[start-1] = 1

        inflated_signed, inflated_stripped = bytearray(signed), bytearray(stripped)
        extent, = struct.unpack_from('<Q', signed, vm)
        for data in (inflated_signed, inflated_stripped):
            struct.pack_into('<Q', data, vm, extent+0x4000)

        for name, image, copy in [
            ('segment after __LINKEDIT', late_segment, stripped),
            ('command after LC_CODE_SIGNATURE', late_command, stripped),
            ('arm64e', arm64e, stripped), ('fat arm64', fat, stripped),
            ('nonzero alignment padding', padding, stripped),
            ('both mapped extents inflated', inflated_signed, inflated_stripped),
            ('truncated signature allocation', signed[:-1], stripped),
            ('truncated Mach-O header', signed[:31], stripped),
            ('truncated first load command', signed[:35], stripped),
        ]:
            with self.subTest(layout=name):
                with self.assertRaisesRegex(ValueError, 'differs from the selected supplier bytes'):
                    _verify_stripped(image, copy, pin)

    def test_changed_payload_and_unexplained_extent(self):
        path = self.allocate('Python')
        original = path.read_bytes()
        vm, _ = layout(original)
        for offset in (4096, vm+1):
            with self.subTest(offset=offset):
                changed = bytearray(original)
                changed[offset] ^= 0x40
                path.write_bytes(changed)
                with self.assertRaises(ValueError):
                    _signed_pins(self.root,['Python'],'fixture','/usr/bin/true')


class SyntheticAllocation(unittest.TestCase):
    """205 X17: the same allocation and readback on a freshly linked arm64 library, with no seed.

    validate:safe runs this every time; the seeded Allocation cases remain for signing qualification.
    """
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        source = self.root/'synthetic.c'
        source.write_text('int zeroos_synthetic(void) { return 7; }\n')
        self.seed = self.root/'synthetic.dylib'
        subprocess.run(['/usr/bin/xcrun', 'clang', '-target', 'arm64-apple-macos13.0', '-dynamiclib',
                        '-o', str(self.seed), str(source)], check=True, capture_output=True, timeout=120)
        supplier = self.strip(self.seed, 'supplier')
        self.pin = {'sha256': sha256(supplier).hexdigest(), 'linkeditVMSize': self.linkedit_size(supplier)}

    def strip(self, path, name):
        copy = self.root/name
        copy.write_bytes(path.read_bytes())
        subprocess.run(['/usr/bin/codesign', '--remove-signature', str(copy)], check=True, capture_output=True)
        return copy.read_bytes()

    @staticmethod
    def linkedit_size(data):
        pos = 32
        for _ in range(struct.unpack_from('<I', data, 16)[0]):
            op, size = struct.unpack_from('<II', data, pos)
            if op == 25 and data[pos+8:pos+24].rstrip(b'\0') == b'__LINKEDIT':
                return struct.unpack_from('<Q', data, pos+32)[0]
            pos += size
        raise AssertionError('No __LINKEDIT segment.')

    def allocate(self):
        data = self.seed.read_bytes()
        _, sig = layout(data)
        size = struct.unpack_from('<I', data, sig+4)[0]
        path = self.root/'allocated.dylib'
        subprocess.run(['/usr/bin/codesign_allocate', '-i', self.seed, '-a', 'arm64',
                        str((size+HELPER_OVERHEAD+15)//16*16), '-o', path], check=True)
        return path.read_bytes(), self.strip(path, 'allocated-stripped')

    def test_reservation_grows_linkedit_and_readback_restores_the_supplier(self):
        signed, stripped = self.allocate()
        self.assertGreater(self.linkedit_size(signed), self.pin['linkeditVMSize'])
        _verify_stripped(signed, stripped, self.pin)
        with self.assertRaises(ValueError):
            _verify_stripped(signed, stripped, {**self.pin, 'sha256': '0'*64})

    def test_invalid_layouts_are_refused(self):
        signed, stripped = self.allocate()
        vm, sig = layout(signed)
        start, allocation = struct.unpack_from('<II', signed, sig)
        for field, offset, fmt, value in [
            ('architecture', 4, 'I', 7), ('fat', 0, 'I', 0xcafebabe), ('arm64e', 8, 'I', 2),
            ('segment extent', vm, 'Q', self.pin['linkeditVMSize']),
            ('terminal file range', vm+16, 'Q', 0),
            ('signature offset alignment', sig, 'I', start+1),
            ('signature length', sig+4, 'I', allocation-16),
            ('duplicate signature', 32, 'I', 29),
        ]:
            with self.subTest(field=field):
                changed = bytearray(signed)
                struct.pack_into('<'+fmt, changed, offset, value)
                with self.assertRaises(ValueError):
                    _verify_stripped(changed, stripped, self.pin)
        for name, image in (('truncated allocation', signed[:-1]), ('truncated header', signed[:31])):
            with self.subTest(layout=name), self.assertRaises(ValueError):
                _verify_stripped(image, stripped, self.pin)


if __name__ == '__main__':
    unittest.main()
