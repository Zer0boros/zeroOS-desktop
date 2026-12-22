"""Strict, offline Security.framework observation of a held arm64 helper."""
import ctypes
import os
import stat
from contextlib import ExitStack
from hashlib import sha256

import key_helper_pin as helper
from installer_maintenance_peer import _function, _PATH, _PTR, _INDEX, _STATUS, _UINT


_OUT = ctypes.POINTER(_PTR)
_UTF8 = 0x08000100
_STRICT = (1 << 0) | (1 << 4) | (1 << 29)  # all architectures, strict, no network
_SIGNING_AND_REQUIREMENTS = (1 << 1) | (1 << 2)
_REQUIREMENT_FAILED = -67050


class ObservationError(ValueError):
    pass


class _Frameworks:
    def __init__(self, stack):
        self.cf = ctypes.CDLL(_PATH.format('CoreFoundation'))
        self.sec = ctypes.CDLL(_PATH.format('Security'))
        self.stack = stack
        self.release = _function(self.cf, 'CFRelease', None, _PTR)
        self.type_id = _function(self.cf, 'CFGetTypeID', ctypes.c_ulong, _PTR)
        self.equal = _function(self.cf, 'CFEqual', ctypes.c_bool, _PTR, _PTR)
        self.get = _function(self.cf, 'CFDictionaryGetValue', _PTR, _PTR, _PTR)

    def own(self, ref):
        if not ref:
            raise ObservationError('Missing signature information.')
        self.stack.callback(self.release, ref)
        return ref

    def string(self, value):
        create = _function(self.cf, 'CFStringCreateWithCString', _PTR, _PTR, ctypes.c_char_p, _UINT)
        return self.own(create(None, value.encode('ascii'), _UTF8))

    def output(self, lib, name, args, *values):
        func = _function(lib, name, _STATUS, *args, _OUT)
        result = _PTR()
        if func(*values, ctypes.byref(result)) != 0:
            raise ObservationError('Signature information is unavailable.')
        return self.own(result)

    def requirement(self, value):
        return self.output(self.sec, 'SecRequirementCreateWithString', (_PTR, _UINT), self.string(value), 0)

    def requirement_bytes(self, requirement):
        data = self.output(self.sec, 'SecRequirementCopyData', (_PTR, _UINT), requirement, 0)
        return self.bytes(data, 16384)

    def bytes(self, ref, limit):
        if self.type_id(ref) != _function(self.cf, 'CFDataGetTypeID', ctypes.c_ulong)():
            raise ObservationError('Invalid signature data.')
        count = _function(self.cf, 'CFDataGetLength', _INDEX, _PTR)(ref)
        if not 0 < count <= limit:
            raise ObservationError('Invalid signature data length.')
        address = _function(self.cf, 'CFDataGetBytePtr', _PTR, _PTR)(ref)
        if not address:
            raise ObservationError('Missing signature data.')
        return ctypes.string_at(address, count)

    def value(self, info, key):
        ref = self.get(info, _PTR.in_dll(self.sec, key))
        if not ref:
            raise ObservationError('Missing signed property.')
        return ref

    def inspect(self, fd, requirement):
        alias = f'/dev/fd/{fd}'.encode('ascii')
        create_url = _function(self.cf, 'CFURLCreateFromFileSystemRepresentation', _PTR, _PTR,
                               ctypes.c_char_p, _INDEX, ctypes.c_bool)
        url = self.own(create_url(None, alias, len(alias), False))
        arch_key = _PTR.in_dll(self.sec, 'kSecCodeAttributeArchitecture')
        arch = _PTR(self.string('arm64'))
        create_attributes = _function(self.cf, 'CFDictionaryCreate', _PTR, _PTR, _OUT, _OUT, _INDEX, _PTR, _PTR)
        attributes = self.own(create_attributes(None, ctypes.byref(arch_key), ctypes.byref(arch), 1, None, None))
        disk = self.output(self.sec, 'SecStaticCodeCreateWithPathAndAttributes', (_PTR, _UINT, _PTR),
                           url, 0, attributes)
        check = _function(self.sec, 'SecStaticCodeCheckValidity', _STATUS, _PTR, _UINT, _PTR)
        if check(disk, _STRICT, None) != 0:
            raise ObservationError('Invalid helper signature.')
        status = check(disk, _STRICT, self.requirement(requirement))
        if status not in (0, _REQUIREMENT_FAILED):
            raise ObservationError('Helper signature validation failed.')
        info = self.output(self.sec, 'SecCodeCopySigningInformation', (_PTR, _UINT),
                           disk, _SIGNING_AND_REQUIREMENTS)
        main = self.value(info, 'kSecCodeInfoMainExecutable')
        if self.type_id(main) != _function(self.cf, 'CFURLGetTypeID', ctypes.c_ulong)():
            raise ObservationError('Invalid executable URL.')
        path = ctypes.create_string_buffer(1024)
        get_path = _function(self.cf, 'CFURLGetFileSystemRepresentation', ctypes.c_bool,
                             _PTR, ctypes.c_bool, ctypes.c_void_p, _INDEX)
        if not get_path(main, True, path, len(path)) or path.value != alias:
            raise ObservationError('Signature did not identify the held executable.')
        observed = os.open(path.value, os.O_RDONLY | os.O_CLOEXEC)
        try:
            if not os.path.samestat(os.fstat(fd), os.fstat(observed)):
                raise ObservationError('Helper identity differs.')
        finally:
            os.close(observed)
        identifier = self.value(info, 'kSecCodeInfoIdentifier')
        if not self.equal(identifier, self.string(helper.IDENTIFIER)):
            raise ObservationError('Wrong helper identifier.')
        sealed = self.value(info, 'kSecCodeInfoDesignatedRequirement')
        implicit = self.value(info, 'kSecCodeInfoImplicitDesignatedRequirement')
        if sealed == implicit or self.type_id(sealed) != _function(self.sec, 'SecRequirementGetTypeID', ctypes.c_ulong)():
            raise ObservationError('Missing explicit designated requirement.')
        cdhash = self.bytes(self.value(info, 'kSecCodeInfoUnique'), 20)
        if len(cdhash) != 20:
            raise ObservationError('Invalid code directory hash.')
        return self.requirement_bytes(sealed), status == 0, cdhash.hex()


def compile_requirement(text):
    with ExitStack() as held:
        native = _Frameworks(held)
        return native.requirement_bytes(native.requirement(text))


def held_signature(fd, requirement):
    before = os.fstat(fd)
    if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= helper.MAX_HELPER:
        raise ObservationError('Invalid helper executable.')
    with ExitStack() as held:
        sealed, accepted, cdhash = _Frameworks(held).inspect(fd, requirement)
    raw = os.pread(fd, before.st_size + 1, 0)
    after = os.fstat(fd)
    if len(raw) != before.st_size or before.st_ctime_ns != after.st_ctime_ns:
        raise ObservationError('Helper changed during signature inspection.')
    facts = helper.code_signature(raw)
    if facts['identifier'] != helper.IDENTIFIER or facts['cdhash'] != cdhash:
        raise ObservationError('Helper code directory differs from the verified signature.')
    return sealed, accepted, sha256(raw).hexdigest(), cdhash
