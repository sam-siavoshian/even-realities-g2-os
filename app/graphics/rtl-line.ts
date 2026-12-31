/**
 * Lines with right-to-left text (Farsi, Arabic, Hebrew), alone or mixed with
 * Latin: the characters as they stand on the screen, from left to right. The
 * fonts' measureText and drawText go through here only when hasRtl(text).
 */
import { isArabicScript, shapeArabic, type ShapedCharacter } from "./arabic-forms";
import { baseLevel, bidiLevels, hasRtl, mirrored, visualOrder } from "./bidi";

export type LineCharacter = ShapedCharacter & {
  /** Drawn by the Farsi face; the others by the line's own font. */
  farsi: boolean;
};

const LRM = "\u200e";
const RLM = "\u200f";

/** Characters that only steer layout and have neither ink nor width. */
function isInvisible(codePoint: number): boolean {
  return (codePoint >= 0x200b && codePoint <= 0x200f) || (codePoint >= 0x202a && codePoint <= 0x202e)
    || (codePoint >= 0x2060 && codePoint <= 0x2069) || codePoint === 0x061c || codePoint === 0xfeff;
}

export function toCodePoints(text: string): number[] {
  return Array.from(text, (char) => char.codePointAt(0)!);
}

/** Laid-out lines by text: a line is measured, wrapped and drawn from the same one, frame after frame. */
const lines = new Map<string, readonly LineCharacter[]>();
const MAX_LINES = 256;

/** The characters of one line (no "\n") from left to right. */
export function visualLine(text: string): readonly LineCharacter[] {
  const cached = lines.get(text);
  if (cached) return cached;
  const codePoints = toCodePoints(text);
  const levels = bidiLevels(codePoints);
  const shaped = shapeArabic(codePoints);
  const line: LineCharacter[] = [];
  for (const at of visualOrder(Uint8Array.from(shaped, ({ index }) => levels[index]!))) {
    const character = shaped[at]!;
    if (isInvisible(character.codePoint)) continue;
    const farsi = isArabicScript(character.codePoint);
    const codePoint = !farsi && levels[character.index]! & 1 ? mirrored(character.codePoint) : character.codePoint;
    line.push({ ...character, codePoint, farsi });
  }
  if (lines.size >= MAX_LINES) lines.clear();
  lines.set(text, line);
  return line;
}

/** Whether a line reads from the right, by its first letter. */
export function isRtlLine(line: string): boolean {
  return hasRtl(line) && baseLevel(toCodePoints(line)) === 1;
}

/**
 * The lines a paragraph was wrapped to, each keeping the paragraph's
 * direction when drawn by itself: one whose own first letter says otherwise
 * starts with an invisible direction mark.
 */
export function keepDirection(paragraph: string, wrapped: string[]): string[] {
  if (!hasRtl(paragraph)) return wrapped;
  const rtl = isRtlLine(paragraph);
  return wrapped.map((line) => (!line || isRtlLine(line) === rtl ? line : (rtl ? RLM : LRM) + line));
}
