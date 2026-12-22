import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";

const detectors = [
  ["homePath", /(?:(?<![\w./])\/|\bfile:\/{2,})(?:Users|home)\/[a-z\d_][\w.-]*(?<!\.)/gi],
  ["homePath", /(?<![\w])\b[A-Z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[\w.-]+(?<!\.)/gi],
  ["tailnetAddress", /(?<![\w.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}(?![\w.])/g],
  ["teamIdentifier", /(?<![A-Za-z\d_])(?=[A-Z\d]{0,9}[A-Z])(?=[A-Z\d]{0,9}\d)[A-Z\d]{10}(?![A-Za-z\d_])/g],
  ["teamIdentifier", /(?<![A-Za-z\d])(?:team[_ -]?(?:id|identifier)|DEVELOPMENT_TEAM)["']?\s*[:=]\s*["'`]?([A-Z\d]{10})(?![A-Za-z\d_])/gi],
  ["email", /(?<![\w.%+-])[\w.%+-]+@[a-z\d](?:[a-z\d.-]*[a-z\d])?\.[a-z]{2,63}(?![\w.-])/gi],
  ["deviceIdentifier", /\b(?:device[_ -]?(?:id|identifier|credential[_ -]?id)|(?:hardware|device)[_ -]?uuid|udid)["']?\s*[:=]\s*["'`]([\w-]{16,96})(?=["'`])/gi],
  ["deviceIdentifier", /\b[\da-f]{8}-[\da-f]{16}\b/gi],
];
// SLE-217 finding #60: credential and private-key material. Reports carry counts only, never values.
// Revision 2 (Security Auditor MED-1/MED-2/LOW-1): prefix families use literal indexOf plus manual
// character checks, so every scan is linear in the input size. A private-key header is classified by
// what follows it: a header alone is a marker, a header followed by key material is a full block.
const WORD = /[A-Za-z0-9_]/, WORD_DASH = /[A-Za-z0-9_-]/, ALNUM = /[A-Za-z0-9]/, UPPER_DIGIT = /[A-Z0-9]/;
const isWord = ch => ch !== undefined && WORD.test(ch);
const isWordDash = ch => ch !== undefined && WORD_DASH.test(ch);
const isAlnum = ch => ch !== undefined && ALNUM.test(ch);
const isUpperDigit = ch => ch !== undefined && UPPER_DIGIT.test(ch);
function runLength(source, from, allowed) {
  let i = from;
  while (i < source.length && allowed.test(source[i])) i++;
  return i - from;
}
function literalPositions(source, literal) {
  const found = [];
  for (let at = source.indexOf(literal); at !== -1; at = source.indexOf(literal, at + 1)) found.push(at);
  return found;
}
function awsId(s, at) {
  const kind = s.slice(at, at + 4);
  if (kind !== "AKIA" && kind !== "ASIA") return -1;
  for (let i = at + 4; i < at + 20; i++) if (!isUpperDigit(s[i])) return -1;
  return isUpperDigit(s[at + 20]) ? -1 : at + 20;
}
const tokenFamilies = [
  // GitHub: ghp_, gho_, ghu_, ghs_, ghr_ (36+) and github_pat_ (22+).
  { family: "github", literal: "gh", before: ch => !isWord(ch), body: (s, at) => {
      const kind = s[at + 2];
      if (kind !== undefined && "pousr".includes(kind) && s[at + 3] === "_") { const n = runLength(s, at + 4, WORD); return n >= 36 ? at + 4 + n : -1; }
      return -1; } },
  { family: "github", literal: "github_pat_", before: ch => !isWord(ch), body: (s, at) => { const n = runLength(s, at + 11, WORD); return n >= 22 ? at + 11 + n : -1; } },
  // OpenAI: sk-, sk-proj-, sk-svcacct-, sk-admin-; Anthropic sk-ant-.
  { family: "openai", literal: "sk-", before: ch => !isWordDash(ch), body: (s, at) => {
      for (const prefix of ["proj-", "svcacct-", "admin-", "ant-"]) {
        if (s.startsWith(prefix, at + 3)) { const from = at + 3 + prefix.length; const n = runLength(s, from, WORD_DASH); return n >= 20 ? from + n : -1; }
      }
      const n = runLength(s, at + 3, ALNUM);
      return n >= 32 ? at + 3 + n : -1; } },
  { family: "awsAccessKeyId", literal: "AK", before: ch => !isUpperDigit(ch), body: awsId },
  { family: "awsAccessKeyId", literal: "AS", before: ch => !isUpperDigit(ch), body: awsId },
  { family: "slack", literal: "xox", before: ch => !isAlnum(ch), body: (s, at) => {
      const kind = s[at + 3];
      if (kind === undefined || !"abprs".includes(kind) || s[at + 4] !== "-") return -1;
      const n = runLength(s, at + 5, /[A-Za-z0-9-]/); return n >= 10 ? at + 5 + n : -1; } },
  { family: "slack", literal: "hooks.slack.com/services/", before: () => true, body: (s, at) => {
      let i = at + 25;
      if (s[i] !== "T") return -1; const t = runLength(s, i + 1, UPPER_DIGIT); if (t < 6 || s[i + 1 + t] !== "/") return -1;
      i = i + 2 + t; if (s[i] !== "B") return -1; const b = runLength(s, i + 1, UPPER_DIGIT); if (b < 6 || s[i + 1 + b] !== "/") return -1;
      i = i + 2 + b; const n = runLength(s, i, ALNUM); return n >= 16 ? i + n : -1; } },
  // Optional extra families (Security Auditor LOW-2 coverage list).
  { family: "huggingface", literal: "hf_", before: ch => !isWord(ch), body: (s, at) => runLength(s, at + 3, ALNUM) === 34 && !isWord(s[at + 37]) ? at + 37 : -1 },
  { family: "googleApiKey", literal: "AIza", before: ch => !isWordDash(ch), body: (s, at) => runLength(s, at + 4, WORD_DASH) === 35 && !isWordDash(s[at + 39]) ? at + 39 : -1 },
  { family: "stripe", literal: "sk_", before: ch => !isWord(ch), body: (s, at) => {
      for (const kind of ["live_", "test_"]) if (s.startsWith(kind, at + 3)) { const from = at + 3 + kind.length; const n = runLength(s, from, ALNUM); return n >= 16 && !isWord(s[from + n]) ? from + n : -1; }
      return -1; } },
  { family: "stripe", literal: "rk_", before: ch => !isWord(ch), body: (s, at) => {
      for (const kind of ["live_", "test_"]) if (s.startsWith(kind, at + 3)) { const from = at + 3 + kind.length; const n = runLength(s, from, ALNUM); return n >= 16 && !isWord(s[from + n]) ? from + n : -1; }
      return -1; } },
  // JWT: three base64url segments, the first starting with the encoded '{"' prefix.
  { family: "jwt", literal: "eyJ", before: ch => !isWordDash(ch), body: (s, at) => {
      const seg = /[A-Za-z0-9_-]/;
      const a = runLength(s, at, seg); if (a < 10 || s[at + a] !== ".") return -1;
      const b0 = at + a + 1; const b = runLength(s, b0, seg); if (b < 10 || s[b0 + b] !== ".") return -1;
      const c0 = b0 + b + 1; const c = runLength(s, c0, seg); if (c < 10) return -1;
      return c0 + c; } },
  { family: "gitlab", literal: "glpat-", before: ch => !isWordDash(ch), body: (s, at) => { const n = runLength(s, at + 6, WORD_DASH); return n >= 20 ? at + 6 + n : -1; } },
  { family: "npm", literal: "npm_", before: ch => !isWord(ch), body: (s, at) => runLength(s, at + 4, ALNUM) === 36 && !isWord(s[at + 40]) ? at + 40 : -1 },
];
const awsSecretAssignment = /aws_secret_access_key["']?\s{0,8}[:=]\s{0,8}["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi;
const credentialAssignment = /(?<![A-Za-z0-9_])[A-Za-z0-9_-]{0,64}(?:secret|token|password|passwd|api[_-]?key|apikey)["'`]?\s{0,8}(?::=|[:=])\s{0,8}["'`]([^"'`\s]{20,512})["'`]/gi;
// LOW-1: placeholder words count only as whole label segments (synthetic, synthetic_only, fixture-value),
// never as a substring inside an otherwise random value.
const placeholderSegment = /(?:^|[-_.])(?:synthetic|fixture|test|sample|example|placeholder|dummy|fake|not|never|redacted|changeme|your)(?=$|[-_.])/i;
const credentialPlaceholder = /^(?:<|\$\{|\{\{)/;
function credentialEntropy(value) {
  const counts = {};
  for (const ch of value) counts[ch] = (counts[ch] || 0) + 1;
  return -Object.values(counts).reduce((sum, n) => sum + n / value.length * Math.log2(n / value.length), 0);
}
function highEntropySecret(value) {
  const classes = [/[a-z]/.test(value), /[A-Z]/.test(value), /\d/.test(value)].filter(Boolean).length;
  return classes >= 3 && credentialEntropy(value) >= 4 && !value.startsWith("/") && !/^[A-Z0-9_]+$/.test(value)
    && !credentialPlaceholder.test(value) && !placeholderSegment.test(value);
}
// Private keys. A header is found on a dash-normalised copy of the text, so look-alike dashes and headers split
// by spaces, tabs, line breaks or escaped \n are recognised. Only the exact canonical header can be a marker;
// any other header form is reported only when key material follows it.
// Revision 4 (Code Reviewer on rev 3): the region after a header runs to its END line, the next private-key header or
// the end of the text, with no window, so a long block is judged in full. Regions never overlap, so the scan stays
// linear. Every line in the region is judged, including lines after prose:
//  - with an END line, any base64 or base64url line that is not a placeholder word makes a block;
//  - without one, 24 or more key characters directly after the header (blank and comment lines skipped), or three or
//    more base64-like lines totalling 40 or more characters anywhere in the region, make a block;
//  - a Proc-Type/DEK-Info line or a mixed-case run of 40 or more base64 characters with a digit always makes a block;
//  - a whole base64-like line at least 40 characters long also counts without requiring a digit;
//  - an unresolved region larger than 1 MiB of source bytes without an END line fails closed as a block.
// Separators inside a header: whitespace, escaped breaks, quotes and + for string concatenation ("BEGIN " + "PRIVATE KEY").
const PEM_SEP = "(?:[ \\t\\r\\n\\f\\v'\"" + String.fromCharCode(96) + "+#*]|\\\\[nrt]|//)*";
// Up to three short words may sit between BEGIN/END and PRIVATE KEY (RSA, OPENSSH, SSH2 ENCRYPTED, ...).
const PEM_WORDS = "(?:[A-Z0-9]{1,12}" + PEM_SEP.slice(0, -1) + "+){0,3}";
const loosePemHeader = new RegExp("BEGIN" + PEM_SEP + PEM_WORDS + "PRIVATE" + PEM_SEP + "KEY(?:" + PEM_SEP + "BLOCK)?", "gi");
const loosePemEnd = new RegExp("END" + PEM_SEP + PEM_WORDS + "PRIVATE" + PEM_SEP + "KEY(?:" + PEM_SEP + "BLOCK)?", "gi");
const canonicalPemHeader = /^-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----$/;
// Normalised copy for private-key scanning: \xNN, \uNNNN, %NN and &#NN; escapes and <br> are decoded; hyphen and
// dash look-alikes become "-"; fullwidth ASCII and Cyrillic or Greek capital look-alikes become ASCII; Unicode spaces
// become a space and line separators a line feed; zero-width characters are dropped. map[i] is the original offset of
// norm[i], so findings always quote the original text.
const LOOKALIKE_DASH = /[\u00AD\u058A\u05BE\u1400\u1806\u2010-\u2015\u2043\u2212\u2E17\u2E1A\u2E3A\u2E3B\u2E40\u301C\u3030\u30A0\uFE31\uFE32\uFE58\uFE63]/;
const ZERO_WIDTH = /[\u180E\u200B-\u200D\u2060\uFEFF]/;
const UNICODE_SPACE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;
const HOMOGLYPH = { "\u0410": "A", "\u0412": "B", "\u0415": "E", "\u041A": "K", "\u041C": "M", "\u041D": "H", "\u041E": "O", "\u0420": "P",
  "\u0421": "C", "\u0422": "T", "\u0425": "X", "\u0406": "I", "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c",
  "\u0445": "x", "\u0443": "y", "\u0456": "i", "\u0391": "A", "\u0392": "B", "\u0395": "E", "\u0396": "Z", "\u0397": "H", "\u0399": "I",
  "\u039A": "K", "\u039C": "M", "\u039D": "N", "\u039F": "O", "\u03A1": "P", "\u03A4": "T", "\u03A5": "Y", "\u03A7": "X" };
const PEM_SPECIAL = /\\x[0-9A-Fa-f]{2}|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2}|&#[xX][0-9A-Fa-f]{1,6};|&#[0-9]{1,7};|<br\s{0,8}\/?>|[\u00AD\u058A\u05BE\u1400\u1806\u2010-\u2015\u2043\u2212\u2E17\u2E1A\u2E3A\u2E3B\u2E40\u301C\u3030\u30A0\uFE31\uFE32\uFE58\uFE63\uFF01-\uFF5E\u180E\u200B-\u200D\u2060\uFEFF\u2028\u2029\u0085\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\u0391-\u03A7\u0406\u0410-\u0445\u0456]/;
const PEM_SPECIAL_ALL = new RegExp(PEM_SPECIAL.source, "g");
function decodeEscape(tok) {
  if (tok[0] === "\\") return String.fromCharCode(parseInt(tok.slice(2), 16));
  if (tok[0] === "%") return String.fromCharCode(parseInt(tok.slice(1), 16));
  if (tok[0] === "&") return String.fromCodePoint(Math.min(0x10FFFF, tok[2] === "x" || tok[2] === "X" ? parseInt(tok.slice(3, -1), 16) : parseInt(tok.slice(2, -1), 10)));
  return "\n";
}
function normaliseChar(ch) {
  const code = ch.charCodeAt(0);
  if (ZERO_WIDTH.test(ch)) return "";
  if (LOOKALIKE_DASH.test(ch)) return "-";
  if (code >= 0xFF01 && code <= 0xFF5E) return String.fromCharCode(code - 0xFEE0);
  if (UNICODE_SPACE.test(ch)) return " ";
  if (code === 0x2028 || code === 0x2029 || code === 0x85) return "\n";
  return HOMOGLYPH[ch] ?? ch;
}
export function normalisePem(source) {
  if (!PEM_SPECIAL.test(source)) return { norm: source, map: null };
  const parts = [], map = new Int32Array(source.length + 1);
  let n = 0, last = 0;
  const copy = (from, to) => { if (to > from) { parts.push(source.slice(from, to)); for (let k = from; k < to; k++) map[n++] = k; } };
  for (const m of source.matchAll(PEM_SPECIAL_ALL)) {
    const i = m.index, tok = m[0];
    copy(last, i); last = i + tok.length;
    const mapped = tok.length > 1 ? normaliseChar(decodeEscape(tok)[0] ?? "") : normaliseChar(tok);
    if (!mapped) continue;
    parts.push(mapped); map[n++] = i;
  }
  copy(last, source.length);
  map[n] = source.length;
  return { norm: parts.join(""), map };
}
const KEY_LINE = /^[A-Za-z0-9+/=_-]+$/;
const KEY_CHAR = /[A-Za-z0-9+/=_-]/;
const PEM_PLACEHOLDERS = new Set(["x", "placeholder", "not-a-key", "fixture", "synthetic", "redacted", "dummy", "fake", "example", "sample"]);
const LEAD = " \t\f\v'\"" + String.fromCharCode(96) + "+,;#*/->|", TRAIL = " \t\f\v'\"" + String.fromCharCode(96) + "+,;)]}*/\\|";
const END_TOKEN_CHARS = 32, NO_END_THRESHOLD = 24, LONG_RUN = 40, ANYWHERE_LINES = 3, ANYWHERE_CHARS = 40, UNRESOLVED_LIMIT = 1 << 20;
function keyLine(raw) {
  let a = 0, b = raw.length;
  for (;;) {
    while (a < b && LEAD.includes(raw[a])) a++;
    if (raw[a] === "\\" && raw[a + 1] === "t") { a += 2; continue; }
    break;
  }
  // Python and similar string prefixes: b'...', rb"...".
  for (let n = 1; n <= 2; n++) {
    if (a + n < b && (raw[a + n] === "'" || raw[a + n] === '"') && /^[bBrRuU]+$/.test(raw.slice(a, a + n))) { a += n; while (a < b && LEAD.includes(raw[a])) a++; break; }
  }
  for (;;) {
    while (b > a && TRAIL.includes(raw[b - 1])) b--;
    if (b - a >= 2 && raw[b - 2] === "\\" && raw[b - 1] === "t") { b -= 2; continue; }
    break;
  }
  return raw.slice(a, b).split("\\/").join("/");
}
function longKeyRun(raw) {
  let run = 0, lower = false, upper = false, digit = false;
  for (let i = 0; i <= raw.length; i++) {
    const ch = raw[i];
    if (ch !== undefined && KEY_CHAR.test(ch)) {
      run++; lower ||= ch >= "a" && ch <= "z"; upper ||= ch >= "A" && ch <= "Z"; digit ||= ch >= "0" && ch <= "9";
      continue;
    }
    if (run >= LONG_RUN && lower && upper && digit) return true;
    run = 0; lower = upper = digit = false;
  }
  return false;
}
function isCommentLine(raw) {
  let a = 0;
  while (a < raw.length && (raw[a] === " " || raw[a] === "\t")) a++;
  const head = raw.slice(a, a + 5);
  return head.startsWith("#") || head.startsWith("//") || head.startsWith("/*") || head.startsWith("*") || head.startsWith(";")
    || (head.startsWith("--") && head !== "-----");
}
// A base64-like line for the anywhere count: mixed case, a digit, or + or =. Plain words and paths do not count.
const base64Like = line => /[0-9+=]/.test(line) || (/[a-z]/.test(line) && /[A-Z]/.test(line));
// A line that is not pure key text can still carry it: a key token followed by a trailing comment, or several
// base64-like tokens (4+ characters each) separated by quotes, commas, brackets, + or whitespace.
const TRAILING_COMMENT = /^([A-Za-z0-9+/=_-]+)[ \t]+(?:#|\/\/|\/\*|--|;)/;
const TOKEN_SEP = /[\s'"\x60,+;[\]{}()]+/;
function embeddedKey(line) {
  const c = TRAILING_COMMENT.exec(line);
  if (c) return c[1];
  const tokens = line.split(TOKEN_SEP).filter(Boolean);
  if (tokens.length < 2 || !tokens.every(tok => tok.length >= 4 && KEY_LINE.test(tok) && base64Like(tok))) return "";
  return tokens.join("");
}
// Between a header and its END line, base64-like tokens (4+ characters) separated by anything at all are key text:
// quoted, numbered, tabled, dotted or <br>-joined bodies all count.
function tokenChars(source, from, to) {
  let total = 0, run = 0, start = from;
  for (let i = from; i <= to; i++) {
    if (i < to && KEY_CHAR.test(source[i])) { if (!run) start = i; run++; continue; }
    if (run >= 4) { const tok = source.slice(start, start + run); if (base64Like(tok)) total += run; }
    run = 0;
  }
  return total;
}
function judgeRegion(source, from, to, ended, tailOnly = false) {
  let keyChars = 0, leadChars = 0, leading = true, material = false, likeLines = 0, likeChars = 0;
  const judge = (a, b) => {
    if (b <= a) return;
    const raw = source.slice(a, b);
    const line = keyLine(raw);
    if (!line) return;
    if (/^(?:Proc-Type|DEK-Info)\s*:/i.test(line)) { material = true; return; }
    if (longKeyRun(raw)) { material = true; return; }
    const key = KEY_LINE.test(line) ? line : embeddedKey(line);
    if (key) {
      if (PEM_PLACEHOLDERS.has(key.toLowerCase())) return;
      if (key === line && key.length >= LONG_RUN && base64Like(key)) { material = true; return; }
      keyChars += key.length; if (leading) leadChars += key.length;
      if (base64Like(key)) { likeLines++; likeChars += key.length; }
      return;
    }
    if (!isCommentLine(raw)) leading = false;
  };
  let lineStart = from, i = from;
  while (i < to) {
    const ch = source[i];
    const width = ch === "\n" || ch === "\r" ? 1 : ch === "\\" && (source[i + 1] === "n" || source[i + 1] === "r") ? 2 : 0;
    if (width) { judge(lineStart, i); i += width; lineStart = i; continue; }
    i++;
  }
  judge(lineStart, to);
  if (material) return true;
  if (tailOnly) return likeLines >= ANYWHERE_LINES && likeChars >= ANYWHERE_CHARS;
  if (ended) return keyChars > 0 || tokenChars(source, from, to) >= END_TOKEN_CHARS;
  return leadChars >= NO_END_THRESHOLD || (likeLines >= ANYWHERE_LINES && likeChars >= ANYWHERE_CHARS);
}
function dashesBefore(text, at) { let s = at; while (s > 0 && at - s < 16 && text[s - 1] === "-") s--; return s; }
function dashesAfter(text, at) { let e = at; while (e < text.length && e - at < 16 && text[e] === "-") e++; return e; }
function maskSpans(source, spans) {
  if (!spans.length) return source;
  spans.sort((a, b) => a[0] - b[0]);
  const parts = [];
  let last = 0;
  for (const [a, b] of spans) {
    if (b <= last) continue;
    const from = Math.max(a, last);
    parts.push(source.slice(last, from), " ".repeat(b - from));
    last = b;
  }
  parts.push(source.slice(last));
  return parts.join("");
}
// Count the original region, including escapes and invisible characters dropped by normalization.
// The next normalized offset may skip those characters, so start just after the final header token.
function oversizedRegion(source, lastHeaderOffset, end, unitBytes) {
  const token = new RegExp(PEM_SPECIAL.source, "y");
  token.lastIndex = lastHeaderOffset;
  const start = lastHeaderOffset + (token.exec(source)?.[0].length ?? 1);
  const region = source.slice(start, end);
  if (region.length > UNRESOLVED_LIMIT) return true;
  if (unitBytes === 4) {
    let size = 0;
    for (const _ of region) if ((size += 4) > UNRESOLVED_LIMIT) return true;
    return false;
  }
  return (unitBytes === 2 ? region.length * 2 : Buffer.byteLength(region)) > UNRESOLVED_LIMIT;
}
function* privateKeyCandidates(source, masked, unitBytes) {
  const { norm, map } = normalisePem(masked);
  const orig = i => map ? map[i] : i;
  const headers = [...norm.matchAll(loosePemHeader)].map(m => ({ at: m.index, end: m.index + m[0].length }));
  const ends = [...norm.matchAll(loosePemEnd)].map(m => ({ at: m.index, end: m.index + m[0].length }));
  let e = 0;
  for (let h = 0; h < headers.length; h++) {
    const start = dashesBefore(norm, headers[h].at), from = dashesAfter(norm, headers[h].end);
    const nextHeader = h + 1 < headers.length ? dashesBefore(norm, headers[h + 1].at) : norm.length;
    while (e < ends.length && ends[e].at < from) e++;
    const ended = e < ends.length && ends[e].at < nextHeader;
    const to = ended ? dashesBefore(norm, ends[e].at) : nextHeader;
    const stop = ended ? dashesAfter(norm, ends[e].end) : to;
    const header = source.slice(orig(start), orig(from));
    // After an END line, the rest of the region up to the next header is checked for key evidence too, so a body
    // moved behind an early or fake END line is still found.
    const tail = ended && judgeRegion(norm, stop, Math.max(stop, nextHeader), false, true);
    const block = (!ended && oversizedRegion(source, orig(from - 1), orig(to), unitBytes))
      || judgeRegion(norm, from, Math.max(from, to), ended) || tail;
    if (block) yield { family: "privateKeyBlock", value: source.slice(orig(start), orig(tail ? Math.max(stop, nextHeader) : stop)), index: orig(start) };
    else if (canonicalPemHeader.test(header)) yield { family: "privateKeyMarker", value: header, index: orig(start) };
  }
}
export function* credentialCandidates(source, unitBytes) {
  const seen = new Set();
  const out = [];
  const spans = [];
  const emit = (family, value, index) => {
    const key = family + ":" + index;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ family, value });
    if (!family.startsWith("privateKey")) spans.push([index, index + value.length]);
  };
  for (const rule of tokenFamilies) {
    let consumedUntil = 0;
    for (const at of literalPositions(source, rule.literal)) {
      // A start inside a token this rule already matched is part of that token; skipping it keeps the scan linear.
      if (at < consumedUntil) continue;
      if (!rule.before(source[at - 1])) continue;
      const end = rule.body(source, at);
      if (end > at) { consumedUntil = end; emit(rule.family, source.slice(at, end), at); }
    }
  }
  const valueAt = match => match.index + match[0].lastIndexOf(match[1]);
  for (const match of source.matchAll(awsSecretAssignment)) emit("awsSecretAccessKey", match[1], valueAt(match));
  for (const match of source.matchAll(credentialAssignment)) {
    if (highEntropySecret(match[1])) emit("genericAssignment", match[1], valueAt(match));
  }
  // Tokens already reported by their own family are blanked (same length) before the private-key body is judged,
  // so one token is never counted twice.
  for (const key of privateKeyCandidates(source, maskSpans(source, spans), unitBytes)) emit(key.family, key.value, key.index);
  yield* out;
}
// Reviewed synthetic fixtures, pinned to one exact file, family and value, with the exact reviewed
// occurrence count. A changed value, another family, the same value in another file, or one more
// occurrence of a pinned value is reported.
function credentialFindings(file, source, reviewed, unitBytes) {
  const pins = reviewed.credentialAllowlist?.[file];
  const counts = new Map();
  const found = [];
  for (const candidate of credentialCandidates(source, unitBytes)) {
    const id = candidate.family + "\0" + candidate.value;
    counts.set(id, (counts.get(id) || 0) + 1);
    found.push({ ...candidate, id });
  }
  let hits = 0;
  const reported = new Set();
  for (const { family, value, id } of found) {
    const pin = Array.isArray(pins) ? pins.find(p => p.family === family && p.fingerprint === privacyFingerprint("credential", value)) : undefined;
    if (pin && counts.get(id) <= pin.count) continue;
    if (pin) { if (!reported.has(id)) { reported.add(id); hits += counts.get(id) - pin.count; } continue; }
    hits++;
  }
  return hits;
}
// Code Reviewer: an allowlist pin that no longer matches its reviewed occurrence count in its file is stale.
// Checked per file when that file is scanned, so a pin cannot silently outlive the fixture it exempts.
export function staleCredentialPins(file, source, reviewed, unitBytes) {
  const pins = reviewed.credentialAllowlist?.[file];
  if (!Array.isArray(pins)) return 0;
  const counts = new Map();
  for (const { family, value } of credentialCandidates(source, unitBytes)) {
    const id = family + "\0" + privacyFingerprint("credential", value);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return pins.filter(pin => (counts.get(pin.family + "\0" + pin.fingerprint) || 0) !== pin.count).length;
}
const categories = [...new Set([...detectors.map(([category]) => category), "ownerQuote", "credential"])];
const utf8 = new TextDecoder("utf-8", { fatal: true });
const legacy = new TextDecoder("windows-1252");
const utf16 = { le: new TextDecoder("utf-16le"), be: new TextDecoder("utf-16be") };
const fixturePath = /(?:^|\/)(?:fixtures|testSupport|tests)\/|\.(?:test|spec|fixture)\.|(?:_test|Test|Tests)\.[^/]+$/;
const portableMarkers = new Set(["you", "username", "yourname", "example", "fixture", "test-owner"]);
const quoteLeader = /^(?:[ \t]*(?:\/\/|\/\*+|\*|#)[ \t]*)/;

export const emptyPrivacyCounts = () => Object.fromEntries(categories.map(category => [category, 0]));

export function* privacyCandidates(source) {
  const matched = new Set();
  for (const [kind, pattern] of detectors) {
    for (const match of source.matchAll(pattern)) {
      const value = match[1] ?? match[0];
      if (kind === "tailnetAddress" && value.split(".").some(octet => Number(octet) > 255)) continue;
      if (kind === "teamIdentifier" && value !== value.toUpperCase()) continue;
      const key = `${kind}:${match.index + match[0].lastIndexOf(value)}:${value.length}`;
      if (matched.has(key)) continue;
      matched.add(key);
      yield { kind, value };
    }
  }
}

export function privacyFingerprint(kind, value) {
  const normalized = kind === "homePath"
    ? value.replace(/^file:\/+/i, "/").replace(/[\\/]+/g, "/").toLowerCase()
    : kind === "ownerQuote" ? normalizeOwnerQuote(value) : value;
  return createHash("sha256").update(`${kind}\0${normalized}`).digest("hex");
}

export function normalizeOwnerQuote(value) {
  return value.split(/\r?\n/).map(row => row.replace(quoteLeader, "").replace(/\*\/[ \t]*$/, ""))
    .join(" ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

function knownQuoteCount(source, pins) {
  if (!pins || !Object.keys(pins).length) return 0;
  const matches = value => {
    const canonical = normalizeOwnerQuote(value);
    return pins[canonical.length]?.includes(privacyFingerprint("ownerQuote", canonical)) ?? false;
  };
  const lines = source.split(/\r?\n/);
  const maxLength = Math.max(...Object.keys(pins).map(Number));
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const comment = quoteLeader.test(raw);
    // The known pins describe whole lines, quoted phrases, or at most a
    // handful of consecutive comment lines. Never store the original text.
    let candidate = raw;
    for (let end = i; end < lines.length && end - i < 6; end++) {
      if (end > i) {
        if (!comment || !quoteLeader.test(lines[end])) break;
        candidate += "\n" + lines[end];
      }
      const canonical = normalizeOwnerQuote(candidate);
      const quoteHits = [...canonical.matchAll(/"([^"\n]+)"|'([^'\n]{20,})'/g)]
        .some(match => matches(match[1] ?? match[2]));
      if (matches(canonical) || quoteHits) {
        count++;
        i = end;
        break;
      }
      if (!comment || canonical.length > maxLength + 100) break;
    }
  }
  return count;
}

export function isPrivacyPlaceholder(kind, value) {
  if (kind === "homePath") return portableMarkers.has(value.split(/[\\/]+/).at(-1).toLowerCase());
  if (kind === "email") {
    const domain = value.split("@").at(-1).toLowerCase();
    return /\.(?:invalid|test|example)$/.test(domain) || /^example\.(?:com|net|org)$/.test(domain);
  }
  return false;
}

export function auditPrivacyText(file, source, reviewed, bytes, unitBytes) {
  const counts = emptyPrivacyCounts();
  // An exact path pin scopes the exception after text has been read. The
  // inventory does not name or select historical files for a runtime reader.
  const filePin = privacyFingerprint("repositoryPath", file);
  // Vite copies some supplier files verbatim. A different path or any byte change requires review again.
  const asset = reviewed.generatedAssets?.[file];
  const matches = asset && bytes && createHash("sha256").update(bytes).digest("hex") === asset.sha256
    ? asset.matches : [];
  for (const { kind, value } of privacyCandidates(source)) {
    if (isPrivacyPlaceholder(kind, value)) continue;
    const pin = privacyFingerprint(kind, value);
    if (matches.includes(pin)) continue;
    if (fixturePath.test(file) && reviewed.syntheticFixtures[kind]?.includes(pin)) continue;
    if (Object.hasOwn(reviewed.namedExceptions, filePin) && reviewed.namedExceptions[filePin].includes(pin)) continue;
    counts[kind]++;
  }
  counts.ownerQuote = knownQuoteCount(source, reviewed.ownerQuotes);
  counts.credential += credentialFindings(file, source, reviewed, unitBytes);
  counts.credential += staleCredentialPins(file, source, reviewed, unitBytes);
  return counts;
}

function listFiles(root, args) {
  try {
    const bytes = execFileSync("git", ["ls-files", "-z", ...args],
      { cwd: root, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    return new Set(bytes.toString("utf8").split("\0").filter(Boolean));
  } catch {
    throw new Error("Could not enumerate repository privacy scan items");
  }
}

function decodeForPrivacy(bytes) {
  const marker = bytes.length >= 4 ? bytes.readUInt32BE(0) : null;
  if (marker === 0xfffe0000 || marker === 0x0000feff) {
    const codepoints = [];
    for (let offset = 4; offset + 4 <= bytes.length; offset += 4) {
      const scalar = marker === 0xfffe0000 ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
      codepoints.push(scalar <= 0x10ffff && !(scalar >= 0xd800 && scalar <= 0xdfff) ? String.fromCodePoint(scalar) : "\ufffd");
    }
    return { source: codepoints.join(""), nonUtf8: true, unitBytes: 4 };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { source: utf16.le.decode(bytes), nonUtf8: true, unitBytes: 2 };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { source: utf16.be.decode(bytes), nonUtf8: true, unitBytes: 2 };
  const pairs = Math.min(Math.floor(bytes.length / 2), 2048);
  let evenZeros = 0, oddZeros = 0;
  for (let i = 0; i < pairs; i++) {
    if (bytes[2 * i] === 0) evenZeros++;
    if (bytes[2 * i + 1] === 0) oddZeros++;
  }
  if (pairs >= 4 && oddZeros > pairs * .55 && evenZeros < pairs * .1) return { source: utf16.le.decode(bytes), nonUtf8: true, unitBytes: 2 };
  if (pairs >= 4 && evenZeros > pairs * .55 && oddZeros < pairs * .1) return { source: utf16.be.decode(bytes), nonUtf8: true, unitBytes: 2 };
  try { return { source: utf8.decode(bytes), nonUtf8: false }; }
  catch { return { source: legacy.decode(bytes), nonUtf8: true }; }
}

async function inspectEntry(file) {
  return lstat(file).catch(error => {
    if (error.code === "ENOENT") return null;
    throw new Error("Could not inspect a repository privacy scan item");
  });
}

async function readCheckedFile(file, expected) {
  let handle;
  try {
    if (await realpath(file) !== file) throw new Error();
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const received = await handle.stat();
    if (!received.isFile() || received.dev !== expected.dev || received.ino !== expected.ino
      || await realpath(file) !== file) throw new Error();
    return await handle.readFile();
  } catch {
    throw new Error("A repository privacy scan item could not be read in scope");
  } finally {
    await handle?.close();
  }
}

async function privacyInventory(root, excludedRoots, metadata) {
  if (metadata) {
    const tracked = listFiles(root, ["--cached"]);
    const exclusions = excludedRoots.map(name => `--exclude=/${name}/`);
    const other = listFiles(root, ["--others", ...exclusions]);
    const unignored = listFiles(root, ["--others", "--exclude-standard", ...exclusions]);
    return {
      names: new Set([...tracked, ...other]),
      ignored: new Set([...other].filter(name => !tracked.has(name) && !unignored.has(name))),
    };
  }

  const marker = path.join(root, ".zeroos-source-package");
  const info = await inspectEntry(marker);
  if (!info?.isFile() || info.size > 64 || (await readCheckedFile(marker, info)).toString().trim() !== '{"sourcePackage":1}') {
    throw new Error("Expected a Git checkout or an extracted zeroOS source package");
  }
  const names = [];
  const directories = [root];
  while (directories.length) {
    const directory = directories.pop();
    let entries;
    try {
      if (await realpath(directory) !== directory) throw new Error();
      entries = await readdir(directory, { withFileTypes: true });
      if (await realpath(directory) !== directory) throw new Error();
    } catch {
      throw new Error("Could not enumerate a source package directory in scope");
    }
    for (const entry of entries) {
      if (directory === root && excludedRoots.includes(entry.name)) continue;
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) directories.push(child);
      else names.push(path.relative(root, child).split(path.sep).join("/"));
    }
  }
  // An export has no index or ignored working files. Every packaged file is in scope.
  return { names, ignored: new Set() };
}

// The release ZIP deliberately excludes the Git database and private receipts.
// Return null for checkouts. A package must scan every shipped file without a history exception.
export async function readPublicGuardFiles(root) {
  root = await realpath(root);
  if (await inspectEntry(path.join(root, ".git"))) return null;
  const dependencies = await inspectEntry(path.join(root, "node_modules"));
  const excluded = dependencies?.isDirectory() || dependencies?.isSymbolicLink() ? ["node_modules"] : [];
  const { names } = await privacyInventory(root, excluded, null);
  const privateTree = /^(?:docs\/reports|server\/codingharness)(?:\/|$)/i;
  if (names.some((name) => privateTree.test(name))) throw new Error("Private materials in a source package");
  const files = [];
  for (const name of names) {
    const file = path.join(root, name);
    const entry = await inspectEntry(file);
    if (!entry?.isFile()) throw new Error("Expected a regular packaged source file");
    files.push([name, await readCheckedFile(file, entry)]);
  }
  return files;
}

export async function auditRepositoryPrivacy(root, reviewed) {
  root = await realpath(root);
  // Git's object database and the separately managed dependency tree are not
  // scanned. In particular, don't follow a dependency symlink to another
  // release. A regular file at the dependency name is still scanned.
  const metadata = await inspectEntry(path.join(root, ".git"));
  const dependencies = await inspectEntry(path.join(root, "node_modules"));
  const excludedRoots = [".git"];
  if (dependencies?.isDirectory() || dependencies?.isSymbolicLink()) excludedRoots.push("node_modules");
  const inventory = await privacyInventory(root, excludedRoots, metadata);
  const counts = emptyPrivacyCounts();
  const coverage = { scanned: 0, ignoredScanned: 0, nonUtf8Scanned: 0, nulContainingScanned: 0,
    skipped: { excludedRoots: 0, symlinks: 0, nonRegular: 0, absent: 0 } };
  coverage.skipped.excludedRoots = Number(Boolean(metadata)) + Number(excludedRoots.length === 2);
  for (const name of inventory.names) {
    if (excludedRoots.includes(name.split("/")[0])) continue;
    const file = path.join(root, name);
    const info = await inspectEntry(file);
    if (!info) {
      if (!metadata) throw new Error("A source package item disappeared during scanning");
      coverage.skipped.absent++;
      continue;
    }
    if (info.isSymbolicLink()) { coverage.skipped.symlinks++; continue; }
    if (!info.isFile()) { coverage.skipped.nonRegular++; continue; }
    const bytes = await readCheckedFile(file, info);
    const { source, nonUtf8, unitBytes } = decodeForPrivacy(bytes);
    coverage.scanned++;
    if (inventory.ignored.has(name)) coverage.ignoredScanned++;
    if (nonUtf8) coverage.nonUtf8Scanned++;
    if (bytes.includes(0)) coverage.nulContainingScanned++;
    const hits = auditPrivacyText(name, source, reviewed, bytes, unitBytes);
    for (const kind of categories) counts[kind] += hits[kind];
  }
  // A pinned file that is absent from a source package leaves its pins stale. Git checkouts may omit
  // files, so this applies to extracted source packages only.
  const pinnedFiles = Object.keys(reviewed.credentialAllowlist ?? {});
  const known = inventory.names instanceof Set ? inventory.names : new Set(inventory.names);
  // Synthetic temporary packages that hold none of the pinned files are not checked for missing pins.
  if (!metadata && pinnedFiles.some(file => known.has(file))) {
    for (const [file, pins] of Object.entries(reviewed.credentialAllowlist ?? {})) {
      if (!known.has(file)) counts.credential += pins.length;
    }
  }
  return { ...coverage, counts };
}
