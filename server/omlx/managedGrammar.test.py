"""Offline tests for the private grammar adapter. No server or model is started."""

import hashlib
import json
from pathlib import Path
import site
import sys
from types import SimpleNamespace
import unittest


sys.path.insert(0, str(Path(__file__).resolve().parent))
import managedGrammar as managed


SCHEMAS = json.load(sys.stdin)
RESOURCES = sys.argv[1] if len(sys.argv) > 1 else None


class FixtureGrammar:
    converted = None
    calls = []

    @classmethod
    def from_json_schema(cls, schema_wire, max_whitespace_cnt):
        cls.calls.append((schema_wire, max_whitespace_cnt))
        return cls.converted


def matcher_grammar(count, *, note_pattern=managed.NOTE_PATTERN):
    puts = ['root ::= (rule0)']
    for i in range(count):
        puts.append(f'rule{i} ::= Regex({json.dumps(note_pattern)}, json_string=true)')
    puts.append('unrelated ::= Regex("^a$", json_string=true)')
    return "\n".join(puts) + "\n"


class SourceTests(unittest.TestCase):
    def setUp(self):
        FixtureGrammar.calls.clear()
        managed._build_ebnf.cache_clear()

    def test_exact_live_schema_pins_and_only_the_note_rules_change(self):
        tested = set()
        for schema in SCHEMAS.values():
            wire = managed._schema_wire(schema)
            digest = hashlib.sha256(wire.encode("ascii")).hexdigest()
            count = sum("note" in branch["properties"] for branch in schema["anyOf"])
            tested.add(digest)
            self.assertTrue(managed.is_build_schema(schema))
            self.assertEqual(managed.SCHEMA_NOTE_RULES[digest], count)
            FixtureGrammar.converted = matcher_grammar(count)
            patched = managed._build_ebnf(FixtureGrammar, wire, 32)
            self.assertEqual(FixtureGrammar.calls[-1], (wire, 32))
            self.assertEqual(patched.count(" ::= zeroos_note_unit{0,200}"), count)
            self.assertIn('unrelated ::= Regex("^a$", json_string=true)', patched)
        self.assertEqual(tested, set(managed.SCHEMA_NOTE_RULES))

    def test_single_action_schemas_preserve_the_note_boundary_and_refuse_drift(self):
        for name, action in (("firstPlan", "PLAN"), ("completeRead", "READ")):
            schema = SCHEMAS[name]
            wire = managed._schema_wire(schema)
            branches = schema["anyOf"]
            self.assertEqual([b["properties"]["action"]["const"] for b in branches], [action, action])
            self.assertEqual([b["properties"]["version"]["const"] for b in branches], [1, 2])
            self.assertEqual(["note" in b["properties"] for b in branches], [False, True])
            if action == "READ":
                for branch in branches:
                    self.assertEqual(branch["properties"]["path"], {"type": "string", "maxLength": 512})
                    self.assertNotIn("startLine", branch["properties"])
                    self.assertNotIn("endLine", branch["properties"])
            for mutation in ("order", "note", "bounds"):
                changed = json.loads(wire)
                props = changed["anyOf"][1]["properties"]
                if mutation == "order":
                    changed["anyOf"].reverse()
                elif mutation == "note":
                    props["note"]["maxLength"] += 1
                elif action == "READ":
                    props["path"] = {"const": "app/index.html"}
                else:
                    props["items"]["maxItems"] += 1
                FixtureGrammar.calls.clear()
                with self.subTest(name=name, mutation=mutation), self.assertRaises(managed.GrammarRefused):
                    managed._build_ebnf(FixtureGrammar, managed._schema_wire(changed), 32)
                self.assertFalse(FixtureGrammar.calls)
            for wrong_count in (0, 2):
                FixtureGrammar.converted = matcher_grammar(wrong_count)
                with self.subTest(name=name, count=wrong_count), self.assertRaises(managed.GrammarRefused):
                    managed._build_ebnf(FixtureGrammar, wire, 32)

    def test_changed_schema_and_missing_grammar_shape_refuse_before_compile(self):
        schema = SCHEMAS["unplanned"]
        wire = managed._schema_wire(schema)
        altered = json.loads(wire)
        altered["anyOf"] = list(reversed(altered["anyOf"]))
        self.assertTrue(managed.is_build_schema(altered))
        with self.assertRaises(managed.GrammarRefused):
            managed._build_ebnf(FixtureGrammar, managed._schema_wire(altered), 32)
        self.assertFalse(FixtureGrammar.calls)
        FixtureGrammar.converted = matcher_grammar(6)
        with self.assertRaises(managed.GrammarRefused):
            managed._build_ebnf(FixtureGrammar, wire, 32)
        FixtureGrammar.converted = matcher_grammar(7, note_pattern="^unexpected$")
        with self.assertRaises(managed.GrammarRefused):
            managed._build_ebnf(FixtureGrammar, wire, 32)

    def test_only_build_calls_use_private_compile_and_missing_compiler_fails_closed(self):
        calls = []
        upstream = SimpleNamespace(
            _build_format_element=lambda outputs, response: {"json_schema": response},
            _JSON_SCHEMA_MAX_WHITESPACE_CNT=32,
            _compile_bare_grammar=lambda compiler, fmt: calls.append(("bare", compiler, fmt)),
            _compile_with_structural_tag=lambda compiler, fmt, parser, kwargs: calls.append(
                ("tag", compiler, fmt, parser, kwargs)
            ),
        )
        original_calls = []
        adapter = managed._adapter(upstream, lambda: FixtureGrammar, lambda *args: original_calls.append(args))
        compiler = object()
        engine = SimpleNamespace(grammar_compiler=compiler)
        question = {"type": "object", "properties": {"answer": {"type": "string"}}}
        adapter(engine, response_format=question)
        self.assertEqual(len(original_calls), 1)
        self.assertEqual(original_calls[0][2], question)
        schema = SCHEMAS["unplanned"]
        FixtureGrammar.converted = matcher_grammar(7)
        adapter(engine, response_format=schema)
        adapter(engine, response_format=schema, chat_template_kwargs={"enable_thinking": False}, reasoning_parser="qwen")
        self.assertEqual([row[0] for row in calls], ["bare", "tag"])
        self.assertTrue(all(row[1] is compiler and row[2]["type"] == "grammar" for row in calls))
        self.assertEqual(calls[1][3:], ("qwen", {"enable_thinking": False}))
        self.assertEqual([limit for _wire, limit in FixtureGrammar.calls], [32, None])
        with self.assertRaises(managed.GrammarRefused):
            adapter(SimpleNamespace(grammar_compiler=None), response_format=schema)
        self.assertEqual(len(original_calls), 1)


@unittest.skipUnless(RESOURCES, "Optional privately supplied pinned package")
class PinnedPackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import importlib.metadata

        site.addsitedir(str(Path(RESOURCES) / "Python/framework-mlx-base/lib/python3.11/site-packages"))
        sys.path.insert(0, RESOURCES)
        from omlx._torch_stub import install

        install()
        import xgrammar as xgr

        cls.xgr = xgr
        if importlib.metadata.version("xgrammar") != "0.2.8":
            raise AssertionError("Wrong bundled grammar version")

    def test_actual_xgrammar_notes_in_all_build_schema_variants(self):
        xgr = self.xgr
        compiler = xgr.GrammarCompiler(xgr.TokenizerInfo([]), cache_enabled=False)

        def accepts(grammar, value, escape):
            request = {"kind": "zeroos.build-action", "version": 2, "note": value, **action}
            wire = json.dumps(request, ensure_ascii=escape, separators=(",", ":"))
            matcher = xgr.GrammarMatcher(grammar, terminate_without_stop_token=True)
            return matcher.accept_string(wire) and matcher.is_terminated()

        for name, schema in SCHEMAS.items():
            action = {
                "firstPlan": {"action": "PLAN", "items": [{"text": s} for s in ("Read", "Edit", "Check")]},
                "completeRead": {"action": "READ", "path": "app/index.html"},
            }.get(name, {"action": "LIST", "path": "."})
            wire = managed._schema_wire(schema)
            original = compiler.compile_json_schema(wire, max_whitespace_cnt=32)
            patched = compiler.compile_grammar(managed._build_ebnf(xgr.Grammar, wire, 32))
            self.assertTrue(accepts(original, "a" * 201, False))
            for character in ("a", "\u00e9", "\U0001f9ea", "\r", "\t", '"', "\\"):
                for escape in (False, True):
                    self.assertTrue(accepts(patched, character * 200, escape))
                    self.assertFalse(accepts(patched, character * 201, escape))
            for invalid in ("\u0000", "\u0001", "\u0084", "\u000b", "\u007f", "\ud800", "\udfff"):
                self.assertFalse(accepts(patched, invalid, True))

if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0]], verbosity=2)
