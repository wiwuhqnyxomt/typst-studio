/**
 * Lightweight typst tokenizer for the READ-ONLY history viewer.
 *
 * Emits offsets + the same `typ-*` classes the compiler core uses in the
 * live editor, so the shared `--text-c-*` palette (see CodeEditor.css)
 * colors both surfaces identically in light and dark themes. Consumers
 * turn the ranges into whatever their renderer wants (CodeMirror mark
 * decorations in HistoryCodeView).
 *
 * It is deliberately stateless per line/segment: constructs that span rows
 * (multi-line math, code fences) simply stay uncolored — they degrade to
 * plain text, never to a wrong color. Word-diff segments are tokenized
 * independently; an unterminated string fragment falls back to the
 * string color so split literals don't flash plain mid-line.
 *
 * Code-mode-only constructs (function calls, argument keys, bare keywords
 * like `in`, numbers with units) are colored ONLY inside a code run — text
 * after a `#` on the same line, ending at the line end or where a
 * `[...]` content bracket closes and typst resumes markup. In prose these
 * are ordinary words ("typing in this"), and the real grammar (live
 * editor) leaves them plain — so must we.
 */

export interface TypstToken { from: number; to: number; cls: string }

const KEYWORDS = new Set([
  'import', 'include', 'let', 'set', 'show', 'if', 'else', 'for', 'while',
  'return', 'break', 'continue', 'context', 'none', 'auto', 'true', 'false',
  'and', 'or', 'not', 'in', 'as', 'flt', 'int',
]);

// Atomic constructs: consumed whole, before the plain-text pass.
// 1 raw · 2/3 string (complete / truncated at a segment end) · 4 comment
// 5 escape · 6 one-line math · 7 label · 8 ref
const ATOMIC = new RegExp([
  '(```[\\s\\S]*?```|`[^`\\n]*`)',
  '("(?:[^"\\\\\\n]|\\\\.)*")',
  '("(?:[^"\\\\\\n]|\\\\.)*$)',
  '(//[^\\n]*|/\\*[\\s\\S]*?\\*/)',
  '(\\\\[^\\s])',
  '(\\$[^$\\n]*\\$)',
  '(<[^<>\\s]*>)',
  '(@[A-Za-z][\\w-]*)',
].join('|'), 'g');

// Plain-text constructs: typst keywords, function calls, arg keys,
// numbers with a unit. Everything else stays uncolored. All four are
// CODE-mode constructs — gated to code runs (see codeRuns below).
const PLAIN = new RegExp([
  '(#[A-Za-z][\\w-]*)',                                              // 1 #ident
  '([A-Za-z][\\w-]*(?=\\s*\\())',                                    // 2 func call
  '([A-Za-z][\\w-]*(?=\\s*:(?!//|:)))',                              // 3 arg key
  '(\\btrue\\b|\\bfalse\\b|\\bnone\\b|\\bauto\\b|\\band\\b|\\bor\\b|\\bnot\\b|\\bin\\b)', // 4 bare keyword
  '(\\d+(?:\\.\\d+)?(?:%|px|pt|mm|cm|in|em|fr|deg|rad|ms|us|s)(?=[\\s,.:)\\]]|$))', // 5 number+unit
].join('|'), 'g');

/** Spans of `s` that are CODE, plus the prose holes inside them. Each run
 * starts at a `#` (typst's code escape in markup). A binder keyword after
 * the `#` (`let`, `set`, `show`, `for`, …) makes the run code to the line
 * end; any other expression ends at the first whitespace that a word (not
 * an operator) follows — that word is markup again (`#f(a) hello`). A
 * top-level `[...]` group inside a run is CONTENT: its innards are prose
 * (`#emph[typing in this]`), reported in `prose` and never colored. */
const BINDERS = new Set([
  'import', 'include', 'let', 'set', 'show', 'if', 'else', 'for', 'while',
  'return', 'break', 'continue', 'context',
]);
const EXPR_OPS = '+-*/=<>&|.:?!'; // a space continues the expression only before one of these

function codeRuns(s: string): { code: Array<[number, number]>; prose: Array<[number, number]> } {
  const code: Array<[number, number]> = [];
  const prose: Array<[number, number]> = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    if (s[i] !== '#' || (i > 0 && s[i - 1] === '\\')) { i++; continue; }
    let j = i + 1;
    while (j < n && /[\w-]/.test(s[j])) j++;
    const eol = BINDERS.has(s.slice(i + 1, j));
    let depth = 0;
    let bracketTop = -1; // index of the outermost '[' currently open
    let k = j;
    for (; k < n; k++) {
      const c = s[k];
      if (c === '[' || c === '(' || c === '{') {
        if (c === '[' && depth === 0) bracketTop = k;
        depth++;
      } else if (c === ']' || c === ')' || c === '}') {
        depth--;
        if (depth < 0) break; // stray closer — the code was never real
        if (depth === 0 && c === ']' && bracketTop >= 0) {
          prose.push([bracketTop + 1, k]);
          bracketTop = -1;
          if (!eol) { k++; break; } // the expression is done; markup resumes
        }
      } else if (depth === 0 && c === '\n') {
        break;
      } else if (!eol && depth === 0 && (c === ' ' || c === '\t')) {
        // `#f(a) + 2` keeps going; `#f(a) hello` does not
        let m2 = k;
        while (m2 < n && (s[m2] === ' ' || s[m2] === '\t')) m2++;
        if (m2 >= n || s[m2] === '\n' || EXPR_OPS.indexOf(s[m2]) === -1) { k = m2; break; }
        k = m2 - 1;
      }
    }
    const end = Math.min(Math.max(k, i + 1), n);
    code.push([i, end]);
    i = end;
  }
  return { code, prose };
}

function plainTokens(s: string, base: number, out: TypstToken[]): void {
  if (!s) return;
  let m: RegExpExecArray | null;
  const { code, prose } = codeRuns(s);
  const inCode = (idx: number) =>
    code.some(([a, b]) => idx >= a && idx < b) && !prose.some(([a, b]) => idx >= a && idx < b);
  PLAIN.lastIndex = 0;
  while ((m = PLAIN.exec(s))) {
    const tok = m[0];
    let cls: string;
    if (m[1]) {
      const ident = tok.slice(1);
      if (KEYWORDS.has(ident)) {
        cls = 'typ-key';
      } else {
        // `#block(` — the `#` is plain, the ident re-scans (may be a func).
        PLAIN.lastIndex = m.index + 1;
        cls = '';
      }
    } else if (m[2]) {
      cls = inCode(m.index) ? 'typ-func' : '';
    } else if (m[3] || m[4]) {
      cls = inCode(m.index) ? 'typ-key' : '';
    } else {
      cls = inCode(m.index) ? 'typ-num' : '';
    }
    if (cls) out.push({ from: base + m.index, to: base + m.index + tok.length, cls });
  }
}

/** Tokenize typst source into offset ranges carrying the editor's typ-* classes. */
export function typstTokens(src: string): TypstToken[] {
  const out: TypstToken[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  ATOMIC.lastIndex = 0;
  while ((m = ATOMIC.exec(src))) {
    if (m.index > last) plainTokens(src.slice(last, m.index), last, out);
    const s = m[0];
    if (m[6]) {
      // math: color only the delimiters, content stays plain
      out.push({ from: m.index, to: m.index + 1, cls: 'typ-math-delim' });
      plainTokens(s.slice(1, -1), m.index + 1, out);
      out.push({ from: m.index + s.length - 1, to: m.index + s.length, cls: 'typ-math-delim' });
    } else {
      const cls = m[1] ? 'typ-raw'
        : (m[2] || m[3]) ? 'typ-str'
        : m[4] ? 'typ-comment'
        : m[5] ? 'typ-escape'
        : m[7] ? 'typ-label'
        : 'typ-ref';
      out.push({ from: m.index, to: m.index + s.length, cls });
    }
    last = m.index + s.length;
  }
  if (last < src.length) plainTokens(src.slice(last), last, out);
  return out;
}
