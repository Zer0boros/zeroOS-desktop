"""Build-only byte continuity for the release's thin, little-endian arm64 Mach-O executable."""
import struct
from typing import NamedTuple

from key_helper_pin import MAX_HELPER


_ARM64_PAGE = 0x4000


def _require(condition):
    if not condition:
        raise ValueError('Unsupported or inconsistent helper Mach-O continuity.')


def _name(raw):
    value, _, padding = raw.partition(b'\0')
    _require(value and not any(padding) and all(32 < c < 127 for c in value))
    return value


def _no_overlap(spans):
    end = 0
    for start, finish in sorted(spans):
        _require(start >= end)
        end = finish


class _Segment(NamedTuple):
    name: bytes
    vmaddr: int
    vmsize: int
    offset: int
    size: int
    command: int


def _segment(raw, cmd, cmdsize):
    label, vm, vm_size, fileoff, size, maximum, initial, nsects, flags = struct.unpack_from('<16sQQQQiiII',raw,cmd+8)
    label = _name(label)
    _require(label in {b'__PAGEZERO', b'__TEXT', b'__DATA_CONST', b'__DATA', b'__LINKEDIT',
                       b'__AUTH_CONST', b'__AUTH'})
    _require(cmdsize == 72+nsects*80 and fileoff+size <= len(raw) and size <= vm_size
             and vm+vm_size <= 1<<64 and 0 <= initial <= 7 and 0 <= maximum <= 7 and not (initial & ~maximum))
    if label == b'__TEXT':
        _require(initial & 4)
    if label == b'__LINKEDIT':
        _require(not nsects and size)
    if label == b'__PAGEZERO':
        _require(not nsects and not vm and not fileoff and not size)
    section_vms, section_files, code = [], [], []
    for index in range(nsects):
        start = cmd+72+80*index
        sect, seg, addr, length, offset, align, reloff, nreloc, attributes = struct.unpack_from('<16s16sQQIIIII',raw,start)
        section_name = _name(sect)
        _require(_name(seg) == label and vm <= addr <= addr+length <= vm+vm_size and align <= 31)
        # Linked helper sections carry no object-file relocation records.
        _require(not reloff and not nreloc)
        if length:
            section_vms.append((addr,addr+length))
        if (attributes & 0xff) in {1,12,18}:  # zero-fill section types have no file bytes
            _require(not offset)
        elif length:
            _require(fileoff <= offset <= offset+length <= fileoff+size and addr-vm == offset-fileoff
                     and offset % (1<<align) == 0)
            section_files.append((offset,offset+length))
            if label == b'__TEXT' and section_name == b'__text' and attributes & 0x80000400:
                code.append((offset,offset+length))
    _no_overlap(section_vms)
    _no_overlap(section_files)
    return _Segment(label,vm,vm_size,fileoff,size,cmd),section_files,code


def _string(raw, cmd, size, prefix):
    offset, = struct.unpack_from('<I',raw,cmd+8)
    _require(offset == prefix and offset < size)
    field = raw[cmd+offset:cmd+size]
    value, terminator, padding = field.partition(b'\0')
    _require(value and terminator and not any(padding))


class _Layout(NamedTuple):
    linkedit_command: int
    signature_size_pos: int
    dataoff: int


def _layout(raw):
    _require(32 <= len(raw) <= MAX_HELPER)
    magic, cpu, subtype, kind, ncmds, command_bytes, _, reserved = struct.unpack_from('<8I',raw)
    end = 32+command_bytes
    _require((magic,cpu,subtype,kind,reserved) == (0xfeedfacf,0x0100000c,0,2,0)
             and 0 < ncmds <= command_bytes//8 and end <= len(raw))
    segments, seen, link_data = {}, set(), []
    text_sections, code_sections = [], []
    symbols = dynamic_symbols = None
    signature = entry = None
    cmd = 32
    for index in range(ncmds):
        _require(cmd+8 <= end)
        kind, size = struct.unpack_from('<II',raw,cmd)
        _require(size >= 8 and size%8 == 0 and cmd+size <= end)
        # Segment, dependency and search path commands can repeat. The remaining supported kinds are unique.
        if kind not in {0x19,0xc,0x80000018,0x8000001c}:
            _require(kind not in seen)
        seen.add(kind)
        if kind == 0x19:  # LC_SEGMENT_64
            _require(size >= 72)
            segment, sections, code = _segment(raw,cmd,size)
            _require(segment.name not in segments)
            segments[segment.name] = segment
            if segment.name == b'__TEXT':
                text_sections, code_sections = sections, code
        elif kind == 0x1d:  # LC_CODE_SIGNATURE
            _require(size == 16 and index == ncmds-1)
            dataoff, datasize = struct.unpack_from('<II',raw,cmd+8)
            _require(dataoff >= end and dataoff%16 == 0 and datasize > 0 and dataoff+datasize == len(raw))
            signature = (cmd+12,dataoff)
        elif kind in {0x80000033,0x80000034,0x26,0x29}:  # exports, chained fixups, function starts, data in code
            _require(size == 16)
            link_data.append(struct.unpack_from('<II',raw,cmd+8))
        elif kind == 0x2:  # LC_SYMTAB
            _require(size == 24)
            symoff,symbols,stroff,strsize = struct.unpack_from('<4I',raw,cmd+8)
            link_data.extend([(symoff,symbols*16),(stroff,strsize)])
        elif kind == 0xb:  # LC_DYSYMTAB
            _require(size == 80)
            fields = struct.unpack_from('<18I',raw,cmd+8)
            dynamic_symbols = fields[:6]
            # Table of contents, module and external reference tables belong to older layouts.
            _require(not any(fields[6:12]))
            for off, count, width in [(fields[12],fields[13],4),(fields[14],fields[15],8),(fields[16],fields[17],8)]:
                link_data.append((off,count*width))
        elif kind == 0x1b:  # LC_UUID
            _require(size == 24)
        elif kind == 0x32:  # LC_BUILD_VERSION
            _require(size >= 24)
            platform, _, _, tools = struct.unpack_from('<4I',raw,cmd+8)
            _require(platform == 1 and size == 24+tools*8)
        elif kind == 0x2a:  # LC_SOURCE_VERSION
            _require(size == 16)
        elif kind == 0x80000028:  # LC_MAIN
            _require(size == 24)
            entry, = struct.unpack_from('<Q',raw,cmd+8)
        elif kind in {0xe,0x8000001c}:  # LC_LOAD_DYLINKER, LC_RPATH
            _require(size >= 16)
            _string(raw,cmd,size,12)
        elif kind in {0xc,0x80000018}:  # LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB
            _require(size >= 32)
            _, stamp = struct.unpack_from('<II',raw,cmd+8)
            _string(raw,cmd,size,28 if stamp == 0x1a741800 else 24)
        else:
            raise ValueError('Unsupported Mach-O load command for the official helper.')
        cmd += size
    _require(cmd == end and signature is not None and b'__TEXT' in segments and b'__LINKEDIT' in segments)
    _no_overlap([(s.offset,s.offset+s.size) for s in segments.values() if s.size])
    _no_overlap([(s.vmaddr,s.vmaddr+s.vmsize) for s in segments.values() if s.vmsize])
    text, link = segments[b'__TEXT'], segments[b'__LINKEDIT']
    signature_pos, dataoff = signature
    _require(text.offset == 0 and text.size >= end and text_sections and all(start >= end for start,_ in text_sections)
             and entry is not None and any(start <= entry < finish for start,finish in code_sections))
    _require(link.offset >= end and link.offset <= dataoff and link.offset+link.size == len(raw))
    if dynamic_symbols is not None:
        _require(symbols is not None)
        for start,count in zip(dynamic_symbols[::2],dynamic_symbols[1::2]):
            _require(start+count <= symbols)
    for offset, length in link_data:
        _require((length == 0 and offset == 0) or link.offset <= offset <= offset+length <= dataoff)
    _no_overlap([(offset,offset+length) for offset,length in link_data if length])
    return _Layout(link.command,signature_pos,dataoff)


def verify_continuity(compiled: bytes, before_sign: bytes, signed: bytes) -> None:
    """Compare complete pre-sign bytes and permit only the measured arm64 signature allocation.

    The controller must independently verify the signed blob, identifier, requirement, team and hardened flags.
    """
    _require(all(type(b) is bytes and 0 < len(b) <= MAX_HELPER for b in (compiled,before_sign,signed)))
    _require(compiled == before_sign)
    first, last = _layout(compiled), _layout(signed)
    _require(first == last)
    vm_pos = first.linkedit_command + 32
    file_size_pos = first.linkedit_command + 48
    old_vm, file_offset, _ = struct.unpack_from('<QQQ', compiled, vm_pos)
    new_vm, _, new_size = struct.unpack_from('<QQQ', signed, vm_pos)
    signature_size, = struct.unpack_from('<I', signed, first.signature_size_pos)
    expected_size = first.dataoff - file_offset + signature_size
    # codesign_allocate keeps an existing reservation, growing only to the next arm64 page.
    expected_vm = old_vm
    if expected_size > old_vm:
        expected_vm = (expected_size + _ARM64_PAGE - 1) // _ARM64_PAGE * _ARM64_PAGE
    _require(new_size == expected_size and new_vm == expected_vm)

    left, right = memoryview(compiled), memoryview(signed)
    start = 0
    for pos, width in sorted(((vm_pos,8),(file_size_pos,8),(first.signature_size_pos,4))):
        _require(start <= pos and pos+width <= first.dataoff and left[start:pos] == right[start:pos])
        start = pos+width
    _require(left[start:first.dataoff] == right[start:first.dataoff])
