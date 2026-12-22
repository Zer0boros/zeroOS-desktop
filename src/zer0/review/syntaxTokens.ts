/**
 * B13 (L16) diff v2: in-house syntax colour. No dependency (plan v3 B13; PLAN-B §5 item 1).
 *
 * One regex per language family, run one line at a time. Every alternative is
 * linear: repeated groups only alternate between disjoint first characters, so a
 * failed match never backtracks exponentially. Unknown languages, long lines and
 * busy lines fall back to plain text (no tokens). Presentation only: the result is
 * a list of ranges over the line; callers render text nodes, never markup.
 */

export type SyntaxKind = 'keyword' | 'string' | 'comment' | 'number';
export type SyntaxToken = { readonly start: number; readonly end: number; readonly kind: SyntaxKind };
export type LanguageId = 'js' | 'json' | 'css' | 'markup' | 'python' | 'shell' | 'swift' | 'cfamily';

/** Lines longer than this are shown as plain text. */
export const SYNTAX_MAX_LINE_CHARS = 1_000;
/** At most this many coloured tokens per line; the rest of the line stays plain. */
export const SYNTAX_MAX_TOKENS_PER_LINE = 300;
/** Files with more shown lines than this are shown as plain text. */
export const SYNTAX_MAX_FILE_LINES = 4_000;

const EXT: Readonly<Record<string, LanguageId>> = {
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js',
  json: 'json',
  css: 'css', scss: 'css', less: 'css',
  html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', plist: 'markup',
  py: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell',
  swift: 'swift',
  c: 'cfamily', h: 'cfamily', cc: 'cfamily', cpp: 'cfamily', hpp: 'cfamily', m: 'cfamily', java: 'cfamily', kt: 'cfamily', go: 'cfamily', rs: 'cfamily', cs: 'cfamily',
};

/** The language for a path by its extension; null (plain text) when unknown. */
export function languageFor(path: string): LanguageId | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return EXT[name.slice(dot + 1).toLowerCase()] ?? null;
}

const words = (s: string): ReadonlySet<string> => new Set(s.split(' '));

// Shared pieces. Each repeated group alternates between disjoint first characters.
const DQ = String.raw`"(?:[^"\\]|\\.)*"?`;
const SQ = String.raw`'(?:[^'\\]|\\.)*'?`;
const BQ = String.raw`\x60(?:[^\x60\\]|\\.)*\x60?`;
const BLOCK = String.raw`\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?`;
const NUM = String.raw`\b\d(?:[\w.]|(?<=[eE])[+-])*`;
const IDENT = String.raw`[A-Za-z_$][\w$]*`;

type Grammar = { readonly re: RegExp; readonly keywords: ReadonlySet<string> };
/** Groups: c = comment, s = string, n = number, k = always a keyword, w = a word (a keyword when listed). */
const grammar = (source: string, keywords: string): Grammar => ({ re: new RegExp(source, 'g'), keywords: words(keywords) });

const JS_KEYWORDS = 'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield';
const GRAMMARS: Readonly<Record<LanguageId, Grammar>> = {
  js: grammar(`(?<c>\\/\\/.*|${BLOCK})|(?<s>${DQ}|${SQ}|${BQ})|(?<n>${NUM})|(?<w>${IDENT})`, JS_KEYWORDS),
  json: grammar(`(?<s>${DQ})|(?<n>-?${NUM})|(?<w>[a-z]+)`, 'true false null'),
  css: grammar(`(?<c>${BLOCK})|(?<s>${DQ}|${SQ})|(?<n>#[\\da-fA-F]{3,8}\\b|-?${NUM}%?)|(?<k>@[\\w-]+|!important)`, ''),
  markup: grammar(`(?<c><!--(?:[^-]|-(?!->))*(?:-->)?)|(?<s>(?<==)"[^"]*"?|(?<==)'[^']*'?)|(?<k><\\/?[A-Za-z][\\w:.-]*|\\/?>)`, ''),
  python: grammar(`(?<c>#.*)|(?<s>[rRbBuUfF]{0,2}(?:${DQ}|${SQ}))|(?<n>${NUM})|(?<w>[A-Za-z_]\\w*)`,
    'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield'),
  shell: grammar(`(?<c>(?<![^\\s])#.*)|(?<s>${DQ}|'[^']*'?)|(?<n>${NUM})|(?<w>[A-Za-z_][\\w-]*)`,
    'case do done elif else esac exit export fi for function if in local read return set shift then unset until while'),
  swift: grammar(`(?<c>\\/\\/.*|${BLOCK})|(?<s>${DQ})|(?<n>${NUM})|(?<w>@?[A-Za-z_]\\w*)`,
    'actor as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate final for func guard if import in init inout internal is let nil open operator override private protocol public repeat rethrows return self Self some static struct subscript super switch throw throws true try typealias var weak where while @MainActor @Published @State @escaping @objc @available'),
  cfamily: grammar(`(?<c>\\/\\/.*|${BLOCK})|(?<s>${DQ}|${SQ})|(?<n>${NUM})|(?<w>#?[A-Za-z_]\\w*)`,
    'auto bool break case catch char class const continue default defer do double else enum extern false fn for func go if impl import include #include #define #ifdef #ifndef #endif int interface let long match mod mut namespace new nil null package private protected pub public return self short signed sizeof static struct super switch this throw true try type typedef union unsigned use using var void volatile while'),
};

/**
 * Coloured ranges of one line, in order, never overlapping; adjacent ranges of the
 * same kind are merged. Empty (plain text) for an unknown language or a line over
 * the length cap. Pure and deterministic.
 */
export function tokenizeLine(text: string, language: LanguageId | null): readonly SyntaxToken[] {
  if (!language || !text || text.length > SYNTAX_MAX_LINE_CHARS) return [];
  const { re, keywords } = GRAMMARS[language];
  re.lastIndex = 0;
  const out: SyntaxToken[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    const g = m.groups ?? {};
    const kind: SyntaxKind | null = g.c !== undefined ? 'comment' : g.s !== undefined ? 'string' : g.n !== undefined ? 'number'
      : g.k !== undefined ? 'keyword' : g.w !== undefined && keywords.has(g.w) ? 'keyword' : null;
    if (!kind) continue;
    if (out.length >= SYNTAX_MAX_TOKENS_PER_LINE) break;
    const start = m.index, end = start + m[0].length, last = out.at(-1);
    if (last && last.kind === kind && last.end === start) out[out.length - 1] = { start: last.start, end, kind };
    else out.push({ start, end, kind });
  }
  return out;
}
