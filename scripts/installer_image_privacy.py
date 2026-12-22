"""One qualification check for an already inventoried release member.

The S9 owner must establish inventory completeness and the final image identity.
A marker causes a hold for inspection; it is not proof of a usable private key.
"""
from codecs import getincrementaldecoder
from contextlib import ExitStack
from hashlib import sha256
import os
import re
import select
import signal
import struct
from os.path import commonprefix
from time import monotonic, sleep
from unicodedata import combining, normalize

import installer_private_der as der
from installer_release_terms import ReleaseTerms, required_byte


_LABELS = ('PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'DSA PRIVATE KEY',
           'OPENSSH PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'PGP PRIVATE KEY BLOCK')
_HEADERS = (
    *('-----BEGIN ' + label + '-----' for label in _LABELS),
    '---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----',
    '---- BEGIN SSH2 PRIVATE KEY ----',
    'PuTTY-User-Key-File-1:',
    'PuTTY-User-Key-File-2:',
    'PuTTY-User-Key-File-3:',
)
_CHUNK = 256 * 1024
_UNREADABLE = 'Release member could not be inspected.'
_HOLD = 'Release member contains a private-key marker.'


_RULES = ('credential-header', 'credential-wrapped-header', 'credential-der-scalar',
          'credential-der-container', 'credential-der-integers', 'credential-der-oversized',
          'identity-exact', 'identity-utf-8', 'identity-utf-16le', 'identity-utf-16be',
          'identity-utf-32le', 'identity-utf-32be', 'stream-input',
          'scan-work-limit', 'scan-deadline', 'normalization-limit',
          'metadata-role-set', 'metadata-digest', 'archive-digest', 'archive-open',
          'budget-plan', 'budget-raw-extent', 'unqualified-der-container', 'der-inspection-limit',
          'unqualified-key-envelope', 'key-envelope-limit', 'document-reader-unavailable', 'document-unreadable')
_LAYERS = ('raw-stream', 'field', 'document-field', 'attribute-name', 'attribute-value',
           'member-name', 'link-target', 'archive-member', 'image-bytes', 'mounted-file', 'decoded-name',
           'metadata-approval', 'mounted-metadata', 'archive-approval', 'archive-parser',
           'budget-plan', 'budget-clock', 'budget-counter', 'mounted-document', 'archive-document')


# A clock or failed parser may provide no source offset. This reserved wire
# value can only represent those explicit, non-content failures.
_UNLOCATED = 1 << 63
_UNLOCATED_PAIRS = {('scan-deadline', 'budget-clock'), ('scan-work-limit', 'budget-counter'),
                    ('archive-open', 'archive-parser'), ('document-reader-unavailable', 'mounted-document'),
                    ('document-reader-unavailable', 'archive-document'),
                    ('document-unreadable', 'mounted-document'), ('document-unreadable', 'archive-document')}


class PrivacyHold(ValueError):
    """Only allowlisted identifiers and a zero-based source-byte offset leave the scanner."""

    def __init__(self, rule, offset, layer):
        valid_offset = (type(offset) is int and 0 <= offset < _UNLOCATED)
        if offset is None:
            valid_offset = (rule, layer) in _UNLOCATED_PAIRS
        if rule not in _RULES or layer not in _LAYERS or not valid_offset:
            raise ValueError(_UNREADABLE)
        self.rule, self.offset, self.layer = rule, offset, layer
        reason = _HOLD if rule.startswith('credential-') else 'Release privacy check incomplete or blocked.'
        location = 'byte offset unavailable' if offset is None else f'byte {offset}'
        super().__init__(f'{reason} Rule {rule}, {location}, layer {layer}.')


def document_reader(layer):
    try:
        import installer_release_document
    except ModuleNotFoundError as error:
        if error.name != 'installer_release_document':
            raise
        raise PrivacyHold('document-reader-unavailable', None, layer) from None
    return installer_release_document


def _record_marker(rule, offset, layer):
    import logging
    logging.getLogger('zeroos.release.privacy').info('Information: rule=%s offset=%d layer=%s',rule,offset,layer)


class _CredentialStream:
    """Discover complete credentials without granting any release or signing authority."""

    def __init__(self, layer='raw-stream', information=None):
        self.layer=layer
        self.information=information if information is not None else _record_marker
        from installer_private_pem import PemStream
        self.der = der.DerStream()
        self.pem = PemStream()

    def feed_all(self, chunk):
        hits = self.der.feed(chunk) + self.pem.feed(chunk)
        return sorted(hits, key=lambda hit: (hit[1], hit[0]))

    def finish_all(self):
        hits = self.der.finish() + self.pem.finish()
        return sorted(hits, key=lambda hit: (hit[1], hit[0]))

    def _blocking(self, matches):
        first=None
        for rule,offset in matches:
            if rule=='standalone-key-envelope':
                self.information('unqualified-key-envelope',offset,self.layer)
            elif first is None:
                first=(rule,offset)
        return first

    def __call__(self, chunk):
        return self._blocking(self.feed_all(chunk))

    def finish(self):
        return self._blocking(self.finish_all())


def _key_stream(layer='raw-stream', information=None):
    return _CredentialStream(layer,information)


def check_private_key_markers(name, stream, expected_sha256, *, information=None):
    if (type(name) is not str or not name or type(expected_sha256) is not str
            or not re.fullmatch('[a-f0-9]{64}', expected_sha256)):
        raise ValueError(_UNREADABLE)
    field = _key_stream('member-name',information)
    matched = field(name.encode('utf-8', errors='surrogatepass')) or field.finish()
    if matched is not None:
        raise PrivacyHold(*matched, 'member-name')
    measured = sha256()
    observe = _key_stream('raw-stream',information)
    while True:
        try:
            chunk = stream.read(_CHUNK)
        except (OSError, EOFError, ValueError):
            raise ValueError(_UNREADABLE) from None
        if type(chunk) is not bytes or len(chunk) > _CHUNK:
            raise ValueError(_UNREADABLE)
        if not chunk:
            break
        measured.update(chunk)
        matched = observe(chunk)
        if matched is not None:
            raise PrivacyHold(*matched, 'raw-stream')
    matched = observe.finish()
    if matched is not None:
        raise PrivacyHold(*matched, 'raw-stream')
    if measured.hexdigest() != expected_sha256:
        raise ValueError(_UNREADABLE)


def _scanner_pipe(handles):
    reader, writer = os.pipe()
    return (handles.enter_context(os.fdopen(reader, 'rb', buffering=0)),
            handles.enter_context(os.fdopen(writer, 'wb', buffering=0)))


def _stop_scanner(pid, private_group):
    # The leader remains our unreaped child until after signalling. Its PID cannot
    # be reused as an unrelated group or process while we still own that child.
    try:
        try:
            if private_group:
                os.killpg(pid, signal.SIGKILL)
            else:
                os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    finally:
        # Even if the OS refused a group signal, collect a finished child. Never
        # block indefinitely on a task stalled in uninterruptible kernel work.
        deadline = monotonic() + 0.5
        while True:
            done, _ = os.waitpid(pid, os.WNOHANG)
            if done:
                break
            left = deadline - monotonic()
            if left <= 0:
                raise ValueError(_UNREADABLE)
            sleep(min(0.01, left))


class ImageBudget:
    """One external release plan bounds raw bytes, cumulative inspection work and elapsed time."""

    def __init__(self, limits, started):
        if (type(limits) is not dict or set(limits) != {'rawBytes', 'workBytes', 'seconds'}
                or any(type(v) is not int or v <= 0 or v >= 2**63 for v in limits.values())
                or limits['workBytes'] < limits['rawBytes']):
            raise PrivacyHold('budget-plan', 0, 'budget-plan')
        self.raw_limit = limits['rawBytes']
        self.remaining = limits['workBytes']
        self.deadline = started + min(limits['seconds'], 3 * 60 * 60)
        self.check()

    def check(self):
        left = self.deadline - monotonic()
        if left <= 0:
            raise PrivacyHold('scan-deadline', None, 'budget-clock')
        if self.remaining < 0:
            raise ValueError(_UNREADABLE)
        return left

    def run(self, scan):
        """Run one scanner phase. Only its bounded count and remaining work can cross back."""
        self.check()
        try:
            with ExitStack() as handles:
                reader, writer = _scanner_pipe(handles)
                start, grant = _scanner_pipe(handles)
                pid = os.fork()
                if pid == 0:
                    try:
                        reader.close()
                        grant.close()
                        if start.read(1) != b'1' or os.getpgrp() != os.getpid():
                            os._exit(1)
                        start.close()
                        value = scan()
                        self.check()
                        if type(value) is not int or not 0 <= value < 2**63:
                            os._exit(1)
                        writer.write(struct.pack('!QQ', value, self.remaining))
                    except PrivacyHold as refusal:
                        code = (_RULES.index(refusal.rule) << 8) | _LAYERS.index(refusal.layer)
                        wire_offset = _UNLOCATED if refusal.offset is None else refusal.offset
                        writer.write(struct.pack('!QQ', (1 << 63) | code, wire_offset))
                        os._exit(2)
                    except BaseException:
                        os._exit(1)
                    os._exit(0)

                private_group = False
                try:
                    start.close()
                    writer.close()
                    # No callback or helper can start before the parent owns the group.
                    os.setpgid(pid, pid)
                    private_group = True
                    grant.write(b'1')
                    grant.close()
                    receipt = bytearray()
                    while True:
                        ready, _, _ = select.select([reader], [], [], min(60, self.check()))
                        if not ready:
                            continue
                        chunk = reader.read(17 - len(receipt))
                        if not chunk:
                            break
                        receipt.extend(chunk)
                        if len(receipt) > 16:
                            raise ValueError(_UNREADABLE)
                    self.check()
                    if len(receipt) != 16:
                        raise ValueError(_UNREADABLE)
                    result, remaining = struct.unpack('!QQ', receipt)
                    diagnostic = result >= 1 << 63
                    if not diagnostic and remaining > self.remaining:
                        raise ValueError(_UNREADABLE)
                    while True:
                        left = self.check()
                        done, status = os.waitpid(pid, os.WNOHANG)
                        if done:
                            pid = None
                            break
                        sleep(min(0.01, left))
                    if diagnostic:
                        code = result - (1 << 63)
                        rule, layer = divmod(code, 256)
                        if (not os.WIFEXITED(status) or os.WEXITSTATUS(status) != 2 or
                                rule >= len(_RULES) or layer >= len(_LAYERS) or remaining > _UNLOCATED):
                            raise ValueError(_UNREADABLE)
                        offset = None if remaining == _UNLOCATED else remaining
                        raise PrivacyHold(_RULES[rule], offset, _LAYERS[layer])
                    if status != 0:
                        raise ValueError(_UNREADABLE)
                finally:
                    # No wait/reap before the receipt and deadline checks. Even if
                    # the leader exited, its PID still anchors its group on timeout.
                    if pid is not None:
                        _stop_scanner(pid, private_group)
            self.remaining = remaining
            return result
        except PrivacyHold:
            self.remaining = -1
            raise
        except (OSError, ValueError):
            # A failed scanner cannot refund partial work to a later phase.
            self.remaining = -1
            raise ValueError(_UNREADABLE) from None

    def require_image(self, size):
        if size > self.raw_limit:
            raise PrivacyHold('budget-raw-extent', self.raw_limit, 'image-bytes')
        if size <= 0:
            raise ValueError(_UNREADABLE)
        self.check()

    def charge(self, length):
        self.remaining -= length
        if self.remaining < 0:
            raise PrivacyHold('scan-work-limit', None, 'budget-counter')
        self.check()


def _fold(text):
    if text.isascii():
        return text.casefold()
    return normalize('NFD', normalize('NFD', text).casefold())


def _first_match(text, patterns):
    # This additional search runs only following a positive automaton decision.
    locations = ((text.find(term), len(term)) for term in patterns)
    return min((start + width, start) for start, width in locations if start >= 0)[1]


def _nfd_units(units):
    """Carry the original scalar's byte position through canonical ordering."""
    marks = []
    for char, offset in units:
        for unit in normalize('NFD', char):
            order = combining(unit)
            if order == 0:
                yield from ((c, pos) for _, c, pos in sorted(marks, key=lambda mark: mark[0]))
                marks.clear()
                yield unit, offset
            else:
                marks.append((order, unit, offset))
    yield from ((c, pos) for _, c, pos in sorted(marks, key=lambda mark: mark[0]))


def _fold_units(units):
    return _nfd_units((c, pos) for char, pos in _nfd_units(units) for c in char.casefold())


def _utf8_units(raw, start):
    # Use the same incremental replacement semantics as the scanner. On an invalid
    # continuation the decoder can emit a replacement for the buffered prefix and
    # another scalar for the current byte.
    decoder = getincrementaldecoder('utf-8')('replace')
    for index, value in enumerate(raw):
        offset = start + index
        buffered = len(decoder.getstate()[0])
        chars = decoder.decode(bytes((value,)))
        for ordinal, char in enumerate(chars):
            yield char, offset - buffered if ordinal == 0 else offset


def _wide_units(text, start, unit):
    for char in text:
        yield char, start
        start += 4 if unit == 2 and ord(char) > 0xffff else unit


def _matched_origin(units, position):
    from itertools import islice
    return next(islice(_fold_units(units), position, None))[1]


def _normalized_tail(text, width):
    """Retain the starter of a combining sequence across a stream boundary."""
    if len(text) <= width:
        return text
    start = len(text) - width
    while start and combining(text[start]):
        start -= 1
        if len(text) - start > width + 1024:
            raise ValueError(_UNREADABLE)
    return text[start:]


class FoldedIdentityTerms:
    """Compare decoded documentary fields to the release caller's transient UTF-8 terms."""

    def __init__(self, identity_terms):
        folded = []
        for term in identity_terms:
            try:
                folded.append(_fold(term.decode('utf-8')))
            except UnicodeDecodeError:
                continue
        self.patterns = tuple(folded)
        self.matcher = ReleaseTerms(folded)
        self.prefix = commonprefix(folded)
        # These ASCII characters have no other canonical, case-folded Unicode preimage.
        # If every pattern requires one, absent encoded markers rule out that decoding.
        self.guard = next((c for c in '@/!_#%$-~' if folded and all(c in term for term in folded)), None)
        ends = {term[-1] for term in folded}
        self.common_end = ends.pop() if len(ends) == 1 else None
        self.width = max(map(len, folded), default=0)

    def match(self, text):
        if (self.width and (not self.prefix or self.prefix in text)
                and (self.common_end is None or self.common_end in text) and self.matcher.advance(text) < 0):
            return _first_match(text, self.patterns)
        return None

    def check_folded(self, text):
        location = self.match(text)
        if location is not None:
            raise PrivacyHold('identity-utf-8', len(text[:location].encode('utf-8')), 'decoded-name')

    def check(self, text):
        location = self.match(_fold(text))
        if location is not None:
            units = _utf8_units(text.encode('utf-8'), 0)
            raise PrivacyHold('identity-utf-8', _matched_origin(units, location), 'decoded-name')


class MountedContentScanner:
    """Scan raw streams for standard markers and independently supplied identity terms."""

    def __init__(self, identity_terms, *, budget=None, information=None, signing=None, chain_pins=(), report_certificate_pins=False, image_requirement=None):
        self.image_requirement = image_requirement
        self.signing = signing
        self.chain_pins = chain_pins
        self.report_certificate_pins = report_certificate_pins
        if bool(signing) != bool(chain_pins):
            raise ValueError(_UNREADABLE)
        self.information=information
        if (type(identity_terms) is not tuple or len(identity_terms) > 128
                or any(type(term) is not bytes or not 1 <= len(term) <= 1024 for term in identity_terms)):
            raise ValueError(_UNREADABLE)
        self.budget = budget
        self._patterns = identity_terms
        self._terms = ReleaseTerms(identity_terms)
        self._width = max(map(len, identity_terms), default=0)
        self._prefix = commonprefix(identity_terms)
        self._literal_guard = required_byte(identity_terms)
        self._folded = FoldedIdentityTerms(identity_terms)

    def stream(self, *, layer='raw-stream', member_fd=None):
        from itertools import chain
        if layer not in _LAYERS:
            raise ValueError(_UNREADABLE)
        position = 0
        raw_tail = b''
        tail_limit = 4 * (self._folded.width + 1028)
        exact_previous = b''
        wide_previous = b''
        utf8_previous = ''
        decode = getincrementaldecoder('utf-8')('replace')
        key_marker = _key_stream(layer,self.information)

        certificate = None
        noted = set()
        image_requirement = self.image_requirement if layer == 'image-bytes' else None
        if self._patterns and member_fd is not None and self.chain_pins and (layer == 'mounted-file' or image_requirement is not None):
            from installer_signature_names import MemberCertificateNames
            certificate = MemberCertificateNames(member_fd,self.signing,self.chain_pins,image_requirement=image_requirement)

        def classify(text, patterns, span, rule):
            # Inspect each overlap. A permitted first match cannot hide a later hold.
            for term in patterns:
                index = text.find(term)
                while index >= 0:
                    first, last = span(index,index+len(term))
                    pin = certificate.permits(first,last)
                    if not pin:
                        raise PrivacyHold(rule,first,layer)
                    if (first,last) not in noted:
                        if self.report_certificate_pins:
                            self.information('signer-certificate-name', first, layer, pin)
                        else:
                            (self.information or _record_marker)('signer-certificate-name',first,layer)
                        noted.add((first,last))
                    index = text.find(term,index+1)

        def folded_span(units, raw, base, encoding):
            positions = [offset for _,offset in _fold_units(units)]
            def span(first,last):
                offsets = positions[first:last]
                if not offsets or len(offsets) != last-first:
                    raise PrivacyHold('normalization-limit',base,layer)
                lo, hi = min(offsets), max(offsets)
                index = hi-base
                if not 0 <= index < len(raw):
                    raise PrivacyHold('normalization-limit',lo,layer)
                if encoding == 'utf-8':
                    leading = raw[index]
                    width = 1 if leading < 128 else 2 if 194 <= leading <= 223 else 3 if 224 <= leading <= 239 else 4 if 240 <= leading <= 244 else 0
                elif encoding.startswith('utf-16'):
                    value = int.from_bytes(raw[index:index+2],'little' if encoding.endswith('le') else 'big')
                    width = 4 if 0xd800 <= value <= 0xdbff else 2
                else:
                    width = 4
                if not width or index+width > len(raw):
                    raise PrivacyHold('normalization-limit',lo,layer)
                return lo,hi+width
            return span

        def observe(chunk):
            nonlocal exact_previous, wide_previous, utf8_previous, position, raw_tail
            if type(chunk) is not bytes:
                raise PrivacyHold('stream-input', position, layer)
            if self.budget is not None:
                self._charge(len(chunk), position, layer)
            key = key_marker(chunk)
            if key is not None:
                raise PrivacyHold(*key, layer)
            if not self._patterns:
                position += len(chunk)
                return
            exact = exact_previous + chunk
            if ((not self._prefix or self._prefix in exact)
                    and (self._literal_guard is None or self._literal_guard in exact) and self._terms.advance(exact) < 0):
                base=position-len(exact_previous)
                if certificate is None:
                    raise PrivacyHold('identity-exact', base + _first_match(exact, self._patterns), layer)
                classify(exact,self._patterns,lambda a,b:(base+a,base+b),'identity-exact')
            exact_previous = exact[-self._width:]
            if self._folded.width:
                pending = decode.getstate()[0]
                folded = _fold(utf8_previous + decode.decode(chunk))
                found = self._folded.match(folded)
                if found is not None:
                    # Only a refusal requires Unicode-to-source mapping. The prior
                    # tail has at most width+1024 NFD scalars and at most four source
                    # bytes per scalar. Three following bytes may still await decode.
                    previous = list(_fold_units(_utf8_units(raw_tail, position-len(raw_tail))))
                    old = previous[-len(utf8_previous):] if utf8_previous else []
                    current = _utf8_units(pending+chunk, position-len(pending))
                    if certificate is None:
                        raise PrivacyHold('identity-utf-8', _matched_origin(chain(old, current), found), layer)
                    span=folded_span(chain(old,current),raw_tail+chunk,position-len(raw_tail),'utf-8')
                    classify(folded,self._folded.patterns,span,'identity-utf-8')
                try:
                    utf8_previous = _normalized_tail(folded, self._folded.width)
                except ValueError:
                    raise PrivacyHold('normalization-limit', position + max(0, len(chunk) - 1), layer) from None
                wide = wide_previous + chunk
                guard = self._folded.guard
                for unit, formats in ((2, ('utf-16le', 'utf-16be')), (4, ('utf-32le', 'utf-32be'))):
                    if unit == 4 and b'\0' not in wide:
                        continue
                    for encoding in formats:
                        if guard is not None and guard.encode(encoding) not in wide:
                            continue
                        for shift in range(unit):
                            end = len(wide) - ((len(wide) - shift) % unit)
                            decoded = wide[shift:end].decode(encoding, 'replace')
                            found = self._folded.match(_fold(decoded))
                            if found is not None:
                                start = position - len(wide_previous) + shift
                                offset = _matched_origin(_wide_units(decoded, start, unit), found)
                                if certificate is None:
                                    raise PrivacyHold('identity-' + encoding,offset,layer)
                                span=folded_span(_wide_units(decoded,start,unit),wide,position-len(wide_previous),encoding)
                                classify(_fold(decoded),self._folded.patterns,span,'identity-'+encoding)
                wide_previous = wide[-(4 * self._folded.width + 3):]
                raw_tail = chunk[-tail_limit:] if len(chunk) >= tail_limit else (raw_tail+chunk)[-tail_limit:]
            position += len(chunk)

        def finish():
            key = key_marker.finish()
            if key is not None:
                raise PrivacyHold(*key, layer)

        observe.finish = finish
        return observe

    def _charge(self, length, position, layer):
        try:
            self.budget.charge(length)
        except ValueError:
            if not isinstance(self.budget, ImageBudget):
                raise
            if self.budget.remaining < 0:
                available = max(0, self.budget.remaining + length)
                raise PrivacyHold('scan-work-limit', position + available, layer) from None
            raise PrivacyHold('scan-deadline', position, layer) from None

    def field(self, value, *, layer='field'):
        stream = self.stream(layer=layer)
        stream(value)
        stream.finish()

    def documentary_fields(self):
        """Check independent decoded fields under one member's terms and live budget."""
        accepted = {}

        def check(value):
            if type(value) is not bytes or len(value) > 256:
                self.field(value, layer='document-field')
                return
            if value in accepted:
                if self.budget is not None:
                    self._charge(len(value), 0, 'document-field')
                return
            self.field(value, layer='document-field')
            if len(accepted) == 128:
                del accepted[next(iter(accepted))]
            accepted[value] = None

        return check

    def attribute(self, name):
        self.field(name, layer='attribute-name')
        return self.stream(layer='attribute-value')
