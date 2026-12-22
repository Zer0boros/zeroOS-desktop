"""Measure post-signing Python pins against the release's authenticated Developer ID team."""
from pathlib import Path
from hashlib import sha256
import json
import os
import subprocess
import stat
import struct
import tempfile
from installer_public_signing import public_signing_line
from installer_issuer_runtime import file_pin, real_directory
from installer_owned_native_paths import RELEASE_NATIVE, ISSUER_LOAD_ORDER
from installer_owned_python import FRAMEWORK, _MAGIC

AREA = Path('runtime/python')
ENTRY = AREA/'bin/zeroos-python'

def verify_selected_resources(area):
    expected = json.loads(Path(__file__).with_name('installer_owned_release_files.json').read_text())
    native = {(FRAMEWORK/item).as_posix() for item in RELEASE_NATIVE}
    # The nested app carries a resource seal. The issuer core is signed standalone.
    seal = (FRAMEWORK/'Resources/Python.app/Contents/_CodeSignature/CodeResources').as_posix()
    seen = set()
    for path in sorted(area.rglob('*')):
        relative = path.relative_to(area).as_posix()
        if path.is_symlink():
            raise ValueError('Unexpected Python resource link.')
        if path.is_dir():
            real_directory(path)
        elif relative in expected:
            if file_pin(path)[0] != expected[relative]:
                raise ValueError('The selected Python resource has changed.')
            seen.add(relative)
        elif relative not in native and relative != seal:
            raise ValueError('Unexpected Python resource.')
    if seen != set(expected):
        raise ValueError('The selected Python resource set is incomplete.')


def measure_signed_python(release, signing):
    team = public_signing_line(signing).team
    version = real_directory(Path(release)/AREA/FRAMEWORK)
    verify_selected_resources(Path(release)/AREA)
    paths = []
    for path in sorted(version.rglob('*')):
        if path.is_symlink():
            raise ValueError('Unexpected Python framework link.')
        if path.is_dir():
            real_directory(path)
            continue
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError('Unexpected Python framework entry.')
        with path.open('rb') as stream:
            if stream.read(4).hex() in _MAGIC:
                paths.append(str(path.relative_to(version)))
    if tuple(paths) != RELEASE_NATIVE:
        raise ValueError('The release native set differs from the accepted projection.')
    tool_source = Path(__file__).resolve().parents[1]/'native/zeroos/InstallerOwnedPythonCheck.m'
    with tempfile.TemporaryDirectory(prefix='zeroos-owned-signature-',dir='/private/tmp') as scratch:
        checker = Path(scratch)/'check'
        subprocess.run(['/usr/bin/xcrun','clang','-Os','-fobjc-arc','-framework','Foundation',
                        '-framework','Security',str(tool_source),'-o',str(checker)],check=True,
                       capture_output=True,timeout=60,env={'PATH':'/usr/bin:/bin','TMPDIR':scratch})
        pins = _signed_pins(version, paths, team, checker)
    return {'version':'3.12.14','team':team,'native':pins,'launcherSha256':file_pin(Path(release)/ENTRY)[0]}


def _verify_stripped(signed, stripped, supplier):
    """Undo only the arm64 terminal segment growth caused by the signature reservation."""
    def require(ok):
        if not ok:
            raise ValueError('Signed Python code differs from the selected supplier bytes.')

    require(len(signed) >= 32)
    magic, cpu, subtype, kind, count, command_bytes, _, reserved = struct.unpack_from('<8I', signed)
    end = 32 + command_bytes
    require((magic, cpu, subtype, reserved) == (0xfeedfacf, 0x0100000c, 0, 0)
            and kind in (2, 6, 8) and 0 < count <= command_bytes // 8 and end <= min(len(signed), len(stripped)))
    pos = 32
    link = signature = None
    prior_file_end = prior_vm_end = 0
    for index in range(count):
        require(pos + 8 <= end)
        cmd, size = struct.unpack_from('<II', signed, pos)
        require(size >= 8 and size % 8 == 0 and pos + size <= end)
        if cmd == 0x19:  # LC_SEGMENT_64
            require(size >= 72 and link is None)
            name, addr, extent, offset, length = struct.unpack_from('<16s4Q', signed, pos+8)
            sections, = struct.unpack_from('<I', signed, pos+64)
            require(size == 72 + 80*sections and offset+length <= len(signed))
            if name == b'__LINKEDIT'.ljust(16, b'\0'):
                require(sections == 0 and offset >= max(end, prior_file_end) and addr >= prior_vm_end
                        and offset % 0x4000 == addr % 0x4000 == 0 and offset+length == len(signed))
                link = pos+32, offset, length, extent
            else:
                prior_file_end = max(prior_file_end, offset+length)
                prior_vm_end = max(prior_vm_end, addr+extent)
        elif cmd == 0x1d:  # LC_CODE_SIGNATURE
            require(size == 16 and index == count-1)
            signature = struct.unpack_from('<II', signed, pos+8)
        pos += size
    require(pos == end and link is not None and signature is not None)
    field, offset, length, extent = link
    start, allocation = signature
    original = supplier['linkeditVMSize']
    require(offset <= len(stripped) and start == ((len(stripped)+15) & ~15)
            and not any(signed[len(stripped):start]) and allocation > 0
            and allocation % 16 == 0 and start+allocation == len(signed))
    expected = max(original, (length+0x3fff) & ~0x3fff)
    require(original % 0x4000 == 0 and original >= len(stripped)-offset
            and extent == expected and struct.unpack_from('<Q', stripped, field)[0] == extent)
    # The existing full-file pin authenticates the original geometry as well as all code and data.
    restored = bytearray(stripped)
    struct.pack_into('<Q', restored, field, original)
    require(sha256(restored).hexdigest() == supplier['sha256'])


def _signed_pins(version, paths, team, checker):
    unsigned = json.loads(Path(__file__).with_name('installer_owned_unsigned_native.json').read_text())
    pins = {}
    for relative in paths:
        path = version/relative
        fd = os.open(path, os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK)
        try:
            before = os.fstat(fd)
            if before.st_size > 64*1024*1024 or not stat.S_ISREG(before.st_mode):
                raise ValueError('Invalid native release member.')
            subprocess.run([str(checker),str(fd),team],
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=30, check=True,
                           env={'PATH':'/usr/bin:/bin'},pass_fds=(fd,))
            digest,size = file_pin(path)
            after = os.fstat(fd)
            if (not os.path.samestat(after,path.lstat()) or before.st_ctime_ns!=after.st_ctime_ns
                    or size!=after.st_size or sha256(os.pread(fd,size+1,0)).hexdigest()!=digest):
                raise ValueError('Native release member changed during signature inspection.')
            with tempfile.TemporaryDirectory(prefix='zeroos-owned-content-',dir='/private/tmp') as scratch:
                copy = Path(scratch)/'member'
                signed = os.pread(fd,size+1,0)
                copy.write_bytes(signed)
                if sha256(copy.read_bytes()).hexdigest()!=digest:
                    raise ValueError('Signed Python content changed during projection.')
                subprocess.run(['/usr/bin/codesign','--remove-signature',str(copy)],
                               stdin=subprocess.DEVNULL,capture_output=True,check=True,timeout=30)
                _verify_stripped(signed, copy.read_bytes(), unsigned[relative])
            pins[relative] = digest
        finally:
            os.close(fd)
    return pins

def issuer_paths(framework, signed):
    paths = {}
    for relative in ISSUER_LOAD_ORDER:
        path = framework/relative
        if file_pin(path)[0] != signed['native'][relative]:
            raise ValueError('The issuer member differs from the signed release.')
        name = path.name
        module = name.split('.')[0] if name.endswith('.so') else ''
        paths[relative] = (module,path)
    return paths
