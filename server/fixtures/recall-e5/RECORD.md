# Gold vectors for the 205 S6 MLX-only e5-small parity test
Made 2026-12-07 07:39 CET by implementer 2 (Claude), under Owner L234 ("fully allowed to donwload whatever it needs to create 205 build") and lead 25's S6 decision 2.
- Throwaway venv: /opt/homebrew/bin/python3.12 venv in scratch; wheels from official PyPI via pip 26.2.1 (--only-binary :all:), installed --no-index from them. 45 wheels, 203 MB; names, sizes and SHA-256 in wheels-SIZE.txt / wheels-SHA256.txt. Pins: torch 2.15.0, sentence-transformers 6.3.0, transformers 5.24.0, tokenizers 0.23.3 (same transformers/tokenizers as the shipped runtime). NEVER shipped; venv and wheels deleted after this record.
- Model: the approved local e5-small files (revision 614241f6…, ~/zeroOS-205/inputs/recall-multilingual-e5-small), offline (HF_HUB_OFFLINE=1), CPU.
- Command: venv/bin/python -I make_gold.py <model_dir> recall-e5-gold.json
- Output: 14 items (12 multilingual sentences with query/passage prefixes, one 490-token passage, one passage of 2164 tokens truncated to 512), 384 dims, L2-normalised, rounded to 7 decimals.
- recall-e5-gold.json SHA-256 79ef4566532529b27f863f0dac312ebb7d54fe6fbbecc2191001781a3bf5610f, 96,728 bytes.
