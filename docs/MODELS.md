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

## Imagine in build 224

Choose a complete, local mflux or MLX package. A folder name or a single Safetensors file cannot establish which encoder, decoder and transformer belong together. More memory helps only after the layout matches.

| Package | Approximate files | Status |
| --- | ---: | --- |
| FLUX.2 Klein 4B, 4-bit | 4.62 GB | Original package tested on 222. Local fine-tunes are experimental. |
| Z-Image Turbo, 4-bit | 5.91 GB | Original package tested on 222. Local fine-tunes are experimental. |
| FLUX.2 Klein 4B, 8-bit | 8.57 GB | Experimental |
| FLUX.2 Klein 9B, 4-bit | 9.54 GB | Experimental |
| FLUX.2 Klein 9B, 8-bit | 17.87 GB | Experimental |

1. In **Models**, add the parent folder containing the package and refresh.
2. Choose **Approve** for a known package or **Approve fine-tune** for a compatible variation you trust. Select the approved model for **Imagine**.
3. Start with **512 × 512**. The three new packages have six desktop presets up to **1024 × 1024**. If another image model is still in memory, unload it and retry.
4. If you replace files, review the new package and approve it again.

### Which sizes can I select?

| Imagine package | Desktop presets | Largest preset |
| --- | ---: | --- |
| Klein 4B, 4-bit | 9 | 3840 × 2160 |
| Z-Image Turbo, 4-bit | 7 | 1536 × 1024 |
| Klein 4B, 8-bit and Klein 9B, 4-bit or 8-bit | 6 each | 1024 × 1024 |

The picker can disable a size if the memory estimate is too high. A larger Mac can enable more sizes within a package’s list. It cannot add a missing preset. In a browser test with simulated memory, 4K was disabled at 24 GB and available at 256 GB for Klein 4B, 4-bit. Even at 256 GB the experimental packages kept their six presets. These checks cover the selection controls. Rendering at those sizes on real hardware still needs testing.

### Can I use my own fine-tune?

For the two 4-bit baselines, a compatible variation may change the values in the two transformer files. It must preserve their original sizes and tensor headers. The encoder, decoder, tokenizer, index and other required files must still match. Use ordinary files in a local folder. A linked cache snapshot, a different shard split, a standalone LoRA, an SDXL checkpoint or a GGUF file needs a different loading path.

### How much memory?

The estimates below include the default system reserve. Available memory can be much lower than installed memory. Switching to a smaller picture still requires loading the weights.

| Experimental package | 24 GiB Mac | 32 GiB Mac | 256 GiB Mac |
| --- | ---: | ---: | ---: |
| Klein 4B, 8-bit | 19.7 GiB | 20.1 GiB | 25.7 GiB |
| Klein 9B, 4-bit | 20.6 GiB | 21.0 GiB | 26.6 GiB |
| Klein 9B, 8-bit | Above capacity | 28.7 GiB | 34.4 GiB |

These are simulated admission thresholds rounded up to a tenth of a GiB. The reserve increases on larger Macs. We have not measured real render peaks for the new packages.

### Model terms and exact revisions

Supply your own generative model files. Each model has its own terms. Review both the original publisher and the conversion you use.

- [Black Forest Labs lists Apache 2.0 for Klein 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B).
- The [original Klein 9B model](https://huggingface.co/black-forest-labs/FLUX.2-klein-9B) lists non-commercial terms. The [4-bit](https://huggingface.co/mlx-community/flux2-klein-9b-4bit) and [8-bit](https://huggingface.co/mlx-community/flux2-klein-9b-8bit) community cards show Apache 2.0. Do not infer permission for commercial use from those labels.
- The [Z-Image Turbo base card](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo) and the [converted package](https://huggingface.co/filipstrand/Z-Image-Turbo-mflux-4bit) show different terms. Check both before use or redistribution.


**Recognized package revisions**

- [Klein 4B, 4-bit](https://huggingface.co/mlx-community/flux2-klein-4b-4bit/tree/860e87183ceb29e39627c0612ebd66d8ea66e68c)
- [Z-Image Turbo, 4-bit](https://huggingface.co/filipstrand/Z-Image-Turbo-mflux-4bit/tree/b3a8f31115a11f2f9e2fa0bfbc8d78dcc3e6568b)
- [Klein 4B, 8-bit](https://huggingface.co/mlx-community/flux2-klein-4b-8bit/tree/9beac1a3ad296d9e5e3f8845674e6577fa8654ec)
- [Klein 9B, 4-bit](https://huggingface.co/mlx-community/flux2-klein-9b-4bit/tree/f0c62655b9da432932ba24d4bfce8a96800cf0bd)
- [Klein 9B, 8-bit](https://huggingface.co/mlx-community/flux2-klein-9b-8bit/tree/07c85fd971952e5959a9314f4f2da446ff1b59b2)
