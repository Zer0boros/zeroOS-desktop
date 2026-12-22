"""Request-local JSON syntax constraints. Backend caller validation owns semantics."""


def make_json_object_processor(model, tokenizer, response_schema=None, *, build_caller=False):
    # Imports are caller-only: ordinary chat/reasoning do not need llguidance.
    from llguidance import LLMatcher
    from llguidance.hf import from_tokenizer
    from llguidance.numpy import allocate_token_bitmask, fill_next_token_bitmask
    from llguidance.mlx import apply_token_bitmask

    args = getattr(model.args, 'text_config', model.args)
    vocab = args['vocab_size'] if isinstance(args, dict) else args.vocab_size
    ll_tokenizer = from_tokenizer(
        tokenizer._tokenizer, n_vocab=vocab, eos_token=list(tokenizer.eos_token_ids)
    )
    schema = response_schema if response_schema is not None else {'type': 'object'}
    if build_caller:
        # Bound JSON separators only. String values can contain code and arbitrary indentation.
        grammar = LLMatcher.grammar_from_json_schema(schema, overrides={'whitespace_pattern': r'[ \t\r\n]{0,32}'})
    else:
        grammar = LLMatcher.grammar_from_json_schema(schema)
    matcher = LLMatcher(ll_tokenizer, grammar)
    if matcher.is_error():
        raise RuntimeError('Caller structured grammar initialization failed: ' + matcher.get_error())
    mask = allocate_token_bitmask(1, vocab)

    class JsonObjectProcessor:
        def __init__(self):
            self.steps = 0

        def __call__(self, tokens, logits):
            if self.steps and not matcher.consume_token(int(tokens[-1].item())):
                raise RuntimeError('Caller structured token rejected: ' + matcher.get_error())
            fill_next_token_bitmask(matcher, mask)
            if matcher.is_error():
                raise RuntimeError('Caller structured mask failed: ' + matcher.get_error())
            self.steps += 1
            return apply_token_bitmask(logits, mask)

        def assert_complete(self):
            if matcher.is_error() or not matcher.is_accepting() or not self.steps:
                raise RuntimeError('Caller structured generation returned an incomplete JSON object')

    return JsonObjectProcessor()
