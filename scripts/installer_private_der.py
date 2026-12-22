"""Bounded DER validation for release credentials. No key is decrypted, used or serialized."""
import math
import re

_MAX_OBJECT = 64 * 1024
_MAX_PENDING = 256
_BLOCK = 256 * 1024
_PROBE = 24
_LENGTH = rb'(?:[\x00-\x7f]|\x81[\x80-\xff]|\x82[^\x00].|\x83[^\x00]..|\x84[^\x00]...)'
_PREFIX = re.compile(rb'\x30(' + _LENGTH + rb')(?=(?:\x02\x01[\x00\x01](?:\x02|\x04|\x30)|\x30'
                     + _LENGTH + rb'\x06))', re.DOTALL)
_UNQUALIFIED = 'unqualified-der-container'
_LIMIT = 'der-inspection-limit'
_RSA = bytes.fromhex('2a864886f70d010101')
_EC = bytes.fromhex('2a8648ce3d0201')
_DSA = bytes.fromhex('2a8648ce380401')
_ED_WIDTHS = {bytes.fromhex(value): width for value, width in
              [('2b656e', 32), ('2b656f', 56), ('2b6570', 32), ('2b6571', 57)]}
# Prime field, linear coefficient, base point and subgroup order from X9.62 / SEC 2.
_CURVES = {
    # prime192v1
    bytes.fromhex('2a8648ce3d030101'): (
        0xfffffffffffffffffffffffffffffffeffffffffffffffff, -3, 0x188da80eb03090f67cbf20eb43a18800f4ff0afd82ff1012,
        0x7192b95ffc8da78631011ed6b24cdd573f977a11e794811,
        0xffffffffffffffffffffffff99def836146bc9b1b4d22831,
    ),
    # secp224r1
    bytes.fromhex('2b81040021'): (
        0xffffffffffffffffffffffffffffffff000000000000000000000001, -3, 0xb70e0cbd6bb4bf7f321390b94a03c1d356c21122343280d6115c1d21,
        0xbd376388b5f723fb4c22dfe6cd4375a05a07476444d5819985007e34,
        0xffffffffffffffffffffffffffff16a2e0b8f03e13dd29455c5c2a3d,
    ),
    # secp256k1
    bytes.fromhex('2b8104000a'): (
        0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f, 0, 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798,
        0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8,
        0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141,
    ),
    # prime256v1
    bytes.fromhex('2a8648ce3d030107'): (
        0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff, -3, 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296,
        0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5,
        0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551,
    ),
    # secp384r1
    bytes.fromhex('2b81040022'): (
        0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff, -3, 0xaa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7,
        0x3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f,
        0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973,
    ),
    # secp521r1
    bytes.fromhex('2b81040023'): (
        0x1ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff, -3, 0xc6858e06b70404e9cd9e3ecb662395b4429c648139053fb521f828af606b4d3dbaa14b5e77efe75928fe1dc127a2ffa8de3348b3c1856a429bf97e7e31c2e5bd66,
        0x11839296a789a3bc0045c8a5fb42c7d1bd998f54449579b446817afbd17273e662c97ee72995ef42640c550b9013fad0761353c7086a272c24088be94769fd16650,
        0x1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409,
    ),
}
_PBE = bytes.fromhex('2a864886f70d0105')
_P12 = bytes.fromhex('2a864886f70d010c01')
_SCRYPT = bytes.fromhex('2b06010401da47040b')
_HMAC = bytes.fromhex('2a864886f70d02')
_AES = bytes.fromhex('6086480165030401')
_DES3 = bytes.fromhex('2a864886f70d0307')

_CBC_SIZES = {_DES3: (24, 8), **{_AES + bytes((suffix,)): (key, 16)
                                  for suffix, key in ((2, 16), (22, 24), (42, 32))}}

class _Invalid(Exception):
    pass

def _require(ok):
    if not ok:
        raise _Invalid()

def _length(raw):
    return raw[0] if raw[0] < 128 else int.from_bytes(raw[1:], 'big')

def _field(buf, pos, end):
    _require(pos + 2 <= end)
    tag = buf[pos]
    length = buf[pos + 1]
    pos += 2
    _require(tag and tag & 31 != 31)
    if length >= 128:
        count = length & 127
        _require(1 <= count <= 4 and pos + count <= end and (buf[pos] != 0))
        length = int.from_bytes(buf[pos:pos + count], 'big')
        pos += count
        _require(length >= 128)
    _require(length <= end-pos)
    return ((tag, buf[pos:pos + length]), pos + length)

def _one(buf, tag):
    (field, end) = _field(buf, 0, len(buf))
    _require(field[0] == tag and end == len(buf))
    return field[1]

def _fields(buf):
    pos = 0
    out = []
    while pos < len(buf):
        _require(len(out) < 64)
        (field, pos) = _field(buf, pos, len(buf))
        out.append(field)
    return out

def _integer(value):
    (tag, data) = value
    _require(tag == 2 and 0 < len(data) <= 2049 and (not data[0] & 128))
    _require(len(data) == 1 or data[0] or data[1]&128)
    return int.from_bytes(data, 'big')

def _oid(value):
    (tag, data) = value
    _require(tag == 6 and 0 < len(data) <= 32 and (not data[-1] & 128))
    start = True
    for ch in data:
        _require(not start or ch != 128)
        start = not ch & 128
    return bytes(data)

def _alg(value):
    _require(value[0] == 48)
    fields = _fields(value[1])
    _require(1 <= len(fields) <= 2)
    return (_oid(fields[0]), fields[1] if len(fields) == 2 else None)

def _rsa(fields):
    _require(len(fields) in (9, 10))
    (version, n, e, d, p, q, dp, dq, qi) = map(_integer, fields[:9])
    _require(version == len(fields) - 9 and 1 < e < n and e % 2 and (1 < d < n) and (p > 2) and (q > 2) and (p != q))
    _require(p % 2 and q % 2 and (d % (p - 1) == dp) and (d % (q - 1) == dq) and (qi * q % p == 1))
    product = p * q
    lcm = math.lcm(p - 1, q - 1)
    if version:
        _require(fields[9][0] == 48)
        others = _fields(fields[9][1])
        _require(0 < len(others) <= 8)
        for (tag, raw) in others:
            values = _fields(raw)
            _require(tag == 48 and len(values) == 3)
            (prime, exponent, coefficient) = map(_integer, values)
            _require(2 < prime <= n and prime % 2 and (exponent == d % (prime - 1)) and (coefficient * product % prime == 1))
            product *= prime
            lcm = math.lcm(lcm, prime - 1)
            _require(product <= n)
    _require(product == n and e * d % lcm == 1)

def _public_point(curve, scalar):
    prime, coefficient, gx, gy, _ = _CURVES[curve]

    def add(left, right):
        if left is None:
            return right
        if right is None:
            return left
        x, y = left
        u, v = right
        if x == u:
            if (y + v) % prime == 0:
                return None
            slope = (3 * x * x + coefficient) * pow(2 * y, -1, prime)
        else:
            slope = (v-y) * pow(u-x, -1, prime)
        slope %= prime
        result = (slope * slope - x - u) % prime
        return (result, (slope * (x - result) - y) % prime)

    point = None
    current = (gx, gy)
    while scalar:
        if scalar & 1:
            point = add(point, current)
        current = add(current, current)
        scalar >>= 1
    return point


def _check_public_bits(bits, curve, scalar):
    order = _CURVES[curve][-1]
    width = (order.bit_length() + 7) // 8
    _require(len(bits) >= 2 and bits[0] == 0)
    _require((bits[1] == 4 and len(bits) == 2 + 2*width)
             or (bits[1] in (2, 3) and len(bits) == 2 + width))
    x, y = _public_point(curve, scalar)
    _require(int.from_bytes(bits[2:2 + width], 'big') == x)
    if bits[1] == 4:
        _require(int.from_bytes(bits[2 + width:], 'big') == y)
    else:
        _require(bits[1] & 1 == y & 1)


def _ec(fields, outer_curve=None):
    _require(2 <= len(fields) <= 4 and _integer(fields[0]) == 1 and fields[1][0] == 4)
    option = [tag for tag, _ in fields[2:]]
    _require(option in ([], [160], [161], [160, 161]))
    opt = dict(fields[2:])
    curve = outer_curve
    if 160 in opt:
        declared = _oid((6, _one(opt[160], 6)))
        _require(curve is None or curve == declared)
        curve = declared
    if curve not in _CURVES:
        _require(0 < len(fields[1][1]) <= 128)
        return _UNQUALIFIED
    order = _CURVES[curve][-1]
    width = (order.bit_length() + 7) // 8
    scalar = int.from_bytes(fields[1][1], 'big')
    length = len(fields[1][1])
    _require(0 < length <= width and 0 < scalar < order)
    if length < width and 161 not in opt:
        return _UNQUALIFIED
    if 161 in opt:
        _check_public_bits(_one(opt[161], 3), curve, scalar)
    return 'credential-der-scalar'


def _dsa_parameters(values):
    _require(len(values) == 3)
    (p, q, g) = map(_integer, values)
    _require(2 < q < p and p.bit_length() <= 4096 and (q.bit_length() <= 512) and (2 <= g < p) and ((p - 1) % q == 0) and (pow(g, q, p) == 1))
    return (p, q, g)

def _attributes(tagged):
    # [0] IMPLICIT SET OF Attribute; DER orders elements by their full encodings.
    previous = b''
    pos = 0
    count = 0
    while pos < len(tagged):
        (tag, raw), end = _field(tagged, pos, len(tagged))
        encoded = bytes(tagged[pos:end])
        _require(tag == 48 and previous <= encoded and count < 64)
        fields = _fields(raw)
        _require(len(fields) == 2 and fields[1][0] == 49)
        _oid(fields[0])
        _require(bool(_fields(fields[1][1])))
        pos, previous = end, encoded
        count += 1


def _curve_parameters(params):
    if params[0] == 6:
        return _oid(params)
    if params[0] != 48:
        return None
    values = _fields(params[1])
    if len(values) not in (5,6) or _integer(values[0])!=1 or values[1][0]!=48 or values[2][0]!=48 or values[3][0]!=4:
        return None
    field = _fields(values[1][1])
    coefficients = _fields(values[2][1])
    if len(field)!=2 or _oid(field[0])!=bytes.fromhex('2a8648ce3d0101'):
        return None
    if len(coefficients) not in (2,3) or [t for t,_ in coefficients[:2]]!=[4,4]:
        return None
    if len(coefficients)==3:
        seed = coefficients[2]
        if seed[0]!=3 or len(seed[1])<2 or seed[1][0]>7 or seed[1][-1] & ((1<<seed[1][0])-1):
            return None
    prime,order = _integer(field[1]),_integer(values[4])
    if len(values)==6 and _integer(values[5])!=1:
        return None
    for name,(p,a,gx,gy,n) in _CURVES.items():
        width=(p.bit_length()+7)//8
        if prime!=p or order!=n or any(len(v)!=width for _,v in coefficients[:2]):
            continue
        b=(gy*gy-gx*gx*gx-a*gx)%p
        if (int.from_bytes(coefficients[0][1],'big')!=a%p or int.from_bytes(coefficients[1][1],'big')!=b or
            bytes(values[3][1])!=b'\x04'+gx.to_bytes(width,'big')+gy.to_bytes(width,'big')):
            continue
        return name
    return None

def _pkcs8(fields):
    _require(3 <= len(fields) <= 5 and fields[2][0] == 4 and (len(fields[2][1]) > 0))
    version = _integer(fields[0])
    suffix = [tag for (tag, _) in fields[3:]]
    _require(suffix in ([], [160], [129], [160, 129]) and version == int(129 in suffix))
    opt = dict(fields[3:])
    if 160 in opt:
        _attributes(opt[160])
    if 129 in opt:
        _require(len(opt[129]) > 1 and opt[129][0] == 0)
    (oid, params) = _alg(fields[1])
    inner = fields[2][1]
    if oid == _RSA:
        _require(params is None or params == (5, b''))
        key = _fields(_one(inner, 48))
        _rsa(key)
        if 129 in opt:
            pub = _fields(_one(opt[129][1:], 48))
            _require(len(pub) == 2 and [_integer(v) for v in pub] == [_integer(v) for v in key[1:3]])
    elif oid == _EC:
        _require(params is not None)
        curve = _curve_parameters(params)
        if curve is None:
            return _UNQUALIFIED
        key = _fields(_one(inner, 48))
        outcome = _ec(key, curve)
        if outcome == _UNQUALIFIED:
            return outcome
        if 129 in opt:
            inner_public = dict(key[2:]).get(161)
            if inner_public is not None:
                _require(opt[129] == _one(inner_public, 3))
            else:
                _check_public_bits(opt[129], curve, int.from_bytes(key[1][1], 'big'))
    elif oid in _ED_WIDTHS:
        _require(params is None and len(_one(inner, 4)) == _ED_WIDTHS[oid])
        if 129 in opt:
            _require(len(opt[129]) == 1 + _ED_WIDTHS[oid])
            # This profile does not derive Montgomery or Edwards public keys.
            return _UNQUALIFIED
    elif oid == _DSA:
        _require(params is not None and params[0] == 48)
        (p, q, g) = _dsa_parameters(_fields(params[1]))
        scalar = _integer((2, _one(inner, 2)))
        _require(0 < scalar < q)
        if 129 in opt:
            _require(_integer((2, _one(opt[129][1:], 2))) == pow(g, scalar, p))
    else:
        return _UNQUALIFIED
    return 'credential-der-container'

def _encryption(oid, params, ciphertext):
    # These arcs describe password-based encryption. Hash/signature OIDs carry
    # no private-key type information merely by preceding an OCTET STRING.
    if not (oid.startswith(_PBE) or oid.startswith(_P12)):
        return None
    if oid in (_PBE + bytes((12,)), _PBE + bytes((14,))):  # PBKDF2 and PBMAC1
        return None
    _require(params is not None and params[0] == 48 and ciphertext)
    fields = _fields(params[1])
    if oid == _PBE + bytes((13,)):  # PBES2
        _require(len(fields) == 2)
        (kdf, kp) = _alg(fields[0])
        (cipher, cp) = _alg(fields[1])
        if cipher not in _CBC_SIZES:
            return _UNQUALIFIED
        key, block = _CBC_SIZES[cipher]
        _require(cp is not None and cp[0] == 4 and len(cp[1]) == block)
        _require(kp is not None and kp[0] == 48)
        k = _fields(kp[1])
        if kdf == _PBE + bytes((12,)):
            _require(2 <= len(k) <= 4)
            if k[0][0] == 48:  # Supported specification, external salt source.
                return _UNQUALIFIED
            _require(k[0][0] == 4 and len(k[0][1]) > 0 and (_integer(k[1]) > 0))
            tail = k[2:]
            if tail and tail[0][0] == 2:
                _require(_integer(tail.pop(0)) == key)
            if tail:
                _require(len(tail) == 1)
                (prf, arg) = _alg(tail[0])
                if prf not in {_HMAC + bytes((i,)) for i in range(7, 14)}:
                    return _UNQUALIFIED
                _require(arg is None or arg == (5, b''))
        elif kdf == _SCRYPT:
            _require(4 <= len(k) <= 5 and k[0][0] == 4 and (len(k[0][1]) > 0))
            (n, r, p) = map(_integer, k[1:4])
            _require(n > 1 and (n & (n - 1)) == 0 and (r > 0) and (p > 0))
            if len(k) == 5:
                _require(_integer(k[4]) == key)
        else:
            return _UNQUALIFIED
    else:
        if oid in {_PBE + bytes((i,)) for i in (1, 3, 4, 6, 10, 11)}:
            block = 8
            _require(len(fields) == 2 and fields[0][0] == 4 and (len(fields[0][1]) == 8))
        elif oid in {_P12 + bytes((i,)) for i in range(1, 7)}:
            block = 1 if oid[-1] in (1, 2) else 8
            _require(len(fields) == 2 and fields[0][0] == 4 and (len(fields[0][1]) > 0))
        else:
            return _UNQUALIFIED
        _require(_integer(fields[1]) > 0)
    _require(len(ciphertext) >= block and len(ciphertext) % block == 0)
    return 'credential-der-container'

def classify_object(raw):
    """Return a proven structure's rule, a separate unsupported-format hold, or None."""
    if len(raw) > _MAX_OBJECT:
        return _LIMIT
    try:
        fields = _fields(_one(memoryview(raw), 48))
        _require(len(fields) >= 2)
        if fields[0][0] == 48:
            _require(len(fields) == 2 and fields[1][0] == 4)
            return _encryption(*_alg(fields[0]), fields[1][1])
        version = _integer(fields[0])
        _require(version in (0, 1))
        if fields[1][0] == 4:
            return _ec(fields)
        if fields[1][0] == 48:
            return _pkcs8(fields)
        if fields[1][0] == 2:
            if len(fields) == 6 and version == 0:
                (p, q, g) = _dsa_parameters(fields[1:4])
                (y, x) = map(_integer, fields[4:6])
                _require(0 < x < q and 1 < y < p and (pow(g, x, p) == y))
            else:_rsa(fields)
            return 'credential-der-integers'
    except _Invalid:
        return _UNQUALIFIED if _key_prefix(raw) else None
    return None

def _key_prefix(buf):
    """Strong private-format prefix used only to refuse incomplete or oversized inspection."""
    match = _PREFIX.match(buf)
    if match is None:
        return False
    start = match.end()
    version = buf[start] == 2
    index = start + 3 if version else start
    try:
        (entry, end) = _field(memoryview(buf), index, len(buf))
        if entry[0] == 48:
            # SPKI uses a BIT STRING after its algorithm. Certificates also carry
            # an algorithm in structures that do not contain a private OCTET STRING.
            if end >= len(buf) or buf[end] != 4:
                return False
            oid, _ = _alg(entry)
            if version:
                return oid in {_RSA, _EC, _DSA, *_ED_WIDTHS}
            return oid.startswith((_PBE, _P12)) and oid not in (_PBE+b'\x0c', _PBE+b'\x0e')
        if version and entry[0] == 4:
            return buf[start + 2] == 1 and len(entry[1]) in (24, 28, 32, 48, 66)
        if version and entry[0] == 2:
            (exponent, _) = _field(memoryview(buf), end, len(buf))
            return _integer(entry).bit_length() >= 256 and 1 < _integer(exponent) < _integer(entry)
    except _Invalid:
        pass
    return False

class DerStream:
    """Retain bounded candidate bytes while continuing to discover nested starts."""
    def __init__(self):
        self.position = 0
        self.buffer = bytearray()
        self.pending = {}
        self.recent = set()

    def feed(self, data):
        hits = []
        for i in range(0, len(data), _BLOCK):
            self._part(data[i:i + _BLOCK], hits)
        return hits

    def _part(self, data, hits):
        base = self.position - len(self.buffer)
        start = max(0, len(self.buffer) - _PROBE)
        self.buffer.extend(data)
        end = self.position + len(data)
        starts = set()
        for candidate in _PREFIX.finditer(self.buffer, start):
            origin = base + candidate.start()
            if origin >= end - _PROBE:
                starts.add(origin)
            if origin in self.recent or origin in self.pending:
                continue
            length = candidate.end() - candidate.start() + _length(candidate[1])
            ready = origin + min(length, 2048 if length > _MAX_OBJECT else _MAX_OBJECT)
            if len(self.pending) >= _MAX_PENDING:
                hits.append((_LIMIT, origin))
                break
            self.pending[origin] = (length, ready)
        self.recent = starts
        for origin, (length, ready) in list(self.pending.items()):
            if ready > end:
                continue
            raw = self.buffer[origin - base:ready - base]
            if length > _MAX_OBJECT:
                rule = _LIMIT if _key_prefix(raw) else None
            else:
                rule = classify_object(raw)
            if rule:
                hits.append((rule, origin))
            del self.pending[origin]
        keep = min([max(base, end - _PROBE), *self.pending])
        del self.buffer[:keep-base]
        self.position = end

    def finish(self):
        base = self.position - len(self.buffer)
        result = [(_UNQUALIFIED, origin) for origin in self.pending
                  if _key_prefix(self.buffer[origin - base:])]
        self.pending.clear()
        self.buffer.clear()
        self.recent.clear()
        return result


def private_container_match(data):
    stream = DerStream()
    return next(iter(stream.feed(data) + stream.finish()), None)

def private_container_marker(data):
    return private_container_match(data) is not None
