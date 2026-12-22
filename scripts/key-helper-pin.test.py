"""Pinned key helper checks with synthetic Mach-O bytes and a fake pin; NEVER signs, runs or uses a keychain."""
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import key_helper_pin as pin_module

ROOT = Path(__file__).resolve().parents[1]
SHA1 = 'b4cbaf2468e0e03a0b2d7e1e17c5fc93e29a2d77'


def code_directory(identifier, hash_type, salt=b'', flags=0x10000):
    ident = identifier.encode()+b'\0'+salt
    header_size = 44
    length = header_size+len(ident)
    header = struct.pack('>IIIIIIIIIBBBBI', 0xFADE0C02, length, 0x20400, flags, length, header_size, 0, 0, 0,
                         20 if hash_type == 1 else 32, hash_type, 0, 12, 0)
    return header+ident


def synthetic_helper(identifier=pin_module.IDENTIFIER, *, cputype=0x0100000C, salt=b'', sha1_identifier=None, flags=0x10000, extra=()):
    """Thin Mach-O header + LC_CODE_SIGNATURE + embedded signature with sha1 and sha256 code directories."""
    cds = [(0, code_directory(sha1_identifier or identifier, 1, salt, flags)), (0x1000, code_directory(identifier, 2, salt, flags)), *extra]
    index_size = 12+8*len(cds)
    blobs, offset, index = b'', index_size, b''
    for slot, cd in cds:
        index += struct.pack('>II', slot, offset); blobs += cd; offset += len(cd)
    superblob = struct.pack('>III', 0xFADE0CC0, index_size+len(blobs), len(cds))+index+blobs
    dataoff = 64
    header = struct.pack('<IiiIIIII', 0xFEEDFACF, cputype, 0, 2, 1, 16, 0, 0)
    command = struct.pack('<IIII', 0x1D, 16, dataoff, len(superblob))
    body = header+command
    return body+b'\0'*(dataoff-len(body))+superblob


def fake_pin(data, identifier=pin_module.IDENTIFIER):
    cd = code_directory(identifier, 2)
    return {'schema': 1, 'identifier': identifier, 'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data),
            'cdhash': hashlib.sha256(cd).hexdigest()[:40], 'certificateSHA1': SHA1, 'arch': 'arm64', 'helperVersion': 1, 'codeDirectoryFlags': 0x10000,
            'designatedRequirement': pin_module.requirement(SHA1)}


def install_helper(app, data):
    helper = Path(app)/pin_module.HELPER_RELATIVE
    helper.parent.mkdir(parents=True, exist_ok=True)
    helper.write_bytes(data); helper.chmod(0o755)
    return helper


class PinTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='key-helper-pin-test-'); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.data = synthetic_helper()
        self.pin = fake_pin(self.data)

    def test_signature_parser_reads_identifier_and_prefers_sha256_cdhash(self):
        self.assertEqual(pin_module.code_signature(self.data), {'identifier': pin_module.IDENTIFIER, 'cdhash': self.pin['cdhash'], 'flags': 0x10000})
        for bad in [synthetic_helper(cputype=0x01000007), synthetic_helper(sha1_identifier='other.identifier'), b'\xcf\xfa\xed\xfe', b'', self.data[:80]]:
            with self.subTest(bad=bad[:8]), self.assertRaises(pin_module.HelperPinError): pin_module.code_signature(bad)
        unsigned = struct.pack('<IiiIIIII', 0xFEEDFACF, 0x0100000C, 0, 2, 0, 0, 0, 0)
        with self.assertRaisesRegex(pin_module.HelperPinError, 'unsigned'): pin_module.code_signature(unsigned)

    def test_pin_schema_is_closed(self):
        self.assertEqual(pin_module.validate_pin(self.pin), self.pin)
        for change in [{'schema': 2}, {'schema': True}, {'identifier': 'local.zeroos.zer0.p2qualification'}, {'sha256': 'A'*64}, {'cdhash': '0'*39},
                       {'size': 0}, {'size': True}, {'arch': 'x86_64'}, {'helperVersion': 0}, {'extra': 1},
                       {'designatedRequirement': 'identifier "local.zeroos.zer0.keyhelper"'}, {'certificateSHA1': '0'*40},
                       {'codeDirectoryFlags': 0}, {'codeDirectoryFlags': 0x20002}, {'codeDirectoryFlags': 0x10002}, {'codeDirectoryFlags': True}]:
            with self.subTest(change=change), self.assertRaises(pin_module.HelperPinError): pin_module.validate_pin(dict(self.pin, **change))
        (self.root/'pin.json').write_text(json.dumps(self.pin))
        self.assertEqual(pin_module.load_pin(self.root/'pin.json'), self.pin)
        (self.root/'pin.json').write_text('{')
        with self.assertRaises(pin_module.HelperPinError): pin_module.load_pin(self.root/'pin.json')
        with self.assertRaises(pin_module.HelperPinError): pin_module.load_pin(self.root/'absent.json')

    def test_hardened_runtime_and_no_entitlements_are_enforced(self):
        # Review T2: a byte-pinned helper is still refused unless signed runtime-only with no entitlements.
        for flags in [0, 0x2, 0x20002, 0x10002, 0x10004]:
            data = synthetic_helper(flags=flags)
            pin = dict(fake_pin(data), cdhash=hashlib.sha256(code_directory(pin_module.IDENTIFIER, 2, flags=flags)).hexdigest()[:40])
            with self.subTest(flags=hex(flags)), self.assertRaises(pin_module.HelperPinError): pin_module.verify_helper_file(self._write(data), pin)
        entitled = synthetic_helper(extra=[(5, struct.pack('>II', 0xFADE7171, 8))])
        with self.assertRaisesRegex(pin_module.HelperPinError, 'entitlements'): pin_module.code_signature(entitled)
        der = synthetic_helper(extra=[(7, struct.pack('>II', 0xFADE7172, 8))])
        with self.assertRaisesRegex(pin_module.HelperPinError, 'entitlements'): pin_module.code_signature(der)

    def test_out_of_band_identity_must_match(self):
        self.assertEqual(pin_module.expected_out_of_band(self.pin, None), self.pin)
        good = self.pin['sha256']+':'+self.pin['cdhash']
        self.assertEqual(pin_module.expected_out_of_band(self.pin, good), self.pin)
        for bad in ['0'*64+':'+self.pin['cdhash'], self.pin['sha256']+':'+'0'*40, self.pin['sha256'], good.upper(), 5]:
            with self.subTest(bad=bad), self.assertRaises(pin_module.HelperPinError): pin_module.expected_out_of_band(self.pin, bad)

    def _write(self, data):
        path = self.root/'helper-under-test'; path.write_bytes(data); path.chmod(0o755); return path

    def test_helper_bytes_mode_and_inventory_refusals(self):
        app = self.root/'ZER0.app'; helper = install_helper(app, self.data)
        self.assertEqual(pin_module.verify_app_helper(app, self.pin), self.pin)
        helper.write_bytes(self.data[:-1]+b'\x01')
        with self.assertRaisesRegex(pin_module.HelperPinError, 'bytes'): pin_module.verify_app_helper(app, self.pin)
        resigned = synthetic_helper(salt=b'x')   # same identifier, different signature = different cdhash
        helper.write_bytes(resigned)
        with self.assertRaises(pin_module.HelperPinError): pin_module.verify_app_helper(app, self.pin)
        with self.assertRaisesRegex(pin_module.HelperPinError, 'signature'): pin_module.verify_app_helper(app, dict(self.pin, sha256=hashlib.sha256(resigned).hexdigest(), size=len(resigned)))
        helper.write_bytes(self.data)
        for mode in [0o644, 0o775, 0o757]:
            helper.chmod(mode)
            with self.subTest(mode=oct(mode)), self.assertRaises(pin_module.HelperPinError): pin_module.verify_app_helper(app, self.pin)
        helper.chmod(0o755)
        (app/'Contents/Helpers/extra').write_text('x')
        with self.assertRaisesRegex(pin_module.HelperPinError, 'only'): pin_module.verify_app_helper(app, self.pin)
        (app/'Contents/Helpers/extra').unlink()
        moved = self.root/'real-helper'; helper.rename(moved); helper.symlink_to(moved)
        with self.assertRaises(pin_module.HelperPinError): pin_module.verify_app_helper(app, self.pin)
        helper.unlink()
        with self.assertRaises(pin_module.HelperPinError): pin_module.verify_app_helper(app, self.pin)

    def test_codesign_option_only_verifies_against_pinned_requirement(self):
        app = self.root/'ZER0.app'; install_helper(app, self.data); calls = []
        def platform(cmd, **kwargs):
            calls.append(cmd); return subprocess.CompletedProcess(cmd, 0, '', '')
        with patch('subprocess.run', side_effect=platform):
            pin_module.verify_app_helper(app, self.pin, codesign=True)
        self.assertEqual(calls, [['/usr/bin/codesign', '--verify', '--strict', '-R='+pin_module.requirement(SHA1), str(app/pin_module.HELPER_RELATIVE)]])
        with patch('subprocess.run', side_effect=subprocess.CalledProcessError(1, 'codesign')), self.assertRaises(subprocess.CalledProcessError):
            pin_module.verify_app_helper(app, self.pin, codesign=True)

    def test_committed_pin_requires_matching_committed_binary(self):
        (self.root/'native/zer0/helper').mkdir(parents=True)
        (self.root/pin_module.SOURCE_PIN).write_text(json.dumps(self.pin))
        with self.assertRaises(pin_module.HelperPinError): pin_module.committed_pin(self.root)
        binary = self.root/pin_module.SOURCE_BINARY; binary.write_bytes(self.data); binary.chmod(0o755)
        self.assertEqual(pin_module.committed_pin(self.root), self.pin)
        binary.write_bytes(self.data+b'\0')
        with self.assertRaises(pin_module.HelperPinError): pin_module.committed_pin(self.root)


class PackagingSourceTests(unittest.TestCase):
    """The helper is never compiled, re-signed or deep-signed by packaging."""
    PACKAGING = ['native/zer0/build-release.py', 'native/zer0/build-dev.py', 'native/zeroos/build-paired.py', 'scripts/native_installation.py',
                 'scripts/qualification-package.py', 'scripts/local_signing.py', 'scripts/bundle_signing.py', 'scripts/desktop_release.py']

    def test_no_packaging_step_compiles_or_signs_the_helper(self):
        for relative in self.PACKAGING:
            text = (ROOT/relative).read_text()
            with self.subTest(file=relative):
                self.assertNotIn('--deep', text)
                for line in text.splitlines():
                    if 'swiftc' in line or 'compile_swift(' in line:
                        self.assertNotIn('zer0-key-helper', line)
                        self.assertNotIn('KEY_HELPER_SOURCES', line)
                    if "'--sign'" in line:
                        self.assertNotIn('Helpers', line)
                        self.assertNotIn('HELPER', line)

    def test_product_helper_sources_carry_no_trial_code(self):
        # R7: TrialInspect / trial caps / trial names live only in the out-of-tree trial kit.
        release = (ROOT/'native/zer0/build-release.py').read_text()
        self.assertIn("KEY_HELPER_SOURCES = ['native/zer0-key-helper/KeyHelperPolicy.swift','native/zer0-key-helper/KeyHelperKeychain.swift','native/zer0-key-helper/KeyHelperPeer.swift','native/zer0-key-helper/main.swift']", release)
        self.assertEqual(sorted(p.name for p in (ROOT/'native/zer0-key-helper').glob('*.swift')), ['KeyHelperKeychain.swift','KeyHelperPeer.swift','KeyHelperPolicy.swift','main.swift'])
        for path in [*(ROOT/'native/zer0-key-helper').glob('*.swift'), ROOT/'native/zer0/PairingKeyStore.swift']:
            text = path.read_text()
            with self.subTest(file=path.name):
                for marker in ('trialInspect','TrialInspect','TrialCounters','keyhelper.trial','trialclient'):
                    self.assertNotIn(marker, text)

    def test_every_seal_and_install_check_reverifies_the_pin(self):
        release = (ROOT/'native/zer0/build-release.py').read_text()
        self.assertIn("shutil.copy2(ROOT / key_helper_pin.SOURCE_BINARY,app / key_helper_pin.HELPER_RELATIVE)", release)
        self.assertIn('helper_pin=key_helper_pin.committed_pin(ROOT)', release)
        self.assertIn('key_helper_pin.HELPER_RELATIVE}', release)  # expected_paths
        paired = (ROOT/'native/zeroos/build-paired.py').read_text()
        self.assertRegex(paired, r"seal_app\(output/'ZER0.app'\)\n\s+if preview:preview_identity\.verify_embedded\(output/'ZER0.app',preview_pin\)\n\s+else:key_helper_pin\.verify_app_helper\(output/'ZER0.app',key_helper_pin\.committed_pin\(ROOT\),codesign=True\)")
        installer = (ROOT/'scripts/native_installation.py').read_text()
        self.assertRegex(installer, r"local_signer\.seal\(destination/app,app\)\n.*\n\s+if app=='ZER0.app':key_helper_pin\.verify_app_helper\(destination/app,helper_pin,codesign=True\)")
        self.assertIn("helper(value,package/'ZER0.app',local,expected_helper,require_identity=require_helper_identity)", installer)
        self.assertIn("helper(value,staged['viewer'],value.get('localSigning'),expected_helper)", installer)

    def test_helper_sources_pin_only_new_item_and_zer0_has_no_keychain_code(self):
        policy = (ROOT/'native/zer0-key-helper/KeyHelperPolicy.swift').read_text()
        self.assertIn('static let helperVersion = 3\n', policy)
        self.assertIn('static let service = "local.zeroos.zer0.pairing.helper.v\\(helperVersion)"', policy)
        self.assertNotIn('"local.zeroos.zer0.pairing.v1"', re.sub(r'///.*', '', policy))
        for name in ['PairingKeyStore.swift', 'PairingKeyBridge.swift', 'WindowHost.swift']:
            text = (ROOT/'native/zer0'/name).read_text()
            with self.subTest(file=name):
                for symbol in ['SecItem', 'SecKeychain', 'SecAccessCreate', 'SecTrustedApplication', 'kSecClass']:
                    self.assertFalse(symbol in text, symbol)
        helper_dir = ROOT/'native/zer0-key-helper'
        for path in helper_dir.glob('*.swift'):
            text = path.read_text()
            with self.subTest(file=path.name):
                for forbidden in ['Process(', 'posix_spawn', 'execv', 'system(', 'NSTask', 'socket(', 'listen(', 'accept(', 'connect(', 'SecKeychainItemSetAccess', 'SecItemExport', 'SecItemUpdate', 'print(', 'NSLog', 'os_log']:
                    self.assertFalse(forbidden in text, forbidden)
                # t90 W1: the only item reference is the one storedAccess() takes to read the STORED item's access
                # (SecKeychainItemCopyAccess); it is never combined with kSecReturnData or handed out.
                if path.name == 'KeyHelperKeychain.swift':
                    self.assertEqual(text.count('kSecReturnRef'), 1)
                    stored = text[text.index('func storedAccess()'):]
                    stored = stored[:stored.index('\n    }\n')]
                    self.assertIn('kSecReturnRef', stored)
                    self.assertIn('SecKeychainItemCopyAccess(', stored)
                    self.assertNotIn('kSecReturnData', stored)
                else:
                    self.assertFalse('kSecReturnRef' in text, 'kSecReturnRef')


class CommittedHelperTests(unittest.TestCase):
    """X guard (release-rb3-helper): the REAL committed helper must be the pinned helper. Red if missing or one byte differs."""

    def test_preview_and_official_helper_build_modes_remain_separate(self):
        import preview_identity
        self.assertEqual(preview_identity.compile_flags(None), [])
        for slot in (preview_identity.LEGACY, preview_identity.CODING):
            with self.subTest(slot=slot.marker):
                flags = preview_identity.compile_flags(slot)
                self.assertIn('ZEROOS_PREVIEW', flags)
                self.assertNotIn('ZEROOS_KEY_HELPER_V4', flags)
        self.assertFalse(any('/v4/' in name for name in preview_identity.SOURCES))

    def test_committed_helper_is_the_pinned_helper(self):
        pin = pin_module.load_pin(ROOT/pin_module.SOURCE_PIN)
        binary = ROOT/pin_module.SOURCE_BINARY
        self.assertTrue(binary.is_file() and not binary.is_symlink(), 'committed key helper missing: '+pin_module.SOURCE_BINARY)
        self.assertEqual(binary.stat().st_mode & 0o7777, 0o755)
        if os.path.lexists(ROOT/'.git'):
            staged = subprocess.run(['git', '-C', str(ROOT), 'ls-files', '-s', '--', pin_module.SOURCE_BINARY], capture_output=True, text=True, check=True).stdout.split()
            self.assertEqual(staged[:1], ['100755'], 'key helper must be tracked with git mode 100755')
        else:
            marker = ROOT/'.zeroos-source-package'
            self.assertTrue(marker.is_file() and not marker.is_symlink())
            self.assertEqual(marker.read_bytes().strip(), b'{"sourcePackage":1}')
        data = binary.read_bytes()
        self.assertEqual(len(data), pin['size'])
        self.assertEqual(hashlib.sha256(data).hexdigest(), pin['sha256'])
        self.assertEqual(pin_module.verify_helper_file(binary, pin), pin)  # identifier, cdhash, CodeDirectory flags
        self.assertEqual(pin_module.committed_pin(ROOT), pin)


if __name__ == '__main__': unittest.main(verbosity=2)
