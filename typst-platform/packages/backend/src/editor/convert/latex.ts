/**
 * LaTeX -> Typst conversion (fallback for when pandoc is unavailable).
 *
 * Covers what real documents actually use: sectioning, emphasis, lists,
 * verbatim, math (inline + display + common environments), figures, tables,
 * cross-references, citations, footnotes and user macros. Layout commands that
 * have no Typst equivalent are dropped rather than emitted as errors.
 */
import {
  escapeMarkup,
  joinBlocks,
  codeSpan,
  rawBlock,
  typstString,
  indentBlock,
  imageCall,
} from './typst.js';

export interface MacroDef {
  args: number;
  body: string;
}

export type Macros = Record<string, MacroDef>;

// ---------------------------------------------------------------- math -------

const GREEK: Record<string, string> = {
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta', epsilon: 'epsilon',
  varepsilon: 'epsilon.alt', zeta: 'zeta', eta: 'eta', theta: 'theta', vartheta: 'theta.alt',
  iota: 'iota', kappa: 'kappa', lambda: 'lambda', mu: 'mu', nu: 'nu', xi: 'xi', pi: 'pi',
  varpi: 'pi.alt', rho: 'rho', varrho: 'rho.alt', sigma: 'sigma', varsigma: 'sigma.alt',
  tau: 'tau', upsilon: 'upsilon', phi: 'phi', varphi: 'phi.alt', chi: 'chi', psi: 'psi',
  omega: 'omega', digamma: 'digamma',
  Gamma: 'Gamma', Delta: 'Delta', Theta: 'Theta', Lambda: 'Lambda', Xi: 'Xi', Pi: 'Pi',
  Sigma: 'Sigma', Upsilon: 'Upsilon', Phi: 'Phi', Psi: 'Psi', Omega: 'Omega',
};

const MATH_SYMBOLS: Record<string, string> = {
  // relations
  leq: '<=', le: '<=', geq: '>=', ge: '>=', neq: '!=', ne: '!=', neqslant: '!=',
  ll: 'lt.double', gg: 'gt.double', leqslant: '<=', geqslant: '>=',
  approx: 'approx', sim: 'tilde.op', simeq: 'tilde.eq', cong: 'tilde.equiv',
  equiv: 'equiv', propto: 'prop', perp: 'perp', parallel: 'parallel',
  subset: 'subset', subseteq: 'subset.eq', supset: 'supset', supseteq: 'supset.eq',
  sqsubset: 'subset.sq', sqsubseteq: 'subset.eq.sq', sqsupset: 'supset.sq', sqsupseteq: 'supset.eq.sq',
  in: 'in', notin: 'in.not', ni: 'in.rev', mid: 'divides', nmid: 'divides.not',
  // arrows
  to: '->', rightarrow: '->', leftarrow: '<-', gets: '<-', leftrightarrow: '<->',
  Rightarrow: '=>', Leftarrow: '<=', Leftrightarrow: '<=>', implies: '=>', impliedby: '<=',
  iff: '<=>', mapsto: '|->', longrightarrow: '-->', longleftarrow: '<--',
  longmapsto: '|-->', hookrightarrow: 'arrow.hook.r', hookleftarrow: 'arrow.hook.l',
  uparrow: 'arrow.t', downarrow: 'arrow.b', nearrow: 'arrow.tr', searrow: 'arrow.br',
  swarrow: 'arrow.bl', nwarrow: 'arrow.tl', rightleftharpoons: 'harpoons', updownarrow: 'arrow.t.b',
  // logic / sets
  forall: 'forall', exists: 'exists', nexists: 'exists.not', neg: 'not', lnot: 'not',
  land: 'and', wedge: 'and', lor: 'or', vee: 'or', oplus: 'plus.o', ominus: 'minus.o',
  otimes: 'times.o', odot: 'dot.o', cup: 'union', cap: 'section', uplus: 'union.plus',
  setminus: 'without', backslash: 'without', emptyset: 'nothing', varnothing: 'nothing',
  complement: 'complement', therefore: 'therefore', because: 'because',
  // operators / big ops
  sum: 'sum', prod: 'product', coprod: 'product.co', int: 'integral', oint: 'integral.cont',
  iint: 'integral.double', iiint: 'integral.triple', bigcup: 'union.big', bigcap: 'inter.big',
  bigoplus: 'plus.o.big', bigotimes: 'times.o.big', bigvee: 'or.big', bigwedge: 'and.big',
  // misc
  infty: 'infinity', partial: 'partial', nabla: 'nabla', pm: 'plus.minus', mp: 'minus.plus',
  times: 'times', div: 'div', cdot: 'dot', cdotp: 'dot', ast: 'ast', star: 'star',
  circ: 'compose', bullet: 'bullet', degree: 'degree', angle: 'angle', triangle: 'triangle',
  hbar: 'planck', hslash: 'planck', ell: 'ell', Re: 'Re', Im: 'Im',
  aleph: 'aleph', wp: 'cal(P)', prime: 'prime', ldots: '...', dots: '...', cdots: 'dots.h',
  vdots: 'dots.v', ddots: 'dots.down', colon: ':', vert: '|', lvert: '|', rvert: '|',
  Vert: '||', lVert: '||', rVert: '||', langle: 'chevron.l', rangle: 'chevron.r',
  lfloor: 'floor.l', rfloor: 'floor.r', lceil: 'ceil.l', rceil: 'ceil.r',
  lbrace: '{', rbrace: '}', lbrack: '[', rbrack: ']',
  // spacing
  quad: 'quad', qquad: 'wide', ',': 'thin', ';': 'med', ':': 'med', '!': '', ' ': ' ',
  // escaped literals
  '{': '\\{', '}': '\\}', '%': '\\%', '&': '\\&', '#': '\\#', _: '\\_', $: '\\$',
};

const MATH_FUNCS = [
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh',
  'tanh', 'coth', 'log', 'ln', 'lg', 'exp', 'det', 'dim', 'ker', 'deg', 'gcd', 'hom',
  'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'arg', 'Pr',
];
const MATH_FUNC_SET = new Set(MATH_FUNCS);

const MATH_WRAPPERS: Record<string, string> = {
  mathrm: 'upright', mathbf: 'bold', mathit: 'italic', mathcal: 'cal', mathbb: 'bb',
  mathfrak: 'frak', mathsf: 'sans', mathtt: 'mono', boldsymbol: 'bold', bm: 'bold',
  operatorname: 'op', text: 'text', textrm: 'text', textbf: 'bold', textit: 'italic',
  mbox: 'text', hbox: 'text', textnormal: 'text', textup: 'text',
};

const ACCENTS: Record<string, string> = {
  overline: 'overline', underline: 'underline', hat: 'hat', widehat: 'hat', bar: 'macron',
  tilde: 'tilde', widetilde: 'tilde', dot: 'dot', ddot: 'diaer', vec: 'arrow', check: 'caron',
  breve: 'breve', acute: 'acute', grave: 'grave', mathring: 'circle',
};

function findMatchingBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return src.length - 1;
}

/** Read one argument: `{...}` or a single token. Returns [content, nextIndex]. */
function readArg(src: string, i: number): [string, number] {
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] === '{') {
    const end = findMatchingBrace(src, i);
    return [src.slice(i + 1, end), end + 1];
  }
  if (src[i] === '\\') {
    let j = i + 1;
    while (j < src.length && /[a-zA-Z]/.test(src[j])) j++;
    if (j === i + 1) j++;
    return [src.slice(i, j), j];
  }
  return [src[i] ?? '', i + 1];
}

/** Read an optional `[...]` argument. */
function readOptArg(src: string, i: number): [string | null, number] {
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] !== '[') return [null, i];
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === '[') depth++;
    else if (src[j] === ']') { depth--; if (depth === 0) return [src.slice(i + 1, j), j + 1]; }
  }
  return [null, i];
}

function splitTopLevel(src: string, sep: string = '&'): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\' && src[i + 1] === '\\') { cur += '\\\\'; i++; continue; }
    if (c === '\\') { cur += c + (src[i + 1] ?? ''); i++; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    if (c === '}' || c === ')' || c === ']') depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

function splitRows(src: string): string[] {
  const rows: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\' && src[i + 1] === '\\') {
      if (depth === 0) { rows.push(cur); cur = ''; i++; continue; }
      cur += '\\\\'; i++; continue;
    }
    if (c === '\\') { cur += c + (src[i + 1] ?? ''); i++; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    if (c === '}' || c === ')' || c === ']') depth--;
    cur += c;
  }
  if (cur.trim()) rows.push(cur);
  return rows;
}

const MATH_MATRIX_ENVS: Record<string, string | null> = {
  matrix: null, smallmatrix: null, pmatrix: '(', bmatrix: '[', Bmatrix: '{',
  vmatrix: '|', Vmatrix: '||', cases: null, aligned: null, array: null, split: null,
  gathered: null, align: null, alignat: null,
};

function mathMatrix(env: string, body: string, macros: Macros = {}): string {
  const rows = splitRows(body).map((row) => splitTopLevel(row).map((cell) => texMath(cell, macros).trim()));
  const cells = rows.map((r) => r.join(', ')).join('; ');
  if (env === 'cases') return `cases(${cells})`;
  const delim = MATH_MATRIX_ENVS[env];
  return delim ? `mat(delim: "${delim}", ${cells})` : `mat(${cells})`;
}

/** Split `A \over B` at the top level of a math group. */
function splitOver(src: string): { num: string; den: string; style: string } | null {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const m = /^\\([a-zA-Z]+)/.exec(src.slice(i));
      if (m) {
        if (depth === 0 && (m[1] === 'over' || m[1] === 'atop')) {
          return { num: src.slice(0, i), den: src.slice(i + m[0].length), style: m[1] };
        }
        i += m[0].length - 1;
        continue;
      }
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  return null;
}

/** Convert LaTeX math source to Typst math source (without the `$` delimiters). */
export function texMath(src: string, macros: Macros = {}): string {
  let i = 0;
  const input = String(src ?? '');

  const over = splitOver(input);
  if (over) {
    const a = texMath(over.num, macros).trim();
    const b = texMath(over.den, macros).trim();
    return over.style === 'over' ? `frac(${a}, ${b})` : `${a} / ${b}`;
  }

  const parseUntil = (endChar: string | null): string => {
    const buf: string[] = [];
    const push = (tok: string): void => {
      if (!tok) return;
      const prev = buf.length ? buf[buf.length - 1] : '';
      const last = prev.slice(-1);
      const first = String(tok)[0] ?? '';
      if (/[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first)) buf.push(' ');
      buf.push(tok);
    };
    while (i < input.length) {
      const c = input[i];
      if (endChar && c === endChar) { i++; return buf.join(''); }
      if (c === '\\') {
        const rest = input.slice(i + 1);
        const m = /^[a-zA-Z]+/.exec(rest);
        if (m) {
          const name = m[0];
          i += 1 + name.length;
          push(mathCommand(name));
          continue;
        }
        const sym = rest[0] ?? '';
        i += 2;
        push(MATH_SYMBOLS[sym] ?? sym);
        continue;
      }
      if (c === '{') {
        const end = findMatchingBrace(input, i);
        const inner = input.slice(i + 1, end);
        i = end + 1;
        push(texMath(inner, macros));
        continue;
      }
      if (c === '}') { i++; if (!endChar) continue; return buf.join(''); }
      if (c === '^' || c === '_') {
        i++;
        const [arg, next] = readArg(input, i);
        i = next;
        push(c + wrapMathArg(arg));
        continue;
      }
      if (c === '&') { i++; push('&'); continue; }
      if (c === '~') { i++; push(' thin '); continue; }
      if (c === '"') { i++; push('"'); continue; }
      if (c === '#' || c === '$' || c === '@') { i++; push(`\\${c}`); continue; }
      if (/[a-zA-Z]/.test(c)) {
        let j = i;
        while (j < input.length && /[a-zA-Z]/.test(input[j])) j++;
        push(input.slice(i, j).split('').join(' '));
        i = j;
        continue;
      }
      i++;
      push(c);
    }
    return buf.join('');
  };

  const wrapMathArg = (arg: string): string => {
    const inner = texMath(arg, macros).trim();
    if (inner.length <= 1) return inner;
    if (/^[a-zA-Z0-9.]+$/.test(inner)) return inner;
    return `(${inner})`;
  };

  const mathCommand = (name: string): string => {
    if (macros[name]) {
      let body = macros[name].body;
      const args: string[] = [];
      for (let a = 0; a < (macros[name].args || 0); a++) {
        const [arg, next] = readArg(input, i);
        i = next;
        args.push(arg);
      }
      for (let a = 0; a < args.length; a++) {
        body = body.replace(new RegExp(`#${a + 1}`, 'g'), args[a]);
      }
      return texMath(body, macros);
    }
    if (MATH_WRAPPERS[name]) {
      const [arg, next] = readArg(input, i);
      i = next;
      const fn = MATH_WRAPPERS[name];
      if (fn === 'text') return `"${arg.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
      return `${fn}(${texMath(arg, macros)})`;
    }
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
      const [a, n1] = readArg(input, i);
      const [b, n2] = readArg(input, n1);
      i = n2;
      return `frac(${texMath(a, macros)}, ${texMath(b, macros)})`;
    }
    if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
      const [a, n1] = readArg(input, i);
      const [b, n2] = readArg(input, n1);
      i = n2;
      return `binom(${texMath(a, macros)}, ${texMath(b, macros)})`;
    }
    if (name === 'sqrt') {
      const [index, n1] = readOptArg(input, i);
      const [arg, n2] = readArg(input, n1);
      i = n2;
      return index ? `root(${texMath(index, macros)}, ${texMath(arg, macros)})` : `sqrt(${texMath(arg, macros)})`;
    }
    if (ACCENTS[name]) {
      const [arg, next] = readArg(input, i);
      i = next;
      return `${ACCENTS[name]}(${texMath(arg, macros)})`;
    }
    if (name === 'left' || name === 'right' || name === 'big' || name === 'Big'
      || name === 'bigg' || name === 'Bigg' || name === 'bigl' || name === 'bigr'
      || name === 'Bigl' || name === 'Bigr' || name === 'middle') {
      while (i < input.length && input[i] === ' ') i++;
      if (input[i] === '\\') {
        const rest = input.slice(i + 1);
        const m = /^[a-zA-Z]+/.exec(rest);
        if (m) {
          i += 1 + m[0].length;
          const sym = MATH_SYMBOLS[m[0]];
          if (sym) return sym;
          return m[0] === 'lvert' ? '|' : m[0] === 'rvert' ? '|' : '';
        }
        i += 2;
        return MATH_SYMBOLS[rest[0]] ?? rest[0];
      }
      const d = input[i] ?? '';
      if (d === '.') { i++; return ''; }
      i++;
      return d === '{' ? '\\{' : d === '}' ? '\\}' : d;
    }
    if (name === 'begin' || name === 'end') {
      const [env, next] = readArg(input, i);
      i = next;
      if (name === 'begin') {
        const closer = `\\end{${env}}`;
        const endIdx = input.indexOf(closer, i);
        const body = input.slice(i, endIdx < 0 ? input.length : endIdx);
        i = endIdx < 0 ? input.length : endIdx + closer.length;
        if (MATH_MATRIX_ENVS[env] !== undefined) return mathMatrix(env, body, macros);
        if (env === 'array') return mathMatrix(env, body.replace(/^\{[^}]*\}/, ''), macros);
        return texMath(body, macros);
      }
      return '';
    }
    if (name === 'displaystyle' || name === 'textstyle' || name === 'scriptstyle'
      || name === 'scriptscriptstyle' || name === 'limits' || name === 'nolimits'
      || name === 'nonumber' || name === 'notag' || name === 'label') {
      if (name === 'label') { const [, next] = readArg(input, i); i = next; }
      return '';
    }
    if (name === 'tag') {
      const [tag, next] = readArg(input, i);
      i = next;
      return ` #h(1em) (${texMath(tag, macros)}) `;
    }
    if (name === 'not') {
      const [arg, next] = readArg(input, i);
      i = next;
      const inner = texMath(arg, macros).trim();
      if (inner === '=') return '!=';
      if (inner === 'in') return 'in.not';
      return `cancel(${inner})`;
    }
    if (name === 'pmod') {
      const [arg, next] = readArg(input, i);
      i = next;
      return `(mod ${texMath(arg, macros)})`;
    }
    if (name === 'bmod') return 'mod';
    if (MATH_FUNC_SET.has(name)) return name;
    if (MATH_SYMBOLS[name] !== undefined) return MATH_SYMBOLS[name];
    if (GREEK[name]) return GREEK[name];
    if (name === 'textbackslash') return '\\';
    if (name === 'relax' || name === 'hfill' || name === 'noindent') return '';
    if (input[i] === '{') {
      const [arg, next] = readArg(input, i);
      i = next;
      return texMath(arg, macros);
    }
    return '';
  };

  return parseUntil(null).replace(/[ \t]+/g, ' ').trim();
}

// ------------------------------------------------------------- text side -----

const TEXT_ACCENTS: Record<string, Record<string, string>> = {
  "'": { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý', c: 'ć', n: 'ń', s: 'ś', z: 'ź', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú', C: 'Ć', N: 'Ń', S: 'Ś', Z: 'Ź' },
  '`': { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù', A: 'À', E: 'È', I: 'Ì', O: 'Ò', U: 'Ù' },
  '^': { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', I: 'Î', O: 'Ô', U: 'Û' },
  '"': { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', y: 'ÿ', A: 'Ä', E: 'Ë', I: 'Ï', O: 'Ö', U: 'Ü' },
  '~': { a: 'ã', n: 'ñ', o: 'õ', A: 'Ã', N: 'Ñ', O: 'Õ' },
  c: { c: 'ç', C: 'Ç' },
  v: { c: 'č', s: 'š', z: 'ž', r: 'ř', e: 'ě', C: 'Č', S: 'Š', Z: 'Ž', R: 'Ř', E: 'Ě' },
  u: { a: 'ă', g: 'ğ', A: 'Ă', G: 'Ğ' },
  H: { o: 'ő', u: 'ű', O: 'Ő', U: 'Ű' },
  k: { a: 'ą', e: 'ę', A: 'Ą', E: 'Ę' },
  r: { a: 'å', A: 'Å' },
  '.': { z: 'ż', Z: 'Ż' },
  '=': { a: 'ā', e: 'ē', i: 'ī', o: 'ō', u: 'ū' },
};

const TEXT_SYMBOLS: Record<string, string> = {
  ldots: '\u2026', dots: '\u2026', textellipsis: '\u2026', textemdash: '\u2014',
  textendash: '\u2013', textquotedblleft: '\u201c', textquotedblright: '\u201d',
  textquoteleft: '\u2018', textquoteright: '\u2019', guillemotleft: '\u00ab',
  guillemotright: '\u00bb', S: '\u00a7', P: '\u00b6', copyright: '\u00a9',
  textregistered: '\u00ae', texttrademark: '\u2122', textdegree: '\u00b0',
  textbackslash: '\\', textbar: '|', textless: '<', textgreater: '>',
  textasciitilde: '~', textasciicircum: '^', textunderscore: '_', textbraceleft: '{',
  textbraceright: '}', textdollar: '$', textampersand: '&', textpercent: '%',
  LaTeX: 'LaTeX', TeX: 'TeX', XeTeX: 'XeTeX', LuaTeX: 'LuaTeX', BibTeX: 'BibTeX',
  today: '', hfill: '', hspace: '', vspace: '', noindent: '', par: '', relax: '',
  smallskip: '', medskip: '', bigskip: '', centering: '', raggedright: '', raggedleft: '',
  and: ', ', thanks: '', institute: '', affiliation: '',
  em: '', bf: '', tt: '', it: '', sl: '', sc: '', rm: '', sf: '',
  medskipamount: '', leftline: '', rightline: '', centerline: '',
  newline: '\n', linebreak: '\n', pagebreak: '', clearpage: '', newpage: '',
  maketitle: '', tableofcontents: '', printbibliography: '', bibliography: '',
  frontmatter: '', mainmatter: '', backmatter: '', appendix: '', setlength: '',
  setcounter: '', addtocounter: '', pagestyle: '', thispagestyle: '', sloppy: '',
  frenchspacing: '', nonumber: '', displaystyle: '', textstyle: '',
};

const ctx_cites = new Set<string>();

export function texInline(src: string, macros: Macros = {}): string {
  const input = String(src ?? '');
  let out = '';
  let i = 0;

  while (i < input.length) {
    const c = input[i];

    if (c === '\\') {
      const rest = input.slice(i + 1);
      const word = /^[a-zA-Z]+\*?/.exec(rest);
      if (word) {
        const name = word[0].replace(/\*$/, '');
        i += 1 + word[0].length;

        if (name === '\\') { out += ' \\\n'; continue; }

        if (macros[name]) {
          let body = macros[name].body;
          const args: string[] = [];
          for (let a = 0; a < (macros[name].args || 0); a++) {
            const [arg, next] = readArg(input, i);
            i = next;
            args.push(arg);
          }
          for (let a = 0; a < args.length; a++) {
            body = body.replace(new RegExp(`#${a + 1}`, 'g'), args[a]);
          }
          out += texInline(body, macros);
          continue;
        }

        switch (name) {
          case 'emph': case 'textit': case 'textsl': case 'textup': case 'textnormal': {
            const [arg, next] = readArg(input, i); i = next;
            out += `#emph[${texInline(arg, macros)}]`;
            continue;
          }
          case 'textbf': case 'textmd': {
            const [arg, next] = readArg(input, i); i = next;
            out += `#strong[${texInline(arg, macros)}]`;
            continue;
          }
          case 'tt': case 'ttfamily': case 'bf': case 'bfseries':
          case 'em': case 'it': case 'itshape': case 'sl': case 'slshape':
          case 'sc': case 'scshape': case 'rm': case 'rmfamily':
          case 'sf': case 'sffamily': case 'normalfont':
          case 'small': case 'footnotesize': case 'scriptsize': case 'tiny':
          case 'large': case 'Large': case 'LARGE': case 'huge': case 'Huge': {
            const remainder = input.slice(i);
            out += texStyled(FONT_SWITCHES[name], remainder, macros);
            i = input.length;
            continue;
          }
          case 'epsfxsize': case 'epsfysize': case 'epsfscale': {
            const dim = /^\s*=\s*[\d.]*\s*(?:in|cm|mm|pt|bp|em)?/.exec(input.slice(i));
            i += dim ? dim[0].length : 0;
            continue;
          }
          case 'textsc': {
            const [arg, next] = readArg(input, i); i = next;
            out += `#smallcaps[${texInline(arg, macros)}]`;
            continue;
          }
          case 'textsuperscript': case 'textsubscript': {
            const [arg, next] = readArg(input, i); i = next;
            out += name === 'textsuperscript'
              ? `#super[${texInline(arg, macros)}]`
              : `#sub[${texInline(arg, macros)}]`;
            continue;
          }
          case 'epsffile': case 'epsfbox': case 'epsfinclude': {
            const [path, next] = readArg(input, i); i = next;
            out += texImage(path, null);
            continue;
          }
          case 'texttt': case 'verb': {
            if (name === 'verb') {
              const delim = input[i];
              const end = input.indexOf(delim, i + 1);
              const code = input.slice(i + 1, end < 0 ? input.length : end);
              i = end < 0 ? input.length : end + 1;
              out += codeSpan(code);
              continue;
            }
            const [arg, next] = readArg(input, i); i = next;
            out += codeSpan(arg);
            continue;
          }
          case 'underline': {
            const [arg, next] = readArg(input, i); i = next;
            out += `#underline[${texInline(arg, macros)}]`;
            continue;
          }
          case 'sout': case 'st': case 'strikethrough': {
            const [arg, next] = readArg(input, i); i = next;
            out += `#strike[${texInline(arg, macros)}]`;
            continue;
          }
          case 'href': {
            const [url, n1] = readArg(input, i);
            const [text, n2] = readArg(input, n1);
            i = n2;
            out += `#link(${typstString(url.trim())})[${texInline(text || url, macros)}]`;
            continue;
          }
          case 'url': {
            const [url, next] = readArg(input, i); i = next;
            out += `#link(${typstString(url.trim())})[${escapeMarkup(url.trim())}]`;
            continue;
          }
          case 'footnote': {
            const [arg, next] = readArg(input, i); i = next;
            out += `#footnote[${texInline(arg, macros)}]`;
            continue;
          }
          case 'footnotetext': case 'footnotemark': {
            const [arg, next] = readArg(input, i); i = next;
            if (arg) out += `#footnote[${texInline(arg, macros)}]`;
            continue;
          }
          case 'cite': case 'citep': case 'citet': case 'citealp': case 'citeauthor':
          case 'citeyear': case 'parencite': case 'textcite': case 'autocite': case 'footcite': {
            const [arg, n1] = readOptArg(input, i);
            const [keys, n2] = readArg(input, n1);
            i = n2;
            const list = keys.split(',').map((k) => k.trim()).filter(Boolean);
            for (const k of list) if (k) ctx_cites.add(k);
            out += list.length
              ? list.map((k) => `[${escapeMarkup(k)}]`).join(', ')
              : (arg ?? '');
            continue;
          }
          case 'ref': case 'eqref': case 'autoref': case 'cref': case 'Cref': case 'pageref': {
            const [arg, next] = readArg(input, i); i = next;
            out += `@${arg.trim()}`;
            continue;
          }
          case 'label': {
            const [arg, next] = readArg(input, i); i = next;
            out += `<${arg.trim()}>`;
            continue;
          }
          case 'includegraphics': {
            let n = i;
            const [opts, n1] = readOptArg(input, n);
            n = n1;
            const [path, n2] = readArg(input, n);
            i = n2;
            out += texImage(path, opts);
            continue;
          }
          case 'caption': case 'captionof': {
            const [arg, next] = readArg(input, i); i = next;
            out += texInline(arg, macros);
            continue;
          }
          case 'textwidth': case 'linewidth': case 'columnwidth': case 'textheight':
          case 'baselineskip': case 'parindent': case 'parskip': case 'itemsep':
          case 'labelwidth': case 'columnsep': case 'paperwidth': case 'paperheight':
            out += '100%';
            continue;
          case 'quad': out += '\u2003'; continue;
          case 'qquad': out += '\u2003\u2003'; continue;
          case 'newline': case 'linebreak': out += ' \\\n'; continue;
          case 'item': out += ''; continue;
          default: break;
        }

        if (TEXT_ACCENTS[name] || name.length === 1) {
          const map = TEXT_ACCENTS[name];
          if (map) {
            const [raw, next] = readArg(input, i);
            const target = raw || input[i] || '';
            if (!raw) i = Math.min(i + 1, input.length); else i = next;
            out += map[target] ?? target;
            continue;
          }
        }

        if (TEXT_SYMBOLS[name] !== undefined) {
          if (name === 'hspace' || name === 'vspace') { const [, next] = readArg(input, i); i = next; }
          out += escapeMarkup(TEXT_SYMBOLS[name]);
          continue;
        }

        if (MATH_SYMBOLS[name] !== undefined || GREEK[name] || MATH_FUNC_SET.has(name)) {
          out += `$${texMath(`\\${name}`)}$`;
          continue;
        }

        if (input[i] === '{') {
          const [arg, next] = readArg(input, i);
          i = next;
          out += texInline(arg, macros);
        }
        continue;
      }

      const sym = rest[0] ?? '';
      i += 2;
      switch (sym) {
        case '\\': out += ' \\\n'; break;
        case ',': out += '\u2009'; break;
        case ';': case ':': out += '\u2005'; break;
        case '!': break;
        case '/': break;
        case '-': out += '\u00ad'; break;
        case '@': out += '@'; break;
        case '&': out += '&'; break;
        case '%': out += '%'; break;
        case '$': out += '\\$'; break;
        case '#': out += '\\#'; break;
        case '_': out += '\\_'; break;
        case '{': out += '\\{'; break;
        case '}': out += '\\}'; break;
        case ' ': out += ' '; break;
        case '\n': out += ' '; break;
        default: out += escapeMarkup(sym);
      }
      continue;
    }

    if (c === '$') {
      const display = input[i + 1] === '$';
      const open = display ? 2 : 1;
      const closer = display ? '$$' : '$';
      const end = input.indexOf(closer, i + open);
      const body = input.slice(i + open, end < 0 ? input.length : end);
      i = end < 0 ? input.length : end + closer.length;
      const math = texMath(body, macros);
      out += display ? `$ ${math} $` : `$${math}$`;
      continue;
    }

    if (c === '~') { out += '~'; i++; continue; }
    if (c === '{') {
      const end = findMatchingBrace(input, i);
      const inner = input.slice(i + 1, end);
      i = end + 1;
      out += texGroup(inner, macros);
      continue;
    }
    if (c === '}') { i++; continue; }
    if (c === '`') {
      const end = input.indexOf("'", i + 1);
      if (end > 0) { out += '\u2018' + escapeMarkup(input.slice(i + 1, end)); i = end + 1; continue; }
    }
    if (c === "'" && input[i + 1] === "'") { out += '\u201d'; i += 2; continue; }
    if (c === '-' && input[i + 1] === '-' && input[i + 2] === '-') { out += '\u2014'; i += 3; continue; }
    if (c === '-' && input[i + 1] === '-') { out += '\u2013'; i += 2; continue; }
    if (c === '&') { i++; continue; }

    out += escapeMarkup(c);
    i++;
  }

  return out;
}

const FONT_SWITCHES: Record<string, string> = {
  tt: 'code', ttfamily: 'code',
  bf: 'strong', bfseries: 'strong',
  em: 'emph', it: 'emph', itshape: 'emph', sl: 'emph', slshape: 'emph',
  sc: 'smallcaps', scshape: 'smallcaps',
  small: 'small', footnotesize: 'small', scriptsize: 'tiny', tiny: 'tiny',
  large: 'large', Large: 'large', LARGE: 'large', huge: 'huge', Huge: 'huge',
  rm: 'plain', rmfamily: 'plain', sf: 'plain', sffamily: 'plain',
  normalfont: 'plain',
};

function stripTexPlain(text: string): string {
  return String(text)
    .replace(/\\([\\%&$#_{}])/g, '$1')
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function texStyled(kind: string | undefined, rest: string, macros: Macros): string {
  switch (kind) {
    case 'code': return codeSpan(stripTexPlain(rest));
    case 'strong': return `#strong[${texInline(rest, macros)}]`;
    case 'emph': return `#emph[${texInline(rest, macros)}]`;
    case 'smallcaps': return `#smallcaps[${texInline(rest, macros)}]`;
    case 'small': return `#text(size: 0.9em)[${texInline(rest, macros)}]`;
    case 'tiny': return `#text(size: 0.75em)[${texInline(rest, macros)}]`;
    case 'large': return `#text(size: 1.2em)[${texInline(rest, macros)}]`;
    case 'huge': return `#text(size: 1.5em)[${texInline(rest, macros)}]`;
    default: return texInline(rest, macros);
  }
}

function texGroup(inner: string, macros: Macros): string {
  const m = /^\s*\\([a-zA-Z]+)\s*/.exec(inner);
  if (!m) return texInline(inner, macros);
  const kind = FONT_SWITCHES[m[1]];
  if (kind === undefined) return texInline(inner, macros);
  return texStyled(kind, inner.slice(m[0].length), macros);
}

function texImage(path: string, opts: string | null, inCode: boolean = false, existsIn?: ((path: string) => boolean) | null): string {
  const clean = String(path ?? '').trim().replace(/^["']|["']$/g, '');
  let width: string | null = null;
  if (opts) {
    const m = /width\s*=\s*([\d.]*)\s*\\(?:text|line|column)width/.exec(opts);
    if (m) width = m[1] ? `${Number(m[1]) * 100}%` : '100%';
    const cm = /width\s*=\s*([\d.]+)\s*(cm|mm|in|pt)/.exec(opts);
    if (!width && cm) width = `${Number(cm[1])}${cm[2]}`;
  }
  return imageCall(clean, { width, exists: existsIn ? existsIn(clean) : false, code: inCode });
}

// -------------------------------------------------------------- blocks ------

const SECTION_LEVELS: Record<string, string> = {
  part: '=', chapter: '=', section: '=', subsection: '==', subsubsection: '===',
  paragraph: '====', subparagraph: '=====',
};

function findEnvironmentEnd(src: string, name: string, from: number): number {
  const open = `\\begin{${name}}`;
  const close = `\\end{${name}}`;
  let depth = 1;
  let i = from;
  while (i < src.length) {
    const nextOpen = src.indexOf(open, i);
    const nextClose = src.indexOf(close, i);
    if (nextClose < 0) return src.length;
    if (nextOpen >= 0 && nextOpen < nextClose) { depth++; i = nextOpen + open.length; continue; }
    depth--;
    if (depth === 0) return nextClose;
    i = nextClose + close.length;
  }
  return src.length;
}

function stripCommentLines(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      let out = '';
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\' && i + 1 < line.length) { out += line[i] + line[i + 1]; i++; continue; }
        if (line[i] === '%') break;
        out += line[i];
      }
      return out;
    })
    .join('\n');
}

function collectMacros(src: string): Macros {
  const macros: Macros = {};
  const re = /\\(?:newcommand|renewcommand|providecommand)\*?\s*\{?\\([a-zA-Z]+)\}?\s*(?:\[(\d)\])?\s*(?:\[[^\]]*\])?\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    const end = findMatchingBrace(src, open);
    macros[m[1]] = { args: Number(m[2] ?? 0), body: src.slice(open + 1, end) };
  }
  const defRe = /\\def\s*\\([a-zA-Z]+)\s*\{/g;
  while ((m = defRe.exec(src))) {
    const open = m.index + m[0].length - 1;
    const end = findMatchingBrace(src, open);
    macros[m[1]] = { args: 0, body: src.slice(open + 1, end) };
  }
  return macros;
}

interface ListItem {
  label: string | null;
  text: string;
}

function splitItems(body: string): ListItem[] {
  const items: ListItem[] = [];
  let cur: ListItem | null = null;
  let depth = 0;
  let i = 0;

  while (i < body.length) {
    const c = body[i];

    if (c === '\\') {
      const rest = body.slice(i);

      const env = /^\\(begin|end)\s*\{([^}]*)\}/.exec(rest);
      if (env) {
        depth += env[1] === 'begin' ? 1 : -1;
        if (depth < 0) depth = 0;
        if (cur) cur.text += env[0];
        i += env[0].length;
        continue;
      }

      const item = /^\\item(?![a-zA-Z])/.exec(rest);
      if (item && depth === 0) {
        if (cur) items.push(cur);
        cur = { label: null, text: '' };
        i += item[0].length;
        while (i < body.length && /\s/.test(body[i])) i++;
        if (body[i] === '[') {
          const close = body.indexOf(']', i);
          if (close > 0) { cur.label = body.slice(i + 1, close); i = close + 1; }
        }
        continue;
      }

      const word = /^\\[a-zA-Z]+\*?/.exec(rest);
      if (word) {
        if (cur) cur.text += word[0];
        i += word[0].length;
        continue;
      }

      if (cur) cur.text += body.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (cur) cur.text += c;
    i++;
  }

  if (cur) items.push(cur);
  return items;
}

function texList(kind: string, body: string, macros: Macros): string {
  const marker = kind === 'enumerate' ? '+ ' : '- ';
  const pad = ' '.repeat(marker.length);
  const blocks: string[] = [];

  for (const item of splitItems(body)) {
    const content = texBlocks(item.text, macros, true).trim();
    if (!content) continue;
    const label = item.label ? `*${texInline(item.label, macros)}* ` : '';
    const lines = content.split('\n');
    const head = `${marker}${label}${lines[0]}`;
    const tail = lines.slice(1)
      .map((l) => (l.trim() ? `${pad}${l}` : ''))
      .join('\n');
    blocks.push(tail ? `${head}\n${tail}` : head);
  }

  return blocks.join('\n');
}

function texTable(body: string, macros: Macros, inCode: boolean = false): string {
  const specMatch = /^\s*\{([^}]*)\}/.exec(body);
  const spec = specMatch ? specMatch[1] : '';
  const rest = specMatch ? body.slice(specMatch[0].length) : body;
  const columns = Math.max(1, (spec.match(/[lcrp]/g) ?? ['l']).length);
  const rows = splitRows(rest.replace(/\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\})/g, ''));
  const cells = rows
    .filter((row) => row.trim())
    .map((row) => splitTopLevel(row).map((cell) => texInline(cell, macros).trim()));
  const flat = cells.flat();
  const body2 = flat.map((c) => `[${c}]`).join(', ');
  const hash = inCode ? '' : '#';
  return `${hash}table(\n  columns: ${columns},\n  ${body2}\n)`;
}

function texFigure(body: string, macros: Macros): string {
  const labelMatch = /\\label\{([^}]*)\}/.exec(body);
  let caption = '';
  const captionMatch = /\\caption(?:\[[^\]]*\])?\{/.exec(body);
  if (captionMatch) {
    const open = captionMatch.index + captionMatch[0].length - 1;
    caption = texInline(body.slice(open + 1, findMatchingBrace(body, open)), macros);
  }

  const images: string[] = [];
  const imgRe = /\\includegraphics(?:\[([^\]]*)\])?\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = imgRe.exec(body))) images.push(texImage(m[2], m[1], true));

  const label = labelMatch ? ` <${labelMatch[1].trim()}>` : '';

  if (images.length === 1) {
    const cap = caption ? `,\n  caption: [${caption}],` : ',';
    return `#figure(\n  ${images[0]}${cap}\n)${label}`;
  }
  if (images.length > 1) {
    const cap = caption ? `  caption: [${caption}],\n` : '';
    return `#figure(\n  ${images.join(',\n  ')},\n${cap})${label}`;
  }

  const rest = body
    .replace(/\\caption(?:\[[^\]]*\])?\{[\s\S]*$/, '')
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\(centering|small|footnotesize|includegraphics[^{]*\{[^}]*\})/g, '')
    .trim();
  const inner = texBlocks(rest, macros).trim();
  if (!inner && !caption) return '';
  if (!inner) return `#quote(block: true)[${caption}]${label}`;
  if (!caption) return inner + label;
  return `#figure(\n  [\n${indentBlock(inner, 4)}\n  ],\n  kind: image,\n  caption: [${caption}],\n)${label}`;
}

function texMathBlock(body: string, env: string, macros: Macros): string {
  let math = body;
  math = math.replace(/\\(nonumber|notag)/g, '');
  math = math.replace(/\\intertext\{([^}]*)\}/g, (_all, t) => `\\text{${t}}`);

  const display = ['equation', 'equation*', 'displaymath', 'math', 'eqnarray', 'eqnarray*',
    'align', 'align*', 'alignat', 'alignat*', 'gather', 'gather*', 'multline', 'multline*',
    'flalign', 'flalign*'].includes(env);

  if (!display) return `$ ${texMath(math.replace(/\\label\{[^}]*\}/g, ''), macros)} $`;

  const rows = splitRows(math)
    .map((row) => {
      const labels = [...row.matchAll(/\\label\{([^}]*)\}/g)].map((m) => m[1].trim());
      return { labels, tex: row.replace(/\\label\{[^}]*\}/g, '') };
    })
    .map((row) => ({
      labels: row.labels,
      tex: texMath(row.tex, macros)
        .replace(/&\s*([=<>!]+)\s*&/g, '&$1')
        .trim(),
    }))
    .filter((row) => row.tex);

  if (!rows.length) return '';

  const labelled = rows.filter((r) => r.labels.length);
  if (labelled.length > 1) {
    return rows
      .map((row) => `$ ${row.tex} $${row.labels.length ? ` <${row.labels[0]}>` : ''}`)
      .join('\n\n');
  }

  const joined = `$ ${rows.map((r) => r.tex).join(' \\\n  ')} $`;
  return joined + (labelled.length ? ` <${labelled[0].labels[0]}>` : '');
}

function refsAny(src: string): boolean {
  return /\\(?:eq|auto|page|name)?[cC]?ref\{|\\autoref\{|\\cref\{/.test(src)
    || /\\ref\{/.test(src);
}

function labelsHeading(body: string): boolean {
  return /\\(?:part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{[^}]*\}\s*\\label\{/.test(body);
}

function labelsMathEquation(body: string): boolean {
  const re = /\\begin\{(equation|align|eqnarray|gather|multline|flalign)\*?\}([\s\S]*?)\\end\{\1\*?\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) if (/\\label\{/.test(m[2])) return true;
  return false;
}

/** Convert LaTeX block-level source to Typst markup. */
export function texBlocks(src: string, macros: Macros = {}, inList: boolean = false): string {
  const blocks: string[] = [];
  let i = 0;
  let paragraph = '';
  const input = String(src ?? '');

  const flush = (): void => {
    const text = paragraph.trim();
    paragraph = '';
    if (!text) return;
    const converted = texInline(text.replace(/\n\s*\n/g, '\n'), macros);
    blocks.push(converted.replace(/\s*\n\s*/g, '\n').trim());
  };

  while (i < input.length) {
    const c = input[i];

    if (c === '\n') {
      const blank = /^\n[ \t]*\n/.exec(input.slice(i));
      if (blank) { flush(); i += blank[0].length; continue; }
    }

    if (c === '\\') {
      const rest = input.slice(i + 1);
      const word = /^[a-zA-Z]+\*?/.exec(rest);

      if (word) {
        const name = word[0].replace(/\*$/, '');

        if (name === 'begin') {
          const [env, afterEnv] = readArg(input, i + 1 + word[0].length);
          const end = findEnvironmentEnd(input, env, afterEnv);
          const body = input.slice(afterEnv, end).replace(/^\s*\[[^\]]*\]/, '');
          i = Math.min(input.length, end + `\\end{${env}}`.length);

          switch (env) {
            case 'document': blocks.push(texBlocks(body, macros, inList)); break;
            case 'itemize': case 'description': case 'enumerate': case 'compact':
              flush();
              blocks.push(texList(env === 'enumerate' ? 'enumerate' : 'itemize', body, macros));
              break;
            case 'verbatim': case 'lstlisting': case 'minted': case 'alltt': {
              flush();
              const lang = /^\s*\{([^}]*)\}/.exec(body)?.[1] ?? '';
              blocks.push(rawBlock(lang.trim(), body.replace(/^\s*\{[^}]*\}/, '')));
              break;
            }
            case 'tabular': case 'tabularx': case 'longtable': case 'tabu':
              flush();
              blocks.push(texTable(body, macros));
              break;
            case 'figure': case 'figure*': case 'wrapfigure': case 'SCfigure':
              flush();
              blocks.push(texFigure(body, macros));
              break;
            case 'table': case 'table*': {
              flush();
              const inner = /\\begin\{(tabular[x*]?|longtable|tabu)\}/.exec(body);
              if (inner) {
                const innerStart = inner.index;
                const innerEnd = findEnvironmentEnd(body, inner[1], innerStart + inner[0].length);
                const tab = body.slice(innerStart + inner[0].length, innerEnd);
                const captionMatch = /\\caption(?:\[[^\]]*\])?\{/.exec(body);
                let caption = '';
                if (captionMatch) {
                  const open = captionMatch.index + captionMatch[0].length - 1;
                  caption = texInline(body.slice(open + 1, findMatchingBrace(body, open)), macros);
                }
                const labelMatch = /\\label\{([^}]*)\}/.exec(body);
                const table = texTable(tab, macros);
                blocks.push(caption
                  ? `#figure(\n  ${table},\n  caption: [${caption}],\n)${labelMatch ? ` <${labelMatch[1].trim()}>` : ''}`
                  : table + (labelMatch ? ` <${labelMatch[1].trim()}>` : ''));
              } else {
                blocks.push(texBlocks(body, macros, inList));
              }
              break;
            }
            case 'quote': case 'quotation': case 'verse': case 'abstract':
              flush();
              blocks.push(`#quote(block: true)[\n${indentBlock(texBlocks(body, macros))}\n]`);
              break;
            case 'center': case 'flushleft': case 'flushright': {
              flush();
              const align = env === 'center' ? 'center' : env === 'flushleft' ? 'left' : 'right';
              blocks.push(`#align(${align})[\n${indentBlock(texBlocks(body, macros))}\n]`);
              break;
            }
            case 'minipage': case 'multicols': case 'footnotesize': case 'small':
            case 'large': case 'center*':
              blocks.push(texBlocks(body, macros, inList));
              break;
            case 'equation': case 'equation*': case 'displaymath': case 'math':
            case 'eqnarray': case 'eqnarray*': case 'align': case 'align*':
            case 'alignat': case 'alignat*': case 'gather': case 'gather*':
            case 'multline': case 'multline*': case 'flalign': case 'flalign*': {
              flush();
              blocks.push(texMathBlock(body, env, macros));
              break;
            }
            case 'matrix': case 'pmatrix': case 'bmatrix': case 'vmatrix':
            case 'cases': case 'split': case 'aligned': case 'gathered': case 'array':
              flush();
              blocks.push(`$ ${mathMatrix(env, body, macros)} $`);
              break;
            case 'thebibliography': case 'filecontents': case 'comment':
              break;
            default:
              blocks.push(texBlocks(body, macros, inList));
          }
          continue;
        }

        if (SECTION_LEVELS[name]) {
          flush();
          const [title, next] = readArg(input, i + 1 + word[0].length);
          i = next;
          const labelMatch = /^\s*\\label\{([^}]*)\}/.exec(input.slice(i));
          let label = '';
          if (labelMatch) { label = ` <${labelMatch[1].trim()}>`; i += labelMatch[0].length; }
          blocks.push(`${SECTION_LEVELS[name]} ${texInline(title, macros)}${label}`);
          continue;
        }

        if (name === 'maketitle') {
          i += 1 + word[0].length;
          continue;
        }

        if (name === 'tableofcontents') {
          flush();
          i += 1 + word[0].length;
          blocks.push('#outline()');
          continue;
        }

        if (name === 'newpage' || name === 'clearpage' || name === 'pagebreak') {
          flush();
          i += 1 + word[0].length;
          blocks.push('#pagebreak()');
          continue;
        }

        if (name === 'par') {
          flush();
          i += 1 + word[0].length;
          continue;
        }

        if (name === 'item') {
          flush();
          i += 1 + word[0].length;
          while (input[i] === ' ') i++;
          blocks.push('- ');
          continue;
        }

        if (name === 'bibliography' || name === 'bibliographystyle' || name === 'printbibliography') {
          flush();
          if (name !== 'bibliographystyle') {
            const [, next] = readArg(input, i + 1 + word[0].length);
            i = next;
            blocks.push('#bibliography("refs.bib")');
          } else {
            const [, next] = readArg(input, i + 1 + word[0].length);
            i = next;
          }
          continue;
        }

        paragraph += input.slice(i, i + 1 + word[0].length);
        i += 1 + word[0].length;
        continue;
      }

      paragraph += input.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (c === '$') {
      if (input[i + 1] === '$') {
        const end = input.indexOf('$$', i + 2);
        const body = input.slice(i + 2, end < 0 ? input.length : end);
        i = end < 0 ? input.length : end + 2;
        flush();
        blocks.push(`$ ${texMath(body, macros)} $`);
        continue;
      }
      const end = input.indexOf('$', i + 1);
      paragraph += input.slice(i, end < 0 ? input.length : end + 1);
      i = end < 0 ? input.length : end + 1;
      continue;
    }

    if (c === '\\' && input[i + 1] === '[') {
      const end = input.indexOf('\\]', i + 2);
      const body = input.slice(i + 2, end < 0 ? input.length : end);
      i = end < 0 ? input.length : end + 2;
      flush();
      blocks.push(`$ ${texMath(body, macros)} $`);
      continue;
    }

    paragraph += c;
    i++;
  }

  flush();
  return joinBlocks(blocks);
}

function stripTypstMarkup(s: string): string {
  return String(s).replace(/[*_`$#]/g, '').trim();
}

/**
 * Convert a LaTeX document to Typst.
 */
export function convertLatex(source: Buffer | string): string {
  let src = Buffer.isBuffer(source) ? source.toString('utf8') : String(source ?? '');
  src = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  src = stripCommentLines(src);

  const macros = collectMacros(src);

  // metadata
  const titleMatch = /\\title\s*\{/.exec(src);
  let title = '';
  if (titleMatch) {
    const open = titleMatch.index + titleMatch[0].length - 1;
    title = texInline(src.slice(open + 1, findMatchingBrace(src, open)), macros).trim();
  }
  const authorMatch = /\\author\s*\{/.exec(src);
  let author = '';
  if (authorMatch) {
    const open = authorMatch.index + authorMatch[0].length - 1;
    author = texInline(src.slice(open + 1, findMatchingBrace(src, open)), macros)
      .replace(/\\and/g, ', ').replace(/\s+/g, ' ').trim();
  }
  const dateMatch = /\\date\s*\{/.exec(src);
  let date = '';
  if (dateMatch) {
    const open = dateMatch.index + dateMatch[0].length - 1;
    date = texInline(src.slice(open + 1, findMatchingBrace(src, open)), macros).trim();
  }

  // body: prefer the document environment
  const bodyStart = src.indexOf('\\begin{document}');
  let body = src;
  if (bodyStart >= 0) {
    const bodyEnd = src.lastIndexOf('\\end{document}');
    body = src.slice(bodyStart + '\\begin{document}'.length, bodyEnd < 0 ? src.length : bodyEnd);
  } else {
    body = src
      .replace(/^\s*(\\documentclass[^\n]*\n)/, '')
      .replace(/^(?:\s*\\(?:usepackage|RequirePackage|documentclass|PassOptionsToPackage)(?:\[[^\]]*\])?\{[^}]*\}\s*\n)+/gm, '');
  }

  ctx_cites.clear();
  const content = texBlocks(body, macros).trim();
  const head: string[] = [];
  if (ctx_cites.size) {
    const keys = [...ctx_cites].slice(0, 8).join(', ');
    head.push([
      '// Citations need a bibliography and are plain text for now.',
      `// Upload your .bib file, then replace [${keys}] with @${keys} etc.`,
    ].join('\n'));
  }
  if (refsAny(src)) {
    if (labelsMathEquation(body)) head.push('#set math.equation(numbering: "(1)")');
    if (labelsHeading(body)) head.push('#set heading(numbering: "1.1")');
  }
  if (title) head.push(`#set document(title: ${typstString(stripTypstMarkup(title))})`);
  if (author) head.push(`#set document(author: ${typstString(stripTypstMarkup(author))})`);
  const titleBlock = title
    ? [`#align(center)[\n  #text(1.4em, weight: "bold")[${title}]\n${author ? `\n  #text(1em)[${author}]\n` : ''}${date ? `\n  #text(0.9em)[${date}]\n` : ''}]`]
    : [];

  return [head.join('\n'), ...titleBlock, content].filter(Boolean).join('\n\n') + '\n';
}
