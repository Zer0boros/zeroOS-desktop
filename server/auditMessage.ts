/** Keep owner-visible audit meaning while withholding local filesystem locations. */
// Audit R2-1: path detection is a single linear left-to-right scan per line, not a list of allowed preceding characters.
// A path starts at:
//   - "/" + a segment where the previous character is not a letter or digit (any punctuation, a quote or the start),
//     including a single segment such as "/x.json" and a leading "//host/…";
//   - a "/" glued to a word when that word chain has at least two slashes and is not all digits (so "x/Users/a/b" is
//     withheld, while "3/4", "and/or", "a/b" and dates such as 2026/11/15 stay);
//   - "~/…" and "~user/…" (a single home segment is kept only for the product defaults "~/.zeroos" and "~/ZeroOS");
//   - "./" or "../" with at least one more slash; "file://" with any host;
//   - any of these written with percent-encoded slashes (%2F).
// URLs with any other scheme (http, https, …) are kept up to the next space or quote. Detection never backtracks:
// each character is visited a bounded number of times, so the cost is linear in the message length.
const HOME_DEFAULTS = new Set([".zeroos", "ZeroOS"]);
const alnum = (c: string) => /^[A-Za-z0-9]$/.test(c);
const schemeChar = (c: string) => /^[A-Za-z0-9+.-]$/.test(c);
const chainChar = (c: string) => /^[A-Za-z0-9._-]$/.test(c);
const segmentStart = (c: string) => c !== "" && !/[\s/\\'"`<>|)\]},;:!?*+=-]/.test(c);
const space = (c: string) => c === "" || /\s/.test(c);

/** Index in `line` where the first local path starts, or -1. */
function pathStart(line: string): number {
  // Units: "%2F"/"%2f" count as one "/" so encoded paths are detected the same way.
  const ch: string[] = [], at: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "%" && (line[i + 1] === "2") && (line[i + 2] === "F" || line[i + 2] === "f")) { ch.push("/"); at.push(i); i += 2; }
    else { ch.push(line[i]); at.push(i); }
  }
  const n = ch.length, c = (k: number) => (k >= 0 && k < n ? ch[k] : "");
  let chainEnd = -1, chainQualifies = false;
  for (let i = 0; i < n; i++) {
    const u = ch[i], prev = c(i - 1);
    // A URL scheme starts a run of scheme characters that is not glued to a previous one.
    if (/[A-Za-z]/.test(u) && !schemeChar(prev)) {
      let j = i;
      while (j < n && schemeChar(ch[j])) j++;
      if (c(j) === ":" && c(j + 1) === "/" && c(j + 2) === "/") {
        if (line.slice(at[i], at[j]).toLowerCase() === "file") return at[i];
        let k = j + 3;
        while (k < n && !space(ch[k]) && !/["'`<>|]/.test(ch[k])) k++;
        i = k - 1; continue; // http(s) and other URLs are kept
      }
      if (c(j) !== "/") { i = j - 1; continue; } // a plain word: nothing in it can start a path
    }
    if (u === "~" && !alnum(prev)) {
      if (c(i + 1) === "/") {
        let k = i + 2;
        while (k < n && !space(ch[k]) && ch[k] !== "/" && !/["'`<>|),;]/.test(ch[k])) k++;
        const segment = line.slice(at[i + 2] ?? line.length, at[k] ?? line.length).replace(/[.!?:]+$/, "");
        if (c(k) === "/" ? segmentStart(c(k + 1)) : segment !== "" && !HOME_DEFAULTS.has(segment)) return at[i];
        i = k - 1; continue; // a kept product default (or a lone "~/") is skipped whole
      }
      let k = i + 1;
      while (k < n && /[A-Za-z0-9._-]/.test(ch[k])) k++;
      if (k > i + 1 && c(k) === "/" && !space(c(k + 1))) return at[i];
      i = k - 1; continue;
    }
    if (u === "." && !alnum(prev) && prev !== ".") {
      const dots = c(i + 1) === "." ? 2 : 1;
      if (c(i + dots) === "/" && segmentStart(c(i + dots + 1))) {
        let k = i + dots + 1;
        while (k < n && !space(ch[k]) && ch[k] !== "/") k++;
        if (c(k) === "/") return at[i];
      }
      i += dots; continue; // "./name" with no further slash is an ordinary relative mention
    }
    if (u !== "/") continue;
    const next = c(i + 1);
    if (next === "/") { if (prev !== ":" && segmentStart(c(i + 2))) return at[i]; i++; continue; }
    if (!segmentStart(next)) continue;
    if (!alnum(prev)) return at[i];
    // Glued to a word: decide once per word chain [A-Za-z0-9._-/]+ (computed once, so the scan stays linear).
    if (i > chainEnd) {
      let s = i - 1; while (s > 0 && chainChar(ch[s - 1])) s--;
      let e = i, slashes = 0, nonDigit = false;
      for (; e < n && (chainChar(ch[e]) || ch[e] === "/"); e++) { if (ch[e] === "/") slashes++; }
      for (let k = s; k < e; k++) if (ch[k] !== "/" && !/[0-9]/.test(ch[k])) { nonDigit = true; break; }
      chainEnd = e; chainQualifies = slashes >= 2 && nonDigit;
    }
    if (chainQualifies) return at[i];
    i = chainEnd - 1;
  }
  return -1;
}

function redactLine(line: string): string {
  const start = pathStart(line);
  if (start < 0) return line;
  const prefix = start > 0 ? line[start - 1] : "";
  const pathAndReason = line.slice(start);
  const head = line.slice(0, start);
  if (prefix === '"' || prefix === "'") {
    const quoteAt = pathAndReason.indexOf(prefix);
    const following = quoteAt < 0 ? "" : pathAndReason.slice(quoteAt + 1);
    if (quoteAt >= 0 && !/[\\/]/.test(following) && (following === "" || following.startsWith(" because "))) {
      return `${head}[local path]${prefix}${following}`;
    }
    return `${head}[local path]`;
  }
  // Paths may contain spaces and audit separators: consume to line end rather than trusting punctuation inside a
  // possible path. Only a simple reason after a file extension can be separated from an unquoted path.
  const reasonAt = pathAndReason.indexOf(" because ");
  const path = reasonAt < 0 ? "" : pathAndReason.slice(0, reasonAt);
  const suffix = reasonAt < 0 ? "" : pathAndReason.slice(reasonAt);
  const reason = /\.[a-z\d]{1,12}$/i.test(path) && !/[\\/]/.test(suffix) ? suffix : "";
  return `${head}[local path]${reason}`;
}

export function sanitizeAuditMessage(message: string): string {
  return message.split("\n").map(redactLine).join("\n");
}
