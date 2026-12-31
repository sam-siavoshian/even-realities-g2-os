import { isLocalModelSupported } from "../../native/local-llm";
import { phoneTranslationStatus, translateOnPhone } from "../../native/phone-languages";
import { SPOKEN_LANGUAGES, type SpokenLanguage } from "../../speech/languages";
import type { LlmStreamHandle } from "../../assistant/llm-protocol";
import { onPhoneModel, resolveTranslationModel, streamTranslation, type TranslationRequest } from "./translate-llm";

/** What the view asks for; which languages it is between is the translator's. */
type SpeechRequest = Omit<TranslationRequest, "from" | "to">;

/** A way to translate between two languages. `metered` ones have a budget, so they only get speech that is finished. */
export type Translator = {
  id: string;
  metered?: boolean;
  translate: (request: SpeechRequest) => LlmStreamHandle;
};

/** One that failed is passed over this long where there is another. */
const COOL_DOWN_MS = 30_000;
const failedAt = new Map<string, number>();

export function translatorFailed(translator: Translator): void {
  failedAt.set(translator.id, Date.now());
}

/**
 * What can translate from one language ("" for any) into another, best first:
 * the language model the wearer set up, then the phone's own translation,
 * where it knows both and has them downloaded, then its own language model
 * (which iOS allows only so many requests in the background).
 */
export function translatorsFor(from: SpokenLanguage | "", to: SpokenLanguage, onChange: () => void): Translator[] {
  const found: Translator[] = [];
  const model = resolveTranslationModel();
  const names = { from: from && SPOKEN_LANGUAGES[from].name, to: SPOKEN_LANGUAGES[to].name };
  if (model && model.provider !== "local") found.push({ id: model.provider, translate: (request) => streamTranslation(model, { ...request, ...names }) });
  if (from && phoneTranslationStatus(from, to, onChange) === "installed") {
    found.push({ id: `phone ${from} ${to}`, translate: (request) => translateOnPhone({ ...request, text: request.speech, from, to }) });
  }
  // Android's is a download of about 3 GB to load: not for one failed request.
  const local = model?.provider === "local" ? model : global.isIOS || !found.length ? onPhoneModel() : null;
  if (local) found.push({ id: "local", metered: true, translate: (request) => streamTranslation(local, { ...request, ...names }) });
  const rested = found.filter(({ id }) => Date.now() - (failedAt.get(id) ?? -Infinity) >= COOL_DOWN_MS);
  return [...rested, ...found.filter((translator) => !rested.includes(translator))];
}

/** Why nothing translates between two languages, and what would change that. */
export function cannotTranslate(from: SpokenLanguage | "", to: SpokenLanguage, onChange: () => void): string {
  const names = from ? `${SPOKEN_LANGUAGES[from].name} to ${SPOKEN_LANGUAGES[to].name}` : `into ${SPOKEN_LANGUAGES[to].name}`;
  const downloadable = from && phoneTranslationStatus(from, to, onChange) === "supported";
  const ways = [
    ...(downloadable ? ["choose Download in the app menu"] : []),
    ...(isLocalModelSupported() ? [global.isIOS ? "turn on Apple Intelligence in iPhone Settings" : "download the on-phone model"] : []),
    "add an OpenAI or Anthropic key in Settings > API Keys",
  ];
  const last = ways.pop()!;
  const text = ways.length ? `${ways.join(", ")} or ${last}` : last;
  return `This phone can't translate ${names} by itself yet.\n\n${text[0]!.toUpperCase()}${text.slice(1)}.`;
}
