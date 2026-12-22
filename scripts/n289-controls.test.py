import json
import subprocess
import unittest
from installer_image_privacy import MountedContentScanner, PrivacyHold

class Escaped(unittest.TestCase):
    def test_generated_credentials(self):
        key=subprocess.check_output(['/usr/bin/openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048'],stderr=subprocess.DEVNULL).decode('ascii')
        for sample in (json.dumps({'private_key':key}),"const credential = " + " + ".join(json.dumps(line) for line in key.splitlines(keepends=True))):
            data=sample.encode()
            for chunk_size in (1,17,8192):
                scanner=MountedContentScanner((b'fixture_identity',))
                stream=scanner.stream(layer='mounted-file')
                with self.assertRaises(PrivacyHold) as caught:
                    for i in range(0,len(data),chunk_size): stream(data[i:i+chunk_size])
                    stream.finish()
                self.assertEqual((caught.exception.rule,caught.exception.offset,caught.exception.layer),('credential-header',data.index(b'-----'), 'mounted-file'))
if __name__=='__main__':unittest.main()
