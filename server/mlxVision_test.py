"""Offline check of the Qwen attachment/template boundary, without model weights."""
import base64
from io import BytesIO
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from PIL import Image
from mlxVision import QwenVision


class VisionOrderTests(unittest.TestCase):
    def test_number_only_multiple_pictures_and_keep_input_order(self):
        class InspectedInputs(Exception):
            pass

        vision = QwenVision.__new__(QwenVision)
        vision.processor = object()
        vision.config = {"image_token_id": 100}
        messages = [{"role": "user", "content": "Describe these pictures in order."}]

        def png(color):
            with Image.new("RGB", (2, 2), color) as source, BytesIO() as buffer:
                source.save(buffer, format="PNG")
                return {"dataUrl": "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")}

        colors = [(255, 0, 0), (0, 0, 255), (0, 255, 0), (255, 255, 0)]
        attachments = [png(c) for c in colors]
        for indices in ([0], [0, 1], [1, 0], [3, 2, 1, 0]):
            with self.subTest(indices=indices):
                template = Mock(return_value="template output")

                def check_input(processor, *, images, prompts, **_):
                    self.assertIs(processor, vision.processor)
                    self.assertEqual(prompts, "template output")
                    self.assertEqual([im.getpixel((0, 0)) for im in images], [colors[i] for i in indices])
                    raise InspectedInputs()

                # Stop at the template boundary. Restoring sys.modules between
                # subtests must not unload and re-register a native MLX module.
                core = SimpleNamespace()
                modules = {
                    "mlx": SimpleNamespace(core=core),
                    "mlx.core": core,
                    "mlx_lm.models.cache": SimpleNamespace(make_prompt_cache=None),
                    "mlx_vlm.prompt_utils": SimpleNamespace(apply_chat_template=template),
                    "mlx_vlm.utils": SimpleNamespace(prepare_inputs=check_input, should_add_special_tokens=lambda *_: False),
                }
                with patch.dict("sys.modules", modules), self.assertRaises(InspectedInputs):
                    vision.describe(messages, [attachments[i] for i in indices], 48, Event())
                template.assert_called_once_with(vision.processor, vision.config, messages,
                    num_images=len(indices), add_vision_id=len(indices)>1, enable_thinking=False)


if __name__ == "__main__":
    unittest.main()
