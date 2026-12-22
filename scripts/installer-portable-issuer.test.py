"""Offline hardened native smoke. Requires the exact local packaged runtime."""
import argparse
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile

from installer_issuer_runtime import ISSUER_APP, ISSUER_RUNTIME, issuer_entry, verify_portable_runtime


ROOT = Path(__file__).resolve().parents[1]
INVALID = b'\n'
LOOPBACK = (ROOT/'scripts/loopback-test-network.sb').read_text(encoding='utf8')
NO_HOST_PYTHON = """
(deny file-read*
  (subpath "/Library/Developer/CommandLineTools")
  (subpath "/Applications/Xcode.app")
  (subpath "/Library/Frameworks/Python.framework")
  (subpath "/opt/homebrew")
  (subpath "/usr/local"))
"""


def invoke(binary, cwd, action='--installed-cutover-outcome', *, poisoned=False):
    environment = {'PATH':'/usr/bin:/bin','LC_ALL':'C'}
    if poisoned:
        environment.update({name:str(cwd/'poison') for name in (
            'HOME','PYTHONPATH','PYTHONHOME','PYTHONSTARTUP','DEVELOPER_DIR','DYLD_FRAMEWORK_PATH')})
    command = ['/usr/bin/sandbox-exec','-p',LOOPBACK+NO_HOST_PYTHON,str(binary),action]
    return subprocess.run(command,input=INVALID,cwd=cwd,env=environment,capture_output=True,timeout=30)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release',type=Path,required=True)
    parser.add_argument('--owner-qualification',action='store_true')
    args = parser.parse_args()
    release = args.release.resolve(strict=True)
    builder = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))
    with tempfile.TemporaryDirectory(prefix='zeroos-portable-issuer-test-',dir='/private/tmp') as folder:
        area = Path(folder)
        entry = issuer_entry(area)
        bundle = area/ISSUER_APP
        runtime = bundle/ISSUER_RUNTIME
        builder['build'](ROOT,release,release.name,entry,'-')
        verify_portable_runtime(runtime,release)
        poison = area/'poison'
        poison.mkdir(mode=0o700)
        (poison/'encodings.py').write_text("raise SystemExit(99)\n")
        (poison/'installer_production_issuer.py').write_text("raise SystemExit(99)\n")
        # The inputs must reach the sealed Python frame parser. None can ask
        # native approval or fetch the Keychain item.
        for action in ('--installed-cutover','--installed-cutover-outcome'):
            answer = invoke(entry,area,action,poisoned=True)
            if answer.returncode!=1 or answer.stdout or b'could not be verified' not in answer.stderr:
                raise ValueError('The sealed issuer did not reach the exact frame parser.')
        print('PASS: both sealed parsers booted with host Python settings poisoned and host framework reads denied.')
        if invoke(entry,area,'--owner-authority-check').returncode!=2:
            raise ValueError('Production issuer exposed a qualification mode.')
        print('PASS: production entry refused the owner qualification flag.')

        moved = area/'relocated'
        moved.mkdir(mode=0o700)
        moved_bundle = bundle.rename(moved/ISSUER_APP)
        relocated = invoke(issuer_entry(moved),area)
        if relocated.returncode!=1 or relocated.stdout or b'could not be verified' not in relocated.stderr:
            raise ValueError('The issuer did not load its exact runtime after relocating the bundle.')
        moved_bundle.rename(bundle)
        print('PASS: relocating the application preserved the exact closed bootstrap.')

        saved = area/'portable-runtime-saved'
        runtime.rename(saved)
        if invoke(entry,area).returncode!=76:
            raise ValueError('The issuer loaded Python from an unowned fallback path.')
        print('PASS: missing packaged runtime refused even on a Mac with host Python.')
        runtime.symlink_to(saved)
        if invoke(entry,area).returncode!=76:
            raise ValueError('The issuer accepted a substituted runtime directory.')
        runtime.unlink()
        saved.rename(runtime)

        extension = next(path for path in sorted(runtime.iterdir()) if path.suffix=='.so')
        original = area/'native-extension-saved'
        extension.rename(original)
        extension.symlink_to(original)
        if invoke(entry,area).returncode!=76:
            raise ValueError('The issuer accepted a substituted native extension.')
        extension.unlink()
        shutil.copyfile(original,extension)
        with extension.open('r+b') as stream:
            final = stream.seek(-1,os.SEEK_END)
            old = stream.read(1)
            stream.seek(final)
            stream.write(bytes([old[0]^1]))
        if invoke(entry,area).returncode!=76:
            raise ValueError('The issuer used modified native Python bytes.')
        print('PASS: linked runtime directory, linked extension, and changed bytes all refused.')

        if args.owner_qualification:
            owner = area/'owner'
            owner.mkdir(mode=0o700)
            issuer = issuer_entry(owner)
            builder['build'](ROOT,release,release.name,issuer,'-',qualification=True)
            answer = invoke(issuer,owner,'--owner-authority-check')
            if answer.returncode!=76 or answer.stdout:
                raise ValueError('The owner-only reader did not refuse absent qualification scope.')
            print('PASS: separate owner issuer refused to run outside its fixed, persistent lab.')


if __name__=='__main__':
    main()
