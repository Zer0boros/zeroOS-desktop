"""Build-only decoded fields for offline release inspection; identity decisions belong to the scanner."""
import bz2
import lzma
import zlib

class FrameCoverageError(ValueError):
    pass

def _reader(data):
    # Both bzip2 block signatures follow an actual compression-level header.
    if len(data) >= 10 and data[:3] == b'BZh' and data[3] in range(ord('1'),ord('9')+1):
        if data[4:10] in (bytes.fromhex('314159265359'),bytes.fromhex('177245385090')):
            return bz2.BZ2Decompressor()
    if len(data) >= 12 and data.startswith(b'\xfd7zXZ\x00'):
        flags = data[6:8]
        if flags[0] == 0 and flags[1] < 16 and zlib.crc32(flags) == int.from_bytes(data[8:12],'little'):
            return lzma.LZMADecompressor(format=lzma.FORMAT_XZ,memlimit=64*1024*1024)
    return None

def inspect_frames(data, observe, *, cap, tick):
    if cap < 0:
        raise ValueError('Invalid decompressed field limit.')
    reader = _reader(data)
    if reader is None:
        return False
    remaining = cap
    while reader is not None:
        try:
            while not reader.eof:
                tick()
                out = reader.decompress(data,max_length=min(65536,remaining+1))
                data = b''
                if len(out) > remaining:
                    raise FrameCoverageError('Decompressed field exceeds its approved limit.')
                if out:
                    remaining -= len(out)
                    observe(out)
                if reader.needs_input and not reader.eof:
                    raise FrameCoverageError('Incomplete compressed field.')
        except (OSError, EOFError, lzma.LZMAError) as error:
            raise FrameCoverageError('Unreadable compressed field.') from error
        data = reader.unused_data
        if isinstance(reader, lzma.LZMADecompressor) and data.startswith(b'\0'):
            after_padding = data.lstrip(b'\0')
            if (len(data) - len(after_padding)) % 4:
                raise FrameCoverageError('Invalid XZ stream padding.')
            data = after_padding
        if not data:
            return True
        reader = _reader(data)
        if reader is None:
            raise FrameCoverageError('Unclassified bytes follow the compressed field.')

# These entry points are used only by the release inspection process.
import base64
import binascii
from io import BytesIO
import logging
import os
import re
import subprocess
import tempfile
from time import monotonic
from urllib.parse import unquote_to_bytes

from installer_image_privacy import ImageBudget, PrivacyHold

_MAX_FIELD = 128 * 1024 * 1024
_MAX_MOUNTED_BINARY_INPUT = 256 * 1024 * 1024
_TOKENS = re.compile(rb'[A-Za-z0-9+/_-]+={0,2}')
_WRAP = re.compile(rb'(?m)^(?:[A-Za-z0-9+/_-]+[ \t]*\r?\n)+[A-Za-z0-9+/_-]+={0,2}[ \t]*$')
_ALPHABET = bytes.maketrans(b'-_', b'+/')
_HEX = re.compile(rb'[0-9a-fA-F]+')
_ESCAPE = re.compile(rb'%[0-9a-fA-F]{2}')


def shortest_encoded_term(patterns):
    return min(map(len, patterns), default=1)


def _decoded_text(data, shortest, observe, budget, depth=0):
    if len(data) < shortest:
        return
    if depth > 12:
        raise ValueError('Decoded field nesting limit.')
    budget.check()

    def emit(value):
        if len(value) < shortest or value == data:
            return
        budget.charge(len(value))
        observe(value)
        _decoded_text(value, shortest, observe, budget, depth + 1)

    if _ESCAPE.search(data):
        emit(unquote_to_bytes(data))
    for wrapped in _WRAP.finditer(data):
        emit(b''.join(wrapped.group().split()))
    for field in _HEX.finditer(data):
        text = field.group()
        if len(text) >= 2 * shortest and len(text) % 2 == 0:
            emit(binascii.unhexlify(text))
    for token in _TOKENS.finditer(data):
        raw = token.group()
        if len(raw) * 3 // 4 < shortest:
            continue
        try:
            value = base64.b64decode(raw + b'=' * (-len(raw) % 4), altchars=b'-_', validate=True)
        except (ValueError, binascii.Error):
            continue
        if base64.b64encode(value).rstrip(b'=') == raw.translate(_ALPHABET).rstrip(b'='):
            emit(value)


def _pdf_fields(raw, emit, budget):
    # The build interpreter provides the parser. Opening an object never renders
    # a page, follows an attachment, launches an action, or loads a remote URL.
    from pypdf import PdfReader
    from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, StreamObject

    logger = logging.getLogger('pypdf')
    previous = logger.level
    logger.setLevel(logging.CRITICAL + 1)
    try:
        reader = PdfReader(BytesIO(raw), strict=True)
        if reader.is_encrypted:
            raise ValueError('Encrypted document.')
        def visit(value, depth=0):
            budget.check()
            if depth > 128:
                raise ValueError('Document object nesting limit.')
            if isinstance(value, IndirectObject):
                return  # The cross-reference sweep visits each indirect object.
            if isinstance(value, StreamObject):
                emit(value.get_data())
            if isinstance(value, DictionaryObject):
                for key, child in value.items():
                    visit(key, depth + 1)
                    visit(child, depth + 1)
            elif isinstance(value, ArrayObject):
                for child in value:
                    visit(child, depth + 1)
            elif isinstance(value, str):
                emit(value.encode('utf-8'))
            elif isinstance(value, bytes):
                emit(value)
        visit(reader.trailer)
        for generation, entries in reader.xref.items():
            for number in entries:
                if number and not reader.xref_free_entry.get(generation, {}).get(number):
                    visit(reader.get_object(IndirectObject(number, generation, reader)))
        for number in reader.xref_objStm:
            visit(reader.get_object(IndirectObject(number, 0, reader)))
        for page in reader.pages:
            emit(page.extract_text().encode('utf-8'))
    finally:
        logger.setLevel(previous)


def _external_frame(raw, codec, budget):
    # Build-host codecs only. Supply compressed bytes on stdin and bound stdout.
    with tempfile.TemporaryFile() as source:
        source.write(raw)
        source.seek(0)
        with subprocess.Popen(['/opt/homebrew/bin/' + codec, '-d', '-q', '-c'],
                              stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
            output = bytearray()
            try:
                while True:
                    budget.check()
                    block = child.stdout.read(65536)
                    if not block:
                        break
                    if len(output) + len(block) > min(_MAX_FIELD, budget.remaining):
                        raise ValueError('Expanded frame limit.')
                    output.extend(block)
                if child.wait(timeout=budget.check()):
                    raise ValueError('Unreadable frame.')
            finally:
                if child.poll() is None:
                    child.kill()
                child.wait()
    return bytes(output)


def _fields(name, raw, shortest, observe, budget, depth=0):
    if depth > 12:
        raise ValueError('Document nesting limit.')
    def emit(value):
        if not isinstance(value, bytes) or len(value) > _MAX_FIELD:
            raise ValueError('Document field limit.')
        budget.charge(len(value))
        observe(value)
        _decoded_text(value, shortest, observe, budget)

    budget.check()
    blocks = bytearray()
    cap = min(_MAX_FIELD, budget.remaining)
    if inspect_frames(raw, blocks.extend, cap=cap, tick=budget.check):
        decoded = bytes(blocks)
        emit(decoded)
        _fields(name='', raw=decoded, shortest=shortest, observe=observe, budget=budget, depth=depth+1)
        return
    if not raw:
        if name.lower().endswith('.pdf'):
            raise ValueError('Empty document.')
        return
    identified = subprocess.run(['/usr/bin/file', '-b', '--mime-type', '-'], input=raw[:8192],
                                capture_output=True, check=True, timeout=budget.check()).stdout.strip()
    if name.lower().endswith('.pdf') or identified == b'application/pdf':
        _pdf_fields(raw, emit, budget)
        return
    if identified in (b'application/zstd', b'application/x-lz4') and len(raw) > 8:
        decoded = _external_frame(raw, 'zstd' if identified == b'application/zstd' else 'lz4', budget)
        emit(decoded)
        _fields('', decoded, shortest, observe, budget, depth + 1)
        return
    header = int.from_bytes(raw[:2], 'big')
    deflate = len(raw) >= 6 and (raw[0] & 15) == 8 and raw[0] >> 4 <= 7 and header % 31 == 0
    gzip = identified in (b'application/gzip', b'application/x-gzip') and len(raw) > 10
    if deflate or gzip:
        inflater = zlib.decompressobj(31 if gzip else 15)
        try:
            decoded = inflater.decompress(raw, cap + 1)
        except zlib.error:
            if gzip or name.lower().endswith(('.zlib', '.gz')):
                raise
        else:
            if not decoded and not inflater.eof and not gzip and not name.lower().endswith('.zlib'):
                _decoded_text(raw, shortest, observe, budget)
                return
            if len(decoded) > cap or not inflater.eof or inflater.unconsumed_tail:
                raise ValueError('Incomplete or oversized deflate stream.')
            emit(decoded)
            _fields('', decoded, shortest, observe, budget, depth+1)
            if inflater.unused_data:
                _fields('', inflater.unused_data, shortest, observe, budget, depth+1)
            return
    _decoded_text(raw, shortest, observe, budget)


def _inspect(name, stream, size, budget, observe, shortest, layer, *, limit):
    try:
        if type(size) is not int or not 0 <= size <= limit or shortest < 1:
            raise ValueError('Document input limit.')
        if budget is None:
            budget = ImageBudget({'rawBytes': max(1, size), 'workBytes': 4 * _MAX_FIELD, 'seconds': 60}, monotonic())
        budget.check()
        raw = stream.read(size + 1)
        if len(raw) != size:
            raise ValueError('Document length mismatch.')
        _fields(name, raw, shortest, observe, budget)
    except PrivacyHold:
        raise
    except Exception:
        raise PrivacyHold('document-unreadable', None, layer) from None


def inspect_stream(name, stream, size, budget, observe, *, binary, shortest_term):
    _inspect(name, stream, size, budget, observe, shortest_term, 'archive-document', limit=_MAX_FIELD)


def inspect_document(name, fd, size, budget, observe, *, binary, shortest_term):
    try:
        start = os.lseek(fd, 0, os.SEEK_CUR)
        with os.fdopen(os.dup(fd), 'rb') as stream:
            try:
                stream.seek(0)
                # Authenticated binary members can be larger than any decoded field.
                limit = _MAX_MOUNTED_BINARY_INPUT if binary else _MAX_FIELD
                _inspect(name, stream, size, budget, observe, shortest_term, 'mounted-document', limit=limit)
            finally:
                os.lseek(fd, start, os.SEEK_SET)
    except OSError:
        raise PrivacyHold('document-unreadable', None, 'mounted-document') from None
