"""Locate identity fields only in the signed member's verified CMS certificate set."""
from hashlib import sha256
import os
from pathlib import Path
import struct
import subprocess
import tempfile

from installer_private_der import _field, _Invalid

_SIGNED_DATA = bytes.fromhex('2a864886f70d010702')
_DATA = bytes.fromhex('2a864886f70d010701')
_MAX_CMS = 8 * 1024 * 1024


def _expect(ok):
    if not ok:
        raise ValueError('Unverified certificate field.')


def _node(raw, start, end, tag):
    (kind, body), stop = _field(raw, start, end)
    _expect(kind == tag)
    return stop - len(body), stop


def _container(raw, start, end, tag):
    # Apple's detached CMS can use indefinite BER wrappers around definite DER certificates.
    if start + 2 <= end and raw[start:start+2] == bytes((tag,128)):
        return start+2, end, True
    content, stop = _node(raw,start,end,tag)
    return content, stop, False


def _dn_spans(raw, start, end):
    spans = []
    while start < end:
        attribute, start = _node(raw,start,end,0x31)
        while attribute < start:
            oid, attribute = _node(raw,attribute,start,0x30)
            _, value = _node(raw,oid,attribute,6)
            (tag, body), stop = _field(raw,value,attribute)
            _expect(stop == attribute)
            if tag in (12,19,20,22,28,30) and body:
                spans.append((stop-len(body),stop))
    return spans


def certificate_spans(cms, verified_chain, *, include_pin=False):
    """DER byte offsets relative to this CMS. Other SignerInfo and certificate fields stay outside."""
    if not verified_chain or not 0 < len(cms) <= _MAX_CMS:
        return ()
    try:
        raw = memoryview(cms)
        pos, end, _ = _container(raw,0,len(raw),0x30)
        value, pos = _node(raw,pos,end,6)
        _expect(raw[value:pos] == _SIGNED_DATA)
        pos, end, _ = _container(raw,pos,end,0xA0)
        pos, end, _ = _container(raw,pos,end,0x30)
        _, pos = _node(raw,pos,end,2)
        _, pos = _node(raw,pos,end,0x31)
        value, envelope_end, indefinite = _container(raw,pos,end,0x30)
        value, pos = _node(raw,value,envelope_end,6)
        _expect(raw[value:pos] == _DATA)
        if indefinite:
            _expect(raw[pos:pos+2] == b'\0\0')
            pos += 2
        else:
            _expect(pos == envelope_end)
        pos, end = _node(raw,pos,end,0xA0)
        fields=[]
        while pos < end:
            cert = pos
            tbs, pos = _node(raw,cert,end,0x30)
            if not any(raw[cert:pos] == member for member in verified_chain):
                continue
            field, tbs_end = _node(raw,tbs,pos,0x30)
            if raw[field] == 0xA0:
                _,field = _node(raw,field,tbs_end,0xA0)
            for tag in (2,0x30):
                _,field = _node(raw,field,tbs_end,tag)
            issuer,field = _node(raw,field,tbs_end,0x30)
            spans = _dn_spans(raw,issuer,field)
            _,field = _node(raw,field,tbs_end,0x30)
            subject,field = _node(raw,field,tbs_end,0x30)
            spans.extend(_dn_spans(raw,subject,field))
            if include_pin:
                pin = sha256(raw[cert:pos]).hexdigest()
                fields.extend((a,b,pin) for a,b in spans)
            else:
                fields.extend(spans)
        return tuple(sorted(fields))
    except (_Invalid, ValueError, IndexError):
        return ()


def _read(fd, offset, length, end):
    _expect(0 <= offset <= end and 0 <= length <= end-offset)
    result = os.pread(fd,length,offset)
    _expect(len(result) == length)
    return result


def _slice(fd, hit, size):
    """Select the Mach-O architecture that contains the original hit offset."""
    header = _read(fd,0,8,size)
    magic,count = struct.unpack('>II',header)
    if magic not in (0xcafebabe,0xcafebabf):
        return 0,size
    _expect(1 <= count <= 32)
    width = 32 if magic == 0xcafebabf else 20
    table = _read(fd,8,count*width,size)
    matches = []
    architectures = set()
    extents = []
    for i in range(count):
        cpu, = struct.unpack_from('>I', table, i*width)
        _expect(cpu not in architectures)
        architectures.add(cpu)
        start,length = struct.unpack_from('>QQ' if width==32 else '>II',table,i*width+8)
        _expect(8+count*width <= start <= size and 0 < length <= size-start)
        _expect(all(start+length<=a or b<=start for a,b in extents))
        extents.append((start,start+length))
        if start <= hit < start+length:
            matches.append((start,start+length))
    _expect(len(matches)==1)
    return matches[0]


def _signature_cms(fd, hit):
    from key_helper_pin import LC_CODE_SIGNATURE
    size = os.fstat(fd).st_size
    base,end = _slice(fd,hit,size)
    magic,cpu,_,_,count,command_size,_,_ = struct.unpack('<8I',_read(fd,base,32,end))
    _expect(magic == 0xfeedfacf and cpu in (0x100000c,0x1000007))
    arch = 'arm64' if cpu == 0x100000c else 'x86_64'
    _expect(0 < count <= 8192 and 8*count <= command_size <= 1024*1024)
    commands = _read(fd,base+32,command_size,end)
    pos = 0
    signature = None
    for _ in range(count):
        kind,width = struct.unpack_from('<II',commands,pos)
        _expect(width >= 8 and width % 8 == 0 and pos+width <= len(commands))
        if kind == LC_CODE_SIGNATURE:
            _expect(width==16 and signature is None)
            offset,length = struct.unpack_from('<II',commands,pos+8)
            _expect(offset>=32+command_size and 12<=length<=16*1024*1024)
            signature=(base+offset,length)
        pos+=width
    _expect(pos==len(commands) and signature is not None)
    start,length=signature
    _expect(start<=hit<start+length and start+length<=end)
    offset,cms = _superblob_cms(fd,hit,start,length,end)
    return arch,offset,cms


def _udif_signature_cms(fd, hit):
    size = os.fstat(fd).st_size
    trailer_start = size-512
    trailer = _read(fd,trailer_start,512,size)
    _expect(struct.unpack_from('>4sII',trailer) == (b'koly',4,512))
    start,length = struct.unpack_from('>QQ',trailer,296)
    _expect(start <= hit < start+length <= trailer_start and 12 <= length <= 16*1024*1024)
    # The data fork, resource fork and property list cannot alias signature bytes.
    for field in (24,40,216):
        offset,extent = struct.unpack_from('>QQ',trailer,field)
        _expect(offset+extent <= start)
    return _superblob_cms(fd,hit,start,length,trailer_start,check_slots=True)


def _superblob_cms(fd, hit, start, length, end, *, check_slots=False):
    from key_helper_pin import CSMAGIC_EMBEDDED_SIGNATURE
    magic,total,slots=struct.unpack('>III',_read(fd,start,12,end))
    _expect(magic==CSMAGIC_EMBEDDED_SIGNATURE and 1<=slots<=128 and 12+8*slots<=total<=length)
    table=_read(fd,start+12,8*slots,start+total)
    offsets=[offset for kind,offset in struct.iter_unpack('>II',table) if kind==0x10000]
    _expect(len(offsets)==1 and offsets[0]>=12+slots*8)
    if check_slots:
        entries = list(struct.iter_unpack('>II',table))
        _expect(len({kind for kind,_ in entries}) == slots)
        previous = 12+8*slots
        for offset in sorted(off for _,off in entries):
            _expect(previous <= offset <= total-8)
            _,extent = struct.unpack('>II',_read(fd,start+offset,8,start+total))
            _expect(8 <= extent <= total-offset)
            previous = offset+extent
    wrapper=start+offsets[0]
    magic,n=struct.unpack('>II',_read(fd,wrapper,8,start+total))
    _expect(magic==0xfade0b01 and 8<n<=8+_MAX_CMS and wrapper+8<=hit<wrapper+n)
    return wrapper+8,_read(fd,wrapper+8,n-8,start+total)


def _codesign(*args):
    return subprocess.run(['/usr/bin/codesign',*args],check=True,capture_output=True,
                          stdin=subprocess.DEVNULL,timeout=20,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})


def _chain(fd, architecture, expected, chain_pins, *, image_requirement=None):
    import fcntl
    from installer_signing_trust import _TEAM, _matches
    _expect(_matches(_TEAM, expected.team))
    name=fcntl.fcntl(fd,fcntl.F_GETPATH,bytes(1024)).split(b'\0',1)[0]
    executable=Path(os.fsdecode(name))
    held=os.fstat(fd)
    _expect(os.path.samestat(held,executable.stat()))
    requirement='anchor apple generic and certificate leaf[subject.OU] = "'+expected.team+'" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
    candidates=[executable]+[p for p in executable.parents if p.suffix in ('.app','.framework')]
    if image_requirement is not None:
        candidates = [executable]
        requirement = image_requirement
    arch_flags = ('--architecture',architecture) if architecture else ()
    for candidate in candidates[:5]:
        try:
            _codesign('--verify','--strict',*arch_flags,'-R='+requirement,str(candidate))
            with tempfile.TemporaryDirectory() as work:
                prefix=str(Path(work)/'chain')
                result=_codesign('--display','--verbose=2',*arch_flags,
                                 '--extract-certificates='+prefix,str(candidate))
                lines=result.stderr.splitlines()
                mains=[os.fsdecode(line[len(b'Executable='):]) for line in lines if line.startswith(b'Executable=')]
                _expect(len(mains)==1 and os.path.samestat(held,os.stat(mains[0])))
                entries=list(Path(work).iterdir())
                _expect(len(entries)==len(chain_pins) and 1<=len(entries)<=12)
                chain=[]
                for i,pin in enumerate(chain_pins):
                    path=Path(prefix+str(i))
                    _expect(0<path.stat().st_size<=65536)
                    cert=path.read_bytes()
                    _expect(sha256(cert).hexdigest()==pin)
                    chain.append(cert)
                _expect(os.path.samestat(held,executable.stat()))
                return tuple(chain)
        except (ValueError,OSError,subprocess.SubprocessError):
            continue
    return ()


class MemberCertificateNames:
    """Lazily resolve a verified span after an actual identity hit in a held member."""
    def __init__(self, fd, signing, chain_pins, *, image_requirement=None):
        from installer_public_signing import require_public_line
        self.signing=require_public_line(signing)
        self.chain_pins=chain_pins
        self.image_requirement=image_requirement
        self.fd=fd
        self.spans=()

    def permits(self, start, end):
        if not any(a<=start and end<=b for a,b,_ in self.spans):
            try:
                if self.image_requirement is None:
                    arch,offset,cms=_signature_cms(self.fd,start)
                    chain=_chain(self.fd,arch,self.signing,self.chain_pins)
                else:
                    offset,cms=_udif_signature_cms(self.fd,start)
                    chain=_chain(self.fd,None,self.signing,self.chain_pins,image_requirement=self.image_requirement)
                self.spans=tuple((offset+a,offset+b,pin) for a,b,pin in certificate_spans(cms,chain,include_pin=True))
            except (ValueError,OSError,struct.error,subprocess.SubprocessError):
                return False
        return next((pin for a,b,pin in self.spans if a<=start<end<=b), None)
