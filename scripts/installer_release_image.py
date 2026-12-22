"""L97 inspection of the exact final image in a private release workspace.

205 X22 (Owner L226): no content or privacy scan runs inside the build. These checks bind the exact
bytes, the approved member inventory, modes, digests and native metadata, and the outer ZIP structure.
"""
from contextlib import contextmanager
from hashlib import sha256
import os
import json
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import tempfile

from installer_release_members import verify_clean_build_members, verify_mounted_metadata_and_members


_ERROR = 'The final release image could not be verified.'


def _check(condition):
    if not condition:
        raise ValueError(_ERROR)


def _identity(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _measure(stream, copy=None):
    stream.seek(0)
    digest = sha256()
    while True:
        block = stream.read(1024 * 1024)
        if not block:
            return digest.hexdigest()
        digest.update(block)
        if copy is not None:
            copy.write(block)


@contextmanager
def verified_image_input(source, expected_sha256, workspace):
    """The caller supplies the independently validated final stapled file digest."""
    _check(type(expected_sha256) is str and re.fullmatch('[a-f0-9]{64}', expected_sha256))
    try:
        private = workspace.lstat()
        _check(workspace == workspace.resolve() and stat.S_ISDIR(private.st_mode)
               and stat.S_IMODE(private.st_mode) == 0o700 and private.st_uid == os.getuid())
        fd = os.open(source, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        with os.fdopen(fd, 'rb') as original:
            info = os.fstat(fd)
            _check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
                   _identity(info) == _identity(source.lstat()))
            directory = Path(tempfile.mkdtemp(prefix='release-image-', dir=workspace))
            image = directory / 'image.dmg'
            held = None
            try:
                with image.open('x+b') as staged:
                    held = os.fstat(staged.fileno())
                    _check(_measure(original, staged) == expected_sha256)
                    staged.flush()
                    os.fchmod(staged.fileno(), 0o400)
                    os.fsync(staged.fileno())
                    sealed = os.fstat(staged.fileno())
                    _check(_identity(info) == _identity(source.lstat()))
                    yield image
                    _check(_identity(sealed) == _identity(image.lstat()))
                    _check(_measure(staged) == expected_sha256)
                    _check(_identity(sealed) == _identity(os.fstat(staged.fileno()))
                           and _identity(info) == _identity(source.lstat()))
            finally:
                # A failed detach keeps both the mount slot and the backing copy for reconciliation.
                if not os.path.lexists(directory / 'mount'):
                    if held and os.path.samestat(held, image.lstat()):
                        image.unlink()
                    directory.rmdir()
    except OSError:
        raise ValueError(_ERROR) from None


def _hdiutil(*args, timeout=300):
    try:
        process = subprocess.run(['/usr/bin/hdiutil', *args], check=True, capture_output=True,
                                 timeout=timeout, stdin=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin'})
        return process.stdout
    except (OSError, subprocess.SubprocessError):
        raise ValueError(_ERROR) from None


def inspect_final_members(source, final_sha256, workspace, approved_rows, metadata_pins, *,
                          build_sizes=None, image_tool=None, build_observer=None):
    """Return a measured member count after exact read-only mount, inspection and detach."""
    _check(build_sizes is None or metadata_pins is None)
    _check(build_observer is None or build_sizes is not None)
    tool = image_tool if image_tool is not None else _hdiutil
    with verified_image_input(source, final_sha256, workspace) as image:
        mount = image.parent / 'mount'
        mount.mkdir(mode=0o700)
        empty = mount.stat()
        try:
            raw = tool('attach', str(image), '-readonly', '-verify', '-mount', 'required',
                       '-mountpoint', str(mount), '-noautoopen', '-nobrowse', '-plist')
            try:
                entities = plistlib.loads(raw)['system-entities']
                mounted = [row for row in entities if 'mount-point' in row]
                _check(len(mounted) == 1 and mounted[0]['mount-point'] == str(mount))
                device = mounted[0]['dev-entry']
                _check(type(device) is str and re.fullmatch(r'/dev/disk[0-9]+(?:s[0-9]+)*', device))
            except (TypeError, KeyError, plistlib.InvalidFileException):
                raise ValueError(_ERROR) from None
            fd = os.open(mount, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                actual = os.fstat(fd)
                _check(actual.st_dev != empty.st_dev and actual.st_dev == os.stat(device).st_rdev
                       and os.fstatvfs(fd).f_flag & os.ST_RDONLY)
                if build_sizes is not None:
                    count = (verify_clean_build_members(fd, approved_rows, build_sizes) if build_observer is None else
                             verify_clean_build_members(fd, approved_rows, build_sizes, observe=build_observer))
                else:
                    count = verify_mounted_metadata_and_members(fd, approved_rows, metadata_pins)
                _check(os.path.samestat(actual, mount.lstat()))
            finally:
                os.close(fd)
        finally:
            # Only the slot created in our private directory is eligible for detach.
            if mount.lstat().st_dev != empty.st_dev:
                tool('detach', str(mount))
            _check(os.path.samestat(empty, mount.lstat()))
            mount.rmdir()
    return count


def _check_ditto_directory_time(archive, member, approved_ns):
    """Check ditto's Info-ZIP Unix time in both headers of the authenticated entry."""
    import struct
    from time import gmtime

    seconds = approved_ns // 1_000_000_000
    # ditto emits the original UTC seconds in UX and rounds DOS time in the UTC packing environment up to an even second.
    dos = gmtime(seconds + (seconds % 2))
    _check(member.is_dir() and member.date_time == dos[:6])

    def check_extra(extra, expected_size):
        # ditto stores access then modification time, plus uid/gid in the local header.
        found = False
        while extra:
            _check(len(extra) >= 4)
            tag, size = struct.unpack_from('<HH', extra)
            _check(size <= len(extra) - 4)
            data, extra = extra[4:4+size], extra[4+size:]
            if tag == 0x0001:  # ZIP64 can carry a large central-directory offset.
                continue
            _check(tag == 0x5855 and not found and size == expected_size)
            _check(int.from_bytes(data[4:8], 'little') == seconds)
            found = True
        _check(found)

    check_extra(member.extra, 8)
    # ZipInfo exposes the central header. Bind the local header used by extractors too.
    stream = archive.fp
    stream.seek(member.header_offset)
    header = stream.read(30)
    _check(len(header) == 30 and header[:4] == b'PK\x03\x04')
    clock, date = struct.unpack_from('<HH', header, 10)
    _check(clock == (dos.tm_hour << 11 | dos.tm_min << 5 | dos.tm_sec // 2)
           and date == ((dos.tm_year - 1980) << 9 | dos.tm_mon << 5 | dos.tm_mday))
    name_size, extra_size = struct.unpack_from('<HH', header, 26)
    name = stream.read(name_size)
    _check(name == member.orig_filename.encode('utf-8' if member.flag_bits & 0x800 else 'cp437'))
    check_extra(stream.read(extra_size), 12)


def _inspect_outer_members(source, digest, workspace, files, metadata, *, opened, zip_parent_times):
    import struct
    import zipfile
    # The raw container and the ditto readback are both bound to the retained, signed candidate.
    with verified_image_input(source,digest,workspace) as held:
        try:
            with zipfile.ZipFile(held) as archive:
                seen = set()
                pending_times = dict(zip_parent_times)
                for member in archive.infolist():
                    name = member.orig_filename
                    _check(name == member.filename)
                    if member.is_dir():
                        name = name[:-1]
                    _check(name not in seen)
                    seen.add(name)
                    relative = '.' if name == opened.name else name.removeprefix(opened.name+'/')
                    if relative in pending_times:
                        _check(name == opened.name or name.startswith(opened.name+'/'))
                        _check_ditto_directory_time(archive, member, pending_times.pop(relative))
                    if name == opened.name:
                        _check(member.is_dir())
                        continue
                    prefix = opened.name+'/'
                    _check(name.startswith(prefix) and name[len(prefix):] in files)
                    kind = files[name[len(prefix):]][0]
                    _check(member.is_dir() == (kind == 'directory'))
                _check(not pending_times)
                _check(all(opened.name+'/'+key in seen for key,row in files.items() if row[0]!='directory'))
        except (zipfile.BadZipFile, struct.error, EOFError, UnicodeError):
            raise ValueError(_ERROR) from None
        fd = os.open(opened,os.O_RDONLY|os.O_NOFOLLOW|os.O_DIRECTORY)
        try:
            count = verify_mounted_metadata_and_members(fd,files,metadata)
            _check(os.path.samestat(os.fstat(fd),opened.lstat()))
            return count
        finally:
            os.close(fd)


def _outer_policy(workspace, pin):
    return _role_policy(workspace,pin,'outer')


def _role_policy(workspace, pin, scope):
    from installer_public_provenance import read_approved_lists
    from installer_release_freeze import read_input
    from installer_runtime_contents import decode_canonical
    from rollback_kit import encoded

    limit = 64*1024*1024
    raw = read_input(workspace/(scope+'-role-policy.json'),limit)
    _check(sha256(raw).hexdigest()==pin)
    policy = decode_canonical(raw,limit)
    inputs = {}
    remaining = limit-len(raw)
    for ref in policy['inputSHA256s']:
        _check(type(ref) is str and re.fullmatch('[a-f0-9]{64}',ref) and ref not in inputs)
        data = read_input(workspace/'role-inputs'/(ref+'.json'),remaining)
        inputs[ref] = data
        remaining -= len(data)
    files, metadata, *_ = read_approved_lists(raw,pin,policy['imageSHA256'],inputs,inspection=True,build=True)
    fields = decode_canonical(read_input(workspace/(scope+'-role-metadata.json'),limit),limit)
    _check(type(fields) is dict and fields.keys()==metadata.keys())
    for name,value in fields.items():
        _check(type(value) is list and len(value)==7 and sha256(encoded(value)).hexdigest()==metadata[name]
               and type(value[4]) is int and value[4]>=0 and value[3]==0 and value[5] is None and type(value[6]) is list)
    return policy, inputs, files, fields


def _image_policy(workspace,pin):
    policy,inputs,files,fields=_role_policy(workspace,pin,'image')
    # v2 represents the volume root separately by rootMetadataSHA256.
    # Its fixed image role and the outer stapler ticket are Apple signing metadata.
    ticket='Install zeroOS.app/Contents/CodeResources'
    ticket_roles=[]
    for raw in inputs.values():
        group=json.loads(raw)
        ticket_roles.extend((group['kind'],row['type']) for row in group['mounted'] if row['path']==ticket)
    _check(ticket_roles==[('apple-signing-metadata','binary')] and fields['.'][0]==0o755)
    return policy,inputs,files,fields


def _project_image_groups(groups, expected, measured):
    """Use only the authenticated policy's role; preserve all nested archive rows and metadata."""
    from rollback_kit import encoded
    _check(measured.keys()==expected.keys())
    projected = {}
    for raw in groups.values():
        group = json.loads(raw)
        for row in group['mounted']:
            name = row['path']
            kind,mode,digest = measured[name]
            _check((kind,mode)==expected[name][:2])
            if digest!=expected[name][2]:
                _check(_sitting_made_file(group['kind'],kind,row['type']))
                row['sha256'] = digest
        data = encoded(group)
        projected[sha256(data).hexdigest()] = data
    return projected


def _sitting_made_file(role,kind,policy_type):
    return kind=='file' and policy_type!='zip' and role in ('signed-code','apple-signing-metadata','generated-release-data')


def _approved_image_rows(workspace,inputs):
    from installer_release_freeze import expected_members,read_input
    from installer_runtime_contents import decode_canonical
    from installer_signing_inventory import _entries
    limit=64*1024*1024
    _,groups,files,fields=_image_policy(workspace,inputs['imageRolePolicySha256'])
    raw=read_input(Path(inputs['imageInventory']),limit)
    _check(sha256(raw).hexdigest()==inputs['imageInventorySha256'])
    rows=decode_canonical(raw,limit)
    checked=_entries(rows)
    _check(fields['.'][0]==checked['.']['mode'])
    _project_image_groups(groups,files,expected_members(rows))
    return checked,groups


def preflight_image_policy(workspace,inputs):
    _approved_image_rows(workspace,inputs)


def journal_image_inventory(workspace,inputs,rows,stage_pin,qualified,proof_pin,ai_installed_digest):
    from installer_image_build_inventory import load_inventory
    from installer_signing_inventory import _entries
    from rollback_kit import encoded
    raw = encoded(rows)
    _check(sha256(raw).hexdigest()==stage_pin)
    approved,groups = _approved_image_rows(workspace,inputs)
    measured = _entries(rows)
    _check(approved.keys()==measured.keys())
    flexible = set()
    for data in groups.values():
        group = json.loads(data)
        for row in group['mounted']:
            name = row['path']
            if _sitting_made_file(group['kind'],approved[name]['type'],row['type']):
                flexible.add(name)
    for name,row in measured.items():
        expected = approved[name]
        if name in flexible and row.get('sha256')!=expected['sha256']:
            expected = {**expected,'sha256':row.get('sha256'),'bytes':row['bytes']}
        _check(row==expected)
    return load_inventory(raw,stage_pin,qualified_inventory=qualified,qualified_inventory_sha256=proof_pin,
                          release_id=inputs['releaseProfile']['releaseID'], ai_installed_digest=ai_installed_digest)


def _outer_projection(workspace, pin, outer, *, preparing, zip_parent_times=None):
    from installer_checkpoint_walk import _Native
    from installer_release_members import verify_observed_members
    from installer_release_freeze import expected_members
    from rollback_kit import encoded, inventory
    policy, inputs, expected, fields = _outer_policy(workspace,pin)
    if zip_parent_times is not None:
        _check(not preparing and not zip_parent_times)
        for name, row in expected.items():
            if row[0] == 'link':
                parent = name.rpartition('/')[0] or '.'
                zip_parent_times[parent] = fields[parent][4]
    measured = expected_members(inventory(outer))
    _check(measured.keys()==expected.keys())
    native = _Native()
    metadata = {}
    def check_fields(name, fd, info):
        actual = native.metadata(fd,info)
        baseline = fields[name][:]
        # ditto regenerates the enclosing root and symlink mtimes on extraction.
        if (preparing or name=='.' or measured[name][0]=='link'
                or (zip_parent_times is not None and name in zip_parent_times)):
            baseline[4] = actual[4]
        else:
            baseline[4] = (baseline[4]//1000000000)*1000000000
        _check(encoded(actual)==encoded(baseline))
        metadata[name] = sha256(encoded(actual)).hexdigest()
    fd=os.open(outer,os.O_DIRECTORY|os.O_NOFOLLOW|os.O_RDONLY)
    try:
        verify_observed_members(fd,measured,check_fields)
    finally:
        os.close(fd)
    projected = {}
    for raw in inputs.values():
        group=json.loads(raw)
        for row in group['mounted']:
            name=row['path']
            kind,mode,digest=measured[name]
            _check((kind,mode)==expected[name][:2])
            if digest!=expected[name][2]:
                _check(_sitting_made_file(group['kind'],kind,row['type']))
            row.update(sha256=digest,metadataSHA256=metadata[name])
        data=encoded(group)
        projected[sha256(data).hexdigest()]=data
    if preparing:
        # Only the private, already-sealed copy is packed. Give ditto the reviewed timestamps.
        for name,values in fields.items():
            stamp=values[4]
            os.utime(outer/name,ns=(stamp,stamp),follow_symlinks=False)
    return policy,projected,metadata['.']


def verify_outer_archive(source, digest, workspace, opened, pin):
    """Stage 7 readback of the retained outer ZIP without a content scan (205 X22, Owner L226).

    The opened tree must match the approved outer roles and native metadata, and the ZIP must hold exactly
    those entries, with ditto's approved directory times, all bound to the retained submission digest.
    """
    zip_parent_times = {}
    _, inputs, root_meta = _outer_projection(workspace,pin,opened,preparing=False,zip_parent_times=zip_parent_times)
    files, metadata = {}, {'.': root_meta}
    for raw in inputs.values():
        for row in json.loads(raw)['mounted']:
            name = row['path']
            _check(name not in files and row['type'] in ('directory', 'text', 'binary', 'link', 'zip'))
            files[name] = ('file' if row['type'] in ('text', 'binary', 'zip') else row['type'], row['mode'], row['sha256'])
            metadata[name] = row['metadataSHA256']
    return _inspect_outer_members(source,digest,workspace,files,metadata,opened=opened,zip_parent_times=zip_parent_times)
