import { NON_WORD_RUN } from "../util/unicode-class";

export type LiveWord = { text: string; start: number; end: number };
export type LiveResult = { text: string; final: boolean; start: number | null; words: LiveWord[] };

/** How far two transcribers may disagree on where a word or phrase starts. */
const TIME_SLACK_S = 0.5;

const plain = (word: string) => word.toLowerCase().split(NON_WORD_RUN).join("");

/**
 * What a quick, less accurate transcriber has heard beyond the audio a slower
 * one has settled: shown after the settled text until that catches up.
 */
export class LiveTranscript {
  private words: LiveWord[] = [];
  private volatile = "";
  private volatileStart = 0;
  private settledTo = 0;
  private lastSettledWord = "";

  accept(result: LiveResult): void {
    if (result.final) {
      this.words.push(...result.words);
      this.volatile = "";
      this.dropSettled();
    } else {
      this.volatile = result.text.trim();
      this.volatileStart = result.start ?? this.volatileStart;
    }
  }

  /** The slower transcriber's `text` is final, for all audio up to `end` seconds. */
  settle(text: string, end: number): void {
    this.settledTo = Math.max(this.settledTo, end);
    this.lastSettledWord = text.split(/\s+/).map(plain).filter(Boolean).pop() ?? this.lastSettledWord;
    this.dropSettled();
  }

  get text(): string {
    return [...this.words.map((word) => word.text), this.unsettledVolatile()].filter(Boolean).join(" ");
  }

  private dropSettled(): void {
    // By their middle: both ends of a word are a little off between the two.
    this.words = this.words.filter((word) => (word.start + word.end) / 2 > this.settledTo);
  }

  /** Provisional words have no times of their own, so ones that began in settled audio are cut after its last word. */
  private unsettledVolatile(): string {
    if (this.volatileStart >= this.settledTo - TIME_SLACK_S) return this.volatile;
    const words = this.volatile.split(/\s+/);
    const last = words.map(plain).lastIndexOf(this.lastSettledWord);
    return last < 0 ? "" : words.slice(last + 1).join(" ");
  }
}
