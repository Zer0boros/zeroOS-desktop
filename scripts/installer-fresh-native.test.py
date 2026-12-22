"""Compile the fresh entry; prove an unsigned bootstrap has no install authority."""
import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
from unittest.mock import patch

from installer_issuer_runtime import issuer_entry
import installer_fresh

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release',type=Path,required=True)
    args = parser.parse_args()
    release = args.release.resolve(strict=True)
    build = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))['build']
    with tempfile.TemporaryDirectory(prefix='zeroos-fresh-native-test-',dir='/private/tmp') as directory:
        area = Path(directory)
        entry = issuer_entry(area)
        build(ROOT,release,release.name,entry,'-',fresh=True,fresh_signer='1'*40)
        guard = (ROOT/'scripts/deny-build-network.sb').read_text()
        for action in ('--finder-check','--finder-install'):
            result = subprocess.run(['/usr/bin/sandbox-exec','-p',guard,str(entry),action],
                input=b'0'*64 if action.endswith('install') else b'',capture_output=True,timeout=30,
                env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},cwd=area)
            assert result.returncode==0,(action,result.returncode,result.stderr)
            value = json.loads(result.stdout)
            assert value['state']=='blocked' and 'action' not in value,value
        print('PASS: unsigned fresh bootstrap refuses both Check and Install before payload or account mutation.')
        for action in ('--finder-update','--finder-open','--installed-cutover','--installed-cutover-outcome','--owner-authority-check'):
            result = subprocess.run([str(entry),action],capture_output=True,timeout=10,
                                    env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},cwd=area)
            assert result.returncode==2,(action,result.returncode,result.stderr)
        print('PASS: fresh native entry exposes no update, recovery, Open, or qualification authority.')
        # Use the real pinned Node+tsx and the exact production Setup sandbox.
        # Only package verification/selection are outside this execution fixture;
        # product Identity creation has its separate real-writer tests.
        home = area/'synthetic-home'
        home.mkdir(mode=0o700)
        runtime = area/'package/releases/candidate'
        (runtime/'scripts').mkdir(parents=True)
        (runtime/'node_modules').symlink_to(release/'node_modules')
        (runtime/'scripts/value.ts').write_text('export const value: number = 42;\n')
        (runtime/'scripts/qualification-setup.mjs').write_text(
            'import {value} from "./value.ts"; import fs from "node:fs"; import path from "node:path";'
            'if(value!==42 || process.argv.at(-1)!=="--fresh-only")throw Error("fixture");'
            'const root=path.join(process.env.HOME,"zeroos-qualification");'
            'fs.mkdirSync(root,{mode:0o700});fs.writeFileSync(path.join(root,"fixture"),"passed");'
            'try{fs.writeFileSync(path.join(process.env.HOME,"outside"),"forbidden");throw Error("escaped");}'
            'catch(e){if(e.code!=="EPERM")throw e;}')
        with patch.object(installer_fresh,'resolve_owned_node',return_value=release/'runtime/node/bin/node'), \
             patch.object(installer_fresh.installer_apply,'_selection_anchor'):
            installer_fresh.run_setup((area/'package','a'*64,'helper'),home,
                {'releaseID':'candidate','releaseProfile':{'identity':{'workspace':'zeroos-qualification'}}})
        assert (home/'zeroos-qualification/fixture').read_text()=='passed'
        assert not (home/'outside').exists()
        print('PASS: real pinned Node/tsx executes under the exact Setup sandbox; writes outside its fresh workspace refuse.')


if __name__=='__main__':
    main()
