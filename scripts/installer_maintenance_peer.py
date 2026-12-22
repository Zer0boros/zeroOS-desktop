"""Mac dynamic signature check for an exact maintenance Unix-socket peer."""
import ctypes
import hmac
import re
import sys


_PATH = '/System/Library/Frameworks/{0}.framework/{0}'
_HASH = re.compile(r'[0-9a-f]{40}\Z')
_PTR = ctypes.c_void_p
_UINT = ctypes.c_uint32
_INDEX = ctypes.c_long
_STATUS = ctypes.c_int32


def _function(lib, name, result, *args):
    func = getattr(lib, name)
    func.restype = result
    func.argtypes = list(args)
    return func


def _validated_hash(cf, sec, code, hardened):
    valid = _function(sec, 'SecCodeCheckValidity', _STATUS, _PTR, _UINT, _PTR)
    info = _function(sec, 'SecCodeCopySigningInformation', _STATUS, _PTR, _UINT, ctypes.POINTER(_PTR))
    get = _function(cf, 'CFDictionaryGetValue', _PTR, _PTR, _PTR)
    length = _function(cf, 'CFDataGetLength', _INDEX, _PTR)
    data_pointer = _function(cf, 'CFDataGetBytePtr', _PTR, _PTR)
    type_id = _function(cf, 'CFGetTypeID', ctypes.c_ulong, _PTR)
    data_type = _function(cf, 'CFDataGetTypeID', ctypes.c_ulong)
    release = _function(cf, 'CFRelease', None, _PTR)
    signing = _PTR()
    try:
        if valid(code, 1 << 4, None) != 0 or info(code, 1 << 3, ctypes.byref(signing)) != 0 or not signing:
            return None
        unique = get(signing, _PTR.in_dll(sec, 'kSecCodeInfoUnique'))
        if not unique or type_id(unique) != data_type() or length(unique) != 20:
            return None
        if hardened:
            flags = get(signing, _PTR.in_dll(sec, 'kSecCodeInfoFlags'))
            number_type = _function(cf, 'CFNumberGetTypeID', ctypes.c_ulong)
            number_value = _function(cf, 'CFNumberGetValue', ctypes.c_ubyte, _PTR, _INDEX, _PTR)
            observed = ctypes.c_int64()
            if (not flags or type_id(flags) != number_type()
                    or not number_value(flags, 4, ctypes.byref(observed)) or not observed.value & 0x10000):
                return None
        return ctypes.string_at(data_pointer(unique), 20)
    finally:
        if signing:
            release(signing)


def self_cdhash(*, hardened=False):
    """Identify the live installer code without trusting a pathname or manifest."""
    cf = ctypes.CDLL(_PATH.format('CoreFoundation'))
    sec = ctypes.CDLL(_PATH.format('Security'))
    copy_self = _function(sec, 'SecCodeCopySelf', _STATUS, _UINT, ctypes.POINTER(_PTR))
    release = _function(cf, 'CFRelease', None, _PTR)
    code = _PTR()
    try:
        if copy_self(0, ctypes.byref(code)) == 0 and code:
            digest = _validated_hash(cf, sec, code, hardened)
            if digest is not None:
                return digest.hex()
        raise ValueError('The running provisioning verifier code could not be verified.')
    finally:
        if code:
            release(code)


def peer_cdhash(expected_cdhash, *, hardened=False):
    """Require a currently valid live signature and its independently pinned CDHash."""
    if sys.platform != 'darwin' or not isinstance(expected_cdhash, str) or not _HASH.fullmatch(expected_cdhash):
        raise ValueError('A Mac maintenance signer fingerprint is required.')
    cf = ctypes.CDLL(_PATH.format('CoreFoundation'))
    sec = ctypes.CDLL(_PATH.format('Security'))
    create = _function(cf, 'CFDataCreate', _PTR, _PTR, _PTR, _INDEX)
    dictionary = _function(cf, 'CFDictionaryCreate', _PTR, _PTR, _PTR, _PTR, _INDEX, _PTR, _PTR)
    release = _function(cf, 'CFRelease', None, _PTR)
    copy_guest = _function(sec, 'SecCodeCopyGuestWithAttributes', _STATUS, _PTR, _PTR, _UINT, ctypes.POINTER(_PTR))
    audit_key = _PTR.in_dll(sec, 'kSecGuestAttributeAudit')
    expected = bytes.fromhex(expected_cdhash)

    def verify(_connection, peer):
        if type(peer.audit) is not bytes or len(peer.audit) != 32:
            return False
        token = ctypes.create_string_buffer(peer.audit)
        audit_data = create(None, ctypes.cast(token, _PTR), len(peer.audit))
        if not audit_data:
            return False
        attributes, code = None, _PTR()
        try:
            attributes = dictionary(None, ctypes.byref(audit_key), ctypes.byref(_PTR(audit_data)), 1, None, None)
            if not attributes or copy_guest(None, attributes, 0, ctypes.byref(code)) != 0 or not code:
                return False
            digest = _validated_hash(cf, sec, code, hardened)
            return digest is not None and hmac.compare_digest(digest, expected)
        finally:
            for pointer in (code, attributes, audit_data):
                if pointer:
                    release(pointer)

    return verify
