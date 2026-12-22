"""Explicit local-development signing. Never creates/unlocks/repairs a keychain.

Only public certificate bytes are read. Actual private-key use is delegated to
macOS codesign, after separate Owner creation of the approved signing identity.
"""
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

from bundle_signing import verify_app

APPLICATIONS = {'zeroOS.app': 'local.zeroos.controller.p2qualification',
                'ZER0.app': 'local.zeroos.zer0.p2qualification'}
KEYCHAIN_NAME = 'zeroOS-local-development-signing.keychain-db'
# Local signing only ever produces qualification identities. The production identifier
# local.zeroos.zer0.development is never minted with the local certificate by tooling (review T3).
assert not any(identifier.endswith('.development') for identifier in APPLICATIONS.values())
# ZER0 is sealed with hardened runtime (review T2) and exactly this entitlement (microphone for local
# dictation); no get-task-allow, library-validation or JIT exceptions. zeroOS.app is unchanged.
HARDENED = {'ZER0.app': Path(__file__).resolve().parents[1]/'native/zer0/ZER0-hardened.entitlements'}
ZER0_ENTITLEMENTS = {'com.apple.security.device.audio-input': True}
CS_RUNTIME = 0x10000
CERTIFICATE_NAME = 'zeroOS-Local-Development-2026.cer'


def descriptor(sha256, sha1):
    return {'schema': 1, 'certificateSHA256': sha256, 'certificateSHA1': sha1,
            'applications': dict(APPLICATIONS)}


def validate(value):
    if (not isinstance(value, dict) or set(value) !=
            {'schema', 'certificateSHA256', 'certificateSHA1', 'applications'} or
            type(value['schema']) is not int or value['schema'] != 1 or
            value['applications'] != APPLICATIONS):
        raise ValueError('Invalid local signing descriptor')
    for key, length in [('certificateSHA256', 64), ('certificateSHA1', 40)]:
        if not isinstance(value[key], str) or not re.fullmatch('[0-9a-f]{'+str(length)+'}', value[key]):
            raise ValueError('Invalid local certificate pin')
    return descriptor(value['certificateSHA256'], value['certificateSHA1'])


def requirement(app_name, value):
    value = validate(value)
    if app_name not in APPLICATIONS:
        raise ValueError('Unknown local signing application')
    return 'identifier "'+APPLICATIONS[app_name]+'" and certificate leaf = H"'+value['certificateSHA1']+'"'


def verify_signed(app, app_name, value):
    value = validate(value)
    expected = requirement(app_name, value)
    verify_app(app)
    result = subprocess.run(['/usr/bin/codesign', '-d', '-r-', str(app)],
                            check=True, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    lines = (result.stdout + result.stderr).splitlines()
    actual = [line.split('designated => ', 1)[1] for line in lines if 'designated => ' in line]
    # The exact generated requirement matters: checking only that the code
    # satisfies a strong external requirement would still permit a weak own DR.
    if len(actual) != 1 or re.sub(r'\s+', '', actual[0]) != re.sub(r'\s+', '', expected):
        raise ValueError('Local app designated requirement differs')
    with tempfile.TemporaryDirectory(prefix='zeroos-public-certificate-') as tmp:
        prefix = str(Path(tmp)/'certificate')
        subprocess.run(['/usr/bin/codesign', '-d', '--extract-certificates='+prefix, str(app)],
                       check=True, capture_output=True, stdin=subprocess.DEVNULL)
        certificate = Path(prefix+'0')
        if not certificate.is_file() or certificate.is_symlink() or certificate.stat().st_size > 65536:
            raise ValueError('Local app certificate unavailable')
        data = certificate.read_bytes()
        if (hashlib.sha256(data).hexdigest() != value['certificateSHA256'] or
                hashlib.sha1(data).hexdigest() != value['certificateSHA1']):
            raise ValueError('Local app certificate differs from approved pin')
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '-R='+expected, str(app)],
                   check=True, stdin=subprocess.DEVNULL)


def hardened_entitlements(app_name):
    """Committed entitlements for a hardened app; refuses anything but the reviewed set."""
    import plistlib
    path = HARDENED[app_name]
    if path.is_symlink() or not path.is_file() or plistlib.loads(path.read_bytes()) != ZER0_ENTITLEMENTS:
        raise ValueError('Hardened entitlements differ from the reviewed set')
    return path


def verify_hardened(app):
    """The sealed ZER0 must carry the hardened-runtime CodeDirectory flag (display only, no signing)."""
    result = subprocess.run(['/usr/bin/codesign', '-d', '--verbose=2', str(app)],
                            check=True, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    flags = re.findall(r'^CodeDirectory v=\S+ size=\d+ flags=0x([0-9a-f]+)\(', result.stdout+result.stderr, re.M)
    if len(flags) != 1 or not int(flags[0], 16) & CS_RUNTIME or int(flags[0], 16) & 0x2:
        raise ValueError('ZER0 is not sealed with hardened runtime')


def _owned_file(path, uid, *, private=False):
    info = path.lstat()
    if (path.resolve(strict=True) != path or not stat.S_ISREG(info.st_mode) or
            info.st_nlink != 1 or info.st_uid != uid or info.st_mode & (0o077 if private else 0o022)):
        raise ValueError('Signing input must be canonical, account-owned and private as required')


class LocalSigner:
    def __init__(self, expected_sha256):
        if not isinstance(expected_sha256, str) or not re.fullmatch('[0-9a-f]{64}', expected_sha256):
            raise ValueError('Independent public certificate SHA256 is required')
        from qualification import actual_account
        account = actual_account()
        self.uid = account['uid']
        home = Path(account['home'])
        self.certificate = home/'Downloads'/CERTIFICATE_NAME
        self.keychain = home/'Library/Keychains'/KEYCHAIN_NAME
        _owned_file(self.certificate, self.uid)
        if self.certificate.stat().st_size > 65536:
            raise ValueError('Public certificate exceeds bound')
        data = self.certificate.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected_sha256:
            raise ValueError('Public certificate differs from independent pin')
        self.public = descriptor(expected_sha256, hashlib.sha1(data).hexdigest())
        self.recheck()
        command = ['/usr/bin/openssl', 'x509', '-inform', 'DER', '-in', str(self.certificate), '-noout']
        result = subprocess.run(command+['-text'], check=True, capture_output=True, text=True,
                                stdin=subprocess.DEVNULL)
        text = result.stdout
        fields = dict(re.findall(r'^\s*(Issuer|Subject):\s*(.+)$', text, re.M))
        if (fields.get('Issuer') != fields.get('Subject') or 'Issuer' not in fields or
                'Code Signing' not in text or 'Digital Signature' not in text or 'CA:FALSE' not in text or
                not re.search(r'Public-Key:\s*\(2048 bit\)', text) or
                not re.search(r'Signature Algorithm:\s*sha(?:256|384|512)WithRSAEncryption', text)):
            raise ValueError('Public certificate does not match approved self-signed code-signing purpose')
        subprocess.run(command+['-checkend', '0'], check=True, capture_output=True, stdin=subprocess.DEVNULL)

    def recheck(self):
        _owned_file(self.certificate, self.uid)
        _owned_file(self.keychain, self.uid, private=True)  # Metadata only; NEVER reads keychain contents.
        if (self.certificate.stat().st_size > 65536 or
                hashlib.sha256(self.certificate.read_bytes()).hexdigest() != self.public['certificateSHA256']):
            raise ValueError('Public signing certificate changed')

    def seal(self, app, app_name):
        self.recheck()
        expected = requirement(app_name, self.public)
        hardened = ['--options', 'runtime', '--entitlements', str(hardened_entitlements(app_name))] if app_name in HARDENED else []
        subprocess.run(['/usr/bin/codesign', '--force', '--sign', self.public['certificateSHA1'],
                        '--keychain', str(self.keychain), '--timestamp=none', *hardened,
                        '--requirements', '=designated => '+expected, str(app)],
                       check=True, stdin=subprocess.DEVNULL)
        verify_signed(app, app_name, self.public)
        if app_name in HARDENED:
            verify_hardened(app)
