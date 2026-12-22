"""Cross-check the native, read-only helper against enrollment bytes emitted by the installer."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest

from installer_enrollment import _tag
from installer_maintenance_engine import canonical

NATIVE = Path(__file__).resolve().parents[1] / 'native' / 'zeroos'
HARNESS = r'''
#include <stdio.h>
#include "EnrollmentDigest.h"
int main(void) {
    unsigned char raw[EnrollmentMaxBytes + 1], key[32];
    memset(key, 'k', sizeof key);
    char digest[65];
    size_t length = fread(raw, 1, sizeof raw, stdin);
    if (!authenticateEnrollment(raw, length, key, digest)) return 1;
    return puts(digest) < 0;
}
'''


@unittest.skipUnless(sys.platform == 'darwin', 'Apple CommonCrypto required')
class EnrollmentDigestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.harness = Path(temp.name) / 'verify'
        subprocess.run(['/usr/bin/xcrun', 'clang', '-Wall', '-Werror', '-I', str(NATIVE),
                        '-x', 'c', '-', '-o', str(cls.harness)], input=HARNESS.encode(), check=True)

    def verify(self, raw):
        return subprocess.run([self.harness], input=raw, capture_output=True, timeout=5)

    def envelope(self):
        uid = (1 << 128) - 5
        folders = {role: [uid, 100 + i] for i, role in enumerate(
            ('maintenance','data','config','releases','applications'))}
        signed = {'enrollment': {'format': 2, 'installed': 'f' * 64, 'archive': 'a' * 64,
                                 'folders': folders}, 'approval': 'b' * 64}
        return {'body': signed, 'mac': _tag(b'k' * 32, signed)}

    def test_digest_matches_exact_installer_envelope(self):
        raw = canonical(self.envelope())
        result = self.verify(raw)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, hashlib.sha256(raw).hexdigest().encode() + b'\n')
        self.assertEqual(result.stderr, b'')

    def test_altered_key_body_or_framing_has_no_output(self):
        row = self.envelope()
        raw = canonical(row)
        wrong_key = canonical({**row, 'mac': _tag(b'x' * 32, row['body'])})
        for candidate in (b'', raw[:-1], raw + b'\n', raw.replace(b'"format":2', b'"format":1'),
                          raw.replace(b'"body":', b'"body": '), wrong_key, b'x' * 65537,
                          json.dumps(row).encode(), canonical({**row, 'mac': row['mac'].upper()})):
            with self.subTest(length=len(candidate)):
                result = self.verify(candidate)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout + result.stderr, b'')


class LauncherReaderTests(unittest.TestCase):
    def test_launch_rechecks_signed_reader_before_accepting_its_digest(self):
        from contextlib import ExitStack
        import os
        from types import SimpleNamespace
        from unittest.mock import MagicMock, patch
        import installer_mapped_fresh_launch as launch
        from installer_issuer_runtime import ISSUER_ID
        with tempfile.TemporaryDirectory() as working, ExitStack() as mocks:
            home = Path(working).resolve()
            apps, release = home/'apps', home/'candidate'
            data, config = home/'workspace', home/'preferences'
            data.mkdir()
            config.mkdir()
            controller = apps/'zeroOS.app'
            members = []
            reader_path = 'Contents/Helpers/EnrollmentReader.app/Contents/MacOS/EnrollmentReader'
            for rel, content in [('Contents/MacOS/zeroOS', b'controller'), (reader_path, b'read only')]:
                member = controller/rel
                member.parent.mkdir(parents=True)
                member.write_bytes(content)
                members.append({'path':rel, 'type':'file', 'sha256':hashlib.sha256(content).hexdigest()})
            pin = controller/'Contents/Resources/enrollment-reader.sha256'
            pin.parent.mkdir()
            pin.write_text(members[-1]['sha256']+'\n')
            target = {'releaseID':release.name,'runtimeInventorySha256':'b'*64,'signing':{},
                      'releaseProfile':{'buildVersion':'69209','ownedPython':{'team':'TEAM'}},
                      'apps':{'zeroOS.app':members}}
            raw = json.dumps(target).encode()
            manifest = hashlib.sha256(raw).hexdigest()
            records = home/launch.installer.SUPPORT/'installer-starting'
            records.mkdir(parents=True)
            kept = records/(manifest+'.json')
            kept.write_bytes(raw)
            kept.chmod(0o600)
            mocks.enter_context(patch.object(launch,'_APPLICATIONS',apps))
            mocks.enter_context(patch.object(launch,'committed_archive_record',return_value={'placement':{'target':{'manifestSHA256':manifest}}}))
            mocks.enter_context(patch('installer_public_signing.public_signing_line',return_value=SimpleNamespace(team='TEAM',identifiers={'issuer':ISSUER_ID})))
            mocks.enter_context(patch('installer_signing_trust.official_requirement',return_value='valid'))
            mocks.enter_context(patch('installed_controller_handoff.code_directory_hash',return_value='a'*40))
            mocks.enter_context(patch('doctor_ready.process_identity',return_value={'uid':os.getuid(),'executable':str(controller/'Contents/MacOS/zeroOS')}))
            process = MagicMock(pid=321,returncode=0)
            process.poll.side_effect = lambda: 0 if process.communicate.called else None
            process.communicate.return_value = (b'c'*64+b'\n',None)
            mocks.enter_context(patch('subprocess.Popen')).return_value.__enter__.return_value = process
            verify = mocks.enter_context(patch('subprocess.run'))
            volume = SimpleNamespace(identity_at=lambda p: ('fixture',p.stat().st_ino))
            observer = mocks.enter_context(patch.object(launch, 'observe_media_workspace',return_value={'data':volume.identity_at(data),'config':volume.identity_at(config)}))
            def observe():
                return launch.verified_media_selection(records,b'fixture',home=home,release=release,inventory_pin='b'*64,
                                                      data=data,config=config,volume=volume)
            self.assertEqual(observe(),[str(v) for p in (data,config) for v in (p.stat().st_dev,p.stat().st_ino)])
            self.assertEqual(verify.call_count,2)
            process.communicate.assert_called_once_with(b'R',timeout=5)
            self.assertEqual(observer.call_args.kwargs['authenticated_digest'],'c'*64)
            process.reset_mock()
            def replace_before_read(args, **kwargs):
                if args[-1] == str(process.pid):
                    (controller/reader_path).write_bytes(b'changed')
            verify.side_effect = replace_before_read
            with self.assertRaises(ValueError):
                observe()
            process.communicate.assert_not_called()


if __name__ == '__main__':
    unittest.main()
