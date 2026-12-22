"""Exercise the actual J5 witness/cleanup writers without Apple authority."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from unittest.mock import patch

from installer_fixture_scope import OWNER_LAB_MARKER
from installer_issuer_runtime import issuer_entry
from installer_launcher_handoff import private_dir
from installer_maintenance_engine import place_record, read_object
from validation_network import loopback_job_arguments


_WITNESS_PROCESS = r'''
import ctypes, json, runpy, sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
scripts, root, boot = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3].encode()
sys.path.insert(0,str(scripts))
from installer_fixture_scope import projection_test_root
from installer_issuer_runtime import issuer_entry
from installer_launcher_handoff import private_dir
from installer_maintenance_engine import read_file
assert projection_test_root(root.parent)==root.parent
private_dir(root)
entry = issuer_entry(root/'authority')
module = SimpleNamespace(LOOPBACK_TEST_PROFILE=(scripts/'loopback-test-network.sb').read_text())
with patch.dict(sys.modules,{'validation_network_profile':module}):
    witness = runpy.run_path(str(scripts/'installer_owner_qualification_entry.py'))

def same_lab(candidate):
    if candidate != root:
        raise ValueError('Witness escaped its disposable lab.')
    private_dir(candidate)
    return candidate

def remove_key():
    (root/'synthetic-key').unlink()
    return 1

key = SimpleNamespace(trust=lambda:'d'*64,receipt_key=lambda:read_file(root/'synthetic-key',32))
with patch.dict(witness['_authority_check'].__globals__,{'owner_qualification_run':same_lab,
        'issuer_bundle':lambda _:entry.parents[2],'MacAuthority':lambda:key,'_boot':lambda:boot}), \
     patch.object(sys,'executable',str(entry)), \
     patch.object(ctypes,'CDLL',return_value=SimpleNamespace(zeroos_installer_qualification_cleanup=remove_key)):
    print(json.dumps(witness['_authority_check']()))
'''


def verify_reboot_and_cleanup(source, owner, cases):
    driver = owner['cleanup'].__globals__
    with tempfile.TemporaryDirectory(prefix='zeroos-launcher-projection-',dir='/private/tmp') as workspace:
        parent = Path(workspace)
        root = parent/('zeroos-maintenance-test-'+secrets.token_hex(8))
        root.mkdir(mode=0o700)
        case_parent = root/'cases'
        case_parent.mkdir(mode=0o700)
        entry = issuer_entry(root/'authority')
        entry.parent.mkdir(parents=True)
        entry.touch()
        place_record(root/OWNER_LAB_MARKER,owner['RUN_MARKER'])
        place_record(root/'progress.json',{'phase':'reboot-pending','privateRouteMode':'unavailable'})
        place_record(root/'QUALIFICATION-RESULTS.json',{name:'PASS' for name in cases})
        key = root/'synthetic-key'
        fd = os.open(key,os.O_WRONLY | os.O_CREAT | os.O_EXCL,0o600)
        with os.fdopen(fd,'wb') as target:
            target.write(secrets.token_bytes(32))
        allowed_cases = {case_parent/case.name for case in cases.values()}

        def scope(value, allowed):
            if value not in allowed:
                raise ValueError('Cleanup escaped its disposable lab.')
            private_dir(value)
            return value

        boot = 'first'
        def command(issuer, _env, request):
            if issuer != entry:
                raise ValueError('Wrong synthetic witness.')
            checked = subprocess.run(loopback_job_arguments(['/usr/bin/python3','-I','-B','-c',_WITNESS_PROCESS,
                str(source/'scripts'),str(root),boot]),input=request,capture_output=True,timeout=30,check=True,
                env={'PATH':'/usr/bin:/bin','LC_ALL':'C','HOME':str(parent)})
            result = json.loads(checked.stdout)
            if request==b'cleanup\n' and (result!={'cleanup':'done'} or key.exists()):
                raise ValueError('The synthetic native key cleanup did not finish.')
            return result

        with ExitStack() as stack:
            stack.enter_context(patch.dict(driver,{'_local_terminal':lambda:{},'_pinned_entry':lambda *a,**k:entry,
                '_signed_command':command,'owner_qualification_run':lambda value:scope(value,{root}),
                'owner_qualification_case_parent':lambda value:scope(value,{case_parent}),
                'maintenance_custody_test_root':lambda value:scope(value,allowed_cases)}))
            stack.enter_context(patch('builtins.input',return_value=''))
            assert owner['_probe'](root,{}, {},b'record\n')['key']=='recorded'
            try:
                owner['after_reboot'](root)
            except subprocess.CalledProcessError as error:
                if b'Reboot before checking' not in error.stderr:
                    raise
            else:
                raise AssertionError('The same simulated boot was accepted.')
            boot = 'second'
            owner['after_reboot'](root)
            result = read_object(root/'QUALIFICATION-RESULTS.json')
            assert result['afterReboot']=={'key':'same-after-reboot','trust':'same','vpn':'unavailable'}
            assert result['privateRouteAfterReboot']=='NOT RUN'
            assert read_object(root/'progress.json')['phase']=='complete'
            print('PASS: J5 reboot challenge refused same boot and read the same key in a fresh simulated boot process.',flush=True)
            for label,case in cases.items():
                moved = case_parent/case.name
                case.rename(moved)
                place_record(moved/owner['CASE_MARKER'],
                             {'schema':1,'scenario':'rollback' if label=='unexpected-startup' else label})
            owner['cleanup'](root)
        receipt = read_object(parent/('qualification-results-'+root.name.removeprefix('zeroos-maintenance-test-')+'.json'))
        assert receipt['cleanup']=='done' and receipt['qualificationKeychainCleanup']=='done'
        assert not root.exists() and not any(case.exists() for case in cases.values())
        print('PASS: guarded J5 cleanup removed all four case folders and the synthetic key.',flush=True)
