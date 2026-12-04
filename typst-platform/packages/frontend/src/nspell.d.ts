declare module 'nspell' {
  interface Nspell {
    correct(word: string): boolean;
    suggest(word: string): string[];
    add(word: string): void;
  }
  function nspell(affix: Buffer | string, dictionary?: Buffer | string): Nspell;
  export default nspell;
}
