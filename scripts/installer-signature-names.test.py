"""Generate disposable certificate controls; all signing material stays in memory."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from installer_signature_names import certificate_spans


class CertificateNames(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from datetime import datetime, timedelta, timezone
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID
        cls.name = b'N297 Synthetic Signer'
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cls.name.decode())])
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        now = datetime.now(timezone.utc)
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
                .serial_number(308).not_valid_before(now-timedelta(hours=1)).not_valid_after(now+timedelta(days=1))
                .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()),critical=False)
                .sign(key,hashes.SHA256()))
        cls.test_cert, cls.test_key = cert,key
        cls.der = cert.public_bytes(serialization.Encoding.DER)
        from cryptography.hazmat.primitives.serialization import pkcs7
        # The second certificate is in the same CMS and uses the same subject and issuer.
        extra = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
                 .serial_number(316).not_valid_before(now-timedelta(hours=1)).not_valid_after(now+timedelta(days=1))
                 .sign(key,hashes.SHA256()))
        cls.lookalike = extra.public_bytes(serialization.Encoding.DER)
        cls.with_extra = (pkcs7.PKCS7SignatureBuilder().set_data(b'synthetic code directory')
                          .add_signer(cert,key,hashes.SHA256()).add_certificate(extra)
                          .sign(serialization.Encoding.DER,[pkcs7.PKCS7Options.DetachedSignature]))
        cls.cms = {}
        for use_ski, include_extra in ((False,False),(True,False),(True,True)):
            # Pipes expose only the ephemeral certificate/key to this signer process.
            cf, cw = os.pipe()
            kf, kw = os.pipe()
            try:
                os.write(cw, cert.public_bytes(serialization.Encoding.PEM))
                os.write(kw, key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
                os.close(cw); os.close(kw)
                argv=['/usr/bin/openssl','cms','-sign','-binary','-outform','DER','-signer',f'/dev/fd/{cf}','-inkey',f'/dev/fd/{kf}']
                if use_ski: argv.append('-keyid')
                with tempfile.TemporaryFile() as extra_cert:
                    if include_extra:
                        extra_cert.write(extra.public_bytes(serialization.Encoding.PEM))
                        extra_cert.seek(0)
                        argv.extend(['-certfile',f'/dev/fd/{extra_cert.fileno()}'])
                    body = subprocess.run(argv,input=b'synthetic code directory',pass_fds=(cf,kf,extra_cert.fileno()),
                                          capture_output=True,check=True).stdout
                    if include_extra:
                        cls.ski_with_extra = body
                    else:
                        cls.cms[use_ski] = body
            finally:
                os.close(cf);os.close(kf)

    def test_only_verified_certificate_among_two_with_same_name(self):
        spans = certificate_spans(self.with_extra, (self.der,))
        self.assertIn(self.lookalike, self.with_extra)
        self.assertIn(self.der, self.with_extra)
        exact = self.with_extra.index(self.der)
        other = self.with_extra.index(self.lookalike)
        self.assertEqual(len(spans), 2)
        for start, stop in spans:
            self.assertEqual(self.with_extra[start:stop], self.name)
            self.assertLessEqual(exact, start)
            self.assertLessEqual(stop, exact+len(self.der))
            self.assertFalse(other <= start < other+len(self.lookalike))

    def test_hit_must_begin_in_cms_body(self):
        import struct
        from installer_signature_names import _signature_cms
        body = self.cms[True]
        signature = (struct.pack('>IIIII', 0xfade0cc0, 28+len(body), 1, 0x10000, 20)
                     + struct.pack('>II', 0xfade0b01, 8+len(body)) + body)
        header = struct.pack('<8I', 0xfeedfacf, 0x100000c, 0, 2, 1, 16, 0, 0)
        command = struct.pack('<4I', 0x1d, 16, 48, len(signature))
        with tempfile.TemporaryFile() as f:
            f.write(header+command+signature)
            f.flush()
            self.assertEqual(_signature_cms(f.fileno(), 76), ('arm64',76,body))
            with self.assertRaises(ValueError):
                _signature_cms(f.fileno(), 75)

    def test_displayed_main_must_match_held_member_and_team_must_be_valid(self):
        from hashlib import sha256
        from types import SimpleNamespace
        from unittest.mock import patch
        from installer_signature_names import _chain
        pins = (sha256(self.der).hexdigest(),)
        with tempfile.TemporaryDirectory() as work:
            held, other = (Path(work)/name for name in ('held','other'))
            held.touch()
            other.touch()
            def display(*args):
                if '--display' in args:
                    prefix = next(s.split('=',1)[1] for s in args if s.startswith('--extract-certificates='))
                    Path(prefix+'0').write_bytes(self.der)
                return SimpleNamespace(stderr=b'Executable='+os.fsencode(main))
            with held.open('rb') as f, patch('installer_signature_names._codesign', side_effect=display) as observe:
                team = SimpleNamespace(team='FIXTUREABC')
                main = held
                self.assertEqual(_chain(f.fileno(),'arm64',team,pins), (self.der,))
                main = other
                self.assertEqual(_chain(f.fileno(),'arm64',team,pins), ())
                observe.reset_mock()
                for bad in (None, 'short', 'FIXTUREAB!'):
                    with self.assertRaises(ValueError):
                        _chain(f.fileno(),'arm64',SimpleNamespace(team=bad),pins)
                observe.assert_not_called()

    def test_udif_verifier_uses_image_role_and_held_file_only(self):
        from hashlib import sha256
        from types import SimpleNamespace
        from unittest.mock import patch
        from installer_signature_names import _chain
        team = SimpleNamespace(team='FIXTUREABC')
        pins = (sha256(self.der).hexdigest(),)
        requirement = 'identifier "local.zeroos.installer.image" and anchor apple generic'
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()/'container.app'
            folder.mkdir()
            image = folder/'image.dmg'
            image.touch()
            def verify(*args):
                self.assertEqual(args[-1],str(image))
                self.assertNotIn('--architecture',args)
                if '--verify' in args:
                    self.assertIn('-R='+requirement,args)
                else:
                    prefix = next(arg.split('=',1)[1] for arg in args if arg.startswith('--extract-certificates='))
                    Path(prefix+'0').write_bytes(self.der)
                return SimpleNamespace(stderr=b'Executable='+os.fsencode(displayed))
            with image.open('rb') as f, patch('installer_signature_names._codesign',side_effect=verify):
                displayed = image
                self.assertEqual(_chain(f.fileno(),None,team,pins,image_requirement=requirement),(self.der,))
                self.assertEqual(_chain(f.fileno(),None,team,('0'*64,),image_requirement=requirement),())
                displayed = folder
                self.assertEqual(_chain(f.fileno(),None,team,pins,image_requirement=requirement),())

    def test_only_issuer_and_subject_of_sitting_chain(self):
        for ski in (False,True):
            data=self.cms[ski]
            spans=certificate_spans(data,(self.der,))
            hits=[i for i in range(len(data)) if data.startswith(self.name,i)]
            allowed=[i for i in hits if any(a<=i and i+len(self.name)<=b for a,b in spans)]
            self.assertEqual(len(allowed),2)
            self.assertEqual(len(hits)-len(allowed),0 if ski else 1)
            self.assertEqual(certificate_spans(data,()),())
        self.assertEqual(certificate_spans(self.der,(self.der,)),())


    def test_scanner_reports_certificate_only_and_preserves_every_other_hold(self):
        from unittest.mock import patch
        from installer_image_privacy import MountedContentScanner, PrivacyHold
        from installer_public_signing import public_signing_line
        signing=public_signing_line({'schema':2,'kind':'developer-id','team':'FIXTUREABC','entitlementProfile':'a'*64,
            'identifiers':{'zeroOS.app':'local.zeroos.controller','ZER0.app':'local.zeroos.zer0',
                           'helper':'local.zeroos.zer0.keyhelper','issuer':'local.zeroos.installer.entry',
                           'carrier':'local.zeroos.update-delivery','outer':'local.zeroos.installer.delivery'}})
        def run(data,cms,term,*,width):
            notes=[]
            scanner=MountedContentScanner((term,),information=lambda *a:notes.append(a),
                                          signing=signing,chain_pins=('a'*64,))
            with tempfile.TemporaryFile() as f:
                f.write(data);f.flush()
                inspect=scanner.stream(layer='mounted-file',member_fd=f.fileno())
                # A separate native control exercises Apple validation against a real Developer ID leaf.
                with patch('installer_signature_names._signature_cms',return_value=('arm64',0,cms)), \
                     patch('installer_signature_names._chain',return_value=(self.der,)):
                    for pos in range(0,len(data),width):inspect(data[pos:pos+width])
                    inspect.finish()
            return notes
        for width in (13,1024*1024):
            cms=self.cms[True]
            hits=[i for i in range(len(cms)) if cms.startswith(self.name,i)]
            for term in (self.name,self.name.lower()):
                self.assertEqual(run(cms,cms,term,width=width),[('signer-certificate-name',i,'mounted-file') for i in hits])
            regular=self.cms[False]
            for data, signature, offset in ((regular,regular,regular.rindex(self.name)),
                                           (cms+self.der,cms,len(cms)+self.der.index(self.name)),
                                           (cms+b'prefix'+self.name,cms,len(cms)+6)):
                with self.assertRaises(PrivacyHold) as caught: run(data,signature,self.name,width=width)
                self.assertEqual((caught.exception.offset,caught.exception.layer),(offset,'mounted-file'))
            # Include the following ASN.1 byte so the matching span crosses the subject field's end.
            first=hits[0]; term=cms[first:first+len(self.name)+1]
            with self.assertRaises(PrivacyHold):run(cms,cms,term,width=width)
        for data in (self.name,self.der):
            with tempfile.TemporaryFile() as f:
                f.write(data);f.flush()
                scanner=MountedContentScanner((self.name,),signing=signing,chain_pins=('a'*64,))
                with self.assertRaises(PrivacyHold):scanner.stream(layer='mounted-file',member_fd=f.fileno())(data)
                with self.assertRaises(PrivacyHold):scanner.field(data,layer='document-field')

    def test_large_test_signed_macho_in_utc_zip_and_udzo(self):
        import hashlib
        import struct
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.serialization import pkcs7
        node = Path(os.environ['ZEROOS_QUALIFICATION_NODE']).read_bytes()
        self.assertEqual(hashlib.sha256(node).hexdigest(),
                         '27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1')
        # Sign the pinned thin binary's actual CodeDirectory, retaining its original signed pages.
        pos = 32
        signatures = []
        for _ in range(struct.unpack_from('<I',node,16)[0]):
            kind,width = struct.unpack_from('<II',node,pos)
            if kind == 0x1d:
                signatures.append(struct.unpack_from('<II',node,pos+8))
            pos += width
        (start,capacity), = signatures
        magic,_,count = struct.unpack_from('>III',node,start)
        self.assertEqual(magic,0xfade0cc0)
        slots = dict(struct.iter_unpack('>II',node[start+12:start+12+count*8]))
        cdir = start+slots[0]
        magic,length = struct.unpack_from('>II',node,cdir)
        self.assertEqual(magic,0xfade0c02)
        directory = node[cdir:cdir+length]
        cms = (pkcs7.PKCS7SignatureBuilder().set_data(directory).add_signer(self.test_cert,self.test_key,hashes.SHA256())
               .sign(serialization.Encoding.DER,[pkcs7.PKCS7Options.Binary,pkcs7.PKCS7Options.DetachedSignature]))
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            folder = root/'Large.app'
            folder.mkdir()
            (root/'cd').write_bytes(directory)
            (root/'cms').write_bytes(cms)
            (root/'test.pem').write_bytes(self.test_cert.public_bytes(serialization.Encoding.PEM))
            verified = subprocess.run(['/usr/bin/openssl','cms','-verify','-binary','-inform','DER','-in',str(root/'cms'),
                       '-content',str(root/'cd'),'-CAfile',str(root/'test.pem')],capture_output=True,check=True)
            self.assertEqual(verified.stdout,directory)
            cms_slot = slots[0x10000]
            self.assertTrue(all(offset<cms_slot for k,offset in slots.items() if k!=0x10000))
            new_length = cms_slot+8+len(cms)
            self.assertLessEqual(new_length,capacity)
            buf = bytearray(node)
            struct.pack_into('>I',buf,start+4,new_length)
            buf[start+cms_slot:start+capacity] = (struct.pack('>II',0xfade0b01,8+len(cms))+cms).ljust(capacity-cms_slot,b'\0')
            self.assertIn(self.name,buf)
            (folder/'node').write_bytes(buf)
            (folder/'node').chmod(0o755)
            zipped = root/'large.zip'
            image = root/'large.dmg'
            subprocess.run(['/usr/bin/env','TZ=UTC','/usr/bin/ditto','-c','-k','--norsrc','--keepParent',folder,zipped],check=True)
            # As in check_dependencies, repack the logical disk before measuring the entire UDZO.
            # Give APFS room for the 116 MiB fixture and reuse this layout for the raw control.
            packed = root/'packed.dmg'
            subprocess.run(['/usr/bin/hdiutil','create','-size','256m','-fs','APFS','-format','UDZO',
                            '-volname','Install zeroOS','-srcfolder',folder,packed],stdout=subprocess.PIPE,check=True,timeout=180)
            subprocess.run(['/usr/bin/hdiutil','convert',packed,'-format','UDZO','-o',image],
                           stdout=subprocess.PIPE,check=True,timeout=180)
            observations = {p.suffix:p.read_bytes().count(self.name) for p in (zipped,image)}
            print('Synthetic certificate raw matches:',observations,flush=True)
            self.assertEqual(observations,{'.zip':0,'.dmg':0})

            stored = root/'stored.zip'
            readonly = root/'readonly.dmg'
            subprocess.run(['/usr/bin/env','TZ=UTC','/usr/bin/ditto','-c','-k','--norsrc','--keepParent',
                            '--zlibCompressionLevel','0',folder,stored],check=True)
            subprocess.run(['/usr/bin/hdiutil','convert',packed,'-format','UDRO','-o',readonly],
                           stdout=subprocess.PIPE,check=True,timeout=180)
            for artifact in (stored,readonly):
                with self.subTest(control=artifact.name):
                    hits = artifact.read_bytes().count(self.name)
                    print(f'{artifact.name} raw matches: {hits}',flush=True)
                    self.assertGreater(hits,0)

    def test_native_developer_id_team_chain_and_embedded_subject(self):
        import hashlib
        import mmap
        from types import SimpleNamespace
        from cryptography import x509
        from cryptography.x509.oid import NameOID
        from installer_signature_names import _chain, _signature_cms
        node=Path(os.environ['ZEROOS_QUALIFICATION_NODE'])
        with tempfile.TemporaryDirectory() as work,node.open('rb') as f,mmap.mmap(f.fileno(),0,access=mmap.ACCESS_READ) as data:
            self.assertEqual(hashlib.sha256(data).hexdigest(),'27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1')
            prefix=str(Path(work)/'cert')
            subprocess.run(['/usr/bin/codesign','--display','--extract-certificates='+prefix,str(node)],capture_output=True,check=True)
            chain=tuple((Path(work)/('cert'+str(i))).read_bytes() for i in range(len(list(Path(work).iterdir()))))
            self.assertTrue(chain)
            pins=tuple(hashlib.sha256(c).hexdigest() for c in chain)
            name=x509.load_der_x509_certificate(chain[0]).subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value.encode()
            start=data.find(chain[0])
            self.assertGreaterEqual(start,0)
            hit=start+chain[0].index(name)
            arch,base,cms=_signature_cms(f.fileno(),hit)
            valid=_chain(f.fileno(),arch,SimpleNamespace(team='HX7739G8FX'),pins)
            self.assertEqual(valid==chain,True)
            self.assertTrue(any(base+a<=hit and hit+len(name)<=base+b for a,b in certificate_spans(cms,valid)))
            self.assertFalse(_chain(f.fileno(),arch,SimpleNamespace(team='BADTEAM123'),pins))
            self.assertFalse(_chain(f.fileno(),arch,SimpleNamespace(team='HX7739G8FX'),('0'*64,)+pins[1:]))

if __name__=='__main__':
    unittest.main()
