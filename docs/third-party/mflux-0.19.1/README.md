# mflux 0.19.1 optional Z-Image imports

zeroOS uses the pinned [mflux release](https://pypi.org/project/mflux/0.19.1/) for local image generation. Apply `optional-z-image-imports.patch` to the staged Python site-packages directory before computing the runtime inventory and signing. The patch postpones ControlNet and PiD decoder imports until a caller uses those features. Standard Z-Image generation uses its native MLX decoder.

The upstream wheel has SHA-256 `e56f1e28e2cbad1153272ad87d3077f82442015f60214cdbc9b322c6003db513`. The four original files match that wheel byte for byte. Preserve the accompanying MIT notice in the runtime. Model weights are provided separately under the terms of their publishers.
