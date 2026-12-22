"""Local engineering bundle sealing only; no Developer ID, entitlements or notarization."""
from pathlib import Path
import hashlib
import struct
import subprocess

def verify_app(app):
    subprocess.run(['/usr/bin/codesign','--verify','--strict','--verbose=2',str(app)],check=True)

def seal_app(app):
    subprocess.run(['/usr/bin/codesign','--force','--sign','-','--timestamp=none',str(app)],check=True)
    verify_app(app)

def sections(executable):
    """Prove every file-backed Mach-O section is unchanged when resealing a copied viewer."""
    data=Path(executable).read_bytes()
    if struct.unpack_from('<I',data)[0]!=0xfeedfacf:raise ValueError('Expected thin Mach-O64')
    count=struct.unpack_from('<I',data,16)[0];offset=32;result={}
    for _ in range(count):
        command,size=struct.unpack_from('<II',data,offset)
        if command==0x19:
            nsects=struct.unpack_from('<I',data,offset+64)[0]
            for i in range(nsects):
                section=offset+72+i*80
                name=data[section:section+16].split(b'\0')[0].decode();segment=data[section+16:section+32].split(b'\0')[0].decode()
                length=struct.unpack_from('<Q',data,section+40)[0];start=struct.unpack_from('<I',data,section+48)[0]
                flags=struct.unpack_from('<I',data,section+64)[0]&0xff
                if flags in (1,12,18):continue # zero-fill/TLS zero-fill have no file bytes
                if start+length>len(data):raise ValueError('Mach-O section bounds invalid')
                result[segment+'/'+name]={'bytes':length,'sha256':hashlib.sha256(data[start:start+length]).hexdigest()}
        offset+=size
    if not result:raise ValueError('No native sections')
    return result
