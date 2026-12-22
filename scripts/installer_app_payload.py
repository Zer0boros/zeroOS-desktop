"""Stable app content binding across the reviewed local signing transformation."""
from hashlib import sha256
from pathlib import Path
import plistlib
import struct

from installer_launcher_handoff import immutable_input
from rollback_kit import inventory, inventory_digest


APPS = ('zeroOS.app', 'ZER0.app')
_GENERATED = {'Contents/Resources/zeroos-controller.json', 'Contents/Resources/zeroos-cutover.json'}
_CODE_RESOURCES = 'Contents/_CodeSignature/CodeResources'
_ARM64_PAGE = 16384


def _round_page(size):
    return (size + _ARM64_PAGE - 1) // _ARM64_PAGE * _ARM64_PAGE


def _verify_signature_capabilities(blob, app):
    from local_signing import CS_RUNTIME, ZER0_ENTITLEMENTS
    if len(blob) < 12:
        raise ValueError('The signed app capabilities could not be read.')
    magic, length, count = struct.unpack_from('>3I', blob)
    zer0 = app == 'ZER0.app'
    expected = {0, 2, 65536, 5, 7} if zer0 else {0, 2, 65536}
    end = 12 + 8*count
    if magic != 0xfade0cc0 or count != len(expected) or not end <= length <= len(blob):
        raise ValueError('The signed app capabilities could not be read.')
    members, ranges = {}, []
    for index in range(count):
        slot, start = struct.unpack_from('>2I', blob, 12 + 8*index)
        if slot not in expected or slot in members or not end <= start <= length-8:
            raise ValueError('The signed app capabilities could not be read.')
        kind, size = struct.unpack_from('>2I', blob, start)
        if not 8 <= size <= length-start:
            raise ValueError('The signed app capabilities could not be read.')
        members[slot] = (kind, blob[start:start+size])
        ranges.append((start, start+size))
    ranges.sort()
    if (any(left[1] > right[0] for left, right in zip(ranges, ranges[1:]))
            or members[2][0] != 0xfade0c01 or members[65536][0] != 0xfade0b01):
        raise ValueError('The signed app capabilities could not be read.')
    kind, directory = members[0]
    if (kind != 0xfade0c02 or len(directory) < 38 or directory[37] != 2
            or struct.unpack_from('>I', directory, 12)[0] != (CS_RUNTIME if zer0 else 0)):
        raise ValueError('The signed app capabilities differ from the authorized app pair.')
    if zer0:
        xml_kind, xml = members[5]
        der_kind, der = members[7]
        # Apple DER dictionary with exactly one key and the Boolean true.
        microphone = bytes.fromhex('7031020101b02c302a0c25') + next(iter(ZER0_ENTITLEMENTS)).encode('ascii') + b'\x01\x01\xff'
        if (xml_kind != 0xfade7171 or der_kind != 0xfade7172 or der[8:] != microphone
                or plistlib.dumps(plistlib.loads(xml[8:])) != plistlib.dumps(ZER0_ENTITLEMENTS)):
            raise ValueError('The signed app capabilities differ from the authorized app pair.')


def executable_payload(raw, *, signed_app=None):
    """Keep all thin arm64 executable bytes except the validated signing envelope."""
    def refuse():
        raise ValueError('The app executable has an unsupported signing layout.')

    if len(raw) < 32:
        refuse()
    magic, cpu, _, kind, count, length = struct.unpack_from('<6I', raw)
    limit = 32 + length
    if (magic, cpu, kind) != (0xfeedfacf, 0x0100000c, 2) or not 1 <= count <= 256 or limit > len(raw):
        refuse()
    offset, signature, linkedit, segments = 32, None, None, []
    for index in range(count):
        if offset + 8 > limit:
            refuse()
        command, size = struct.unpack_from('<2I', raw, offset)
        if size < 8 or size % 8 or offset + size > limit:
            refuse()
        if command == 0x1d:
            if index != count - 1 or size != 16:
                refuse()
            signature = (offset, *struct.unpack_from('<2I', raw, offset + 8))
        if command == 0x19:
            if size < 72:
                refuse()
            name = raw[offset + 8:offset + 24]
            memory, start, size_on_disk = struct.unpack_from('<3Q', raw, offset + 32)
            if name == b'__LINKEDIT'.ljust(16, b'\0'):
                if linkedit is not None or size != 72 or struct.unpack_from('<I',raw,offset + 64)[0]:
                    refuse()
                linkedit = (offset, memory, start, size_on_disk)
            else:
                segments.append((start, size_on_disk))
        offset += size
    if offset != limit or signature is None or linkedit is None:
        refuse()
    command, start, size = signature
    section, memory, link_start, link_size = linkedit
    if (not limit <= link_start <= start or start % 16 or not size or start + size != len(raw)
            or link_start + link_size != len(raw) or memory != _round_page(link_size)
            or any(segment + n > link_start for segment, n in segments if n)):
        refuse()
    if signed_app is not None:
        _verify_signature_capabilities(raw[start:], signed_app)
    normalized = bytearray(raw[:start])
    unsigned_size = start - link_start
    struct.pack_into('<Q', normalized, section + 32, _round_page(unsigned_size))
    struct.pack_into('<Q', normalized, section + 48, unsigned_size)
    struct.pack_into('<I', normalized, command + 12, 0)
    return bytes(normalized)


def _check_row(row, content):
    if row['type'] != 'file' or row['bytes'] != len(content) or row['sha256'] != sha256(content).hexdigest():
        raise ValueError('The app changed after its verified package inventory was read.')


def apps_payload_sha256(parent, *, verified_apps=None, generated=None):
    parent = Path(parent).absolute()
    normalized = []
    for app in APPS:
        root = parent/app
        entries = inventory(root) if verified_apps is None else verified_apps[app]
        if app == 'zeroOS.app' and generated is not None and not _GENERATED <= {row['path'] for row in entries}:
            raise ValueError('The package is missing its signed controller bindings.')
        for row in entries:
            relative = row['path']
            if row['type'] == 'symlink':
                raise ValueError('The authorized app pair contains an unsupported link.')
            if app == 'zeroOS.app' and relative in _GENERATED:
                if generated is not None:
                    _check_row(row, generated[relative])
                continue
            if relative == _CODE_RESOURCES:
                if row['type'] != 'file' or row['mode'] & 0o022:
                    raise ValueError('The signed app resource envelope is unavailable.')
                row = {**row, 'sha256': None, 'bytes': 0}
            elif relative == 'Contents/Info.plist':
                raw = immutable_input(root/relative, limit=65536)
                _check_row(row, raw)
                value = plistlib.loads(raw)
                if not isinstance(value, dict) or plistlib.dumps(value) != raw or 'CFBundleIdentifier' not in value:
                    raise ValueError('The authorized app has an unsupported property list.')
                del value['CFBundleIdentifier']
                content = plistlib.dumps(value)
                row = {**row, 'sha256': sha256(content).hexdigest(), 'bytes': len(content)}
            elif relative == 'Contents/MacOS/'+Path(app).stem:
                raw = immutable_input(root/relative, limit=32*1024*1024)
                _check_row(row, raw)
                content = executable_payload(raw, signed_app=app if verified_apps is not None else None)
                row = {**row, 'sha256': sha256(content).hexdigest(), 'bytes': len(content)}
            normalized.append({'app': app, **row})
    return inventory_digest(normalized)
