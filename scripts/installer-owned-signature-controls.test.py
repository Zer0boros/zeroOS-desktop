"""Read-only Developer ID controls for the native issuer, packaging tool and Controller."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT/'native/zeroos'

def run(single, single_team, app, app_team, pinned=False):
    controls = []
    if single:
        controls.append(('single',single,None,single_team))
    if app:
        name = plistlib.loads((app/'Contents/Info.plist').read_bytes())['CFBundleExecutable']
        if not isinstance(name,str) or not name or Path(name).name != name or name in ('.','..'):
            raise ValueError('Invalid fixture executable.')
        controls.append(('bundle',app/'Contents/MacOS'/name,app,app_team))
    if not controls or not all(team and re.fullmatch('[A-Z0-9]{10}',team) for _,_,_,team in controls):
        raise ValueError('Supply at least one signed control with its expected team.')
    pins = {'single':'27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1',
            'bundle':'1f9408c4187afaa9429ea888885b2cec55e58e0dc3ff1e0c7d52084caa51c238'}
    with tempfile.TemporaryDirectory(dir='/private/tmp') as directory:
        work = Path(directory)
        checker, controller = work/'issuer-check', work/'controller-check'
        subprocess.run(['xcrun','clang','-Os','-fobjc-arc','-framework','Foundation','-framework','Security',
                        NATIVE/'InstallerOwnedPythonCheck.m','-o',checker],check=True)
        support = ['PreviewProfile','QualificationGuard','ConnectionDiagnostics','FrontendHost','FrontendServer']
        subprocess.run(['xcrun','swiftc','-module-cache-path',work/'cache',
                        *(ROOT/'native/zer0'/(name+'.swift') for name in support),
                        NATIVE/'ControllerRelease.swift',NATIVE/'tests/OwnedPythonSignature.swift','-o',controller],check=True)
        def control(label, file, bundle, team, accepted):
            with file.open('rb') as stream:
                digest = sha256()
                for block in iter(lambda:stream.read(1024*1024),b''):
                    digest.update(block)
                pin = digest.hexdigest()
                if pinned and label.endswith((' correct team',' wrong team')):
                    if pin != pins[label.split()[0]]:
                        hint = ' Use the release-pinned Node 24.19.0.' if label.startswith('single ') else ''
                        raise ValueError('Provisioned signed fixture differs from its pin.' + hint)
                stream.seek(0)
                fd = stream.fileno()
                for binary,args in [(checker,[]),(controller,[file,bundle or '-',pin])]:
                    outcome = subprocess.run([binary,str(fd),team,*args],pass_fds=(fd,),timeout=120)
                    if outcome.returncode != (0 if accepted else 1):
                        raise AssertionError((label,binary.name,outcome.returncode))
                if accepted:
                    wrong_pin = ('1' if pin[0] == '0' else '0') + pin[1:]
                    outcome = subprocess.run([controller,str(fd),team,file,bundle or '-',wrong_pin],
                                             pass_fds=(fd,),timeout=120)
                    if outcome.returncode != 1:
                        raise AssertionError((label,'wrong file digest',outcome.returncode))
            print(label,'PASS')
        for label,file,bundle,team in controls:
            control(label+' correct team',file,bundle,team,True)
            wrong = 'AAAAAAAAAA' if team != 'AAAAAAAAAA' else 'BBBBBBBBBB'
            control(label+' wrong team',file,bundle,wrong,False)
        # Work only on private copies of the disposable control, never on a supplier file.
        test_app = work/'Fixture.app'
        executable = test_app/'Contents/MacOS/Fixture'
        executable.parent.mkdir(parents=True)
        (test_app/'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleExecutable='Fixture',
            CFBundleIdentifier='test.zeroos.signature-control',CFBundlePackageType='APPL',CFBundleVersion='1')))
        for label,file,bundle in [('single',work/'Fixture',None),('bundle',executable,test_app)]:
            shutil.copyfile(checker,file)
            file.chmod(0o755)
            subprocess.run(['codesign','--force','--sign','-',bundle or file],check=True,capture_output=True)
            control(label+' ad-hoc',file,bundle,controls[0][3],False)
            subprocess.run(['codesign','--remove-signature',bundle or file],check=True,capture_output=True)
            control(label+' unsigned',file,bundle,controls[0][3],False)

if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--single',type=Path)
    args.add_argument('--single-team')
    args.add_argument('--app',type=Path)
    args.add_argument('--app-team')
    args.add_argument('--pinned',action='store_true')
    values = args.parse_args()
    run(values.single,values.single_team,values.app,values.app_team,values.pinned)
