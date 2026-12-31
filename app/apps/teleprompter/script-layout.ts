import { baseLevel, bidiLevels, hasRtl, visualOrder } from "../../graphics/bidi";
import { type ScriptToken, type TokenizedScript } from "./script-tracker";

/** What laying out needs of a font. */
export type MeasureText = (text: string) => number;

/** A word where it stands in its line; `token` indexes the script's tokens. */
export type PlacedWord = { token: number; x: number; width: number; text: string };

export type ScriptLine = {
  /** In reading order. */
  words: PlacedWord[];
  /** The first word to say in this line or after it (the script's word count when there is none). */
  firstWord: number;
};

export type ScriptLayout = {
  lines: ScriptLine[];
  /** The line of each word to say. */
  wordLines: number[];
};

const codePoints = (text: string) => Array.from(text, (character) => character.codePointAt(0)!);

/** Cut a word wider than a line into pieces that fit. */
function pieces(text: string, maxWidth: number, measure: MeasureText): string[] {
  if (measure(text) <= maxWidth) return [text];
  const result: string[] = [];
  let piece = "";
  for (const character of text) {
    if (piece && measure(piece + character) > maxWidth) {
      result.push(piece);
      piece = "";
    }
    piece += character;
  }
  return [...result, piece];
}

/**
 * Put a line's words side by side the way its paragraph reads: from the left,
 * or from the right edge for Farsi, Arabic and Hebrew, with words of the
 * other direction in their own order. Drawing a word orders the characters
 * inside it.
 */
function placeWords(words: PlacedWord[], gaps: number[], rtl: boolean, maxWidth: number): void {
  const mixed = rtl || words.some((word) => hasRtl(word.text));
  let order = words.map((_, index) => index);
  if (mixed) {
    const lineLevels = bidiLevels(codePoints(words.map((word) => word.text).join(" ")), rtl ? 1 : 0);
    let at = 0;
    const levels = words.map((word) => {
      const length = codePoints(word.text).length;
      const level = Math.max(...lineLevels.subarray(at, at + length));
      at += length + 1;
      return level;
    });
    order = visualOrder(Uint8Array.from(levels));
  }
  const total = words.reduce((sum, word, index) => sum + word.width + gaps[index]!, 0);
  let x = rtl ? maxWidth - total : 0;
  order.forEach((index, place) => {
    // The gap belongs between a word and the one to its left, whichever of the two is read later.
    if (place > 0) x += gaps[Math.max(index, order[place - 1]!)]!;
    words[index]!.x = x;
    x += words[index]!.width;
  });
}

/** Lay a script out in lines at most `maxWidth` wide; blank lines between paragraphs stay. */
export function layOutScript(script: TokenizedScript, maxWidth: number, measure: MeasureText): ScriptLayout {
  const lines: ScriptLine[] = [];
  const wordLines: number[] = [];
  const space = measure(" ");
  let nextWord = 0;
  let paragraph = 0;
  for (let start = 0; start < script.tokens.length;) {
    let end = start;
    while (end < script.tokens.length && script.tokens[end]!.paragraph === script.tokens[start]!.paragraph) end++;
    const tokens = script.tokens.slice(start, end);
    if (lines.length > 0) {
      // Any number of blank lines shows as one.
      if (tokens[0]!.paragraph > paragraph + 1) lines.push({ words: [], firstWord: nextWord });
    }
    paragraph = tokens[0]!.paragraph;
    nextWord = layOutParagraph(tokens, start, nextWord);
    start = end;
  }
  return { lines, wordLines };

  function layOutParagraph(tokens: ScriptToken[], firstToken: number, firstWord: number): number {
    const text = tokens.map((token) => token.text).join(" ");
    const rtl = hasRtl(text) && baseLevel(codePoints(text)) === 1;
    let words: PlacedWord[] = [];
    let gaps: number[] = [];
    let width = 0;
    let lineFirstWord = firstWord;
    let word = firstWord;
    const endLine = () => {
      placeWords(words, gaps, rtl, maxWidth);
      lines.push({ words, firstWord: lineFirstWord });
      words = [];
      gaps = [];
      width = 0;
      lineFirstWord = word;
    };
    tokens.forEach((token, index) => {
      pieces(token.text, maxWidth, measure).forEach((piece, part) => {
        const pieceWidth = measure(piece);
        const gap = token.joined || part > 0 ? 0 : space;
        if (words.length > 0 && width + gap + pieceWidth > maxWidth) endLine();
        const before = words.length > 0 ? gap : 0;
        words.push({ token: firstToken + index, x: 0, width: pieceWidth, text: piece });
        gaps.push(before);
        width += before + pieceWidth;
        if (part === 0 && token.wordIndex >= 0) {
          wordLines[token.wordIndex] = lines.length;
          word = token.wordIndex + 1;
        }
      });
    });
    endLine();
    return word;
  }
}
