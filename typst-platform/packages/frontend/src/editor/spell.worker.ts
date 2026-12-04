import nspell from 'nspell';

/**
 * The spellcheck dictionary worker: fetches the hunspell dictionaries, runs
 * the (synchronous, ~150ms for English) nspell parse and answers per-word
 * `correct`/`suggest` lookups — all off the editor's main thread. One worker
 * lives per session (module-level owner in SpellChecker); the dictionaries
 * are session assets, so project switches reuse the hot instance.
 */
type RequestMsg =
  | { id: number; kind: 'load'; lang: string }
  | { id: number; kind: 'check'; lang: string; word: string }
  | { id: number; kind: 'suggest'; lang: string; word: string; limit: number }
  | { id: number; kind: 'add'; lang: string; word: string };

const spells = new Map<string, Promise<any | null>>();

function instance(lang: string): Promise<any | null> {
  let pending = spells.get(lang);
  if (!pending) {
    pending = (async () => {
      const [aff, dic] = await Promise.all(
        [`/assets/dictionaries/${lang}.aff`, `/assets/dictionaries/${lang}.dic`].map(
          (url) => fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)),
        ),
      );
      if (!aff || !dic) return null;
      // nspell is isomorphic: strings work in the browser (the English
      // dictionary is ASCII, so utf-8 decoding is lossless here).
      const decode = new TextDecoder('utf-8');
      return nspell(decode.decode(aff), decode.decode(dic));
    })().catch(() => null);
    spells.set(lang, pending);
  }
  return pending;
}

(self as any).onmessage = async (event: MessageEvent<RequestMsg>) => {
  const { id, kind, lang } = event.data;
  let result: unknown = null;
  try {
    if (kind === 'load') {
      // Dictionary unavailable (offline, missing asset) → callers treat
      // every word as fine.
      result = (await instance(lang)) !== null;
    } else if (kind === 'check') {
      const spell = await instance(lang);
      result = spell ? spell.correct(event.data.word) : true;
    } else if (kind === 'suggest') {
      const spell = await instance(lang);
      result = spell ? spell.suggest(event.data.word).slice(0, event.data.limit) : [];
    } else {
      const spell = await instance(lang);
      try {
        spell?.add(event.data.word);
      } catch {
        // nspell add is best-effort
      }
      result = true;
    }
    (self as any).postMessage({ id, ok: true, result });
  } catch (error) {
    (self as any).postMessage({ id, ok: false, error: String(error) });
  }
};
