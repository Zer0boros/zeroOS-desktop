"""Build-only stage 5. All native authority comes from the approved line and the journaled pair."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import subprocess
import tempfile

from installer_issuer_profile import _approved_profile, journal_entitlements
from installer_issuer_runtime import ISSUER_APP, ISSUER_ID, ISSUER_PROFILE
from installer_launcher_handoff import immutable_input
from installer_public_signing import public_signing_line
from installer_release_description import DESCRIPTION_MEMBER, clean_install_description, decode
from installer_signing_trust import official_requirement, parse_build_version

PROFILE_NAME = 'issuer.provisionprofile'


def check(condition, message):
    if not condition:
        raise ValueError(message)


def entitlements(expected):
    group = expected.team + '.' + ISSUER_ID
    values = {'com.apple.application-identifier':group, 'com.apple.developer.team-identifier':expected.team,
              'keychain-access-groups':[group]}
    return journal_entitlements(plistlib.dumps(values))


def checked_profile(path, expected):
    return _approved_profile(path, entitlements(expected), all_devices=True, expected_pin=expected.entitlement_profile)


def final_app_digest(pair, profile, helper_pin, inputs, inventory_pin):
    from installer_official_package import _verified_apps
    from native_installation import APPS
    from rollback_kit import inventory
    runtime = pair/'releases'/profile['releaseID']
    manifest = dict(schema=3, signing=inputs['signing'], releaseProfile=profile, keyHelper=helper_pin,
                    runtimeInventorySha256=inventory_pin, apps={app: inventory(pair/app) for app in APPS})
    return _verified_apps(pair, manifest, inputs['expected'], runtime, parse_build_version(inputs['engineVersion']))


def seal_input(release, pair):
    from installer_release_command import measure
    from installer_release_freeze import read_input

    _, body, state = release.journal._loaded()
    check(pair == release.workspace/'stage-4-apps' and state['completed']==4,
          'Stage 5 requires the completed stage 4 matched pair.')
    event=body['events'][-1]
    check(event[:2]==['complete',4] and event[3]==state['output']==measure(pair), 'The stage 4 output changed.')
    raw=read_input(release.workspace/'stage-4-apps.evidence.json', 1024*1024)
    check(hashlib.sha256(raw).hexdigest()==event[4], 'The stage 4 receipt changed.')
    evidence=json.loads(raw)
    matched_raw=read_input(pair/'paired-build-manifest.json',16*1024*1024)
    prod=json.loads(matched_raw)['productionSigning']
    pin=prod['keyHelper']
    template=release.inputs['releaseProfile']
    profile=json.loads(read_input(pair/'releases'/template['releaseID']/'scripts/release-profiles'/(template['releaseID']+'.json'),1024*1024))
    check(all(profile[k]==template[k] for k in ('releaseID','buildVersion','productCommit','productTree')),
          'The sealed runtime release differs from the approved target.')
    matched=hashlib.sha256(matched_raw).hexdigest()
    inventory=measure(pair/'release-inventory.json')
    expected=release.inputs['expected']
    check(evidence==dict(stage=4,name='apps',matchedManifestSha256=matched,runtimeInventorySha256=inventory,
                         team=expected.team,keyHelper=pin['sha256']+':'+pin['cdhash'],minimumEngine=prod['minimumEngine'])
          and prod['team']==expected.team and type(prod['minimumEngine']) is int
          and 0<prod['minimumEngine']<=parse_build_version(release.inputs['engineVersion']),
          'The stage 4 seal differs from the signed app or engine inputs.')
    raw=clean_install_description(dict(releaseProfile=profile,matchedManifestSha256=matched,
                                       runtimeInventorySha256=inventory),final_app_digest(pair,profile,pin,release.inputs,inventory))
    value=decode(raw)
    check(value['starts']==[] and value['steps']==[], 'The release must be clean-install only.')
    return raw, profile


def check_display(display):
    flags=re.findall(rb'(?m)^CodeDirectory .*?flags=0x([0-9a-fA-F]+)\b',display)
    check(len(flags)==1 and int(flags[0],16)&0x10000 and len(re.findall(rb'(?m)^Timestamp=.+$',display))==1,
          'Issuer needs hardened runtime and a secure timestamp.')


def sign_issuer(out, inputs, profile):
    from installer_official_package_build import _issuer_pins
    expected=public_signing_line(inputs['signing'])
    values=entitlements(expected)
    checked_profile(profile,expected)
    bundle=out/ISSUER_APP
    embedded=bundle/ISSUER_PROFILE
    raw=immutable_input(profile,limit=1024*1024)
    check(hashlib.sha256(raw).hexdigest()==expected.entitlement_profile,'Issuer profile changed before embedding.')
    with embedded.open('xb') as stream:
        os.fchmod(stream.fileno(),0o644)
        stream.write(raw)
    with tempfile.TemporaryDirectory(dir=out) as scratch:
        path=Path(scratch)/'issuer-entitlements.plist'
        path.write_bytes(plistlib.dumps(values))
        def codesign(*args):
            env = {'PATH':'/usr/bin:/bin','LC_ALL':'C'}
            if '--sign' in args:
                env['HOME'] = pwd.getpwuid(os.getuid()).pw_dir
            return subprocess.run(['/usr/bin/codesign',*args],check=True,capture_output=True,stdin=subprocess.DEVNULL,
                                  timeout=1800 if '--sign' in args else 180,env=env)
        codesign('--force','--timestamp','--options','runtime','--identifier',ISSUER_ID,
                 '--requirements','=designated => '+official_requirement(expected,'issuer'),
                 '--sign',inputs['certificate'],'--entitlements',str(path),str(bundle))
        prefix=str(Path(scratch)/'certificate')
        display=codesign('--display','--verbose=4','--arch','arm64','--extract-certificates='+prefix,str(bundle))
        check_display(display.stderr)
        leaf=immutable_input(Path(prefix+'0'),limit=65536)
        check(hashlib.sha1(leaf).hexdigest()==inputs['certificate'].lower(),'Issuer signing certificate differs.')
    version,pins=_issuer_pins(out,expected)
    check(version==parse_build_version(inputs['engineVersion']) and pins['issuerProfileSHA256']==expected.entitlement_profile,
          'The sealed issuer version or provisioning profile differs.')
    return dict(engineVersion=str(version),**pins)


ENGINE_LOCK_NAME = 'engine-lock.json'


def build(release, pair, out):
    from installer_release_engine import LOCK_LIMIT, approved_lock, stage_engine
    from installer_release_freeze import read_input
    raw,profile=seal_input(release,pair)
    inputs=release.inputs
    # 205 X4: the approved engine lock is checked before anything is built.
    lock=approved_lock(read_input(release.workspace/ENGINE_LOCK_NAME,LOCK_LIMIT),inputs['locks']['engineLock'],
                       inputs['engineVersion'])
    profile_path=release.workspace.parent/PROFILE_NAME
    out.mkdir(mode=0o700)
    release.tools.check_source(inputs['sourceCheckout'],inputs['source'])
    reported=[]
    release.tools.stage_issuer(inputs['sourceCheckout'],pair/'releases'/profile['releaseID'],out/ISSUER_APP,
                               release_members={DESCRIPTION_MEMBER:raw},official_signing=inputs['signing'],
                               engine_version=inputs['engineVersion'],observe=reported.append)
    release.tools.check_source(inputs['sourceCheckout'],inputs['source'])
    # X9: the builder reported its transient inputs before its temporary folders were removed.
    check(len(reported)==1, 'The issuer build did not report its engine inputs.')
    signing_roles=dict(signingIdentity=inputs['certificate'].lower().encode('ascii'),
                       entitlements=plistlib.dumps(entitlements(inputs['expected'])),
                       profile=immutable_input(profile_path,limit=1024*1024))
    engine=stage_engine(lock,inputs['locks']['engineLock'],reported[0],signing_roles,inputs['engineVersion'])
    pins=sign_issuer(out,inputs,profile_path)
    mirror=out/ISSUER_APP/'Contents/Resources'/DESCRIPTION_MEMBER
    check(immutable_input(mirror,limit=1024*1024)==raw, 'Sealed clean-install description differs.')
    return {**pins,'descriptionSHA256':hashlib.sha256(raw).hexdigest(),'engine':engine}
