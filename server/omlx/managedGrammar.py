"""The private oMLX compiler adapter for ZER0 Build's bounded public note."""

from functools import lru_cache
import hashlib
import importlib.metadata
import json
import re


GRAMMAR_REFUSED_SCOPE = "zeroos.omlx.grammar-refused"
NOTE_PATTERN = r"^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$"
NOTE_RULE = re.compile(r'^(\w+) ::= Regex\((".*?"), json_string=true\)$', re.MULTILINE)

# Exact candidate schemas, including declared field order. The Build loop
# selects these before PLAN, during PLAN revisions, and after the revision cap.
# An unfamiliar Build schema must fail before inference instead of falling
# through to XGrammar's known weaker treatment of the note.
SCHEMA_NOTE_RULES = {
    # Complete READ and first PLAN each have just one v2 note rule.
    "1cdf350541673509ebeea68fdfb6fcfb38eba37db01903e9ddb06a2dec24b35f": 1,
    "e495a08019f23202b01cf7a8ecce89909462091dac3c2e4a9e175e4a4c70dba8": 1,
    "d2e4daeab11a993939b454809ef968f3e17aa9eb3aaec0fceae3dd1934f009aa": 7,
    "63387d53a9063d49a01cd6ac1fc8bbb43a4498adc482ba2374ec900d04367759": 12,
    "5513fb3463986df3ba73c4871d534731878cd8bb11591e825a4a24248e055631": 11,
}

# Each unit is one decoded scalar. In particular, neither a JSON escape nor a
# paired UTF-16 escape costs more than one character, and a lone surrogate or
# a forbidden C0/C1 character cannot enter through an alternate encoding.
NOTE_EBNF = r'''
zeroos_note_hex ::= [0-9A-Fa-f]
zeroos_note_bmp ::= "000" [9AaDd] | "00" ([2-6] zeroos_note_hex | "7" [0-9A-Ea-e] | [A-Fa-f] zeroos_note_hex)
    | "0" [1-9A-Fa-f] zeroos_note_hex zeroos_note_hex | [1-9A-Ca-c] zeroos_note_hex zeroos_note_hex zeroos_note_hex
    | [Dd] [0-7] zeroos_note_hex zeroos_note_hex | [EeFf] zeroos_note_hex zeroos_note_hex zeroos_note_hex
zeroos_note_pair ::= [Dd] [89AaBb] zeroos_note_hex zeroos_note_hex "\\u" [Dd] [CcDdEeFf] zeroos_note_hex zeroos_note_hex
zeroos_note_unit ::= [^\x00-\x1f\x22\x5c\x7f-\x9f] | "\\" ([\x22/\x5cnrt] | "u" (zeroos_note_bmp | zeroos_note_pair))
'''


class GrammarRefused(Exception):
    """No model generation was dispatched for this request."""


def is_build_schema(schema):
    if not isinstance(schema, dict):
        return False
    branches = schema.get("anyOf")
    if not isinstance(branches, list):
        branches = [schema]
    for branch in branches:
        props = branch.get("properties") if isinstance(branch, dict) else None
        kind = props.get("kind") if isinstance(props, dict) else None
        if isinstance(kind, dict) and kind.get("const") == "zeroos.build-action":
            return True
    return False


def _schema_wire(schema):
    return json.dumps(schema, ensure_ascii=True, separators=(",", ":"))


@lru_cache(maxsize=6)
def _build_ebnf(grammar, schema_wire, whitespace_limit):
    digest = hashlib.sha256(schema_wire.encode("ascii")).hexdigest()
    expected = SCHEMA_NOTE_RULES.get(digest)
    if expected is None:
        raise GrammarRefused()

    converted = str(grammar.from_json_schema(schema_wire, max_whitespace_cnt=whitespace_limit))
    if "zeroos_note_unit" in converted:
        raise GrammarRefused()
    replaced = 0

    def patch_note(match):
        nonlocal replaced
        if json.loads(match[2]) != NOTE_PATTERN:
            return match[0]
        replaced += 1
        return f"{match[1]} ::= zeroos_note_unit{{0,200}}"

    amended = NOTE_RULE.sub(patch_note, converted)
    if replaced != expected:
        raise GrammarRefused()
    return amended + NOTE_EBNF


def _adapter(upstream, get_grammar, original):
    def compile_request(engine, structured_outputs=None, response_format=None,
                        chat_template_kwargs=None, reasoning_parser=None):
        fmt = upstream._build_format_element(structured_outputs, response_format)
        schema = fmt.get("json_schema") if fmt else None
        if not is_build_schema(schema):
            return original(engine, structured_outputs, response_format, chat_template_kwargs, reasoning_parser)
        try:
            compiler = engine.grammar_compiler
            if compiler is None:
                raise GrammarRefused()
            # Keep the upstream routes' distinct whitespace behavior.
            limit = None if reasoning_parser else upstream._JSON_SCHEMA_MAX_WHITESPACE_CNT
            output = {"type": "grammar", "grammar": _build_ebnf(get_grammar(), _schema_wire(schema), limit)}
            if reasoning_parser:
                return upstream._compile_with_structural_tag(compiler, output, reasoning_parser, chat_template_kwargs)
            return upstream._compile_bare_grammar(compiler, output)
        except Exception:
            # The upstream response_format fallback inserts prompt text and
            # removes grammar constraints. This request must never enter it.
            raise GrammarRefused() from None

    return compile_request


def _grammar():
    from omlx._torch_stub import install as install_torch_stub

    install_torch_stub()
    from xgrammar import Grammar

    return Grammar


def install():
    """Install once in the separately owned, pinned private worker."""
    from omlx import server
    from starlette.responses import Response

    if importlib.metadata.version("xgrammar") != "0.2.8":
        raise GrammarRefused()

    async def refused(request, _error):
        request.scope[GRAMMAR_REFUSED_SCOPE] = True
        return Response(status_code=422)

    server.app.add_exception_handler(GrammarRefused, refused)
    server._compile_grammar_for_request = _adapter(server, _grammar, server._compile_grammar_for_request)
