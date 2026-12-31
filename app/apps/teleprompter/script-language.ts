const ARABIC_SCRIPT = /[\u0620-\u064a\u067e-\u06d3]/;

/** What gives a language away, first match first: its letters, or those of a script few others use. */
const LANGUAGE_LETTERS: readonly [language: string, letters: RegExp][] = [
  // Letters Arabic doesn't have, and the Persian forms of two it does.
  ["fa", /[\u067e\u0686\u0698\u06af\u06a9\u06cc]/],
  // Letters, and the article at the start of a word, that Persian doesn't have.
  ["ar", /[\u0623\u0625\u0629\u0643\u0649\u064a]|(?:^|\s)\u0627\u0644/],
  ["fa", ARABIC_SCRIPT],
  ["he", /[\u05d0-\u05ea]/],
  ["ja", /[\u3041-\u30ff]/],
  ["ko", /[\uac00-\ud7a3]/],
  ["zh", /[\u4e00-\u9fff]/],
  ["ru", /[\u0430-\u044f]/],
  ["hi", /[\u0905-\u0939]/],
];
const OTHER_LETTERS = /[\u0400-\u052f\u0590-\u06ff\u0900-\u097f\u3041-\u30ff\u4e00-\u9fff\uac00-\ud7a3]/;
/** This much of a script in other letters makes it that language, rather than one that quotes it. */
const MAIN_LANGUAGE_SHARE = 0.4;

/** The language a script is in by its letters (ISO 639-1), or "" for Latin ones, which many share. */
export function scriptLanguage(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.filter((word) => OTHER_LETTERS.test(word)).length < Math.max(1, words.length * MAIN_LANGUAGE_SHARE)) return "";
  return LANGUAGE_LETTERS.find(([, letters]) => letters.test(text))?.[0] ?? "";
}
