"""MLX-only encoder for the built-in Recall model (205 S6, gate D7).

Runs the 12-layer BERT encoder of intfloat/multilingual-e5-small in fp32 on mlx, tokenizes with the shipped
`tokenizers` library, then masked mean pooling and L2 normalisation. Independently written from the model's
config.json and weight names; no donor code copied. Imports only the standard library, mlx and tokenizers.

Every model file is read and every weight is evaluated in `load()`, before the worker reports ready (K1).
After that, no file under the model folder is opened.
"""
import json
import math
import os

import mlx.core as mx
from tokenizers import Tokenizer

ENCODER = "zeroos-mlx-bert-v1"
MAX_TOKENS = 512
DIMENSION = 384
LAYERS = 12
HEADS = 12
INTERMEDIATE = 1536
VOCAB = 250037
POSITIONS = 512
TOKEN_TYPES = 2
LAYER_NORM_EPS = 1e-12
# Texts per forward pass; bounds the attention memory of one request (32 texts of 512 tokens otherwise).
SUB_BATCH = 8

CONFIG_PIN = {
    "architectures": ["BertModel"], "model_type": "bert", "hidden_size": DIMENSION, "num_hidden_layers": LAYERS,
    "num_attention_heads": HEADS, "intermediate_size": INTERMEDIATE, "hidden_act": "gelu",
    "layer_norm_eps": LAYER_NORM_EPS, "max_position_embeddings": POSITIONS, "type_vocab_size": TOKEN_TYPES,
    "vocab_size": VOCAB, "position_embedding_type": "absolute",
}


def _shapes():
    shapes = {
        "embeddings.word_embeddings.weight": (VOCAB, DIMENSION),
        "embeddings.position_embeddings.weight": (POSITIONS, DIMENSION),
        "embeddings.token_type_embeddings.weight": (TOKEN_TYPES, DIMENSION),
        "embeddings.position_ids": (1, POSITIONS),
        "embeddings.LayerNorm.weight": (DIMENSION,),
        "embeddings.LayerNorm.bias": (DIMENSION,),
        "pooler.dense.weight": (DIMENSION, DIMENSION),
        "pooler.dense.bias": (DIMENSION,),
    }
    for layer in range(LAYERS):
        p = "encoder.layer.%d." % layer
        for name in ("attention.self.query", "attention.self.key", "attention.self.value", "attention.output.dense"):
            shapes[p + name + ".weight"] = (DIMENSION, DIMENSION)
            shapes[p + name + ".bias"] = (DIMENSION,)
        for name in ("attention.output.LayerNorm", "output.LayerNorm"):
            shapes[p + name + ".weight"] = (DIMENSION,)
            shapes[p + name + ".bias"] = (DIMENSION,)
        shapes[p + "intermediate.dense.weight"] = (INTERMEDIATE, DIMENSION)
        shapes[p + "intermediate.dense.bias"] = (INTERMEDIATE,)
        shapes[p + "output.dense.weight"] = (DIMENSION, INTERMEDIATE)
        shapes[p + "output.dense.bias"] = (DIMENSION,)
    return shapes


EXPECTED_SHAPES = _shapes()  # exactly 200 tensors


def _read_json(model_dir, relative):
    with open(os.path.join(model_dir, relative), "rb") as handle:
        return json.loads(handle.read().decode("utf-8"))


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _layer_norm(x, weight, bias):
    mean = mx.mean(x, axis=-1, keepdims=True)
    variance = mx.mean(mx.square(x - mean), axis=-1, keepdims=True)
    return (x - mean) * mx.rsqrt(variance + LAYER_NORM_EPS) * weight + bias


def _linear(x, weights, name):
    return x @ weights[name + ".weight"].T + weights[name + ".bias"]


def _gelu(x):
    # Exact (erf) GELU, as config "gelu" means.
    return 0.5 * x * (1.0 + mx.erf(x / math.sqrt(2.0)))


class Encoder:
    def __init__(self, model_dir):
        self.model_dir = model_dir
        self.weights = None
        self.tokenizer = None
        self.pad_id = None

    def load(self):
        """Reads every model file and evaluates every weight; refuses anything that is not the pinned architecture."""
        d = self.model_dir
        config = _read_json(d, "config.json")
        for key, expected in CONFIG_PIN.items():
            _require(config.get(key) == expected, "Recall model config.json does not match the pinned architecture (%s)." % key)
        pooling = _read_json(d, "1_Pooling/config.json")
        _require(pooling.get("word_embedding_dimension") == DIMENSION and pooling.get("pooling_mode_mean_tokens") is True
                 and not any(pooling.get(k) for k in ("pooling_mode_cls_token", "pooling_mode_max_tokens", "pooling_mode_mean_sqrt_len_tokens")),
                 "Recall model pooling is not mean pooling.")
        modules = _read_json(d, "modules.json")
        _require(isinstance(modules, list) and len(modules) == 3 and str(modules[1].get("path")) == "1_Pooling"
                 and str(modules[2].get("type", "")).endswith(".Normalize"), "Recall model modules are not pooling then normalisation.")
        _require(_read_json(d, "sentence_bert_config.json").get("max_seq_length") == MAX_TOKENS, "Recall model maximum length is not 512.")
        _require(_read_json(d, "special_tokens_map.json").get("pad_token") == "<pad>", "Recall model pad token is not <pad>.")
        _require(_read_json(d, "tokenizer_config.json").get("pad_token") == "<pad>", "Recall model pad token is not <pad>.")
        # Not used by the fast tokenizer, read so that no model file is opened after ready.
        with open(os.path.join(d, "sentencepiece.bpe.model"), "rb") as handle:
            while handle.read(1 << 20):
                pass

        tokenizer = Tokenizer.from_file(os.path.join(d, "tokenizer.json"))
        tokenizer.no_padding()
        tokenizer.enable_truncation(max_length=MAX_TOKENS)
        pad_id = tokenizer.token_to_id("<pad>")
        _require(isinstance(pad_id, int), "Recall tokenizer has no <pad> token.")  # never config.pad_token_id

        weights = mx.load(os.path.join(d, "model.safetensors"))
        _require(set(weights) == set(EXPECTED_SHAPES), "Recall model weights are not the pinned tensor set.")
        for name, shape in EXPECTED_SHAPES.items():
            _require(tuple(weights[name].shape) == shape, "Recall model tensor %s has the wrong shape." % name)
            if name != "embeddings.position_ids":
                _require(weights[name].dtype == mx.float32, "Recall model tensor %s is not fp32." % name)
        mx.eval(list(weights.values()))  # mx.load is lazy: read every byte now
        _require(bool(mx.array_equal(weights["embeddings.position_ids"].reshape(-1), mx.arange(POSITIONS)).item()),
                 "Recall model position ids are not 0..511.")
        for name in ("embeddings.position_ids", "pooler.dense.weight", "pooler.dense.bias"):
            del weights[name]
        self.weights, self.tokenizer, self.pad_id = weights, tokenizer, pad_id

    def _forward(self, ids, mask):
        w = self.weights
        length = ids.shape[1]
        x = (w["embeddings.word_embeddings.weight"][ids]
             + w["embeddings.position_embeddings.weight"][:length][None, :, :]
             + w["embeddings.token_type_embeddings.weight"][0][None, None, :])
        x = _layer_norm(x, w["embeddings.LayerNorm.weight"], w["embeddings.LayerNorm.bias"])
        batch, head_size = ids.shape[0], DIMENSION // HEADS
        additive = mx.where(mask[:, None, None, :] > 0, mx.array(0.0, mx.float32), mx.array(-1e9, mx.float32))
        scale = 1.0 / math.sqrt(head_size)
        for layer in range(LAYERS):
            p = "encoder.layer.%d." % layer

            def heads(t):
                return t.reshape(batch, length, HEADS, head_size).transpose(0, 2, 1, 3)

            q = heads(_linear(x, w, p + "attention.self.query"))
            k = heads(_linear(x, w, p + "attention.self.key"))
            v = heads(_linear(x, w, p + "attention.self.value"))
            scores = (q @ k.transpose(0, 1, 3, 2)) * scale + additive
            context = (mx.softmax(scores, axis=-1) @ v).transpose(0, 2, 1, 3).reshape(batch, length, DIMENSION)
            attended = _layer_norm(_linear(context, w, p + "attention.output.dense") + x,
                                   w[p + "attention.output.LayerNorm.weight"], w[p + "attention.output.LayerNorm.bias"])
            hidden = _gelu(_linear(attended, w, p + "intermediate.dense"))
            x = _layer_norm(_linear(hidden, w, p + "output.dense") + attended,
                            w[p + "output.LayerNorm.weight"], w[p + "output.LayerNorm.bias"])
        weights_mask = mask[:, :, None].astype(mx.float32)
        pooled = mx.sum(x * weights_mask, axis=1) / mx.maximum(mx.sum(weights_mask, axis=1), 1e-9)
        norms = mx.sqrt(mx.sum(mx.square(pooled), axis=1, keepdims=True))
        return pooled / mx.maximum(norms, 1e-12)

    def embed(self, texts):
        if self.weights is None:
            raise RuntimeError("The Recall encoder is not loaded.")
        vectors = []
        for start in range(0, len(texts), SUB_BATCH):
            encodings = self.tokenizer.encode_batch(texts[start:start + SUB_BATCH])
            length = max(len(e.ids) for e in encodings)
            ids = [e.ids + [self.pad_id] * (length - len(e.ids)) for e in encodings]
            mask = [[1] * len(e.ids) + [0] * (length - len(e.ids)) for e in encodings]
            result = self._forward(mx.array(ids, dtype=mx.int32), mx.array(mask, dtype=mx.int32))
            mx.eval(result)
            vectors.extend(result.tolist())
        return vectors
