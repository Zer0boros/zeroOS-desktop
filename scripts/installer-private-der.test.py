"""Private keys are generated in memory or anonymous pipes, never stored as fixtures."""
import subprocess
import unittest

import installer_private_der as der


def openssl(*arguments, data=b''):
    return subprocess.run(['/usr/bin/openssl', *arguments], input=data, capture_output=True,
                          check=True, timeout=15).stdout


def tlv(tag, body):
    size = len(body)
    if size < 128:
        length = bytes([size])
    else:
        encoded = size.to_bytes((size.bit_length()+7)//8, 'big')
        length = bytes([128+len(encoded)]) + encoded
    return bytes([tag]) + length + body


def fields(raw):
    return [(tag, bytes(value)) for tag, value in der._fields(der._one(memoryview(raw), 48))]


def sequence(parts):
    return tlv(48, b''.join(tlv(tag, value) for tag, value in parts))


def scan(data, step):
    stream = der.DerStream()
    hits = []
    for pos in range(0, len(data), step):
        hits.extend(stream.feed(data[pos:pos+step]))
    hits.extend(stream.finish())
    return hits


class CompleteDER(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rsa = openssl('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048')
        ec = openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout')
        cls.rsa = openssl('rsa','-outform','DER',data=rsa)
        cls.ec = openssl('ec','-outform','DER',data=ec)
        cls.pkcs8 = openssl('pkcs8','-topk8','-nocrypt','-outform','DER',data=ec)
        cls.encrypted = openssl('pkcs8','-topk8','-v2','aes-256-cbc','-passout','pass:ephemeral-unit',
                                '-outform','DER',data=rsa)

    def test_complete_private_keys_have_original_stream_offsets(self):
        for item, rule in [(self.rsa,'credential-der-integers'),(self.ec,'credential-der-scalar'),
                           (self.pkcs8,'credential-der-container'),(self.encrypted,'credential-der-container')]:
            self.assertEqual(der.classify_object(item),rule)
            for step in (1,19,len(item)+7):
                self.assertIn((rule,7),scan(b'prefix!'+item,step))

    def test_rsa_requires_minimal_integers_and_consistent_crt(self):
        original = fields(self.rsa)
        for i in range(1,9):
            changed = original.copy()
            tag, value = changed[i]
            changed[i] = (tag, value[:-1]+bytes([value[-1]^4]))
            self.assertIn(der.classify_object(sequence(changed)), (None, 'unqualified-der-container'))
        original[1] = (2,b'\0'+original[1][1])
        self.assertIsNone(der.classify_object(sequence(original)))

    def test_ec_requires_named_curve_scalar_and_matching_public_point(self):
        parts=fields(self.ec)
        self.assertTrue(any(tag == 161 for tag, _ in parts))
        for index in (1,len(parts)-1):
            changed=parts.copy()
            tag,value=changed[index]
            changed[index]=(tag,value[:-1]+bytes([value[-1]^1]))
            self.assertIn(der.classify_object(sequence(changed)), (None, 'unqualified-der-container'))
        parts[1]=(4,bytes(len(parts[1][1])))
        self.assertEqual(der.classify_object(sequence(parts)), 'unqualified-der-container')

    def test_short_openssl_scalar_remains_held_with_or_without_corresponding_public_point(self):
        from base64 import b64decode, b64encode
        from installer_private_pem import PemStream
        # The platform generator occasionally emits a minimal-width positive scalar.
        for _ in range(8192):
            pem = openssl('genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:prime256v1')
            outer = fields(b64decode(b''.join(pem.splitlines()[1:-1])))
            inner = fields(outer[2][1])
            if 0 < len(inner[1][1]) < 32:
                break
        else:
            self.fail('No short scalar from the bounded native control generator.')
        self.assertIn(161, dict(inner))
        def classify(parts):
            encoded = b64encode(sequence([*outer[:2], (4,sequence(parts)), *outer[3:]]))
            header, footer = pem.splitlines()[0], pem.splitlines()[-1]
            data = b'\n'.join([header, encoded, footer, b''])
            stream = PemStream()
            return stream.feed(data)+stream.finish()
        self.assertIn(('credential-header',0), classify(inner))
        self.assertIn(('unqualified-key-envelope',0), classify([row for row in inner if row[0]!=161]))
        tag, point = inner[-1]
        self.assertEqual(tag,161)
        self.assertIn(('unqualified-key-envelope',0), classify(inner[:-1]+[(tag,point[:-1]+bytes([point[-1]^1]))]))

    def test_pkcs8_requires_appropriate_inner_type(self):
        parts=fields(self.pkcs8)
        parts[2]=(4,self.rsa)
        self.assertEqual(der.classify_object(sequence(parts)), 'unqualified-der-container')
        parts[2]=(4,tlv(4,b'public text'))
        self.assertEqual(der.classify_object(sequence(parts)), 'unqualified-der-container')

    def test_rfc8410_nested_octets_and_absent_parameters(self):
        import secrets
        for suffix,size in ((110,32),(111,56),(112,32),(113,57)):
            oid=bytes((43,101,suffix))
            seed=secrets.token_bytes(size)
            parts=[(2,bytes([0])),(48,tlv(6,oid)),(4,tlv(4,seed))]
            self.assertEqual(der.classify_object(sequence(parts)),'credential-der-container')
            for invalid in [(4,seed),(4,tlv(4,seed[:-1]))]:
                self.assertEqual(der.classify_object(sequence(parts[:-1]+[invalid])), 'unqualified-der-container')
            parts[1]=(48,tlv(6,oid)+tlv(5,b''))
            self.assertEqual(der.classify_object(sequence(parts)), 'unqualified-der-container')

    def test_encrypted_kdf_iv_length_and_ciphertext_must_agree(self):
        parts=fields(self.encrypted)
        algorithm=der._fields(memoryview(parts[0][1]))
        components=der._fields(algorithm[1][1])
        cipher=der._fields(components[1][1])
        pbkdf=der._fields(components[0][1])
        kparams=der._fields(pbkdf[1][1])
        def block(kdf_params,iv,ciphertext):
            kdf=sequence([pbkdf[0],(48,b''.join(tlv(t,bytes(v)) for t,v in kdf_params))])
            scheme=sequence([cipher[0],(4,iv)])
            alg=sequence([algorithm[0],(48,kdf+scheme)])
            return tlv(48,alg+tlv(4,ciphertext))
        iv=bytes(cipher[1][1]);ciphertext=parts[1][1]
        for malformed in (block(kparams,iv[:-1],ciphertext),block(kparams,iv,ciphertext[:-1]),
                          block([kparams[0],(2,b'\0')]+kparams[2:],iv,ciphertext)):
            self.assertEqual(der.classify_object(malformed), 'unqualified-der-container')

    def test_public_layout_and_unknown_private_wrapper_are_distinct(self):
        oid=bytes.fromhex('2a0304')
        body=sequence([(48,tlv(6,oid)+tlv(5,b'')),(4,b'public digest material')])
        self.assertIsNone(der.classify_object(body))
        unknown=sequence([(2,b'\0'),(48,tlv(6,oid)),(4,tlv(4,b'arbitrary'))])
        self.assertEqual(der.classify_object(unknown),'unqualified-der-container')

    def test_nested_keys_and_incomplete_objects(self):
        wrapped=tlv(48,tlv(4,b'prefix'+self.rsa))
        self.assertIn(('credential-der-integers',wrapped.index(self.rsa)),scan(wrapped,3))
        truncated=self.rsa[:-2]
        self.assertEqual(der.classify_object(truncated), 'unqualified-der-container')
        self.assertIn(('unqualified-der-container',0),scan(truncated,1))
        self.assertEqual(der.classify_object(self.rsa+b'.'), 'unqualified-der-container')

if __name__=='__main__':
    unittest.main()
