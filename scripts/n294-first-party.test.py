from pathlib import Path
import unittest
from installer_image_privacy import MountedContentScanner
class SourceMarkers(unittest.TestCase):
    def test_shipping_sources_keep_original_information(self):
        for leaf,offset in [('p3Custody.ts',8023),('p3LeafRenewal.ts',2545)]:
            data=(Path(__file__).resolve().parents[1]/'server'/leaf).read_bytes()
            for width in (17,8192,len(data)):
                with self.subTest(path=leaf,width=width):
                    notes=[]
                    scan=MountedContentScanner((b'fixture_identity',),information=lambda *a:notes.append(a))
                    stream=scan.stream(layer='mounted-file')
                    for i in range(0,len(data),width):stream(data[i:i+width])
                    stream.finish()
                    self.assertEqual(notes,[('unqualified-key-envelope',offset,'mounted-file')])
if __name__=='__main__':unittest.main()
