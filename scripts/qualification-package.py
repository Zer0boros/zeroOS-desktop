#!/usr/bin/env python3
"""Offline current-source qualification package using existing paired/installation owners.
No downloads, model execution, application launch or deployment. Outputs are fresh.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import pwd
from pathlib import Path
import shutil
import stat
import subprocess
import sys
from desktop_release import sha,write_json,source_inventory_digest,excluded_from_product_inventory,write_release_inventory,verify_product_source
from frontend_resources import write_manifest
from rollback_python import KEYS as PYTHON_PINS
from rollback_kit import inventory
from native_installation import prepare,verify_package
ROOT=Path(__file__).resolve().parents[1]
ARCHIVE_HELPER=Path('runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper')

def archive_helper_bytes(source):
    """Read one existing pinned artifact, never build/download or follow a replacement link."""
    lock=json.loads((ROOT/'server/archiveEngine.lock.json').read_text())
    if lock.get('version')!='3.8.9' or lock.get('architecture')!='arm64':raise ValueError('Archive runtime path requires a reviewed lock')
    fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW)
    with os.fdopen(fd,'rb') as handle:
        mode=os.fstat(handle.fileno()).st_mode
        if not stat.S_ISREG(mode) or not mode & 0o111:raise ValueError('Archive helper must be a regular executable')
        data=handle.read()
    if hashlib.sha256(data).hexdigest()!=lock.get('helperSha256'):raise ValueError('Pinned archive helper input mismatch')
    return data

def build(output,node,python_runtime,dependencies,*,build_version,archive_helper=None,local_certificate_sha256=None,deployment=None):
    if not re.fullmatch(r"[1-9][0-9]*",build_version):raise ValueError("Explicit positive engineering build identity required")
    if deployment not in (None,'current-account-retained'):raise ValueError('Unsupported deployment profile')
    if deployment is not None and local_certificate_sha256 is None:raise ValueError('Explicit deployment requires local signing')
    output=Path(output).absolute()
    if output.exists() or ROOT in output.parents:raise ValueError('Fresh external output required')
    if subprocess.check_output(['git','status','--porcelain=v1'],cwd=ROOT):raise ValueError('Commit clean candidate before packaging')
    signer=None
    if local_certificate_sha256 is not None:
        from local_signing import LocalSigner
        signer=LocalSigner(local_certificate_sha256) # Public cert/metadata preflight, no signing yet.
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    tree=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=ROOT,text=True).strip()
    expected=json.loads((ROOT/'runtime-manifest.json').read_text())
    if sha(node)!=expected['sha256']:raise ValueError('Pinned Node input mismatch')
    for relative,pin in PYTHON_PINS.items():
        if sha(Path(python_runtime)/str(Path(relative).relative_to('runtime/python')))!=pin:raise ValueError('Pinned Python input mismatch')
    archive_bytes=archive_helper_bytes(archive_helper if archive_helper is not None else ROOT/ARCHIVE_HELPER)
    output.mkdir();closure=output/'closure'/'release';closure.mkdir(parents=True)
    before_python=inventory(python_runtime);before_deps=inventory(dependencies)
    shutil.copytree(python_runtime,closure/'runtime/python',symlinks=True)
    (closure/'runtime/node/bin').mkdir(parents=True);shutil.copy2(node,closure/'runtime/node/bin/node')
    archive=closure/ARCHIVE_HELPER;archive.parent.mkdir(parents=True)
    with archive.open('xb') as handle:handle.write(archive_bytes)
    archive.chmod(0o755)
    shutil.copytree(dependencies,closure/'node_modules',symlinks=True)
    if inventory(closure/'runtime/python')!=before_python or inventory(closure/'node_modules')!=before_deps:raise ValueError('Copied offline input closure changed')
    for name in ['package-lock.json','runtime-manifest.json']:shutil.copy2(ROOT/name,closure/name)
    # Validate required versions against the committed npm lock without installing.
    lock=json.loads((ROOT/'package-lock.json').read_text())['packages']
    for relative,record in lock.items():
        if not relative.startswith('node_modules/') or record.get('optional'):continue
        file=closure/relative/'package.json'
        if not file.is_file() or json.loads(file.read_text()).get('version')!=record.get('version'):raise ValueError('Required offline dependency differs: '+relative)
    for name in ['FrontendServer.swift','FrontendServiceMain.swift']:
        dest=closure/'native/zer0'/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(ROOT/'native/zer0'/name,dest)
    helper=closure/'native/frontend/zeroos-frontend';helper.parent.mkdir(parents=True)
    cache=output/'module-cache';cache.mkdir()
    subprocess.run(['/usr/bin/xcrun','swiftc','-swift-version','5','-O','-target','arm64-apple-macos13.0','-module-cache-path',str(cache),str(ROOT/'native/zer0/FrontendServer.swift'),str(ROOT/'native/zer0/FrontendServiceMain.swift'),'-o',str(helper)],check=True)
    observer=ROOT/'server/native/coding-check-helper.c';target=closure/'.zeroos-runtime'/('coding-recovery-observer-'+sha(observer));target.parent.mkdir()
    subprocess.run(['/usr/bin/clang','-Wall','-Wextra','-Werror','-O2',str(observer),'-o',str(target)],check=True);target.chmod(0o700)
    for name in ['home','tmp','cache']:(output/name).mkdir()
    env=dict(os.environ,HOME=str(output/'home'),TMPDIR=str(output/'tmp')+'/',XDG_CACHE_HOME=str(output/'cache'),ZEROOS_VALIDATE_SAFE_BUILD_OUTDIR=str(closure/'frontend'),ZEROOS_VALIDATE_SAFE_VITE_CACHE=str(output/'cache/vite'))
    subprocess.run([str(node),str(ROOT/'scripts/validate-safe-build.mjs'),'--configLoader=native'],cwd=ROOT,env=env,check=True)
    frontend=write_manifest(closure/'frontend')
    write_json(closure/'frontend-service.json',{'schema':1,'digest':frontend['digest'],'helperSha256':sha(helper)})
    write_release_inventory(closure,closure.parent/'release-inventory.json')
    files=subprocess.check_output(['git','ls-files','-z'],cwd=ROOT,text=True).split('\0')
    hashes={p:sha(ROOT/p) for p in files if p and not excluded_from_product_inventory(p)}
    profile={'schema':2,'releaseID':'zeroos-identity-qualification-'+commit[:12],'productCommit':commit,'productTree':tree,'frontendDigest':frontend['digest'],'launcherSha256':sha(ROOT/'scripts/launcher.py'),'controllerIntentsSha256':sha(ROOT/'scripts/controller_intents.py'),'productInventorySha256':source_inventory_digest(hashes),'buildVersion':build_version,'qualifiedInventorySha256':sha(closure.parent/'release-inventory.json'),'frontendHelperSha256':sha(helper),'qualification':{'schema':2,'account':pwd.getpwuid(os.getuid()).pw_name,'uid':os.getuid(),'home':pwd.getpwuid(os.getuid()).pw_dir}}
    if signer is not None:profile['releaseID']+='-b'+build_version
    profile_path=output/'qualification-profile.json';write_json(profile_path,profile);verify_product_source(ROOT,profile)
    spec=importlib.util.spec_from_file_location('pair_builder',ROOT/'native/zeroos/build-paired.py');builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
    pair=builder.build_matched(closure,output/'pair',profile_path,cache)
    layout={'schema':1,'layout':'application-support','baseCommit':commit,'baseTree':tree,'frontendDigest':profile['frontendDigest'],'controllerReleaseSourceSha256':sha(ROOT/'native/zeroos/ControllerRelease.swift'),'installationToolSha256':sha(ROOT/'scripts/native_installation.py')}
    if deployment is not None:layout.update(schema=2,deployment={'kind':deployment,'applications':'/Applications'})
    layout_path=output/'installation-profile.json';write_json(layout_path,layout)
    package=prepare(pair,profile_path,layout_path,output/'package',matched_manifest_sha=sha(pair/'paired-build-manifest.json'),local_signer=signer)
    package_sha=sha(package/'installation-package.json');verify_package(package,package_sha,require_helper_identity=False)  # packager self-check
    result={'commit':commit,'tree':tree,'profileSHA256':sha(profile_path),'packageManifestSHA256':package_sha,'package':str(package),'nativeExecution':'NOT RUN','modelExecution':'NOT RUN','ownerInstallation':'NOT RUN'}
    if signer is not None:result['localSigning']=signer.public
    write_json(output/'qualification-result.json',result)
    print(json.dumps({'package':str(package),'packageSHA256':package_sha}))

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for name in ['output','node','python-runtime','dependencies']:p.add_argument('--'+name,type=Path,required=True)
    p.add_argument('--build-version',required=True)
    p.add_argument('--archive-helper',type=Path,help='Existing pinned archive helper; defaults to the candidate runtime path. Never downloaded or built.')
    p.add_argument('--local-certificate-sha256',help='Explicit Owner-approved local signing; requires the new dedicated identity already created by Owner')
    p.add_argument('--deployment',choices=['current-account-retained'],help='Explicit /Applications placement, retaining the bound qualification account/configuration; no installation')
    a=p.parse_args();build(a.output,a.node,a.python_runtime,a.dependencies,build_version=a.build_version,archive_helper=a.archive_helper,local_certificate_sha256=a.local_certificate_sha256,deployment=a.deployment)
