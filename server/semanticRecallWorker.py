import json
import os
import sys
import time


ENCODER = None
MODEL_DIR = os.environ.get("ZEROOS_RECALL_EMBEDDING_MODEL_DIR", "").strip()
MODEL_LOAD_SECONDS = None
# e5 input prefixes (gate D5). The Supervisor adds them; a text without one is refused, never embedded.
PREFIXES = ("query: ", "passage: ")


def reply(request_id, payload):
    payload["id"] = request_id
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def load_model():
    global ENCODER, MODEL_LOAD_SECONDS
    if ENCODER is not None:
        return

    started = time.perf_counter()
    protocol_stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        # MLX-only encoder beside this file (gate D7); imported here so a missing mlx or tokenizers is a ready error.
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import semanticRecallEncoder

        encoder = semanticRecallEncoder.Encoder(MODEL_DIR)
        # Reads every model file and evaluates every weight before ready (K1).
        encoder.load()
        ENCODER = encoder
    finally:
        sys.stdout = protocol_stdout
    MODEL_LOAD_SECONDS = time.perf_counter() - started


def embed(texts):
    if not all(text.startswith(PREFIXES) for text in texts):
        raise ValueError("Recall texts must start with 'query: ' or 'passage: '.")
    load_model()
    started = time.perf_counter()
    vectors = ENCODER.embed(texts)
    return {
        "ok": True,
        "dimension": len(vectors[0]),
        "vectors": vectors,
        "loadDurationMs": round(MODEL_LOAD_SECONDS * 1000, 3) if MODEL_LOAD_SECONDS is not None else None,
        "embeddingDurationMs": round((time.perf_counter() - started) * 1000, 3),
    }


def ready_reply():
    try:
        load_model()
    except Exception as error:
        raise RuntimeError("The Recall model could not be loaded: " + type(error).__name__ + ": " + str(error)) from error
    import semanticRecallEncoder

    return {"ok": True, "ready": True, "dimension": semanticRecallEncoder.DIMENSION, "maxTokens": semanticRecallEncoder.MAX_TOKENS,
            "encoder": semanticRecallEncoder.ENCODER, "vectors": [], "embeddingDurationMs": 0}


def main():
    if not MODEL_DIR:
        raise RuntimeError("A local semantic model directory is required.")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request = json.loads(line)
        request_id = request.get("id")
        try:
            if request.get("command") == "ready":
                reply(request_id, ready_reply())
                continue
            texts = request.get("texts")
            if not isinstance(texts, list) or not texts or not all(isinstance(text, str) and text for text in texts):
                raise ValueError("Semantic embedding requests require non-empty text values.")
            reply(request_id, embed(texts))
        except Exception as error:
            reply(request_id, {"ok": False, "error": type(error).__name__ + ": " + str(error)})


if __name__ == "__main__":
    main()
