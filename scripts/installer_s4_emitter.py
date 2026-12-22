"""Build-only fixed recipe and native observations for the official generation-4 helper."""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
import pwd
from pathlib import Path
import re
import stat
import shlex
import subprocess
import uuid

import installer_official_helper_pin as helper
import key_helper_pin
from rollback_kit import inventory, inventory_digest
from installer_public_signing import require_public_line
from installer_signing_trust import official_requirement, parse_build_version

HELPER = 'local.zeroos.zer0.keyhelper'
PEER = 'local.zeroos.zer0.development'
SOURCES = tuple('native/zer0-key-helper/'+part for part in (
    'KeyHelperPolicy.swift', 'KeyHelperKeychain.swift', 'v4/KeyHelperV4Policy.swift',
    'v4/KeyHelperV4Process.swift', 'v4/KeyHelperV4Observation.swift', 'v4/main.swift'))
RECIPE = ('/usr/bin/xcrun','--sdk','macosx','swiftc','-D','ZEROOS_KEY_HELPER_V4','-O',
          '-swift-version','5','-target','arm64-apple-macos13.0','-module-name','ZeroOSOfficialKeyHelper',
          '-module-cache-path','{controller-owned-cache}','-sdk','{admitted-sdk}',*SOURCES,
          '{generated}/ReleaseConfiguration.swift','-o','{private-stage}/zer0-key-helper')
ENVIRONMENT = {'DEVELOPER_DIR':'{admitted-developer-root}', 'HOME':'{private-home}',
               'LC_ALL':'C','PATH':'/usr/bin:/bin','TMPDIR':'{private-tmp}'}
FIELDS = frozenset(('attempt','sourceCheckpoint','sources','compilerIdentity','compilerExecutableSHA256',
                    'linkerIdentity','linkerExecutableSHA256','sdkBuild','sdkIdentitySHA256','developerRoot',
                    'childEnvironment','recipe','recipeSHA256','target','deploymentTarget','helperGeneration',
                    'minimumPeerBuild','generatedConfiguration','generatedConfigurationSHA256','helperIdentifier',
                    'peerIdentifier','team'))
_CHECKPOINT = {'gitBase':40, 'p1PackageSHA256':64, 'nativeAdapterPackageSHA256':64}
_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def require(condition):
    if not condition:
        raise ValueError('The official helper build observations differ from the admitted release.')


def encoded(value):
    return (json.dumps(value,ensure_ascii=True,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode()


def digest(raw):
    return sha256(raw).hexdigest()


def _hex(value, length):
    return type(value) is str and re.fullmatch('[a-f0-9]{'+str(length)+'}',value) is not None


def configuration(team, floor):
    require(type(team) is str and re.fullmatch('[A-Z0-9]{10}',team) and parse_build_version(floor))
    return ('enum KHV4ReleaseConfiguration {\n  static let helperGeneration = 4\n'
            f'  static let helperIdentifier = "{HELPER}"\n  static let teamID = "{team}"\n'
            f'  static let peerIdentifier = "{PEER}"\n  static let minimumPeerBuild = "{floor}"\n}}')


def plan_inputs(record, signing, checkpoint, attempt, viewer_build):
    """The build caller owns the independently admitted plan, signing line, checkpoint and attempt."""
    require(type(record) is dict and set(record) == FIELDS and len(encoded(record)) <= 65536)
    official = require_public_line(signing)
    roles = dict(official.identifiers)
    require(roles.get('helper') == HELPER and roles.get('ZER0.app') == PEER and record['team'] == official.team)
    require(type(checkpoint) is dict and checkpoint.keys() == _CHECKPOINT.keys()
            and all(_hex(checkpoint[k],n) for k,n in _CHECKPOINT.items()) and record['sourceCheckpoint'] == checkpoint)
    require(type(attempt) is str and str(uuid.UUID(attempt)) == attempt and record['attempt'] == attempt)
    require(type(record['helperGeneration']) is int and record['helperGeneration'] == 4)
    floor = record['minimumPeerBuild']
    require(type(floor) is int and 1 <= floor <= 999999999 and parse_build_version(viewer_build) >= floor)
    require(record['helperIdentifier'] == HELPER and record['peerIdentifier'] == PEER)
    config = configuration(official.team,str(floor))
    require(record['generatedConfiguration'] == config and record['generatedConfigurationSHA256'] == digest(config.encode()))
    require(record['recipe'] == list(RECIPE) and record['recipeSHA256'] == digest(encoded(RECIPE))
            and record['target'] == 'arm64-apple-macos13.0' and record['deploymentTarget'] == '13.0'
            and record['childEnvironment'] == ENVIRONMENT)
    require(type(record['sources']) is list and len(record['sources']) == len(SOURCES))
    for row,name in zip(record['sources'],SOURCES):
        require(type(row) is dict and set(row) == {'path','sha256'} and row['path'] == name and _hex(row['sha256'],64))
    for key in ('compilerExecutableSHA256','linkerExecutableSHA256','sdkIdentitySHA256'):
        require(_hex(record[key],64))
    for key in ('compilerIdentity','linkerIdentity','sdkBuild','developerRoot'):
        require(type(record[key]) is str and 0 < len(record[key]) <= 4096 and '\0' not in record[key])
    require(Path(record['developerRoot']).is_absolute())
    return json.loads(encoded(record))


def read_fd(fd, limit):
    before = os.fstat(fd)
    require(stat.S_ISREG(before.st_mode) and 0 < before.st_size <= limit)
    raw = os.pread(fd,before.st_size + 1,0)
    after = os.fstat(fd)
    require(len(raw) == before.st_size and os.path.samestat(before,after)
            and (before.st_size,before.st_mtime_ns,before.st_ctime_ns) == (after.st_size,after.st_mtime_ns,after.st_ctime_ns))
    return raw


def staged_sources(root, work, plan):
    """Compile the private copies that matched the ordered plan; never compile an unchecked source pathname."""
    with ExitStack() as scope:
        fd = os.open(root,_DIR);scope.callback(os.close,fd)
        for row in plan['sources']:
            path = Path(row['path'])
            with ExitStack() as chain:
                parent = fd
                for part in path.parts[:-1]:
                    parent = os.open(part,_DIR,dir_fd=parent);chain.callback(os.close,parent)
                child = os.open(path.name,os.O_RDONLY | os.O_NOFOLLOW,dir_fd=parent);chain.callback(os.close,child)
                raw = read_fd(child,1024*1024)
            require(digest(raw) == row['sha256'])
            target = work/path
            target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            with target.open('xb') as f:f.write(raw)
    (work/'generated').mkdir(mode=0o700)
    with (work/'generated/ReleaseConfiguration.swift').open('xb') as f:f.write(plan['generatedConfiguration'].encode())


def verify_staged_sources(work, plan):
    files = [(row['path'],row['sha256']) for row in plan['sources']]
    files.append(('generated/ReleaseConfiguration.swift',plan['generatedConfigurationSHA256']))
    for name,expected in files:
        p = work/name
        require(p.resolve(strict=True) == p)
        fd = os.open(p,os.O_RDONLY | os.O_NOFOLLOW)
        try:
            require(digest(read_fd(fd,1024*1024)) == expected)
        finally:
            os.close(fd)


def _run(argv, cwd, env, *, capture=False, timeout=300):
    result = subprocess.run(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=timeout, check=True)
    if capture:
        require(0 < len(result.stdout) <= 65536)
        return result.stdout.decode('utf-8','strict').strip()


def _file_sha(path):
    h = sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
    return h.hexdigest()


def linker_identity(details, clang):
    # The Swift driver delegates to clang, which invokes ld. Bind the intermediate executable too.
    return encoded({'clangSHA256':_file_sha(clang),'ldVersionDetails':details}).decode('ascii').strip()


def compile_output(work, plan):
    env = {'DEVELOPER_DIR':plan['developerRoot'],'HOME':str(work/'home'),'LC_ALL':'C','PATH':'/usr/bin:/bin',
           'TMPDIR':str(work/'tmp')}
    developer = Path(env['DEVELOPER_DIR'])
    require(developer.resolve(strict=True) == developer and developer.is_dir())
    for name in ('home','tmp','cache'):(work/name).mkdir(mode=0o700)
    def xcrun(*args):
        return _run(['/usr/bin/xcrun','--sdk','macosx',*args],work,env,capture=True)
    def selected(*args):
        p = Path(xcrun(*args)).resolve(strict=True)
        require(developer in p.parents)
        return p
    def observed_tools():
        sdk = selected('--show-sdk-path')
        compiler, linker, clang = selected('--find','swiftc'), selected('--find','ld'), selected('--find','clang')
        require(_file_sha(compiler) == plan['compilerExecutableSHA256'] and _file_sha(linker) == plan['linkerExecutableSHA256'])
        require(xcrun('swiftc','--version') == plan['compilerIdentity'] and linker_identity(xcrun('ld','-version_details'),clang) == plan['linkerIdentity'])
        # Include every SDK file and internal link (the same inventory format used by release evidence).
        # A self-declared SDKSettings version alone cannot authorize different headers or libraries.
        require(xcrun('--show-sdk-build-version') == plan['sdkBuild']
                and inventory_digest(inventory(sdk)) == plan['sdkIdentitySHA256'])
        return sdk,compiler,linker,clang
    tools = observed_tools()
    sdk = tools[0]
    output = work/'zer0-key-helper'
    require(not os.path.lexists(output))
    substitutions = {'{controller-owned-cache}':str(work/'cache'),'{admitted-sdk}':str(sdk),
                     '{generated}/ReleaseConfiguration.swift':str(work/'generated/ReleaseConfiguration.swift'),
                     '{private-stage}/zer0-key-helper':str(output)}
    argv = [substitutions.get(arg,arg) for arg in RECIPE]
    # The supported Xcode driver prints its front-end jobs and one clang link job. Observe
    # the selected linker as well as xcrun's resolver; a different job shape needs review.
    jobs = [shlex.split(line) for line in _run([*argv[:4],'-driver-print-jobs',*argv[4:]],
            work,env,capture=True).splitlines()]
    require(len(jobs) >= 2 and all(job for job in jobs))
    for job in jobs[:-1]:
        require(Path(job[0]).resolve(strict=True) == tools[1] and '-frontend' in job)
    link = jobs[-1]
    clang = tools[3]
    require(Path(link[0]).resolve(strict=True) == clang and '-o' in link and link[link.index('-o')+1] == str(output))
    require(not any(arg.startswith(('-fuse-ld','--ld-path','-ld_path','-B','@')) for arg in link[1:]))
    actual_linker = Path(_run([str(clang),'-target',plan['target'],'-print-prog-name=ld'],work,env,capture=True)).resolve(strict=True)
    require(actual_linker == tools[2])
    verify_staged_sources(work,plan)
    _run(argv,work,env)
    verify_staged_sources(work,plan)
    require(observed_tools() == tools)


def sign_output(work, plan, signing, signer):
    """Only the authorized release build may request this stage. No runtime entry imports this module."""
    require(_hex(signer,40))
    env = {'PATH':'/usr/bin:/bin','LC_ALL':'C','HOME':pwd.getpwuid(os.getuid()).pw_dir,'TMPDIR':str(work/'tmp'),
           'DEVELOPER_DIR':plan['developerRoot']}
    _run(['/usr/bin/codesign','--force','--sign',signer,'--timestamp','--options','runtime',
          '--identifier',HELPER,'--requirements','=designated => '+official_requirement(signing,'helper'),
          str(work/'zer0-key-helper')],work,env,timeout=1800)


def signed_leaf(fd, raw, expected):
    code = key_helper_pin.code_signature(raw)
    require(code['identifier'] == HELPER and code['flags'] == key_helper_pin.REQUIRED_FLAGS)
    signature = helper.observe_signature(fd,official_requirement(expected,'helper'))
    require(type(signature) is helper.HelperSignature and signature.satisfies_external is True
            and signature.sealed_requirement == helper.compiled_helper_requirement(expected)
            and signature.sha256 == digest(raw) and signature.cdhash == code['cdhash'])
    return signature.sha256
