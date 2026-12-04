/**
 * Hunspell-backed spellchecker that answers the compiler core's
 * `spellcheck` ask ({word, lang, region} -> is the word fine?). The core
 * consults it while compiling and turns misses into `misspelling`
 * diagnostics — the same pipeline the bundled app wires (its SpellChecker
 * uses nspell with Hunspell dictionaries in a Web Worker.
 * `/assets/dictionaries/<lang>.dic/.aff` dictionaries).
 *
 * The dictionary work (fetch, the synchronous nspell parse, per-word
 * `correct`/`suggest` lookups) runs in a dedicated worker — the same
 * multithreading treatment the compile pipeline gets from its worker pool —
 * so neither the ~150ms parse nor suggestion lookups ever block the editor's
 * main thread. The worker is module-level: one per session, shared across
 * editor mounts (project switches reuse the hot dictionary). Only the cheap
 * short-circuits (numbers, personal words, enabled flag) stay on the main
 * thread.
 *
 * A personal dictionary of accepted words is kept in localStorage (the
 * bundled app keeps a per-account one).
 */
export class SpellChecker {
  /** Words the user accepted ("Add to dictionary"). */
  private personal: Set<string>;
  /** When false, the ask always reports the word as fine. */
  enabled = true;

  constructor() {
    let stored: string[] = [];
    try {
      stored = JSON.parse(localStorage.getItem('typst-personal-dictionary') ?? '[]');
    } catch {
      stored = [];
    }
    this.personal = new Set(stored);
    this.preload();
  }

  /** The current personal dictionary (goes to the core's configureSpellCheck). */
  words(): string[] {
    return [...this.personal];
  }

  /** Replace the personal dictionary (the core is re-configured by the caller,
   * mirroring the bundled app's settings subscription). */
  updatePersonalDictionary(words: string[]) {
    this.personal = new Set(words.map((w) => w.toLowerCase()));
    try {
      localStorage.setItem('typst-personal-dictionary', JSON.stringify([...this.personal]));
    } catch {
      // storage full / unavailable: keep the in-memory set
    }
  }

  /** The core's ask handler: true = word is fine. */
  async check(word: string, _lang?: string, _region?: string): Promise<boolean> {
    // Same skip rule as the bundled app: numbers/dotted words are never
    // flagged, and accepted personal-dictionary words pass.
    if (/[\d.]/.test(word)) return true;
    if (this.personal.has(word.toLowerCase())) return true;
    if (!this.enabled) return true;
    try {
      const fine = await ask<boolean>({ kind: 'check', lang: 'en', word });
      return fine ?? true;
    } catch {
      return true;
    }
  }

  /**
   * Start loading the dictionary immediately (adoption time) instead of on
   * the first ask: the core's spellcheck pass consults this client handler
   * during the project's first compile. In the worker the fetch and the
   * synchronous parse never touch the main thread, so this can fire as early
   * as the mount without costing the editor's first paint anything.
   */
  preload(): void {
    void ask<boolean>({ kind: 'load', lang: 'en' }).catch(() => {});
  }

  /** Spelling suggestions for a misspelled word (feeds explicit completions). */
  async suggest(word: string, _lang?: string, _region?: string): Promise<string[]> {
    try {
      const out = await ask<string[]>({ kind: 'suggest', lang: 'en', word, limit: 5 });
      return out ?? [];
    } catch {
      return [];
    }
  }

  /** Accept a word for this browser (personal dictionary). */
  add(word: string) {
    this.personal.add(word.toLowerCase());
    try {
      localStorage.setItem('typst-personal-dictionary', JSON.stringify([...this.personal]));
    } catch {
      // storage full / unavailable: the word still counts for this session
    }
    void ask<boolean>({ kind: 'add', lang: 'en', word }).catch(() => {});
  }
}

// ---- Worker plumbing (module-level: one dictionary worker per session) ----

type SpellResponse = { id: number; ok: boolean; result?: any; error?: string };

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function spellWorker(): Worker | null {
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL('./spell.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<SpellResponse>) => {
      const task = pending.get(event.data.id);
      if (!task) return;
      pending.delete(event.data.id);
      if (event.data.ok) task.resolve(event.data.result);
      else task.reject(new Error(event.data.error ?? 'spellcheck worker error'));
    };
    worker.onerror = () => {
      // A dead worker answers nothing: fail the pending round-trips; the
      // callers' catch paths degrade to the dictionary-unavailable behavior
      // (words count as fine).
      for (const task of pending.values()) task.reject(new Error('spellcheck worker failed'));
      pending.clear();
    };
    sharedWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

function ask<R>(message: { kind: string; lang: string; [key: string]: unknown }): Promise<R | null> {
  const worker = spellWorker();
  if (!worker) return Promise.resolve(null);
  const id = nextRequestId++;
  return new Promise<R>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, ...message });
  });
}
