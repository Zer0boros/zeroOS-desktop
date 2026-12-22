"""Verify bounded macOS provisioning profile bytes without importing certificates."""
from contextlib import ExitStack
import ctypes as c
from hashlib import sha256
import os
import socket
import stat
import struct
import sys
from time import monotonic


MAX_PROFILE = 1024 * 1024
VERIFY_PROFILE = '--verify-provisioning-profile'
VERIFY_TIMEOUT = 30
READY = b'R'
REQUEST = b'Q'
ACK = b'A'
REF = c.c_void_p
STATUS = c.c_int32
BOOLEAN = c.c_ubyte
SIZE = c.c_size_t
SIGNED_VALID = 1  # kCMSSignerValid


def _bind(library, name, result, *arguments):
    function = getattr(library, name)
    function.argtypes = arguments
    function.restype = result
    return function


def _checked(status):
    if status != 0:
        raise ValueError('The Apple provisioning profile could not be verified.')


def read_profile(path):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    stable_fields = ('st_dev','st_ino','st_mode','st_uid','st_nlink','st_size','st_ctime_ns')
    with os.fdopen(os.open(path, flags), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_PROFILE
                or info.st_uid not in (0,os.getuid()) or info.st_nlink != 1 or info.st_mode & 0o022):
            raise ValueError('The Apple provisioning profile file is invalid.')
        raw = stream.read(MAX_PROFILE + 1)
        after = os.fstat(stream.fileno())
        named = os.lstat(path)
        if (len(raw) != info.st_size or any(getattr(info,key) != getattr(after,key)
                or getattr(info,key) != getattr(named,key) for key in stable_fields)):
            raise ValueError('The Apple provisioning profile file changed.')
        return raw


def decode(raw):
    security = c.CDLL('/System/Library/Frameworks/Security.framework/Security')
    foundation = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    ptr = c.POINTER
    release = _bind(foundation, 'CFRelease', None, REF)
    create = _bind(security, 'CMSDecoderCreate', STATUS, ptr(REF))
    update = _bind(security, 'CMSDecoderUpdateMessage', STATUS, REF, REF, SIZE)
    finalize = _bind(security, 'CMSDecoderFinalizeMessage', STATUS, REF)
    count = _bind(security, 'CMSDecoderGetNumSigners', STATUS, REF, ptr(SIZE))
    encrypted = _bind(security, 'CMSDecoderIsContentEncrypted', STATUS, REF, ptr(BOOLEAN))
    signer = _bind(security, 'CMSDecoderCopySignerStatus', STATUS,
                   REF, SIZE, REF, BOOLEAN, ptr(c.c_uint32), ptr(REF), ptr(STATUS))
    make_policy = _bind(security, 'SecPolicyCreateWithProperties', REF, REF, REF)
    policy_properties = _bind(security, 'SecPolicyCopyProperties', REF, REF)
    dict_get = _bind(foundation, 'CFDictionaryGetValue', REF, REF, REF)
    equal = _bind(foundation, 'CFEqual', BOOLEAN, REF, REF)
    set_network = _bind(security, 'SecTrustSetNetworkFetchAllowed', STATUS, REF, BOOLEAN)
    evaluate = _bind(security, 'SecTrustEvaluateWithError', BOOLEAN, REF, ptr(REF))
    content = _bind(security, 'CMSDecoderCopyContent', STATUS, REF, ptr(REF))
    byte_count = _bind(foundation, 'CFDataGetLength', c.c_long, REF)
    byte_pointer = _bind(foundation, 'CFDataGetBytePtr', REF, REF)

    # Apple exports this policy identifier as SPI. Require that exact policy.
    policy_id = REF.in_dll(security, 'kSecPolicyAppleOSXProvisioningProfileSigning')
    oid_key = REF.in_dll(security, 'kSecPolicyOid')
    if not policy_id or not oid_key:
        raise ValueError('The macOS provisioning profile policy is unavailable.')
    with ExitStack() as owned:
        def retain(reference):
            if not reference:
                raise ValueError('The Apple provisioning profile could not be verified.')
            owned.callback(release, reference)
            return reference

        decoder = REF()
        _checked(create(c.byref(decoder)))
        retain(decoder)
        buffer = c.create_string_buffer(raw)
        _checked(update(decoder, buffer, len(raw)))
        _checked(finalize(decoder))
        signers = SIZE()
        is_encrypted = BOOLEAN()
        _checked(count(decoder, c.byref(signers)))
        _checked(encrypted(decoder, c.byref(is_encrypted)))
        if signers.value != 1 or is_encrypted.value:
            raise ValueError('Expected one signer and unencrypted profile content.')

        policy = retain(make_policy(policy_id, None))
        properties = retain(policy_properties(policy))
        actual_id = dict_get(properties, oid_key)
        if not actual_id or not equal(actual_id, policy_id):
            raise ValueError('The macOS provisioning profile policy did not match.')
        signer_status = c.c_uint32()
        trust = REF()
        result = signer(decoder, 0, policy, False, c.byref(signer_status), c.byref(trust), None)
        if trust:
            retain(trust)
        _checked(result)
        if signer_status.value != SIGNED_VALID or not trust:
            raise ValueError('The Apple provisioning profile signature is invalid.')
        _checked(set_network(trust, False))
        if not evaluate(trust, None):
            raise ValueError('The Apple provisioning profile signer is not trusted.')

        data = REF()
        _checked(content(decoder, c.byref(data)))
        retain(data)
        size = byte_count(data)
        value = byte_pointer(data)
        if not value or not 0 < size <= MAX_PROFILE:
            raise ValueError('The Apple provisioning profile content is invalid.')
        return c.string_at(value, size)


def _verify_worker_sandbox():
    check = _bind(c.CDLL(None), 'sandbox_check', STATUS, c.c_int, c.c_char_p, c.c_int)
    # These denials apply to the actual subprocess, including direct mode calls.
    operations = (b'network-outbound',b'network-bind',b'process-fork',b'file-write-data')
    if any(check(os.getpid(), operation, 0) != 1 for operation in operations):
        raise ValueError('The offline provisioning verifier sandbox is required.')


def receive(connection, size, deadline):
    data = bytearray()
    while len(data) < size:
        set_deadline(connection, deadline)
        block = connection.recv(size-len(data))
        if not block:
            raise ValueError('Incomplete provisioning verifier exchange.')
        data.extend(block)
    return bytes(data)


def set_deadline(connection, deadline):
    remaining = deadline-monotonic()
    if remaining <= 0:
        raise ValueError('The offline provisioning verifier timed out.')
    connection.settimeout(remaining)


def frame(data):
    if not 0 < len(data) <= MAX_PROFILE:
        raise ValueError('Invalid provisioning verifier payload size.')
    return struct.pack('!I',len(data))+data


def receive_frame(connection, deadline, *, refusal_allowed=False):
    size, = struct.unpack('!I',receive(connection,4,deadline))
    if size == 0 and refusal_allowed:
        return None
    if not 0 < size <= MAX_PROFILE:
        raise ValueError('Invalid provisioning verifier payload size.')
    return receive(connection,size,deadline)


def serve_profile():
    try:
        _verify_worker_sandbox()
        deadline = monotonic()+VERIFY_TIMEOUT
        with socket.socket(fileno=0) as connection:
            if connection.family != socket.AF_UNIX or connection.type != socket.SOCK_STREAM:
                raise ValueError('The provisioning verifier needs its inherited local stream.')
            set_deadline(connection,deadline)
            connection.sendall(READY)
            if receive(connection,1,deadline) != REQUEST:
                raise ValueError('The provisioning verifier did not receive a request.')
            if __file__.startswith('/embedded/scripts/'):
                # The sealed worker carries the issuer signature. Prove that
                # only another live instance of that exact code supplied input.
                from installer_maintenance_peer import peer_cdhash, self_cdhash
                from installer_maintenance_transport import _check_peer, inspect_process
                parent = inspect_process(os.getppid())
                if parent.executable != sys.executable:
                    raise ValueError('The provisioning verifier requires its sealed parent.')
                _check_peer(connection,parent,peer_cdhash(self_cdhash(hardened=True),hardened=True))
            raw = receive_frame(connection,deadline)
            try:
                response = frame(decode(raw))
            except (OSError,ValueError,AttributeError):
                # A bound refusal distinguishes Apple rejecting the bytes from
                # the parent failing to establish or retire the worker.
                response = struct.pack('!I',0)
            set_deadline(connection,deadline)
            connection.sendall(sha256(raw).digest()+response)
            if receive(connection,1,deadline) != ACK:
                raise ValueError('The provisioning verifier did not receive its acknowledgement.')
            set_deadline(connection,deadline)
            if connection.recv(1):
                raise ValueError('Unexpected data after the provisioning verifier acknowledgement.')
        return 0
    except (OSError,ValueError,AttributeError):
        return 1


if __name__ == '__main__':
    if sys.argv[1:] == [VERIFY_PROFILE]:
        sys.exit(serve_profile())
    try:
        raw = read_profile(sys.argv[1])
        if len(raw) != int(sys.argv[3]) or sha256(raw).hexdigest() != sys.argv[2]:
            raise ValueError('The verified provisioning profile bytes changed.')
        sys.stdout.buffer.write(decode(raw))
    except (IndexError, OSError, ValueError, AttributeError):
        sys.exit('Could not authenticate the Apple provisioning profile offline.')
