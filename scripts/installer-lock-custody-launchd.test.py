"""Explicit native qualification of one private signed launchd lock lease."""
import ast
import base64
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import subprocess
import sys
import sysconfig
import tempfile
from time import monotonic, sleep
import zipfile

from installer_fixture_scope import maintenance_custody_test_root
from validation_network import deny_build_arguments, loopback_job_arguments

_LABEL = 'local.zeroos.lock-custody-fixture.'
_RELEASES = ('a'*64, 'b'*64)
_SOURCE = Path(__file__).resolve().parent
_TEST = 'installer-lock-custody-launchd.test.py'
_EXEC = 'LeaseFixture'
_TIMEOUT = 25
_RUN_ENV = {'PATH':'/usr/bin:/bin','LC_ALL':'C'}


def _run(*args, required=True):
    run = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=30, env=_RUN_ENV)
    if required and run.returncode:
        raise RuntimeError(run.stderr.decode('utf8','replace')[-1600:])
    return run


def _cdhash(path):
    sign = _run('/usr/bin/codesign','--display','--verbose=4','--arch','arm64',str(path))
    [pin] = re.findall(r'^CDHash=([0-9a-f]{40})$',sign.stderr.decode(),re.M)
    return pin


def _wait(probe):
    end = monotonic()+_TIMEOUT
    while monotonic() < end:
        value = probe()
        if value is not None:
            return value
        sleep(.025)
    raise RuntimeError('The private launchd proof timed out.')


def _pid(service):
    result = _run('/bin/launchctl','print',service,required=False)
    pids = re.findall(r'^\s*pid = (\d+)$',result.stdout.decode(),re.M)
    return int(pids[0]) if not result.returncode and len(pids)==1 else None


def _python_modules(source, entry, extra):
    # Embed an auditable source closure in the signed executable. The launchd
    # arguments never pick a Python script or add a writable import directory.
    names = {'installer_lock_custody','installer_maintenance_peer','validation_network', *extra}
    files = {entry: (_SOURCE/entry).read_bytes()}
    while names:
        name = names.pop()
        relative = name+'.py'
        if relative in files:
            continue
        candidate = _SOURCE/relative
        if not candidate.is_file():
            candidate = source/relative
        if not candidate.is_file():
            continue   # Standard-library import.
        raw = candidate.read_bytes()
        files[relative] = raw
        for node in ast.walk(ast.parse(raw)):
            if isinstance(node,ast.Import):
                names.update(entry.name.split('.')[0] for entry in node.names)
            elif isinstance(node,ast.ImportFrom) and node.level==0 and node.module:
                names.add(node.module.split('.')[0])
    return files


def _build(scratch, source, *, entry=_TEST, extra=()):
    files = _python_modules(source, entry, extra)
    if 'content_layout.py' in files:
        contract = 'shared/contracts/contentLayout.json'
        files[contract] = (_SOURCE.parent/contract).read_bytes()
    profile = (_SOURCE/'loopback-test-network.sb').read_text(encoding='utf8')
    deny_profile = (_SOURCE/'deny-build-network.sb').read_text(encoding='utf8')
    files['validation_network_profile.py'] = ('LOOPBACK_TEST_PROFILE = '+repr(profile)+'\n'
                                                   +'DENY_BUILD_NETWORK_PROFILE = '+repr(deny_profile)+'\n').encode()
    print('Launchd loopback profile SHA256:', hashlib.sha256(profile.encode()).hexdigest(), flush=True)
    print('Embedded source files:', len(files), flush=True)
    for name in (entry,'installer_lock_custody.py',*(module+'.py' for module in extra)):
        print('source',name,hashlib.sha256(files[name]).hexdigest(),flush=True)
    payload = io.BytesIO()
    with zipfile.ZipFile(payload,'w',compression=zipfile.ZIP_DEFLATED) as bundle:
        for name in sorted(files):
            bundle.writestr(name,files[name])
    encoded = base64.b64encode(payload.getvalue()).decode('ascii')
    program = """import base64,io,sys,importlib.abc,importlib.util,zipfile
z=zipfile.ZipFile(io.BytesIO(base64.b64decode(DATA,validate=True)))
class Embedded(importlib.abc.MetaPathFinder,importlib.abc.Loader):
 def find_spec(self,name,path=None,target=None):
  return importlib.util.spec_from_loader(name,self) if name+'.py' in z.namelist() else None
 def create_module(self,spec): return None
 def get_data(self,name): return z.read(name)
 def exec_module(self,mod):
  mod.__file__='/embedded/'+mod.__name__+'.py'
  exec(compile(z.read(mod.__name__+'.py'),mod.__file__,'exec'),mod.__dict__)
sys.meta_path.insert(0,Embedded())
__file__='/embedded/'+ENTRY
exec(compile(z.read(ENTRY),__file__,'exec'),globals())
"""
    program = 'DATA='+repr(encoded)+'\nENTRY='+repr(entry)+'\n'+program
    fragments = '\n'.join(json.dumps(program[i:i+1024]) for i in range(0,len(program),1024))
    c = scratch/'fixture.c'
    c.write_text('#include <stdlib.h>\nextern int Py_BytesMain(int,char **);\n'
                 'static char payload[] =\n'+fragments+';\n'
                 'int main(int n,char **a){\n'
                 'char **v=calloc((size_t)n+6,sizeof(char *)); if(!v) return 71;\n'
                 'v[0]=a[0]; v[1]="-I"; v[2]="-B"; v[3]="-c"; v[4]=payload;\n'
                 'for(int i=1;i<n;i++) v[i+4]=a[i]; int status=Py_BytesMain(n+4,v); free(v); return status; }\n')
    frameworks = sysconfig.get_config_var('PYTHONFRAMEWORKPREFIX')
    framework = sysconfig.get_config_var('PYTHONFRAMEWORK')
    if framework not in ('Python','Python3') or not frameworks.startswith(('/opt/homebrew/','/Applications/Xcode.app/','/Library/Developer/CommandLineTools/')):
        raise RuntimeError('A supported local Python framework is required.')
    binary = scratch/_EXEC
    library = Path(sys.base_prefix)/framework
    _run(*deny_build_arguments(['/usr/bin/clang',str(c),str(library),'-Wl,-rpath,'+frameworks,'-o',str(binary)]))
    _run(*deny_build_arguments(['/usr/bin/codesign','--force','--sign','-',
                                '--identifier','local.zeroos.lock-custody-fixture',str(binary)]))
    _run('/usr/bin/codesign','--verify','--strict',str(binary))
    return binary


def _root(raw):
    return maintenance_custody_test_root(raw)


def _scope(root, service):
    domain = 'gui/'+str(os.getuid())
    name = _LABEL + root.name.rsplit('-',1)[-1]
    if service != domain+'/'+name:
        raise RuntimeError('Wrong disposable label.')
    return domain,name


def _paths(root):
    return [root/'installation.lock',root/'config/identity-maintenance.lock',
            *(root/'releases'/release/'.zeroos-runtime/launcher.lock' for release in _RELEASES)]


def _facts(root, *, blocked):
    for path in _paths(root):
        fd = os.open(path,os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            try:
                fcntl.flock(fd,fcntl.LOCK_EX | fcntl.LOCK_NB)
                held = False
            except BlockingIOError:
                held = True
            if held != blocked:
                return None
        finally:
            os.close(fd)
    return True


def _mark(root, name, value=b'passed\n'):
    fd = os.open(root/name,os.O_WRONLY | os.O_NOFOLLOW | os.O_CREAT | os.O_EXCL,0o600)
    with os.fdopen(fd,'wb') as stream:
        stream.write(value)
        stream.flush()
        os.fsync(stream.fileno())
    directory = os.open(root,os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def _wait_mark(root, name, *, owner=None):
    def observation():
        if (root/name).is_file():
            return (root/name).read_bytes()
        if owner is not None and owner.poll() is not None:
            _, error = owner.communicate(timeout=2)
            raise RuntimeError(f'The disposable owner exited before {name} ({owner.returncode}): '
                               + error.decode('utf8','replace')[-1600:])
        return None
    return _wait(observation)


def _qualified(root, service, observed):
    _scope(root,service)
    answer = _run('/bin/launchctl','print',service,required=False)
    matches = re.findall(r'^\s*path = (.+)$',answer.stdout.decode(),re.M)
    return not answer.returncode and matches==[str(root/'job.plist')] and _pid(service) in (None,observed)


def _retire(root, service, observed):
    if not _qualified(root,service,observed):
        return False
    _run('/bin/launchctl','bootout',service)
    if _run('/bin/launchctl','print',service,required=False).returncode==0:
        return False
    def gone():
        if observed is not None:
            try:
                os.killpg(observed,0)
                return None
            except ProcessLookupError:
                pass
        return _facts(root,blocked=False)
    _wait(gone)
    return True


def _stage(root, service, tx, ticket, owner, signer, outcome):
    from installer_lock_custody import receive_custody
    from installer_maintenance_peer import peer_cdhash
    from installer_maintenance_transport import ProofError, inspect_process
    root = _root(root)
    _scope(root,service)
    def owner_process():
        try:
            observed = inspect_process(int(owner))
            return observed if observed.executable==str(Path(sys.executable).resolve()) else None
        except ProofError:
            return None
    expected = _wait(owner_process)
    def adopt(held, inventory):
        if outcome=='adopt-refused':
            # Keep the still-signed peer alive so an early ACK could validate.
            sleep(.4)
            raise ProofError('Intentional disposable adoption refusal.')
        if len(held)!=4 or len(inventory['roles'])!=4 or any(os.get_inheritable(fd) for fd in held.values()):
            raise RuntimeError('The fixture descriptor set is incomplete or inheritable.')
        _mark(root,'stage-holds')
        # Keep the real lease until the test orchestrator retires this exact job.
        return lambda: _wait_mark(root,'release-stage')
    receive_custody(root/('l-'+ticket[:12]+'.sock'),tx,ticket,_RELEASES[-1],expected,
                    peer_cdhash(signer),_RELEASES,adopt,timeout=12)


def _owner(root, service, tx, ticket, signer, writer, disarm, outcome):
    from installer_lock_custody import CustodyListener, paths_for
    from installer_maintenance_peer import peer_cdhash
    from installer_maintenance_transport import ProofError, inspect_process
    root = _root(root)
    _scope(root,service)
    writer = int(writer)
    os.set_inheritable(writer,False)
    held = {}
    try:
        with CustodyListener(root,tx,ticket,_RELEASES[-1],timeout=12) as listener:
            for name,path in paths_for(root,_RELEASES).items():
                fd = os.open(path,os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
                held[name] = fd
                fcntl.flock(fd,fcntl.LOCK_EX | fcntl.LOCK_NB)
            _mark(root,'owner-ready')
            pid = _wait(lambda:_pid(service))
            def stage_process():
                try:
                    observed = inspect_process(pid)
                    return observed if observed.group==pid and observed.executable==str(Path(sys.executable).resolve()) else None
                except ProofError:
                    return None
            stage = _wait(stage_process)
            accepted = listener.transfer(stage,peer_cdhash(signer),_RELEASES,held)
            _mark(root,'lease-accepted')
            if outcome=='death':
                _wait_mark(root,'release-owner')  # Real owner-process death comes first.
            else:
                _mark(root,'durable-commit',accepted.encode('ascii'))
                try:
                    receipt=listener.commit(accepted)
                except ProofError:
                    if outcome!='adopt-refused' or _facts(root,blocked=True) is not True:
                        raise
                    _mark(root,'adoption-refused')
                    return
                if outcome=='adopt-refused':
                    raise RuntimeError('Failed adoption incorrectly returned a retained ACK.')
                if receipt==accepted:
                    raise RuntimeError('Commit and accepted frames must be distinct.')
                try:
                    listener.commit(accepted)
                except ProofError:
                    pass
                else:
                    raise RuntimeError('A used commit was accepted twice.')
                _wait_mark(root,'stage-holds')
                for fd in held.values():
                    os.close(fd)
                held.clear()
                if _facts(root,blocked=True) is not True:
                    raise RuntimeError('Lock released when the installer dropped its references.')
                os.write(writer,bytes.fromhex(disarm))
    finally:
        for fd in held.values():
            os.close(fd)
        os.close(writer)


def _tether(root, service, process, reader, disarm):
    from installer_maintenance_transport import watch_tether
    root = _root(root)
    _scope(root,service)
    process,reader = int(process),int(reader)
    os.set_inheritable(reader,False)
    result = watch_tether(reader,bytes.fromhex(disarm),lambda:_retire(root,service,process),
                          lambda:_mark(root,'recovery-ready'),deadline=monotonic()+_TIMEOUT)
    if result=='disarmed':
        _mark(root,'tether-disarmed')


def _case(binary, outcome):
    prefix = 'zeroos-maintenance-test-'
    suffix = secrets.token_hex(8)
    root = Path('/private/tmp')/(prefix+suffix)
    root.mkdir(mode=0o700)
    for path in _paths(root):
        path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        for base in path.parents:
            if root in base.parents:
                base.chmod(0o700)
        descriptor = os.open(path,os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,0o600)
        os.close(descriptor)
    domain = 'gui/'+str(os.getuid())
    label = _LABEL+suffix
    service = domain+'/'+label
    tx,ticket,disarm = secrets.token_hex(16),secrets.token_hex(16),secrets.token_hex(32)
    signer = _cdhash(binary)
    reader,writer = os.pipe()
    owner=tether=None
    pid=None
    bootstrapped=False
    try:
        owner = subprocess.Popen([str(binary),'--owner',str(root),service,tx,ticket,signer,str(writer),disarm,
                                  outcome],stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE,stderr=subprocess.PIPE,pass_fds=(writer,),env=_RUN_ENV)
        os.close(writer)
        writer=-1
        _wait_mark(root,'owner-ready',owner=owner)
        definition=root/'job.plist'
        definition.write_bytes(plistlib.dumps({'Label':label,'RunAtLoad':True,'KeepAlive':False,
                                               'ProgramArguments':loopback_job_arguments([str(binary),'--stage',str(root),service,tx,ticket,str(owner.pid),signer,outcome]),
                                               'WorkingDirectory':str(root),'StandardErrorPath':str(root/'stage.err')}))
        _run('/bin/launchctl','bootstrap',domain,str(definition))
        bootstrapped=True
        pid=_wait(lambda:_pid(service))
        tether=subprocess.Popen([str(binary),'--tether',str(root),service,str(pid),str(reader),disarm],
                                 stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                                 pass_fds=(reader,),env=_RUN_ENV)
        os.close(reader)
        reader=-1
        _wait_mark(root,'lease-accepted',owner=owner)
        if outcome=='death':
            if _facts(root,blocked=True) is not True or owner.poll() is not None:
                raise RuntimeError('The awaiting transaction did not own its live locks.')
            owner.kill()
            owner.wait(timeout=4)
            _wait_mark(root,'recovery-ready')
            if (root/'stage-holds').exists() or (root/'durable-commit').exists() or _facts(root,blocked=False) is not True:
                raise RuntimeError('Owner loss did not retire the precommit lease before recovery.')
            print('PASS: real installer process loss retired the exact launchd stage and released all locks before recovery.',flush=True)
        elif outcome=='adopt-refused':
            _,stderr=owner.communicate(timeout=8)
            if owner.returncode:
                raise RuntimeError(stderr.decode('utf8','replace')[-1200:])
            _wait_mark(root,'adoption-refused')
            _wait_mark(root,'recovery-ready')
            if (root/'stage-holds').exists() or (root/'tether-disarmed').exists():
                raise RuntimeError('A failed local adoption was published.')
            print('PASS: failed local adoption sent no retained ACK, and originals stayed locked until refusal.',flush=True)
        else:
            _,stderr=owner.communicate(timeout=8)
            if owner.returncode:
                raise RuntimeError(stderr.decode('utf8','replace')[-1200:])
            _wait_mark(root,'tether-disarmed')
            if _pid(service)!=pid or _facts(root,blocked=True) is not True or (root/'recovery-ready').exists():
                raise RuntimeError('The signed stage did not retain the exact disarmed lease after installer exit.')
            if not _retire(root,service,pid):
                raise RuntimeError('The disposable successor was not retired.')
            print('PASS: exact signed launchd successor retained four flock descriptions after installer exit and disarm.',flush=True)
        _,stderr=tether.communicate(timeout=8)
        if tether.returncode:
            raise RuntimeError(stderr.decode('utf8','replace')[-1200:])
        print('Disposal verified:',_run('/bin/launchctl','print',service,required=False).returncode!=0,
              'fixture',root.name,flush=True)
    finally:
        for fd in (reader,writer):
            if fd>=0:
                os.close(fd)
        for process in (owner,tether):
            if process is not None and process.poll() is None:
                process.kill()
                process.wait(timeout=4)
        if bootstrapped and _qualified(root,service,pid):
            _retire(root,service,pid)


def main():
    args=sys.argv[1:]
    if len(args)==8 and args[0]=='--stage':
        _stage(*args[1:])
    elif len(args)==9 and args[0]=='--owner':
        _owner(*args[1:])
    elif len(args)==6 and args[0]=='--tether':
        _tether(*args[1:])
    elif len(args)==2 and args[0]=='--qualify-disposable-lock-custody' and sys.platform=='darwin' and os.getuid()!=0:
        with tempfile.TemporaryDirectory(prefix='zeroos-custody-work-',dir='/private/tmp') as scratch:
            binary=_build(Path(scratch),Path(args[1]).resolve(strict=True))
            for outcome in ('success','death','adopt-refused'):
                _case(binary,outcome)
    else:
        raise SystemExit('Run only the explicit disposable lock-custody qualification.')


if __name__=='__main__':
    main()
