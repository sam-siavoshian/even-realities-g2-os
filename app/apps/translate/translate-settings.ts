import { ConfigSettingBoolean, ConfigSettingEnum, isVoiceProviderSetUp, voiceProviderSetting } from "../../ui/dashboard-settings";
import { chooseEngine, defaultLanguage, MULTILINGUAL_PROVIDERS, multilingualProvider, type MultilingualProvider } from "../../speech/engine";
import { formatSpokenRequest, isReadable, READABLE_LANGUAGE_CODES, SPOKEN_LANGUAGE_CODES, SPOKEN_LANGUAGES, type SpokenLanguage, type SpokenRequest } from "../../speech/languages";
import type { TranscriptionChoice } from "../../ui/layers";

/** Whatever is spoken, into the second language. */
export const ANY_LANGUAGE = "auto";
export type FirstLanguage = SpokenLanguage | typeof ANY_LANGUAGE;

const languageLabel = (value: FirstLanguage) => (value === ANY_LANGUAGE ? "Any language" : SPOKEN_LANGUAGES[value].name);

/** The other person's language: at first Farsi (or English, for a phone in Farsi). */
export const translateFirstSetting = new ConfigSettingEnum<FirstLanguage>({
  id: "translate-first-language",
  label: "They speak",
  storageKey: "translate.first",
  defaultValue: "fa",
  dynamicDefault: () => (defaultLanguage() === "fa" ? "en" : "fa"),
  values: [ANY_LANGUAGE, ...SPOKEN_LANGUAGE_CODES],
  formatValue: languageLabel,
});

/** The wearer's language: at first the phone's. */
export const translateSecondSetting = new ConfigSettingEnum<SpokenLanguage>({
  id: "translate-second-language",
  label: "I speak",
  storageKey: "translate.second",
  defaultValue: "en",
  dynamicDefault: defaultLanguage,
  values: READABLE_LANGUAGE_CODES,
  formatValue: languageLabel,
});

/** Which way to translate: either, by which language is spoken; or only into the second or the first language. */
export type Direction = "both" | "to-second" | "to-first";
const DIRECTIONS = ["both", "to-second", "to-first"] as const satisfies readonly Direction[];

export const translateDirectionSetting = new ConfigSettingEnum<Direction>({
  id: "translate-direction",
  label: "Direction",
  storageKey: "translate.direction",
  defaultValue: "both",
  values: DIRECTIONS,
  formatValue: directionLabel,
});

/** "Farsi ↔ English". By English names: a line that mixes in Farsi letters is laid out from the right. */
export function directionLabel(direction: Direction): string {
  const [first, second] = [translateFirstSetting.displayValue(), translateSecondSetting.displayValue()];
  if (direction === "both") return `${first} ↔ ${second}`;
  return direction === "to-second" ? `${first} → ${second}` : `${second} → ${first}`;
}

/** Choose both languages; one that was the other's makes them trade places. */
export function setTranslateLanguages(first: FirstLanguage, second: SpokenLanguage): void {
  const last = { first: translateFirstSetting.get(), second: translateSecondSetting.get() };
  if (first === second) {
    if (second === last.second) second = last.first === ANY_LANGUAGE || !isReadable(last.first) ? fallbackFor(first) : last.first;
    else first = last.second;
  }
  translateFirstSetting.set(first);
  translateSecondSetting.set(second);
}

const fallbackFor = (language: SpokenLanguage): SpokenLanguage => (language === "en" ? "fa" : "en");

/** The languages spoken in a direction and what each is translated into; `from` is "" for any. */
export function spokenPairs(direction: Direction): { from: SpokenLanguage | ""; to: SpokenLanguage }[] {
  const first = translateFirstSetting.get(), second = translateSecondSetting.get();
  if (first === ANY_LANGUAGE) return [{ from: "", to: second }];
  const toSecond = { from: first, to: second }, toFirst = { from: second, to: first };
  return direction === "both" ? [toSecond, toFirst] : direction === "to-second" ? [toSecond] : [toFirst];
}

/** What to listen for in a direction. In one spoken language, words of the other may be mixed in. */
export function translateRequest(direction: Direction): SpokenRequest {
  const [spoken, other] = spokenPairs(direction);
  if (!spoken!.from) return { languages: [], mixed: false };
  return { languages: [spoken!.from, spoken!.to], mixed: !other };
}

export type TranslateProvider = "auto" | MultilingualProvider;

export const translateProviderSetting = new ConfigSettingEnum<TranslateProvider>({
  id: "translate-provider",
  label: "Transcription provider",
  storageKey: "translate.provider",
  defaultValue: "auto",
  values: ["auto", ...MULTILINGUAL_PROVIDERS],
  formatValue: (value) => (value === "auto" ? "Auto" : voiceProviderSetting.displayValue(value)),
  isDisabled: (value) => value !== "auto" && !isVoiceProviderSetUp(value),
  description:
    "What hears the speech. Auto uses the main Transcription Provider if it knows every language, else the iPhone itself for the languages it knows, else a provider with a key in Settings > API Keys (or a Whisper server).",
});

/** What hears a direction's languages, or null when nothing here can. */
export function translateEngine(direction: Direction): TranscriptionChoice | null {
  const request = translateRequest(direction);
  const chosen = translateProviderSetting.get();
  if (chosen !== "auto" && isVoiceProviderSetUp(chosen)) return { provider: chosen, language: formatSpokenRequest(request) };
  // Android's own recognizers send everything since the capture's start as one
  // text that never settles, and Translate needs phrases.
  if (global.isAndroid) {
    const provider = multilingualProvider();
    return provider && { provider, language: formatSpokenRequest(request) };
  }
  return chooseEngine(request);
}

/** The directions a tap goes through: none into a language the glasses can't write. Both at once is left out while only one of the languages can be heard. */
export function directions(): Direction[] {
  const first = translateFirstSetting.get();
  if (first === ANY_LANGUAGE || !isReadable(first)) return ["to-second"];
  const oneWay: Direction[] = ["to-second", "to-first"];
  return translateEngine("both") || !oneWay.some(translateEngine) ? ["both", ...oneWay] : oneWay;
}

/** Whether any language at all can be listened for. */
export const canHearAnyLanguage = (): boolean => multilingualProvider() !== null;

export const translateShowOriginalSetting = new ConfigSettingBoolean({
  id: "translate-show-original",
  label: "Show original",
  storageKey: "translate.showOriginal",
  defaultValue: true,
  description: "Show what was said, small, above each translation.",
});
