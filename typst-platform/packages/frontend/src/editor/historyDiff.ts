/**
 * History diff engine — ported from the reference panel's engine (same
 * behavior, same caps): line-level LCS with old/new line numbers like a
 * unified diff, then a TWO-PASS inline diff on merged pair rows — pass 1
 * locates changed blocks with a whitespace-word LCS (cheap, stable,
 * punctuation travels with its word), pass 2 decomposes each block at
 * character level, so an edit INSIDE one word shows its actual strokes —
 * "ati"→"ant" renders a·[+n]·t·[~i~] instead of a whole-word strike+insert.
 * Unchanged words stay plain, removed text struck-through and tinted (del),
 * added text tinted (ins), all flowing in a single line. Purely added or
 * deleted lines keep their own full-line tint rows. All passes are
 * windowed/capped so a huge file can never hang the view.
 */

export interface DiffSeg { t: 'eq' | 'del' | 'ins'; s: string; au?: number; off?: number }
export interface DiffRow {
  k: 'ctx' | 'del' | 'ins' | 'pair' | 'note';
  text: string;
  aNo: number | null;
  bNo: number | null;
  segs?: DiffSeg[];
  /** authorship hue index (0..5) + the text offset for the hover box — set
   * by annotateAuthors when the view's authorship data is available */
  au?: number;
  off?: number;
}

export const MAX_DIFF_WINDOW = 2000;   // per side; larger windows skip the line DP
export const MAX_TOKENS = 400;         // per line; larger lines get whole-line del+ins juxtaposition
export const MAX_CHAR_BLOCK = 400;     // code points per changed block; bigger ones keep the word-level shape
export const MAX_RENDER_LINES = 8000;  // DOM cap; beyond this a notice row is shown

const tokenize = (s: string): string[] => s.split(/(\s+)/).filter((t) => t !== '');

/**
 * CHARACTER-level segmentation of one removed/added text block — the
 * refinement pass. Code-point safe (Array.from keeps surrogate pairs
 * intact). A block sharing <25% of its longer side stays whole-block
 * del+ins: a rewrite with no commonality reads better as one clean
 * strike+insert than as letter soup. Returns null when the refinement
 * shouldn't apply (caller keeps the word-level segments).
 */
function charSegs(delText: string, insText: string): DiffSeg[] | null {
  if (!delText || !insText) return null;
  const A = Array.from(delText);
  const B = Array.from(insText);
  const n = A.length, m = B.length;
  if (n > MAX_CHAR_BLOCK || m > MAX_CHAR_BLOCK) return null;
  const W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  if (dp[0] * 4 < Math.max(n, m)) return null;
  const segs: DiffSeg[] = [];
  const push = (t: DiffSeg['t'], str: string) => {
    const last = segs[segs.length - 1];
    if (last && last.t === t) last.s += str;
    else segs.push({ t, s: str });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { push('eq', A[i++]); j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) push('del', A[i++]);
    else push('ins', B[j++]);
  }
  while (i < n) push('del', A[i++]);
  while (j < m) push('ins', B[j++]);
  return segs;
}

/**
 * Refinement driver: each MAXIMAL non-eq window of the word-level segments
 * (a deleted run and an added run that belong together) is re-diffed at
 * character level. Single-op windows (pure insertion or pure deletion) pass
 * through: there is nothing to align them against.
 */
function refineSegs(segs: DiffSeg[]): DiffSeg[] {
  const out: DiffSeg[] = [];
  let win: DiffSeg[] = [];
  const flush = () => {
    if (!win.length) return;
    if (win.some((g) => g.t === 'del') && win.some((g) => g.t === 'ins')) {
      const fine = charSegs(
        win.filter((g) => g.t === 'del').map((g) => g.s).join(''),
        win.filter((g) => g.t === 'ins').map((g) => g.s).join(''),
      );
      out.push(...(fine ?? win));
    } else {
      out.push(...win);
    }
    win = [];
  };
  for (const g of segs) {
    if (g.t === 'eq') { flush(); out.push(g); } else win.push(g);
  }
  flush();
  return out;
}

/**
 * Word-level inline segmentation of one old/new line pair — the Overleaf
 * rich-text shape: ONE interleaved segment list where equal words stay
 * plain, removed words are struck-through and tinted (del) and added words
 * tinted (ins), refined to character level inside changed blocks. Returns
 * null when a side is empty or exceeds the window — the caller then falls
 * back to juxtaposing the two whole lines.
 */
function inlineSegs(a: string, b: string): DiffSeg[] | null {
  if (!a || !b) return null;
  const ta = tokenize(a), tb = tokenize(b);
  if (!ta.length || !tb.length) return null;
  if (ta.length > MAX_TOKENS || tb.length > MAX_TOKENS) return null;
  const n = ta.length, m = tb.length;
  let s = 0;
  while (s < n && s < m && ta[s] === tb[s]) s++;
  let ea = n, eb = m;
  while (ea > s && eb > s && ta[ea - 1] === tb[eb - 1]) { ea--; eb--; }
  const A = ta.slice(s, ea), B = tb.slice(s, eb);
  const bn = A.length, bm = B.length;
  if (bn > MAX_DIFF_WINDOW || bm > MAX_DIFF_WINDOW) return null;
  const W = bm + 1;
  const dp = new Uint16Array((bn + 1) * W);
  for (let i = bn - 1; i >= 0; i--) for (let j = bm - 1; j >= 0; j--) {
    dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  const segs: DiffSeg[] = [];
  const push = (t: DiffSeg['t'], str: string) => {
    const last = segs[segs.length - 1];
    if (last && last.t === t) last.s += str;
    else segs.push({ t, s: str });
  };
  for (let x = 0; x < s; x++) push('eq', ta[x]);
  let i = 0, j = 0;
  while (i < bn && j < bm) {
    if (A[i] === B[j]) { push('eq', A[i++]); j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) push('del', A[i++]);
    else push('ins', B[j++]);
  }
  while (i < bn) push('del', A[i++]);
  while (j < bm) push('ins', B[j++]);
  for (let x = ea; x < ta.length; x++) push('eq', ta[x]);
  return refineSegs(segs);
}

const row = (k: DiffRow['k'], text: string, aNo: number | null, bNo: number | null, segs?: DiffSeg[]): DiffRow =>
  ({ k, text, aNo, bNo, segs });

/**
 * Plain read-only rows: every line numbered, DOM-capped with a notice.
 */
export function plainRows(text: string): DiffRow[] {
  const a = (text ?? '').split('\n');
  if (a.length > 1 && a[a.length - 1] === '') a.pop();
  const out: DiffRow[] = a.map((t, i) => row('ctx', t, i + 1, i + 1));
  if (out.length > MAX_RENDER_LINES) {
    const cut = out[MAX_RENDER_LINES];
    out.length = MAX_RENDER_LINES;
    out.push(row('note', `… not rendered past ${MAX_RENDER_LINES} rows`, cut.aNo, cut.bNo));
  }
  return out;
}

/**
 * The full two-level diff. Returns null when a side exceeds the line window
 * (the caller falls back to a plain view + note).
 */
export function diffRows(oldText: string, newText: string): DiffRow[] | null {
  const a = (oldText ?? '').split('\n');
  const b = (newText ?? '').split('\n');
  if (a.length > 1 && a[a.length - 1] === '') a.pop();
  if (b.length > 1 && b[b.length - 1] === '') b.pop();
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(s, ea), B = b.slice(s, eb);
  const n = A.length, m = B.length;
  if (n > MAX_DIFF_WINDOW || m > MAX_DIFF_WINDOW) return null;
  const W = m + 1;
  const dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  }
  const out: DiffRow[] = [];
  let aNo = 0, bNo = 0;
  for (let t = 0; t < s; t++) out.push(row('ctx', a[t], ++aNo, ++bNo));
  let i = 0, j = 0;
  while (i < n && j < m) {
    // a matched pair emits a context row and advances BOTH sides — missing
    // that advance spins here forever whenever the LCS pairs tokens mid-block
    // (the prefix/suffix strips only remove the COMMON head/tail), pinning
    // the renderer until the row array eats the heap (OOM crash, not hang)
    if (A[i] === B[j]) {
      out.push(row('ctx', A[i], ++aNo, ++bNo));
      i++;
      j++;
    } else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) {
      out.push(row('del', A[i], ++aNo, null));
      i++;
    } else {
      out.push(row('ins', B[j], null, ++bNo));
      j++;
    }
  }
  while (i < n) {
    out.push(row('del', A[i], ++aNo, null));
    i++;
  }
  while (j < m) {
    out.push(row('ins', B[j], null, ++bNo));
    j++;
  }
  for (let t = ea; t < a.length; t++) out.push(row('ctx', a[t], ++aNo, ++bNo));
  // inline pass: each changed block's del-run and ins-run are paired
  // line-by-line, and every pair is merged into ONE row showing the diff
  // inline. Unpaired surplus lines keep their own full-line tint rows.
  let x = 0;
  while (x < out.length) {
    if (out[x].k !== 'del' && out[x].k !== 'ins') { x++; continue; }
    let y = x;
    const dels: DiffRow[] = [], inss: DiffRow[] = [];
    while (y < out.length && (out[y].k === 'del' || out[y].k === 'ins')) {
      (out[y].k === 'del' ? dels : inss).push(out[y]);
      y++;
    }
    // rebuild the block: the first pairs del/ins lines merge into ONE
    // inline row each; unpaired surplus lines keep their own tint rows.
    // The del-run precedes the ins-run, so splicing the whole block in
    // place keeps the surrounding rows intact.
    const block: DiffRow[] = [];
    const pairs = Math.min(dels.length, inss.length);
    for (let z = 0; z < pairs; z++) {
      const segs = inlineSegs(dels[z].text, inss[z].text)
        ?? [{ t: 'del', s: dels[z].text } as DiffSeg, { t: 'ins', s: inss[z].text } as DiffSeg];
      block.push(row('pair', dels[z].text, dels[z].aNo, inss[z].bNo, segs));
    }
    block.push(...dels.slice(pairs), ...inss.slice(pairs));
    out.splice(x, y - x, ...block);
    x += block.length;
  }
  if (out.length > MAX_RENDER_LINES) {
    const cut = out[MAX_RENDER_LINES];
    out.length = MAX_RENDER_LINES;
    out.push(row('note', `… diff not rendered past ${MAX_RENDER_LINES} rows`, cut.aNo, cut.bNo));
  }
  return out;
}
