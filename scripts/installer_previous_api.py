"""Bounded read-only startup proof for the exact restored previous reader."""
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path
import platform
import secrets
import socket
import subprocess
import tempfile
from time import monotonic, sleep
from urllib.parse import quote

from installer_startup import StartupFailure
from installer_launcher_handoff import HandoffRefusal, group_gone, immutable_input, listener_absent, listener_owned, wait_for
from installer_maintenance_transport import ProofError, inspect_process
from launcher import launch_commands, spawn_owned_service
from owned_runtime import resolve_owned_node
from rollback_python import BASE, KEYS


# The prior release can predate the staged API entry. Its ordinary API may
# perform startup writes or try to bring up private services. Keep those
# effects outside the restored stores and allow exactly the probe's listener.
_SANDBOX = '''(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath (param "SCRATCH")))
(deny network*)
(allow network-bind network-inbound (local ip (param "PROBE_ADDRESS")))
(deny process-exec)
(allow process-exec (literal (param "NODE")) (literal (param "PYTHON")) (literal (param "PYTHON_IMAGE"))
    (literal (param "ESBUILD")) (literal (param "VOLUME_HELPER")))
'''

# Node keeps only the one-way parent tether. It cannot outlive the issuer, even
# if the issuer is killed before it sees HTTP health.
_PRELOAD = 'data:text/javascript,'+quote('''
import process from 'node:process';
import {pathToFileURL} from 'node:url';
const close = () => process.exit(0);
process.stdin.once('end', close);
process.stdin.once('error', close);
process.stdin.resume();
const source = pathToFileURL(process.cwd() + '/server/');
const {requiredIdentity} = await import(new URL('qualificationStartup.ts', source));
const {readIdentityCheckpoint} = await import(new URL('identity.ts', source));
if (requiredIdentity?.selection.scope !== 'production'
    || requiredIdentity.selection.root !== process.env.ZEROOS_ROLLBACK_PROBE_DATA
    || requiredIdentity.selection.configurationDirectory !== process.env.ZEROOS_ROLLBACK_PROBE_CONFIG) {
    throw new Error('Previous reader selection differs.');
}
requiredIdentity.assertRoot(requiredIdentity.selection.root);
if (!await readIdentityCheckpoint(requiredIdentity.selection.root)) {
    throw new Error('Previous reader could not read the restored Identity checkpoint.');
}
requiredIdentity.assertRoot(requiredIdentity.selection.root);
delete process.env.ZEROOS_ROLLBACK_PROBE_DATA;
delete process.env.ZEROOS_ROLLBACK_PROBE_CONFIG;
''', safe='')


def _probe_port():
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as slot:
        slot.bind(('127.0.0.1',0))
        port = slot.getsockname()[1]
        if not 1024<=port<=65535 or port in (8080,8090,8787):
            raise StartupFailure('startup-failed')
        return port


def _request(port, secret, method, route, *, body=None, timeout):
    conn = http.client.HTTPConnection('127.0.0.1',port,timeout=timeout)
    try:
        headers = {'Connection':'close','X-Zeroos-Session':secret}
        if body is not None:
            headers.update(Origin='http://127.0.0.1:8080', **{'Content-Type':'application/json'})
        conn.request(method,route,body=body,headers=headers)
        result = conn.getresponse()
        raw = result.read(4097)
        if len(raw)>4096:
            return None
        return result.status,json.loads(raw)
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        conn.close()


def _readiness(port, secret, deadline):
    def remaining():
        return max(.001,min(.5,deadline-monotonic()))

    health = _request(port,secret,'GET','/health',timeout=remaining())
    if not health or health[0]!=200 or not isinstance(health[1],dict):
        return False
    body = health[1]
    if (body.get('ok') is not True or body.get('service')!='zeroos-supervisor-api'
            or body.get('launcherSessionValid') is not True or body.get('lifecycle')!='off'):
        return False
    # An invalid native key can never mint a session. The real route reaches
    # the exact refusal only after the Identity owner reports usable; an
    # unreadable or uninitialized store returns its separate unavailable shape.
    return _request(port,secret,'POST','/identity/entry',body=b'{"entry":null}',
                    timeout=remaining())==(403,{'ok':False})


def _retire(child, port):
    child.stdin.close()
    for grace in (4,3,2):
        try:
            child.wait(timeout=grace)
            break
        except subprocess.TimeoutExpired:
            if grace==4:
                child.terminate()
            elif grace==3:
                child.kill()
            else:
                # Recovery must stay fenced while process ownership is uncertain.
                raise HandoffRefusal('The previous API probe could not be retired.') from None
    try:
        wait_for(lambda: True if group_gone(child.pid) and listener_absent(port) else None,seconds=3)
    except HandoffRefusal:
        raise HandoffRefusal('Previous API probe retirement could not be verified.') from None


def _python_images(runtime, node):
    """Allow the exact framework shim and the one executable it spawns."""
    relative = (BASE+'/bin/python3.9', BASE+'/Resources/Python.app/Contents/MacOS/Python')
    paths = tuple(runtime/item for item in relative)
    if not any(os.path.lexists(path) for path in paths):
        # A disposable projection may have no Python runtime. The duplicate
        # Node rule grants no additional executable in that case.
        return node,node
    try:
        for path, item in zip(paths,relative):
            if (not os.access(path,os.X_OK)
                    or sha256(immutable_input(path,limit=8*1024*1024)).hexdigest()!=KEYS[item]):
                raise ValueError()
    except (OSError, ValueError):
        raise ValueError('The previous reader Python runtime differs from its pins.') from None
    return paths


def check_previous_api(runtime, data, configuration, home, *, timeout=35):
    """Start and retire the old release's local API under installer custody."""
    runtime = Path(runtime)
    try:
        node = Path(resolve_owned_node(runtime))
        [(_role,command)] = launch_commands(runtime,node,profile='packaged-backend')
        python, python_image = _python_images(runtime,node)
        architecture = {'arm64':'arm64','x86_64':'x64'}[platform.machine()]
        # The verified runtime's tsx loader invokes one pinned transform worker.
        esbuild = (runtime/f'node_modules/@esbuild/darwin-{architecture}/bin/esbuild').resolve(strict=True)
        volume_source = runtime/'server/native/zeroos-volume-identity.c'
        # Previous release verification already checked these runtime bytes.
        if volume_source.is_file():
            from native_installation import sha
            volume_name = 'zeroos-volume-identity-'+sha(volume_source)
        else:
            volume_name = 'no-volume-helper'
        volume = runtime/'.zeroos-runtime'/volume_name
        port = _probe_port()
    except (OSError, KeyError, TypeError, ValueError, RuntimeError) as error:
        if isinstance(error, StartupFailure):
            raise
        raise StartupFailure('startup-unhealthy') from None
    secret = secrets.token_urlsafe(32)
    with tempfile.TemporaryDirectory(prefix='zeroos-previous-api-',dir='/private/tmp') as scratch:
        env = {'PATH':'/usr/bin:/bin','LC_ALL':'C','HOME':str(home),'TMPDIR':scratch,
               'XDG_CACHE_HOME':scratch,'ZEROOS_API_PORT':str(port),'ZEROOS_LAUNCHER_SESSION':secret,
               'ZEROOS_ROLLBACK_PROBE_DATA':str(data),'ZEROOS_ROLLBACK_PROBE_CONFIG':str(configuration)}
        args = ['/usr/bin/sandbox-exec','-D','SCRATCH='+scratch,'-D','PROBE_ADDRESS=localhost:'+str(port),
                '-D','NODE='+str(node),'-D','PYTHON='+str(python),'-D','PYTHON_IMAGE='+str(python_image),
                '-D','ESBUILD='+str(esbuild),
                '-D','VOLUME_HELPER='+str(volume),
                '-p',_SANDBOX,*command[:-2],'--import',_PRELOAD,*command[-2:]]
        try:
            child = spawn_owned_service(args,env,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,cwd=runtime)
        except OSError:
            raise StartupFailure('startup-failed') from None
        deadline = monotonic()+timeout
        try:
            while monotonic()<deadline:
                if child.poll() is not None:
                    raise StartupFailure('startup-failed')
                try:
                    process = inspect_process(child.pid)
                except ProofError:
                    process = None
                if (process is not None and process.pid==process.group==child.pid
                        and process.uid==os.getuid() and process.executable==str(node)
                        and listener_owned(process,port) and _readiness(port,secret,deadline)
                        and listener_owned(process,port)):
                    return
                sleep(.04)
            raise StartupFailure('startup-timeout')
        finally:
            _retire(child,port)
