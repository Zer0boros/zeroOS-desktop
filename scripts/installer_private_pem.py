"""Bounded streaming recognition of complete public-format private-key envelopes."""
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
import re

import installer_private_der as der


# A release input whose envelope cannot be classified stays unqualified.
UNQUALIFIED = 'unqualified-key-envelope'
MARKER = 'standalone-key-envelope'
LIMIT = 'key-envelope-limit'
MAX_TEXT = 128 * 1024
MAX_OPEN = 8
_WHITESPACE = b' \t\r\n'
_ENCODINGS = ('ascii', 'utf-16le', 'utf-16be', 'utf-32le', 'utf-32be')
_LABELS = ('PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'DSA PRIVATE KEY',
           'ENCRYPTED PRIVATE KEY')
_HEADERS = {f'-----BEGIN {label}-----': label for label in _LABELS}
for _other in ('OPENSSH PRIVATE KEY', 'PGP PRIVATE KEY BLOCK'):
    _HEADERS[f'-----BEGIN {_other}-----'] = None
for _header in ('---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----', '---- BEGIN SSH2 PRIVATE KEY ----',
                'PuTTY-User-Key-File-1:', 'PuTTY-User-Key-File-2:', 'PuTTY-User-Key-File-3:'):
    _HEADERS[_header] = None

_DIRECT = {header.encode(encoding):(header, encoding)
           for header in _HEADERS for encoding in _ENCODINGS}
_WRAPPED = {}
for _header in _HEADERS:
    _text = _header.encode('ascii')
    for _skip in range(3):
        _stop = len(_text) - (len(_text)-_skip) % 3
        _WRAPPED[b64encode(_text[_skip:_stop])] = (_header, _skip)

def _pattern(table):
    return re.compile(b'|'.join(re.escape(s) for s in sorted(table, key=len, reverse=True)))

_DIRECT_START = _pattern(_DIRECT)
_WRAPPED_START = _pattern(_WRAPPED)
_DIRECT_KEEP = max(map(len, _DIRECT))-1
_WRAPPED_KEEP = max(map(len, _WRAPPED))+4
_NONSPACE = re.compile(rb'[^ \t\r\n]+')
_BASE64_PREFIX = re.compile(rb'[A-Za-z0-9+/=]*')
_BLOCK_SIZES = {'AES-128-CBC':16, 'AES-192-CBC':16, 'AES-256-CBC':16,
                'DES-EDE3-CBC':8, 'DES-CBC':8}


def _canonical64(text):
    if not text:
        return None
    try:
        raw = b64decode(text, validate=True)
    except (ValueError, Base64Error):
        return None
    return raw if b64encode(raw) == text else None


def _tag(data, start):
    """Get bounds for one already-validated DER field to distinguish PEM labels."""
    length = data[start+1]
    if length < 128:
        content = start+2
    else:
        count = length-128
        content = start+2+count
        length = int.from_bytes(data[start+2:content], 'big')
    return data[start], content, content+length


def _der_label_matches(raw, rule, label):
    if rule == 'credential-der-scalar':
        return label == 'EC PRIVATE KEY'
    _, content, end = _tag(raw, 0)
    if rule == 'credential-der-container':
        return (label == 'PRIVATE KEY' and raw[content] == 2 or
                label == 'ENCRYPTED PRIVATE KEY' and raw[content] == 48)
    if rule == 'credential-der-integers':
        fields = 0
        while content < end:
            _, _, content = _tag(raw, content)
            fields += 1
        return (label == 'RSA PRIVATE KEY' and fields in (9,10) or
                label == 'DSA PRIVATE KEY' and fields == 6)
    return False


def _classify(label, body):
    # The BEGIN and END lines have already been matched in the same encoding.
    lines = body.replace(b'\r\n', b'\n').split(b'\n')
    if len(lines) < 3 or lines[0].strip(b' \t') or lines[-1].strip(b' \t'):
        return UNQUALIFIED
    lines = lines[1:-1]
    block = None
    if lines and lines[0].startswith(b'Proc-Type:'):
        if (label not in ('RSA PRIVATE KEY','EC PRIVATE KEY','DSA PRIVATE KEY') or len(lines)<4
                or lines[0] != b'Proc-Type: 4,ENCRYPTED' or lines[2]):
            return UNQUALIFIED
        match = re.fullmatch(rb'DEK-Info: ([A-Z0-9-]+),([A-Fa-f0-9]+)', lines[1])
        if match is None:
            return UNQUALIFIED
        block = _BLOCK_SIZES.get(match[1].decode('ascii'))
        if not block or len(match[2]) != 2 * block:
            return UNQUALIFIED
        lines = lines[3:]
    raw = _canonical64(b''.join(lines).translate(None, b' \t'))
    if raw is None:
        return UNQUALIFIED
    if block:
        # Only the traditional encrypted transport can be validated without its passphrase.
        return 'credential-header' if len(raw) >= block * 2 and len(raw) % block == 0 else UNQUALIFIED
    rule = der.classify_object(raw)
    if rule == 'der-inspection-limit':
        return LIMIT
    if rule is None:
        return MARKER
    if not rule.startswith('credential-'):
        return UNQUALIFIED
    return 'credential-header' if _der_label_matches(raw, rule, label) else UNQUALIFIED


# Join literal fragments only at quote-plus-quote boundaries; never evaluate source.
_STRING_JOIN = re.compile(r"""["']\s*\+\s*["']""")
_PENDING_JOIN = re.compile(r"""(?:\\|["']\s*(?:\+\s*)?)""")

class _Envelope:
    def __init__(self, header, encoding):
        self.label = _HEADERS[header]
        self.encoding = encoding
        self.width = len('A'.encode(encoding))
        self.start = header.encode(encoding)
        self.end = f'-----END {self.label}-----'.encode(encoding)
        self.text = bytearray()
        self.opening = len(self.start)
        self.escaped = False

    def finish(self):
        if self.escaped:
            return MARKER
        try:
            remainder = self.text[len(self.start):].decode(self.encoding)
        except UnicodeError:
            return UNQUALIFIED
        return UNQUALIFIED if remainder.strip() else MARKER

    def feed(self, chunk):
        bound = MAX_TEXT*self.width
        previous = len(self.text)
        self.text.extend(chunk[:bound-previous])
        if self.opening is not None:
            prefix = bytes(self.text[self.opening:self.opening+512*self.width])
            # Decode only whole code units when a wide header spans chunks.
            prefix = prefix[:len(prefix)//self.width*self.width].decode(self.encoding, errors='replace')
            prefix = _STRING_JOIN.sub('', prefix).lstrip(' \t')
            if prefix.startswith(('\r', '\n', '\\r', '\\n')):
                self.escaped = prefix.startswith(('\\r', '\\n'))
                self.opening = None
            elif prefix and not _PENDING_JOIN.fullmatch(prefix):
                return MARKER
            elif len(prefix) >= 512:
                return LIMIT
        start = self.text.find(self.end, max(len(self.start), previous-len(self.end)+1))
        if start >= 0:
            try:
                body_text = self.text[len(self.start):start].decode(self.encoding)
                body = _STRING_JOIN.sub('',body_text).replace(r'\r','\r').replace(r'\n','\n').encode('ascii')
            except UnicodeError:
                return MARKER if self.escaped else UNQUALIFIED
            result = _classify(self.label, body)
            return MARKER if self.escaped and result == UNQUALIFIED else result
        if len(self.text) == bound:
            return LIMIT
        return None


class _WrappedEnvelope:
    """Decode complete base64 quartets from the original alignment, never an entire file."""
    def __init__(self, header, skip):
        self.preamble = b''
        self.shift = (3-skip) % 3
        self.pending = b''
        self.envelope = _Envelope(header, 'ascii')

    def finish(self):
        return self.envelope.finish() if self.preamble is None else MARKER

    def feed(self, compact):
        # Unrelated suffixes after the encoded field can share a scanner chunk.
        cap = MAX_TEXT*2+16
        window = self.pending + compact[:cap]
        end = _BASE64_PREFIX.match(window).end()
        first_pad = window.find(b'=', 0, end)
        if first_pad >= 0:
            end = min(end, (first_pad//4+1)*4)
        aligned = end-end%4
        self.pending = window[aligned:end]
        if aligned:
            raw = _canonical64(window[:aligned])
            if raw is None:
                return UNQUALIFIED
            if self.preamble is not None:
                pre = self.preamble + raw
                header = self.envelope.start
                if len(pre) < self.shift+len(header):
                    self.preamble = pre
                    return UNQUALIFIED if end < len(window) else None
                raw = pre[self.shift:]
                if not raw.startswith(header):
                    return UNQUALIFIED
                self.preamble = None
            result = self.envelope.feed(raw)
            if result is not None:
                return 'credential-wrapped-header' if result == 'credential-header' else result
        if end < len(window) or (first_pad >= 0 and not self.pending):
            return UNQUALIFIED
        return LIMIT if len(compact)>cap else None


def _offset_reader(data):
    """Translate increasing compacted indices with a single pass over whitespace runs."""
    runs = iter(_NONSPACE.finditer(data))
    current = None
    base = 0

    def offset(index):
        nonlocal current, base
        while current is None or index >= base + current.end()-current.start():
            if current is not None:
                base += current.end()-current.start()
            current = next(runs, None)
            if current is None:
                raise ValueError('Key envelope position is outside the input.')
        return current.start()+index-base
    return offset


class PemStream:
    """Return bounded (rule, original byte offset) findings. Finish each independent field."""
    def __init__(self):
        self.position = 0
        self.tail = b''
        self.compact_tail = b''
        self.origins = []
        self.pending = []

    def feed(self, chunk):
        found = []
        retained = []
        compact = chunk.translate(None, _WHITESPACE)
        for offset, state, wrapped in self.pending:
            outcome = state.feed(compact if wrapped else chunk)
            if outcome:
                found.append((outcome, offset))
            else:
                retained.append((offset, state, wrapped))
        self.pending = retained
        direct = self.tail + chunk
        encoded = self.compact_tail + compact
        direct_bytes, encoded_bytes = memoryview(direct), memoryview(encoded)
        source_offset = _offset_reader(chunk)

        def begin(header, offset, state, data, wrapped):
            if _HEADERS[header] is None:
                found.append((UNQUALIFIED, offset))
            elif len(self.pending) >= MAX_OPEN:
                found.append((LIMIT, offset))
            else:
                outcome = state.feed(data)
                if outcome:
                    found.append((outcome, offset))
                else:
                    self.pending.append((offset, state, wrapped))

        for m in _DIRECT_START.finditer(direct):
            if m.end() <= len(self.tail):
                continue
            header, encoding = _DIRECT[m.group()]
            offset = self.position-len(self.tail)+m.start()
            begin(header, offset, _Envelope(header, encoding), direct_bytes[m.start():], False)
        for m in _WRAPPED_START.finditer(encoded):
            if m.end() <= len(self.compact_tail):
                continue
            header, skip = _WRAPPED[m.group()]
            first = m.start()-4 if skip else m.start()
            index = first + ((3-skip) % 3)*8//6 if first >= 0 else m.start()
            relative = index-len(self.compact_tail)
            offset = self.origins[index] if relative < 0 else self.position+source_offset(relative)
            if first < 0:
                found.append((UNQUALIFIED, offset))
                continue
            begin(header, offset, _WrappedEnvelope(header, skip), encoded_bytes[first:], True)
        self.tail = direct[-_DIRECT_KEEP:]
        if compact:
            keep = min(len(compact), _WRAPPED_KEEP)
            suffix = []
            for index in range(len(chunk)-1, -1, -1):
                if chunk[index] not in _WHITESPACE:
                    suffix.append(self.position+index)
                    if len(suffix) == keep:
                        break
            self.origins = (self.origins+suffix[::-1])[-_WRAPPED_KEEP:]
            self.compact_tail = encoded[-_WRAPPED_KEEP:]
        self.position += len(chunk)
        return sorted(found, key=lambda match:match[1])

    def finish(self):
        found = [(state.finish(), offset) for offset, state, _ in self.pending]
        self.pending.clear()
        return sorted(found, key=lambda match:match[1])
