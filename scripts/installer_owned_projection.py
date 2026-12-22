"""Prepare the 204 owned runtime in a fresh private staging directory before release signing."""
from hashlib import sha256
import ctypes
import json
import os
from pathlib import Path
import tempfile
from installer_owned_python import FRAMEWORK, _file, _write
from installer_owned_native_paths import RELEASE_NATIVE
from installer_issuer_runtime import real_directory
from rollback_kit import inventory, inventory_digest

SEED_PIN = '6f77b565dcb86a1160132945391462817a8691aad15e88f563c8d290eee95eb3'
PRE_SIGN_PIN = 'bb895d8e38acfa766aba71db04724d6aef821f4fa85ea3e8474ec68e1d0c9a34'

def prepare(seed, output):
    seed = real_directory(seed)
    if inventory_digest(inventory(seed)) != SEED_PIN:
        raise ValueError('The relocated CPython seed differs from the accepted input.')
    output = Path(output).absolute()
    parent = real_directory(output.parent)
    if os.path.lexists(output):
        raise FileExistsError(output)
    here = Path(__file__).resolve().parent
    inputs = here/'owned-python-inputs'
    resources = json.loads((here/'installer_owned_release_files.json').read_text())
    dirs = json.loads((inputs/'directories.json').read_text())
    native = [(FRAMEWORK/path).as_posix() for path in RELEASE_NATIVE]
    with tempfile.TemporaryDirectory(dir=parent) as work:
        candidate = Path(work)/'python'
        candidate.mkdir(mode=0o755)
        candidate.chmod(0o755)
        for relative in sorted(dirs):
            directory = candidate/relative
            directory.mkdir()
            directory.chmod(dirs[relative])
        for relative in sorted([*resources,*native]):
            source = inputs/relative
            if not source.exists():
                source = seed/relative
            data,mode = _file(source)
            if relative in resources and sha256(data).hexdigest()!=resources[relative]:
                raise ValueError('The selected Python resource differs from its pin.')
            _write(candidate/relative,data,mode)
        if inventory_digest(inventory(candidate))!=PRE_SIGN_PIN:
            raise ValueError('The unsigned production projection differs from its pin.')
        publish(candidate,output)
    return output


def publish(candidate,output):
    # Darwin renamex_np(RENAME_EXCL) atomically publishes without replacing a concurrent output.
    libc = ctypes.CDLL(None,use_errno=True)
    rename = libc.renamex_np
    rename.argtypes = [ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(os.fsencode(candidate),os.fsencode(output),4)!=0:
        errno = ctypes.get_errno()
        raise OSError(errno,os.strerror(errno),output)
