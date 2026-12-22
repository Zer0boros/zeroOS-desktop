"""Own the bounded child transport and exclusive sealed-archive publication."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
from contextlib import ExitStack, contextmanager

from backup_inventory import InventoryError, _open_absolute_directory, _object_id, _rename_restore_exclusive
from owned_runtime import resolve_owned_node

SCRIPTS = Path(__file__).resolve().parent
ARCHIVE_SUFFIX = '.zeroosbackup'
ARCHIVE_NAME = re.compile(r'zeroOS-portable-backup-\d{8}-\d{6}\.zeroosbackup\Z')
CODE = re.compile(r'[A-Za-z0-9_-]{43}\Z')
MAX_ARCHIVE_BYTES = 4 * 1024 ** 4 + 29 * (4_194_304 + 1) + 60
ENV = {'PATH': '/usr/bin:/bin', 'PYTHONDONTWRITEBYTECODE': '1'}


def refuse(message):
    raise InventoryError(f'Portable backup: {message}')


def snapshot(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


@contextmanager
def original_archive(archive):
    archive = Path(archive)
    if archive != archive.resolve(strict=True) or not archive.name.endswith(ARCHIVE_SUFFIX):
        refuse('choose a sealed portable archive')
    parent = _open_absolute_directory(archive.parent)
    fd = -1
    try:
        before = os.stat(archive.name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or not 44 <= before.st_size <= MAX_ARCHIVE_BYTES:
            refuse('unsafe archive file')
        fd = os.open(archive.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        def current():
            if snapshot(os.fstat(fd)) != snapshot(before) or snapshot(os.stat(archive.name, dir_fd=parent, follow_symlinks=False)) != snapshot(before) \
                    or _object_id(os.lstat(archive.parent)) != _object_id(os.fstat(parent)):
                refuse('selected archive changed')
        current()
        yield fd, current
        current()
    finally:
        if fd >= 0:
            os.close(fd)
        os.close(parent)


def archive_sha(fd):
    result = sha256()
    os.lseek(fd, 0, os.SEEK_SET)
    while block := os.read(fd, 1024 * 1024):
        result.update(block)
    os.lseek(fd, 0, os.SEEK_SET)
    return result.hexdigest()


@contextmanager
def crypto_process(reader, action, config, *, stdin, stdout, node=None):
    node = node or resolve_owned_node(Path(reader))
    input_read, input_write = os.pipe()
    result_read, result_write = os.pipe()
    process = None
    try:
        process = subprocess.Popen([
            str(node), str(SCRIPTS / 'portable-backup-crypto.mjs'), action, str(input_read), str(result_write)
        ], stdin=stdin, stdout=stdout, stderr=subprocess.DEVNULL, env=ENV, pass_fds=(input_read, result_write))
        os.close(input_read)
        input_read = -1
        os.close(result_write)
        result_write = -1
        request = json.dumps(config, separators=(',', ':')).encode()
        if len(request) > 4096 or os.write(input_write, request) != len(request):
            refuse('private request could not be written')
        os.close(input_write)
        input_write = -1

        def result():
            if process.wait() != 0:
                refuse('authentication or archive sealing failed')
            with os.fdopen(os.dup(result_read), 'rb') as receipt:
                raw = receipt.read(4097)
            if len(raw) > 4096:
                refuse('invalid sealed archive receipt')
            return json.loads(raw)

        yield process, result
    finally:
        if process is not None:
            if process.poll() is None:
                process.terminate()
            process.wait()
        for fd in (input_read, input_write, result_read, result_write):
            if fd >= 0:
                os.close(fd)


@contextmanager
def inventory_process(action, stage, *, stdin=None, stdout=None, authentication=None, receipt_fd=None):
    arguments = [sys.executable, '-E', '-s', '-B', str(SCRIPTS / 'portable_backup_inventory.py'), action, str(stage)]
    descriptors = ()
    if authentication is not None:
        arguments.append(str(authentication))
        descriptors = (authentication,)
    if receipt_fd is not None:
        arguments.append(str(receipt_fd))
        descriptors += (receipt_fd,)
    process = subprocess.Popen(arguments, stdin=stdin, stdout=stdout, stderr=subprocess.DEVNULL, env=ENV, pass_fds=descriptors)
    try:
        yield process
    finally:
        if authentication is None and process.poll() is None:
            process.terminate()
        process.wait()


def seal_backup(reader, stage, destination, check, *, node=None):
    destination = Path(destination)
    if not ARCHIVE_NAME.fullmatch(destination.name) or destination.parent != destination.parent.resolve(strict=True):
        refuse('choose an existing portable backup folder')
    parent = _open_absolute_directory(destination.parent)
    temporary = f'.zeroos-portable-{secrets.token_hex(16)}'
    fd = -1
    try:
        check()
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        with inventory_process('pack', stage, stdout=subprocess.PIPE) as inventory:
            with crypto_process(reader, 'encrypt', {}, stdin=inventory.stdout, stdout=fd, node=node) as (_, result):
                inventory.stdout.close()
                receipt = result()
                if inventory.wait() != 0 or not isinstance(receipt, dict) or set(receipt) != {'code'} or not CODE.fullmatch(receipt['code']):
                    refuse('private archive generation failed')
        os.fsync(fd)
        check()
        if _object_id(os.lstat(destination.parent)) != _object_id(os.fstat(parent)) \
                or _object_id(os.stat(temporary, dir_fd=parent, follow_symlinks=False)) != _object_id(os.fstat(fd)):
            refuse('destination changed during capture')
        _rename_restore_exclusive(parent, temporary, parent, destination.name)
        os.fsync(parent)
        if _object_id(os.stat(destination.name, dir_fd=parent, follow_symlinks=False)) != _object_id(os.fstat(fd)):
            refuse('published archive identity differs')
        return receipt['code']
    finally:
        if fd >= 0:
            try:
                if _object_id(os.stat(temporary, dir_fd=parent, follow_symlinks=False)) == _object_id(os.fstat(fd)):
                    os.unlink(temporary, dir_fd=parent)
                    os.fsync(parent)
            except FileNotFoundError:
                pass
            os.close(fd)
        os.close(parent)


def stage_archive(reader, archive, destination, code, *, node=None, creation_receipt=False):
    from portable_creation import receipt_channel, verify_private
    if not isinstance(code, str) or not CODE.fullmatch(code):
        refuse('recovery code does not match')
    if os.path.lexists(destination):
        refuse('private restore destination already exists')
    with ExitStack() as effects:
        receipt_fd, receive = effects.enter_context(receipt_channel(Path(destination).parent, 0, 1, 2)) if creation_receipt else (None, None)
        with original_archive(archive) as (fd, current):
            digest_before = archive_sha(fd)
            current()
            with crypto_process(reader, 'decrypt', {'code': code}, stdin=fd, stdout=subprocess.PIPE, node=node) as (crypto, result):
                authenticate_read, authenticate_write = os.pipe()
                try:
                    inventory = effects.enter_context(inventory_process('unpack', destination, stdin=crypto.stdout,
                                                                        authentication=authenticate_read, receipt_fd=receipt_fd))
                    approval = effects.enter_context(os.fdopen(os.dup(authenticate_write), 'wb'))
                finally:
                    os.close(authenticate_read)
                    os.close(authenticate_write)
                crypto.stdout.close()
                if result() != {'verified': True}:
                    refuse('archive authentication failed')
            current()
            if archive_sha(fd) != digest_before:
                refuse('archive bytes changed after verification')
        # EOF without this receipt makes the inventory owner clean the exact stage it created.
        try:
            with approval:
                approval.write(b'1')
        except BrokenPipeError:
            refuse('archive inventory failed')
        if inventory.wait() != 0:
            refuse('archive inventory failed')
        if receive is not None:
            receipt = receive()
            verify_private(Path(destination), receipt)
            return digest_before, receipt
        return digest_before
