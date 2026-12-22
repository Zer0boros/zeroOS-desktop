"""J5-only launch transport for the previous-API sandbox."""
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import platform
import re
from select import select
import stat
import struct
import subprocess
import tempfile
from threading import Event, Thread
from time import monotonic
from types import SimpleNamespace

import installer_previous_api as previous
from installer_fixture_scope import maintenance_custody_test_root
from installer_launcher_handoff import group_gone, listener_absent, private_dir, release_node, wait_for
from installer_maintenance_engine import place_record, replace_record
from native_installation import sha
from validation_network import loopback_job_arguments


_TRANSFER = 'ZEROOS_J5_PREVIOUS_PROBE'
_CONTROL_SECONDS = 25
_WAIT_LIMIT = 10
_FRAME_LIMIT = 16 * 1024


def _refuse():
    return OSError('The disposable previous API launch could not be verified.')


def open_fixture_log(root, name):
    if name not in ('api-diagnostics.log','issuer-diagnostics.log'):
        raise _refuse()
    path = root/name
    fd = os.open(path,os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC |
                 os.O_NONBLOCK,0o600)
    log = os.fdopen(fd,'ab',buffering=0)
    try:
        info = os.fstat(log.fileno())
        if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode)!=0o600 or info.st_nlink!=1
                or info.st_uid!=os.getuid() or not os.path.samestat(info,path.lstat())):
            raise _refuse()
    except BaseException:
        log.close()
        raise
    return log


def previous_probe_tempfiles(root):
    """Provide the product's temporary-directory call within this case."""
    scope = root/'tmp'
    private_dir(scope)

    def temporary_directory(*, prefix, dir):
        if prefix!='zeroos-previous-api-' or dir!='/private/tmp':
            raise _refuse()
        return tempfile.TemporaryDirectory(prefix=prefix,dir=scope)

    return SimpleNamespace(TemporaryDirectory=temporary_directory)


class _PipeFrames:
    def __init__(self, reader, writer):
        self.reader, self.writer = reader.fileno(),writer.fileno()
        os.set_blocking(self.reader,False)
        os.set_blocking(self.writer,False)

    def _read(self, size, deadline, stop, *, allow_eof=False):
        content = bytearray()
        while len(content)<size:
            remaining = deadline-monotonic()
            if remaining<=0 or (stop is not None and stop.is_set()):
                raise _refuse()
            if not select((self.reader,),(),(),min(remaining,1))[0]:
                continue
            chunk = os.read(self.reader,size-len(content))
            if not chunk:
                if not content and allow_eof:
                    return None
                raise _refuse()
            content.extend(chunk)
        return bytes(content)

    def read(self, deadline, stop=None):
        length = self._read(4,deadline,stop,allow_eof=stop is not None)
        if length is None:
            return None
        size = struct.unpack('!I',length)[0]
        if not 0<size<=_FRAME_LIMIT:
            raise _refuse()
        raw = self._read(size,deadline,stop)
        value = json.loads(raw)
        if not isinstance(value,dict) or self._encode(value)!=raw:
            raise _refuse()
        return value

    @staticmethod
    def _encode(value):
        return json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()

    def write(self, value, deadline):
        encoded = self._encode(value)
        if not 0<len(encoded)<=_FRAME_LIMIT:
            raise _refuse()
        wire = memoryview(struct.pack('!I',len(encoded))+encoded)
        while wire:
            remaining = deadline-monotonic()
            if remaining<=0 or not select((),(self.writer,),(),remaining)[1]:
                raise _refuse()
            wire = wire[os.write(self.writer,wire):]


def _pipe(stack):
    reader,writer = os.pipe()
    return (stack.enter_context(os.fdopen(reader,'rb',buffering=0)),
            stack.enter_context(os.fdopen(writer,'wb',buffering=0)))


def _request_for(row, root, runtime, manifest_pin):
    """Independently reconstruct the one permissible subprocess."""
    if set(row) != {'op','cwd','args','env'} or row['op'] != 'launch' or row['cwd'] != str(runtime):
        raise _refuse()
    root = maintenance_custody_test_root(root)
    private_dir(runtime)
    if not runtime.is_relative_to(root/'home'):
        raise _refuse()
    env = row['env']
    if not isinstance(env,dict) or not all(isinstance(value,str) for value in env.values()):
        raise _refuse()
    scratch = Path(env.get('TMPDIR',''))
    port = env.get('ZEROOS_API_PORT','')
    secret = env.get('ZEROOS_LAUNCHER_SESSION','')
    if (scratch.parent != root/'tmp'
            or not re.fullmatch(r'zeroos-previous-api-[a-z0-9_]{8}',scratch.name)
            or not re.fullmatch(r'[1-9][0-9]{3,4}',port) or not 1024 <= int(port) <= 65535
            or port in ('8080','8090','8787') or not re.fullmatch(r'[A-Za-z0-9_-]{43}',secret)):
        raise _refuse()
    private_dir(scratch.parent)
    private_dir(scratch)
    expected_env = {'PATH':'/usr/bin:/bin','LC_ALL':'C','HOME':str(root/'home'),'TMPDIR':str(scratch),
                    'XDG_CACHE_HOME':str(scratch),'ZEROOS_API_PORT':port,'ZEROOS_LAUNCHER_SESSION':secret,
                    'ZEROOS_ROLLBACK_PROBE_DATA':str(root/'data'),
                    'ZEROOS_ROLLBACK_PROBE_CONFIG':str(root/'config')}
    node = release_node(runtime,manifest_pin)
    python, python_image = previous._python_images(runtime,node)
    architecture = {'arm64':'arm64','x86_64':'x64'}[platform.machine()]
    esbuild = (runtime/f'node_modules/@esbuild/darwin-{architecture}/bin/esbuild').resolve(strict=True)
    if not esbuild.is_relative_to(runtime):
        raise _refuse()
    volume_source = runtime/'server/native/zeroos-volume-identity.c'
    volume_name = 'zeroos-volume-identity-'+sha(volume_source) if volume_source.is_file() else 'no-volume-helper'
    volume = runtime/'.zeroos-runtime'/volume_name
    [(_,command)] = previous.launch_commands(runtime,node,profile='packaged-backend')
    args = ['/usr/bin/sandbox-exec','-D','SCRATCH='+str(scratch),'-D','PROBE_ADDRESS=localhost:'+port,
            '-D','NODE='+str(node),'-D','PYTHON='+str(python),'-D','PYTHON_IMAGE='+str(python_image),
            '-D','ESBUILD='+str(esbuild),
            '-D','VOLUME_HELPER='+str(volume),'-p',previous._SANDBOX,
            *command[:-2],'--import',previous._PRELOAD,*command[-2:]]
    args = list(map(os.fspath,args))
    if env != expected_env or row['args'] != args:
        raise _refuse()
    return args, expected_env


class _Child:
    """The tester forwards status for its one actual Popen child."""
    def __init__(self, frames, tether, pid):
        self.frames, self.stdin, self.pid = frames, tether, pid

    def _call(self, operation, **fields):
        deadline = monotonic()+_CONTROL_SECONDS
        self.frames.write({'op':operation,**fields},deadline)
        result = self.frames.read(deadline)
        if result == {'timeout':True}:
            raise subprocess.TimeoutExpired('disposable previous API',fields.get('seconds'))
        if set(result) != {'status'} or (result['status'] is not None and type(result['status']) is not int):
            raise _refuse()
        return result['status']

    def poll(self):
        return self._call('poll')

    def wait(self, timeout):
        return self._call('wait',seconds=timeout)

    def terminate(self):
        self._call('terminate')

    def kill(self):
        self._call('kill')


@contextmanager
def previous_probe_client():
    """Yield the fixture spawn adapter only from the launcher's inherited pair."""
    supplied = os.environ.pop(_TRANSFER,'')
    if not re.fullmatch(r'[1-9][0-9]{0,5}(?::[1-9][0-9]{0,5}){2}',supplied):
        raise _refuse()
    fds = tuple(map(int,supplied.split(':')))
    if min(fds)<3 or len(set(fds))!=3 or not all(stat.S_ISFIFO(os.fstat(fd).st_mode) for fd in fds):
        raise _refuse()
    for fd in fds:
        os.set_inheritable(fd,False)
    with ExitStack() as stack:
        reader,writer,tether = (stack.enter_context(os.fdopen(fd,mode,buffering=0))
                                for fd,mode in zip(fds,('rb','wb','wb')))
        frames = _PipeFrames(reader,writer)
        launched = False

        def spawn(args, env, *, stdin, stdout, cwd):
            nonlocal launched
            if launched or stdin != subprocess.PIPE or stdout != subprocess.DEVNULL:
                raise _refuse()
            launched = True
            deadline = monotonic()+_CONTROL_SECONDS
            frames.write({'op':'launch','args':list(map(os.fspath,args)),'env':env,'cwd':str(cwd)},deadline)
            result = frames.read(deadline)
            if set(result) != {'pid'} or type(result['pid']) is not int or result['pid'] < 2:
                raise _refuse()
            return _Child(frames,tether,result['pid'])

        yield spawn


class _Relay:
    def __init__(self, requests, replies, tether, root, runtime, manifest_pin, record, boot):
        self.requests, self.replies, self.tether = requests,replies,tether
        self.root, self.runtime = root,runtime
        self.manifest_pin = manifest_pin
        self.record, self.boot = record,boot
        self.error = False
        self.stop = Event()
        self.thread = Thread(target=self._serve,name='J5 previous API')

    def _serve(self):
        child = None
        port = None
        try:
            frames = _PipeFrames(self.requests,self.replies)
            while True:
                # A healthy forward update can go its whole lifetime without a probe.
                row = frames.read(monotonic()+600,self.stop)
                if row is None:
                    return
                operation = row.get('op')
                if child is None:
                    args, env = _request_for(row,self.root,self.runtime,self.manifest_pin)
                    port = int(env['ZEROOS_API_PORT'])
                    mark = {'boot':self.boot,'pid':None,'port':port}
                    place_record(self.record,mark)
                    try:
                        with open_fixture_log(self.root,'api-diagnostics.log') as log:
                            child = previous.spawn_owned_service(args,env,stdin=self.tether,stdout=subprocess.DEVNULL,
                                                                 stderr=log,cwd=self.runtime)
                    except (OSError,subprocess.SubprocessError):
                        self.record.unlink()
                        raise
                    self.tether.close()
                    replace_record(self.record,{**mark,'pid':child.pid})
                    reply = {'pid':child.pid}
                elif operation == 'wait' and set(row)=={'op','seconds'} and type(row['seconds']) is int and 0<row['seconds']<=_WAIT_LIMIT:
                    try:
                        reply = {'status':child.wait(timeout=row['seconds'])}
                    except subprocess.TimeoutExpired:
                        reply = {'timeout':True}
                elif set(row)=={'op'} and operation in ('poll','terminate','kill'):
                    reply = {'status':getattr(child,operation)()}
                else:
                    raise _refuse()
                frames.write(reply,monotonic()+_CONTROL_SECONDS)
        except (OSError,ValueError,KeyError,RuntimeError,RecursionError,subprocess.SubprocessError):
            self.error = True
        finally:
            self.tether.close()
            try:
                if child is not None:
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.terminate()
                        try:
                            child.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            child.kill()
                            child.wait(timeout=5)
                    wait_for(lambda: (group_gone(child.pid) and listener_absent(port)) or None,seconds=5)
            except (OSError,ValueError,subprocess.SubprocessError):
                self.error = True
            finally:
                self.requests.close()
                self.replies.close()

    def close(self):
        self.thread.join(timeout=1)
        if self.thread.is_alive():
            self.stop.set()
            self.thread.join(timeout=_CONTROL_SECONDS)
        if self.thread.is_alive() or self.error:
            raise _refuse()


def launch_qualification_issuer(launch, command, options, *, root, runtime, manifest_pin, record, boot):
    """Run the issuer in J5's loopback profile; its coordinator owns the relay."""
    with ExitStack() as stack:
        requests, send = _pipe(stack)
        receive, replies = _pipe(stack)
        tether, writer = _pipe(stack)
        relay = _Relay(requests,replies,tether,root,runtime,manifest_pin,record,boot)
        passed = tuple(stream.fileno() for stream in (receive,send,writer))
        options = dict(options)
        options['env'] = {**options['env'],_TRANSFER:':'.join(map(str,passed))}
        options['pass_fds'] = (*options.get('pass_fds',()),*passed)
        relay.thread.start()
        try:
            child = launch(loopback_job_arguments(command),**options)
        except BaseException:
            writer.close()
            send.close()
            receive.close()
            relay.close()
            raise
        stack.pop_all()
        writer.close()
        send.close()
        receive.close()
        return child, relay
