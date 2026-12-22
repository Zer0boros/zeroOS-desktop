"""One-shot startup of release-owned executables without entering Supervisor."""
import json
import os
from pathlib import Path
import subprocess
import tempfile


class StartupFailure(ValueError):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def _check(arguments, expected, *, scratch, timeout):
    env = {'HOME': str(scratch), 'TMPDIR': str(scratch), 'PATH': '/usr/bin:/bin'}
    try:
        observed = subprocess.run(arguments, cwd=scratch, env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout,
                                  start_new_session=True, check=False)
    except subprocess.TimeoutExpired:
        # run() kills and waits for this exact child before returning the failure.
        raise StartupFailure('startup-timeout') from None
    except OSError:
        raise StartupFailure('startup-failed') from None
    if observed.returncode != 0:
        raise StartupFailure('startup-failed')
    if observed.stdout != (expected+'\n').encode():
        raise StartupFailure('startup-unhealthy')


def check_release(runtime, proof, manifest, *, timeout=20, context='pristine'):
    from desktop_release import verify_release
    from native_installation import sha
    runtime = Path(runtime)
    try:
        if sha(proof) != manifest['runtimeInventorySha256']:
            raise ValueError('The published inventory changed')
        verify_release(runtime, proof, profile=manifest['releaseProfile'], context=context)
    except (OSError, TypeError, KeyError, ValueError):
        raise StartupFailure('startup-unhealthy') from None
    check_verified_startup(runtime, manifest, timeout=timeout)


def check_verified_startup(runtime, manifest, *, timeout=20):
    """Run only the existing frontend startup probes after the caller verifies the installed bytes."""
    from frontend_resources import resolve_frontend
    from owned_runtime import resolve_owned_node, RuntimeProvisioningError

    try:
        node = resolve_owned_node(runtime)
        frontend = resolve_frontend(runtime)
        if frontend['digest'] != manifest['frontendDigest']:
            raise ValueError('The frontend differs from the prepared release')
        version = json.loads((runtime/'runtime-manifest.json').read_text())['version']
    except (OSError, TypeError, KeyError, ValueError, RuntimeProvisioningError):
        raise StartupFailure('startup-unhealthy') from None
    with tempfile.TemporaryDirectory(prefix='zeroos-installer-startup-', dir='/private/tmp') as scratch:
        _check([node, '--version'], version, scratch=scratch, timeout=timeout)
        _check([os.fspath(frontend['helper']), '--manifest', os.fspath(frontend['manifest']),
                '--digest', frontend['digest'], '--check-startup'], frontend['digest'], scratch=scratch, timeout=timeout)
