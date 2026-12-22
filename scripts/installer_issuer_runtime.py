"""Fixed release Python input for the hardened native maintenance issuer."""
from hashlib import sha256
import os
from pathlib import Path
import re
import plistlib
import stat


ISSUER_APP = 'ZeroOSInstaller.app'
ISSUER_ID = 'local.zeroos.installer.entry'
ISSUER_EXECUTABLE = Path('Contents/MacOS/installer-entry')
ISSUER_PROFILE = Path('Contents/embedded.provisionprofile')
RUNTIME_DIRECTORY = 'installer-entry-runtime'
ISSUER_RUNTIME = Path('Contents/Resources')/RUNTIME_DIRECTORY
ISSUER_INFO = {'CFBundleIdentifier':ISSUER_ID,'CFBundleExecutable':ISSUER_EXECUTABLE.name,
               'CFBundlePackageType':'APPL','CFBundleName':'zeroOS Installer',
               'CFBundleShortVersionString':'1.0','CFBundleVersion':'1'}
FRAMEWORK = Path('runtime/python/Python3.framework')
VERSION = Path('Versions/3.9')
STDLIB = VERSION/'lib/python3.9'
FRAMEWORK_SHA256 = '6cf642f217d0a7409336ee794920b65c7c1f3fd9f70c80a831ae6bf8aa0176e7'
_NATIVE = re.compile(r'([A-Za-z_][A-Za-z0-9_]*)\.cpython-39-darwin\.so\Z')
_DEV_ONLY = {'_ctypes_test','_tkinter','_xxtestfuzz','xxlimited','xxsubtype'}


def real_directory(path):
    path = Path(path).absolute()
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or path.resolve(strict=True)!=path or info.st_mode&0o022
            or info.st_uid not in (0,os.getuid())):
        raise ValueError('The installer Python directory has unsafe custody.')
    return path


def issuer_entry(package):
    return Path(package)/ISSUER_APP/ISSUER_EXECUTABLE


def _issuer_bundle_info(entry):
    entry = Path(entry)
    if len(entry.parents)<4 or not entry.is_absolute():
        raise ValueError('The installer issuer must be the main executable of its application bundle.')
    bundle = entry.parents[2]
    if entry!=issuer_entry(bundle.parent):
        raise ValueError('The installer issuer must be the main executable of its application bundle.')
    real_directory(bundle/'Contents/MacOS')
    info = bundle/'Contents/Info.plist'
    digest,size = file_pin(info)
    if not 0<size<=8192:
        raise ValueError('The sealed installer bundle identity differs.')
    with info.open('rb') as stream:
        raw = stream.read(8193)
    if len(raw) != size or sha256(raw).hexdigest() != digest or file_pin(info) != (digest,size):
        raise ValueError('The sealed installer bundle identity differs.')
    return bundle, plistlib.loads(raw)


def issuer_bundle(entry):
    bundle, info = _issuer_bundle_info(entry)
    if info != ISSUER_INFO:
        raise ValueError('The sealed installer bundle identity differs.')
    return bundle


def public_issuer_bundle(entry):
    """Read the fixed issuer role and measured, canonical engine version."""
    from installer_signing_trust import parse_build_version

    bundle, info = _issuer_bundle_info(entry)
    version = info.get('CFBundleVersion') if type(info) is dict else None
    if parse_build_version(version) < 2 or info != {**ISSUER_INFO, 'CFBundleVersion': version}:
        raise ValueError('The sealed public installer identity differs.')
    return bundle, version


def file_pin(path):
    fd = os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    with os.fdopen(fd,'rb') as stream:
        before = os.fstat(stream.fileno())
        if (not stat.S_ISREG(before.st_mode) or before.st_mode&0o022 or before.st_nlink!=1
                or before.st_uid not in (0,os.getuid()) or not 0<=before.st_size<=64*1024*1024):
            raise ValueError('An installer Python file has unsafe custody.')
        digest = sha256()
        total = 0
        for data in iter(lambda: stream.read(128*1024),b''):
            digest.update(data)
            total += len(data)
            if total>before.st_size:
                raise ValueError('An installer Python file changed during verification.')
        frozen = lambda info: (info.st_dev,info.st_ino,info.st_mode,info.st_uid,info.st_nlink,info.st_size,info.st_ctime_ns)
        if (total!=before.st_size or frozen(before)!=frozen(os.fstat(stream.fileno()))
                or frozen(before)!=frozen(path.lstat())):
            raise ValueError('An installer Python file changed during verification.')
        return digest.hexdigest(),total


def verified_framework(release):
    """Pin source and native code, including the inputs compiled into read-only sections."""
    root = real_directory(Path(release)/FRAMEWORK)
    digest = sha256()
    count = total = 0
    for path in sorted(root.rglob('*'),key=lambda leaf: str(leaf.relative_to(root))):
        count += 1
        relative = str(path.relative_to(root))
        details = path.lstat()
        if count>8192 or not relative.isascii() or any(ord(c)<32 or ord(c)==127 for c in relative):
            raise ValueError('Unsupported installer Python inventory.')
        if details.st_uid not in (0,os.getuid()):
            raise ValueError('The installer Python input has unsafe custody.')
        if stat.S_ISLNK(details.st_mode):
            kind,payload = 'l',os.readlink(path)
            if (root not in path.resolve(strict=True).parents or not payload.isascii()
                    or any(ord(c)<32 or ord(c)==127 for c in payload)):
                raise ValueError('An installer Python link escapes its verified directory.')
        elif stat.S_ISDIR(details.st_mode):
            if details.st_mode&0o022:
                raise ValueError('The installer Python input has unsafe custody.')
            kind,payload = 'd',''
        elif stat.S_ISREG(details.st_mode):
            payload,size = file_pin(path)
            total += size
            if total>256*1024*1024:
                raise ValueError('Unsupported installer Python inventory.')
            kind = 'f'
        else:
            raise ValueError('Unsupported installer Python inventory.')
        digest.update(f'{kind}\t{relative}\t{payload}\n'.encode('ascii'))
    if digest.hexdigest()!=FRAMEWORK_SHA256:
        raise ValueError('The release-owned Python framework differs from its installer pin.')
    return root


def production_extension_module(name):
    """Return the production initializer for a release-framework extension, or None for dev-only."""
    match = _NATIVE.fullmatch(name)
    if not match:
        raise ValueError('The installer Python extension name is unsupported.')
    module = match[1]
    return None if module in _DEV_ONLY or module.startswith('_test') else module


def native_files(framework):
    """Only the interpreter library and production extension initializers can load."""
    files = {'Python3':('',framework/VERSION/'Python3')}
    for path in sorted((framework/STDLIB/'lib-dynload').glob('*.so')):
        module = production_extension_module(path.name)
        if module is not None:
            files[path.name] = (module,path)
    if not 40<len(files)<96:
        raise ValueError('The installer Python extension set is incomplete.')
    return files


def owned_issuer_files(release,binding):
    from installer_owned_native_paths import ISSUER_LOAD_ORDER
    from rollback_python import owned_keys
    pins=owned_keys(binding)
    base=Path('runtime/python/Python.framework/Versions/3.12')
    files={}
    for relative in ISSUER_LOAD_ORDER:
        name=base/relative
        source=Path(release)/name
        if file_pin(source)[0]!=pins[name.as_posix()]:
            raise ValueError('Issuer native input differs from signed release.')
        files[relative]=(source.name.split('.')[0] if source.suffix=='.so' else '',source)
    return files


def verify_portable_runtime(root, release, owned=None):
    """The package and the sealed issuer agree on an exact, flat native closure."""
    if owned is not None:
        files=owned_issuer_files(release,owned)
        return verify_native_files(root,files)
    framework = verified_framework(release)
    return verify_native_files(root,native_files(framework))


def verify_native_files(root, files):
    root = real_directory(root)
    expected = {Path(name) for name in files}
    parents = {directory for path in expected for directory in path.parents if directory != Path('.')}
    observed = set()
    for path in root.rglob('*'):
        relative = path.relative_to(root)
        if relative in parents:
            real_directory(path)
        else:
            observed.add(relative)
    if observed != expected:
        raise ValueError('The portable installer Python inventory differs.')
    for name,(_, source) in files.items():
        if file_pin(root/name)!=file_pin(source):
            raise ValueError('The portable installer Python bytes differ.')
    return root
