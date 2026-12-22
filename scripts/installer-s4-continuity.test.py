"""Public synthetic Mach-O layout and signing-size observations. No native signer or credential."""
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

from installer_s4_continuity import verify_continuity


def name(value):
    return value.encode().ljust(16, b'\0')


def segment(label, vmaddr, vmsize, offset, size, sections=b''):
    return struct.pack('<II16sQQQQiiII', 0x19, 72+len(sections), name(label), vmaddr, vmsize,
                       offset, size, 5 if label=='__TEXT' else 1, 5 if label=='__TEXT' else 1,
                       len(sections)//80, 0) + sections


def public_image(signature=48, *, extra_uuid=False, vm_order=False, extra_dynamic=False):
    base = 0x100000000
    text_end, signature_offset = 1024, 1088
    code_offset = 896 if extra_dynamic else 640
    section = struct.pack('<16s16sQQIIIIIIII', name('__text'), name('__TEXT'), base+code_offset, 32,
                          code_offset, 2, 0, 0, 0x80000400, 0, 0, 0)
    text = segment('__TEXT', base, 0x4000, 0, text_end, section)
    link = segment('__LINKEDIT', base+0x4000, 0x4000, text_end, signature_offset-text_end+signature)
    uuid = struct.pack('<II16s', 0x1b, 24, bytes(range(16)))
    main = struct.pack('<IIQQ', 0x80000028,24,code_offset,0)
    build = struct.pack('<IIIIII', 0x32,24,1,13<<16,26<<16,0)
    functions = struct.pack('<IIII', 0x26,16,text_end,16)
    sig = struct.pack('<IIII',0x1d,16,signature_offset,signature)
    commands = [('text',text),('uuid',uuid),('link',link),('main',main),('build',build),('functions',functions),('sig',sig)]
    if extra_dynamic:
        def string_cmd(kind,head,value):
            payload=head+value+b'\0'
            size=(8+len(payload)+7)//8*8
            return struct.pack('<II',kind,size)+payload.ljust(size-8,b'\0')
        commands[-1:-1] = [
            ('symbols',struct.pack('<6I',2,24,text_end+16,1,text_end+32,8)),
            ('dynamic',struct.pack('<20I',0xb,80,0,1,1,0,1,0,0,0,0,0,0,0,text_end+56,1,0,0,0,0)),
            ('fixups',struct.pack('<4I',0x80000034,16,text_end+40,8)),
            ('exports',struct.pack('<4I',0x80000033,16,text_end+48,8)),
            ('data_code',struct.pack('<4I',0x29,16,text_end+60,0)),
            ('dylinker',string_cmd(0xe,struct.pack('<I',12),b'/usr/lib/dyld')),
            ('lib',string_cmd(0xc,struct.pack('<4I',24,2,1,1),b'/usr/lib/libSystem.B.dylib')),
            ('rpath',string_cmd(0x8000001c,struct.pack('<I',12),b'@executable_path')),
        ]
    if extra_uuid:
        commands.insert(2, ('source',struct.pack('<IIQ',0x2a,16,1)))
    if vm_order:
        commands[1],commands[2]=commands[2],commands[1]
    command_bytes=b''.join(cmd for _,cmd in commands)
    out=bytearray(struct.pack('<IIIIIIII', 0xfeedfacf,0x100000c,0,2,len(commands),len(command_bytes),0x200085,0)+command_bytes)
    positions={}
    pos=32
    for label,cmd in commands:
        positions[label]=pos
        pos+=len(cmd)
    out.extend(bytes(signature_offset-len(out)))
    out[code_offset:code_offset+32]=bytes(range(32))
    # Signature material is opaque to this continuity check. Strict platform verification is separate.
    out.extend(bytes([0x45 if signature==48 else 0x67])*signature)
    positions.update(code=code_offset,signature=signature_offset)
    return bytes(out), positions


def change(raw, offset, value, fmt='<I'):
    result=bytearray(raw)
    struct.pack_into(fmt,result,offset,value)
    return bytes(result)


class ContinuityTests(unittest.TestCase):
    def setUp(self):
        self.before,self.where=public_image()
        self.signed,_=public_image(80)

    def test_equal_or_changed_signature_length_and_content(self):
        for size in (32,48,80):
            for layout in ({},{'extra_uuid':True},{'vm_order':True}):
                with self.subTest(size=size,layout=layout):
                    compiled,loc=public_image(**layout)
                    signed,_=public_image(size,**layout)
                    if size==48:
                        signed=change(signed,loc['signature'],0xaf,'B')
                    self.assertIsNone(verify_continuity(compiled,compiled,signed))

    def test_observed_toolchain_command_shapes_and_linkedit_references(self):
        for size in (48,80):
            compiled,_=public_image(extra_dynamic=True)
            signed,_=public_image(size,extra_dynamic=True)
            self.assertIsNone(verify_continuity(compiled,compiled,signed))
        raw,p=public_image(extra_dynamic=True)
        for offset,value in [(p['symbols']+12,100000),(p['dynamic']+12,2),
                             (p['dylinker']+8,80),(p['lib']+8,4),
                             (p['build']+20,5),(p['exports']+8,1024),
                             (p['text']+60,1),(p['text']+72+64,0)]:
            malformed=change(raw,offset,value)
            with self.subTest(offset=offset,value=value),self.assertRaises(ValueError):
                verify_continuity(malformed,malformed,malformed)

    def test_apple_signature_allocation_within_and_across_an_arm64_page(self):
        compiled, pos = public_image()
        page = 0x4000
        with tempfile.TemporaryDirectory() as working:
            root = Path(working)
            original = root/'compiled'
            original.write_bytes(compiled)
            for allocation in (1024, 16320, 16336, 20480):
                with self.subTest(signature_bytes=allocation):
                    output = root/str(allocation)
                    subprocess.run(['/usr/bin/xcrun','codesign_allocate','-i',str(original),
                                    '-a','arm64',str(allocation),'-o',str(output)], check=True,
                                   capture_output=True, timeout=30,
                                   env={'PATH':'/usr/bin:/bin','HOME':str(root),'TMPDIR':str(root)})
                    allocated = output.read_bytes()
                    # The fixture has 64 bytes of __LINKEDIT before the signature.
                    size = 64+allocation
                    expected_vm = page if size <= page else 2*page
                    self.assertEqual(struct.unpack_from('<Q',allocated,pos['link']+32)[0],expected_vm)
                    self.assertEqual(struct.unpack_from('<Q',allocated,pos['link']+48)[0],size)
                    self.assertEqual(struct.unpack_from('<II',allocated,pos['sig']+8),(pos['signature'],allocation))
                    self.assertIsNone(verify_continuity(compiled,compiled,allocated))

    def test_refuses_unmeasured_linkedit_vm_sizes_and_unrelated_page_changes(self):
        original,p=public_image()
        within,_=public_image(1024)
        crossing,_=public_image(20480)
        crossing=change(crossing,p['link']+32,0x8000,'<Q')
        for signed,wrong in [(within,0x4001),(within,0x8000),(crossing,0x8001),(crossing,0xc000)]:
            with self.subTest(length=len(signed),vm=wrong),self.assertRaises(ValueError):
                verify_continuity(original,original,change(signed,p['link']+32,wrong,'<Q'))
        for offset in (p['link']+24,p['text']+32,p['uuid']+8,p['code']):
            with self.subTest(offset=offset),self.assertRaises(ValueError):
                verify_continuity(original,original,change(crossing,offset,crossing[offset]^1,'B'))

    def test_shrinking_signature_preserves_compilers_existing_linkedit_vm_reservation(self):
        original,p=public_image(20480)
        original=change(original,p['link']+32,0x8000,'<Q')
        smaller,_=public_image(1024)
        preserved=change(smaller,p['link']+32,0x8000,'<Q')
        self.assertIsNone(verify_continuity(original,original,preserved))
        with self.assertRaises(ValueError):
            verify_continuity(original,original,smaller)

    def test_entire_pre_sign_input_must_match_compile_including_old_signature(self):
        for pos in (self.where['code'],self.where['signature']):
            with self.subTest(pos=pos),self.assertRaises(ValueError):
                verify_continuity(self.before,change(self.before,pos,0x90,'B'),self.signed)

    def test_post_sign_immutable_bytes(self):
        for pos in (self.where['code'], self.where['uuid']+8, self.where['functions']+8,
                    self.where['link']+32, 500):
            with self.subTest(pos=pos),self.assertRaises(ValueError):
                verify_continuity(self.before,self.before,change(self.signed,pos,self.signed[pos]^1,'B'))

    def test_signature_extent_and_dataoff(self):
        p=self.where
        cases=[change(self.signed,p['sig']+8,p['signature']+16),
               change(self.signed,p['sig']+12,1),
               change(self.signed,p['link']+48,200,'<Q'),
               change(self.signed,p['link']+40,0,'<Q'),self.signed+b'X',self.signed[:-1]]
        for number,raw in enumerate(cases):
            with self.subTest(number=number),self.assertRaises(ValueError):
                verify_continuity(self.before,self.before,raw)

    def test_changed_dataoff_refuses_even_when_both_independent_layouts_are_consistent(self):
        original,p=self.before,self.where
        signed=self.signed[:p['signature']]+bytes(16)+self.signed[p['signature']:]
        signed=change(signed,p['sig']+8,p['signature']+16)
        signed=change(signed,p['link']+48,len(signed)-1024,'<Q')
        with self.assertRaises(ValueError):
            verify_continuity(original,original,signed)

    def test_rejects_malformed_and_unsupported_even_when_all_three_are_identical(self):
        base,p=self.before,self.where
        bad=[b'',base[:31],change(base,0,0xcafebabe),change(base,4,0x1000007),change(base,8,2),
             change(base,12,6),change(base,28,1),change(base,16,999),change(base,20,16),
             change(base,p['uuid'],0x7111),change(base,p['uuid']+4,0),change(base,p['main']+4,12),
             change(base,p['link']+64,1),change(base,p['link']+40,512,'<Q'),
             change(base,p['link']+32,4,'<Q'),change(base,p['link']+48,0,'<Q'),
             change(base,p['sig']+8,1023),change(base,p['sig']+12,0),
             change(base,p['functions']+8,p['signature']+8),change(base,p['functions']+12,96),
             change(base,p['text']+72+48,1024),change(base,p['text']+72+32,0xffffffffffffffff,'<Q'),
             base+b'X',base[:-1]]
        for number,raw in enumerate(bad):
            with self.subTest(number=number),self.assertRaises(ValueError):
                verify_continuity(raw,raw,raw)

    def test_duplicate_missing_or_nonterminal_signing_commands(self):
        before,p=self.before,self.where
        no_link=bytearray(before);no_link[p['link']+8:p['link']+24]=name('__DATA')
        duplicate_link=bytearray(before);duplicate_link[p['text']+8:p['text']+24]=name('__LINKEDIT')
        swapped=bytearray(before)
        swapped[p['functions']:p['sig']+16]=before[p['sig']:p['sig']+16]+before[p['functions']:p['sig']]
        for raw in [bytes(no_link),bytes(duplicate_link),change(before,p['functions'],0x1d),
                    change(before,p['sig'],0x29),bytes(swapped)]:
            with self.assertRaises(ValueError):
                verify_continuity(raw,raw,raw)

if __name__=='__main__':
    unittest.main()
