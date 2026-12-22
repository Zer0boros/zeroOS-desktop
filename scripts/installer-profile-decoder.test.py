"""Profile admission uses the offline Apple verifier on captured bytes."""
from datetime import datetime, timedelta
from hashlib import sha256
from pathlib import Path
import os
import plistlib
import runpy
import signal
import socket
import subprocess
import sys
import tempfile
import unittest
from time import monotonic
from unittest.mock import patch

import installer_issuer_profile as profile
from installer_issuer_runtime import ISSUER_INFO, ISSUER_PROFILE, issuer_entry
from installer_owner_profile_cms import MAX_PROFILE, READY, REQUEST, frame, receive_frame, set_deadline
import installer_profile_decoder as decoder_module
from installer_profile_decoder import decode_profile
from validation_network import deny_build_arguments, loopback_job_arguments


ROOT = Path(__file__).resolve().parents[1]
REFUSED = 'The Apple provisioning profile could not be authenticated offline.'
INVALID_CMS = b'This fixture is not an Apple profile.'


class ProductionProfileChecks(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='zeroos-profile-fixture-', dir='/private/tmp')
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.path = self.root/'profile.cms'
        self.cms = b'synthetic exact CMS bytes'
        self.path.write_bytes(self.cms)
        team = 'TESTTEAM01'
        name = team+'.local.zeroos.installer.entry'
        self.entitlements = {'com.apple.application-identifier':name, 'com.apple.developer.team-identifier':team,
                             'keychain-access-groups':[name]}
        self.cert = b'synthetic leaf certificate'
        self.decoded = plistlib.dumps({'ExpirationDate':datetime.utcnow()+timedelta(days=1),
             'TeamIdentifier':[team], 'Platform':['OSX'], 'Entitlements':self.entitlements,
             'DeveloperCertificates':[self.cert]})

    def test_production_decodes_exact_bytes_without_invoking_the_old_cms_tool(self):
        with patch.object(profile,'decode_profile',create=True,return_value=self.decoded) as decode, \
             patch.object(profile,'_command',side_effect=AssertionError('The old CMS tool cannot be used.')):
            pin, leaves = profile.approved_profile(self.path,self.entitlements)
        decode.assert_called_once_with(self.cms)
        self.assertEqual(pin,sha256(self.cms).hexdigest())
        self.assertEqual(leaves,{sha256(self.cert).hexdigest()})

    def test_profile_changed_while_the_decoder_runs_is_refused(self):
        def changed(raw):
            self.assertEqual(raw,self.cms)
            self.path.write_bytes(b'replaced CMS bytes')
            return self.decoded
        with patch.object(profile,'decode_profile',create=True,side_effect=changed):
            with self.assertRaisesRegex(ValueError,'changed during verification'):
                profile.approved_profile(self.path,self.entitlements)

    def test_signed_entry_refuses_wrong_profile_pin_and_leaf(self):
        entry = issuer_entry(self.root)
        bundle = entry.parents[2]
        embedded = bundle/ISSUER_PROFILE
        entry.parent.mkdir(parents=True)
        embedded.parent.mkdir(parents=True,exist_ok=True)
        (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        embedded.write_bytes(self.cms)

        def codesign(*args):
            if '--entitlements' in args:
                return plistlib.dumps(self.entitlements)
            for argument in args:
                if argument.startswith('--extract-certificates='):
                    Path(argument.split('=',1)[1]+'0').write_bytes(b'foreign leaf certificate')
            return b''

        with patch.object(profile,'decode_profile',return_value=self.decoded), \
             patch.object(profile,'_command',side_effect=codesign):
            with self.assertRaisesRegex(ValueError,'independent issuer provisioning profile pin differs'):
                profile.verify_profiled_issuer(entry,'a'*64)
            with self.assertRaisesRegex(ValueError,'does not authorize this signing certificate'):
                profile.verify_profiled_issuer(entry,sha256(self.cms).hexdigest())

    def test_framing_refuses_oversize_truncated_and_expired_payloads(self):
        with self.assertRaisesRegex(ValueError,'payload size'):
            frame(b'x'*(MAX_PROFILE+1))
        left,right = socket.socketpair()
        with left,right:
            right.sendall(frame(b'payload')[:-1])
            right.shutdown(socket.SHUT_WR)
            with self.assertRaisesRegex(ValueError,'Incomplete'):
                receive_frame(left,monotonic()+1)
            with self.assertRaisesRegex(ValueError,'timed out'):
                set_deadline(left,monotonic()-1)


class VerifierExchangeChecks(unittest.TestCase):
    def test_wrong_reply_digest_extra_reply_and_timeout_are_refused_and_reaped(self):
        # Real local subprocesses with synthetic replies. Override only the
        # fixture command so these faults reach the parent protocol checks.
        script = """
import hashlib,socket,struct,sys,time
with socket.socket(fileno=0) as connection:
 connection.sendall(b'R')
 frame = connection.makefile('rb')
 assert frame.read(1)==b'Q'
 n,=struct.unpack('!I',frame.read(4))
 data=frame.read(n)
 if sys.argv[1]=='timeout': time.sleep(10)
 digest = bytes(32) if sys.argv[1]=='digest' else hashlib.sha256(data).digest()
 connection.sendall(digest+struct.pack('!I',4)+b'test')
 if frame.read(1)==b'A': connection.sendall(b'extra')
"""
        spawn = subprocess.Popen
        for fault, message in (('digest','different profile bytes'), ('trailing','finish cleanly'), ('timeout','timed out')):
            with self.subTest(fault=fault):
                children = []
                def track(*args,**kwargs):
                    child = spawn(*args,**kwargs)
                    children.append(child)
                    return child
                # The test is already isolated by the routine suite. Its
                # faulty substitute does not use the Apple decoder at all.
                command = ['/unused','-p','(deny file-write*) (deny process-fork)',sys.executable,'-I','-B','-S','-c',script,fault]
                def fixture_spawn(invocation,**kwargs):
                    self.assertIn('(deny file-write*)',invocation[2])
                    self.assertIn('(deny process-fork)',invocation[2])
                    return track(invocation[3:],**kwargs)
                with patch.object(decoder_module,'deny_build_arguments',return_value=command), \
                     patch.object(decoder_module.subprocess,'Popen',side_effect=fixture_spawn), \
                     patch.object(decoder_module,'VERIFY_TIMEOUT',0.75 if fault=='timeout' else 5):
                    with self.assertRaisesRegex(ValueError,message):
                        decode_profile(INVALID_CMS)
                self.assertEqual(len(children),1)
                self.assertIsNotNone(children[0].returncode)
                if fault == 'timeout':
                    self.assertEqual(children[0].returncode,-signal.SIGKILL)


def _synthetic_profile():
    # Use a non-Apple signer and no keychain, even for the negative control.
    with tempfile.TemporaryDirectory(prefix='zeroos-unsigned-cms-',dir='/private/tmp') as folder:
        root = Path(folder)
        key, cert, content, result = (root/name for name in ('issuer.key','issuer.pem','payload','cms'))
        content.write_bytes(b'synthetic profile for custody tests')
        def openssl(*args):
            subprocess.run(['/usr/bin/openssl',*map(str,args)],check=True,capture_output=True,timeout=15)
        openssl('req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=Untrusted profile fixture',
                '-days','1','-keyout',key,'-out',cert)
        openssl('smime','-sign','-binary','-nodetach','-outform','DER','-in',content,'-signer',cert,'-inkey',key,'-out',result)
        return result.read_bytes()


def test_native_profile_worker(release):
    """Only a synthetic corpus and an ad-hoc non-installable issuer in private scratch."""
    cms = _synthetic_profile()
    tampered = cms[:-1]+bytes([cms[-1]^1])
    for raw in (INVALID_CMS,cms,tampered):
        try:
            decode_profile(raw)
        except ValueError as error:
            if str(error) != REFUSED:
                raise
        else:
            raise AssertionError('The real host verifier accepted a non-Apple profile.')
    print('PASS: host process denied unsigned, untrusted and tampered CMS through the no-write sandbox.')

    builder = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))['build']
    create_payload = builder.__globals__['_payload']
    dispatch = 'raise SystemExit(__import__(ENTRY).main(sys.argv[1:], **options))'
    no_host = '''(deny file-read* (subpath "/Library/Developer/CommandLineTools") (subpath "/Applications/Xcode.app")
                 (subpath "/Library/Frameworks/Python.framework") (subpath "/opt/homebrew") (subpath "/usr/local"))'''
    probe = f"""import installer_profile_decoder as profile_decoder
original = profile_decoder.deny_build_arguments
def deny_host_python(command, **options):
 invocation = original(command, **options)
 invocation[2] += '\\n' + {no_host!r}
 return invocation
profile_decoder.deny_build_arguments = deny_host_python
from installer_profile_decoder import decode_profile
for raw in {(INVALID_CMS,cms,tampered)!r}:
 try:
  decode_profile(raw)
 except ValueError as error:
  if str(error)!={REFUSED!r}: raise
 else: raise AssertionError('Sealed worker accepted a non-Apple profile.')
print('Confined frozen profile verifier authenticated its child and refused the synthetic corpus.')
"""

    def disposable_probe(source, *, qualification, activation_grant=None, finder_signer=None,
                         fresh=False, unified_official=False, release_members=None, official_signing=None):
        assert qualification is False and fresh is False and unified_official is False
        assert activation_grant is None and finder_signer is None
        assert release_members is None and official_signing is None
        payload = create_payload(source,qualification=False,fresh=fresh)
        assert payload.count(dispatch) == 1
        return payload.replace(dispatch,probe)

    with tempfile.TemporaryDirectory(prefix='zeroos-profile-issuer-test-',dir='/private/tmp') as folder:
        root = Path(folder)
        binary = issuer_entry(root)
        with patch.dict(builder.__globals__,{'_payload':disposable_probe}):
            builder(ROOT,release,release.name,binary,'-')
        poison = root/'poison'
        poison.mkdir()
        (poison/'encodings.py').write_text('raise SystemExit(99)\n')
        env = {name:str(poison) for name in ('PYTHONPATH','PYTHONHOME','PYTHONSTARTUP','DYLD_FRAMEWORK_PATH')}
        # A real socket prevents mistaking a bad stdin descriptor for a
        # successful sandbox refusal. A different parent must also be refused.
        for prefix in ([],deny_build_arguments([],read_only=True)):
            parent, inherited = socket.socketpair()
            with parent, inherited, subprocess.Popen([*prefix,str(binary),'--verify-provisioning-profile'],
                    stdin=inherited,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env={},close_fds=True) as child:
                inherited.close()
                parent.settimeout(5)
                if prefix:
                    assert parent.recv(1)==READY
                    parent.sendall(REQUEST)
                assert parent.recv(1)==b'' and child.wait(timeout=5)==1
        result = subprocess.run([str(binary),'--installed-cutover-outcome'],env=env,input=b'',
                                capture_output=True,timeout=40)
        if result.returncode or result.stdout != b'Confined frozen profile verifier authenticated its child and refused the synthetic corpus.\n':
            raise AssertionError(result.stderr.decode(errors='replace') or 'The frozen verifier did not reach its full mediated result.')
        print('PASS: frozen parent and child verified live signature, custody and identical corpus without host Python.')

        nested = subprocess.run(loopback_job_arguments([str(binary),'--installed-cutover-outcome']),
                                env=env,input=b'',capture_output=True,timeout=10)
        if nested.returncode!=1 or nested.stdout or b'Incomplete provisioning verifier exchange' not in nested.stderr:
            raise AssertionError('A differently sandboxed sealed parent did not fail closed.')
        print('PASS: a sealed parent under the J5 loopback sandbox refuses the different policy without fallback.')



if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--native-release':
        test_native_profile_worker(Path(sys.argv[2]).resolve(strict=True))
    else:
        unittest.main()
