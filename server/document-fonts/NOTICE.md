# Liberation Sans 2.1.5

The bundled Regular and Bold TrueType fonts are the unmodified Liberation Sans 2.1.5 faces from the already-present LibreOffice workspace runtime. Their embedded name tables identify version 2.1.5 and SIL Open Font License 1.1. The exact upstream license and reserved font names accompany them in LICENSE-OFL-1.1.txt.

Upstream: [Liberation Fonts 2.1.5](https://github.com/liberationfonts/liberation-fonts/releases/tag/2.1.5). The renderer uses these local assets to preserve Latin Extended characters and arrows that its built-in Helvetica font cannot encode.

76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8  server/document-fonts/LiberationSans-Regular.ttf
788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173  server/document-fonts/LiberationSans-Bold.ttf

## Bundled Fallback Fonts (SIL OFL 1.1)

The following static TrueType (`glyf`) fallback fonts are bundled in this directory to preserve Unicode titles, subtitles, and body text in generated PDFs without network access:

- `NotoSans-Regular.ttf`
- `NotoSansMath-Regular.ttf`
- `NotoEmoji-Regular.ttf`
- `NotoSansJP-Regular.ttf`
- `NotoSansSC-Regular.ttf`
- `NotoSansTC-Regular.ttf`
- `NotoSansKR-Regular.ttf`

Each font is redistributed under the SIL Open Font License, Version 1.1 (see the bundled `OFL*.txt` files and `LICENSE-OFL-1.1.txt` in this directory). Provenance and SHA-256 checksums are recorded in `SOURCES.md`.
