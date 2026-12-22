# Choosing models

[zeroOS desktop](../README.md) · [Known issues](../KNOWN_ISSUES.md) · [Next release](ROADMAP.md)

Open **Models**, choose a local folder and refresh it. Approve the package you intend to use, then select its role. A changed package may need fresh approval. Approval for Chat does not make a model an image generator.

| Role | Tested on build 222 | Limit |
| --- | --- | --- |
| Chat | Five 4-bit models from 2B to 14B answered a basic question | More complex responses and context handling vary |
| Coding | Four models correctly handled the no-folder question | Qwen2-VL 2B incorrectly requested a folder |
| Vision | Qwen3-VL 2B, 4-bit MLX | A switch to a second supported model was not demonstrated |
| Imagine | FLUX.2 Klein 4B and Z-Image Turbo in their verified 4-bit formats | Other variants can be rejected even when they fit in memory |
| Recall | The native runtime includes multilingual E5 small | Semantic search can miss equivalent wording |

## Will a larger Mac help?

More memory can help when several models are loaded. The working set includes model weights, intermediate results and image decoding. The file size alone cannot predict peak memory. If Chat cannot start while Vision and Imagine are both loaded, release the idle image model and retry.

The current image loader checks for exact package contents. A 256 GB Mac has the same package restrictions as a 24 GB Mac. A file ending in `.safetensors` does not tell you which model family, encoder, decoder or precision the file requires.

For [v0.1](ROADMAP.md#bring-your-own-image-model), the goal is to recognize compatible local variants by their structure and check memory for the selected job. This remains experimental. No generative weights ship with zeroOS. Check the terms of each model you obtain.
