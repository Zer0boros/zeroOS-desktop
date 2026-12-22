"""Build and seal the installed, noninteractive reader inside the signed controller."""
import hashlib
import os
from pathlib import Path
import plistlib
import pwd
import re
import subprocess
import tempfile

from installer_issuer_profile import journal_entitlements
from installer_issuer_runtime import ISSUER_ID
from installer_launcher_handoff import immutable_input
from installer_release_issuer import checked_profile, check_display, entitlements
from installer_signing_trust import official_requirement, verify_official_artifact

APP = 'EnrollmentReader.app'
EXECUTABLE = 'EnrollmentReader'


def build(source, controller, *, expected, identity, profile, build, minimum):
    if not re.fullmatch(r'[0-9a-fA-F]{40}', identity) or not re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,2}', minimum):
        raise ValueError('Invalid enrollment reader build inputs.')
    expected_values = entitlements(expected)
    checked_profile(profile, expected)
    raw_profile = immutable_input(profile, limit=1024 * 1024)
    if hashlib.sha256(raw_profile).hexdigest() != expected.entitlement_profile:
        raise ValueError('The issuer profile changed.')
    helpers = controller/'Contents/Helpers'
    if os.path.lexists(helpers):
        raise ValueError('The unsigned controller already contains a helper.')
    bundle = helpers/APP
    contents = bundle/'Contents'
    executable = contents/'MacOS'/EXECUTABLE
    executable.parent.mkdir(parents=True)
    (contents/'Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': ISSUER_ID, 'CFBundleExecutable': EXECUTABLE,
        'CFBundleVersion': build, 'CFBundlePackageType': 'APPL',
        'CFBundleName': 'zeroOS Enrollment Reader', 'LSBackgroundOnly': True,
        'LSMinimumSystemVersion': minimum,
    }))
    (contents/'embedded.provisionprofile').write_bytes(raw_profile)
    env = {'PATH':'/usr/bin:/bin', 'LC_ALL':'C'}
    def run(argv, *, sign=False):
        environment = {**env, 'HOME':pwd.getpwuid(os.getuid()).pw_dir} if sign else env
        return subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, check=True,
                              timeout=1800 if sign else 120, env=environment)
    group = expected_values['com.apple.application-identifier']
    run(['/usr/bin/xcrun','--sdk','macosx','clang','-arch','arm64','-Os','-Wall','-Werror',
         '-mmacosx-version-min='+minimum,'-fobjc-arc','-DENROLLMENT_ISSUER_APP_ID="'+group+'"',
         '-framework','Foundation','-framework','Security','-framework','LocalAuthentication',
         str(source/'native/zeroos/EnrollmentReader.m'),'-o',str(executable)])
    with tempfile.TemporaryDirectory() as temp:
        grants = Path(temp)/'entitlements.plist'
        grants.write_bytes(plistlib.dumps(expected_values))
        run(['/usr/bin/codesign','--force','--timestamp','--options','runtime','--identifier',ISSUER_ID,
             '--requirements','=designated => '+official_requirement(expected,'issuer'),
             '--sign',identity,'--entitlements',str(grants),str(bundle)], sign=True)
        prefix = str(Path(temp)/'certificate')
        display = run(['/usr/bin/codesign','--display','--verbose=4','--arch','arm64',
                       '--extract-certificates='+prefix,str(bundle)])
        check_display(display.stderr)
        if hashlib.sha1(immutable_input(Path(prefix+'0'), limit=65536)).hexdigest() != identity.lower():
            raise ValueError('The enrollment reader was signed with a different certificate.')
    verify_official_artifact(expected, expected, 'issuer', bundle)
    if journal_entitlements(run(['/usr/bin/codesign','--display','--entitlements','-','--xml',str(bundle)]).stdout) != expected_values:
        raise ValueError('The enrollment reader has different permissions.')
    # The enclosing controller's seal protects this pin, including the distinction
    # between this read-only executable and other builds with the issuer identifier.
    raw = immutable_input(executable, limit=1024*1024)
    (controller/'Contents/Resources/enrollment-reader.sha256').write_bytes(
        hashlib.sha256(raw).hexdigest().encode('ascii') + b'\n')
