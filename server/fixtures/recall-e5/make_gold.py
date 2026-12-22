"""Make gold e5-small vectors with the official sentence-transformers stack.

Throwaway: runs only in the scratch venv, never shipped. Output is small JSON
test data for the MLX-only embedder parity test (205 S6).
Usage: python -I make_gold.py <model_dir> <out_json>
"""
import hashlib
import json
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

import sentence_transformers  # noqa: E402
import tokenizers  # noqa: E402
import torch  # noqa: E402
import transformers  # noqa: E402
from sentence_transformers import SentenceTransformer  # noqa: E402

model_dir, out_path = sys.argv[1], sys.argv[2]

SENTENCES = [
    ("query", "How do I turn on Semantic Recall?"),
    ("passage", "Semantic Recall finds earlier notes by meaning instead of exact words."),
    ("query", "Wie spät ist es in Amsterdam?"),
    ("passage", "De trein naar Utrecht vertrekt elk kwartier vanaf spoor vijf."),
    ("passage", "Le chat dort sur le canapé près de la fenêtre."),
    ("query", "¿Dónde está la biblioteca más cercana?"),
    ("passage", "Москва является столицей России."),
    ("passage", "東京は日本の首都です。"),
    ("query", "今天天气怎么样？"),
    ("passage", "القاهرة هي عاصمة مصر."),
    ("passage", "मुझे हिंदी में किताबें पढ़ना पसंद है।"),
    ("query", "x"),
]

LONG_BASE = (
    "The local server keeps every record on this Mac, checks each file before use, "
    "and refuses anything it cannot verify. "
)

model = SentenceTransformer(model_dir, device="cpu")
tok = model.tokenizer
limit = model.max_seq_length

items = list(SENTENCES)
# A passage just under the limit and one well over it (truncated to the limit).
text = ""
while len(tok("passage: " + text + LONG_BASE)["input_ids"]) <= limit:
    text += LONG_BASE
items.append(("passage", text.strip()))
items.append(("passage", (LONG_BASE * 80).strip()))

texts = [f"{kind}: {body}" for kind, body in items]
vectors = model.encode(texts, normalize_embeddings=True, batch_size=4, convert_to_numpy=True)

records = []
for (kind, body), full, vec in zip(items, texts, vectors):
    ids = tok(full, truncation=True, max_length=limit)["input_ids"]
    records.append({
        "kind": kind,
        "text": body,
        "tokens": len(ids),
        "untruncatedTokens": len(tok(full)["input_ids"]),
        "vector": [round(float(x), 7) for x in vec],
    })


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


doc = {
    "formatVersion": 1,
    "model": "intfloat/multilingual-e5-small",
    "revision": "614241f622f53c4eeff9890bdc4f31cfecc418b3",
    "modelSafetensorsSha256": sha(os.path.join(model_dir, "model.safetensors")),
    "maxTokens": limit,
    "pooling": "mean",
    "normalize": "l2",
    "dimensions": int(vectors.shape[1]),
    "madeWith": {
        "sentence_transformers": sentence_transformers.__version__,
        "transformers": transformers.__version__,
        "tokenizers": tokenizers.__version__,
        "torch": torch.__version__,
        "device": "cpu",
    },
    "items": records,
}
with open(out_path, "x", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, indent=1)
    f.write("\n")
print(json.dumps({"items": len(records), "dims": doc["dimensions"], "maxTokens": limit,
                  "longTokens": [r["tokens"] for r in records[-2:]],
                  "untruncated": [r["untruncatedTokens"] for r in records[-2:]]}))
