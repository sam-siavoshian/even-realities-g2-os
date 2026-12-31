import type { LlmStreamHandle } from "../assistant/llm-protocol";

/**
 * What the phone can do with languages by itself, without a key or a
 * connection. On Android that is transcribing English (Moonshine, Whisper
 * base.en); iOS has more (phone-languages.ios.ts).
 */
export type PhoneTranslationStatus = "installed" | "supported" | "unsupported";

export type PhoneTranslationRequest = {
  text: string;
  from: string;
  to: string;
  onDone: (translation: string) => void;
  onError: (message: string) => void;
};

/** The languages the phone transcribes by itself (ISO 639-1). */
export function phoneSpeechLanguages(): readonly string[] {
  return ["en"];
}

/** The language the phone is set to (ISO 639-1). */
export function phoneLanguage(): string {
  return "en";
}

/** What is known so far about translating between two languages on the phone; `onKnown` is called once it is found out. */
export function phoneTranslationStatus(_from: string, _to: string, _onKnown: () => void): PhoneTranslationStatus {
  return "unsupported";
}

export function translateOnPhone(request: PhoneTranslationRequest): LlmStreamHandle {
  request.onError("This phone can't translate by itself.");
  return { cancel() {} };
}

/** Have the phone ask to download a language pair; `done` gets a problem, or "". */
export function downloadPhoneTranslation(_from: string, _to: string, done: (problem: string) => void): void {
  done("This phone can't translate by itself.");
}

/** Which of the languages a text is in, as far as the phone can tell; else null. */
export function detectLanguage(_text: string, _languages: readonly string[]): string | null {
  return null;
}
