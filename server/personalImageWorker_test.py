"""Model-free exercise of the production image worker's private output branch."""
import types
import unittest
from unittest.mock import patch
import mlxRuntimeWorker as worker


class PersonalImageTests(unittest.TestCase):
    def test_resident_image_returns_rgb_without_using_a_file_or_image_metadata(self):
        pixels = b'L' * (512*512*3)
        image = types.SimpleNamespace(size=(512,512), convert=lambda mode: types.SimpleNamespace(tobytes=lambda: pixels))
        generated = types.SimpleNamespace(image=image, prompt='other metadata', image_path='/synthetic/nonexported')
        renderer = types.SimpleNamespace(generate_image=lambda **options: generated)
        req = dict(op='image', mode='image', personalRgb=True, prompt='synthetic', width=512, height=512, steps=4)
        view = types.SimpleNamespace(profile={'id': 'flux2-klein-4b-4bit-mlx'})
        with patch.dict(worker.media_files, image=view), patch.object(worker,'image_status',return_value=(True,'fixture')), patch.object(worker,'image_model',renderer), patch.object(worker,'load_image_model',return_value=renderer), patch.object(worker.os,'makedirs',side_effect=AssertionError('unwanted file output')):
            result = worker.generate_image(req)
            self.assertEqual(set(result), {'ok','mode','runtime','rgb'})
            self.assertEqual(worker.base64.b64decode(result['rgb']), pixels)
            for extra in ({'outputPath':'/tmp/unwanted.png'}, {'width':1024}, {'steps':8}):
                with self.assertRaises(ValueError):
                    worker.generate_image({**req, **extra})
            with patch.object(worker,'image_model',None), self.assertRaises(ValueError):
                worker.generate_image(req)


if __name__ == '__main__':
    unittest.main()
