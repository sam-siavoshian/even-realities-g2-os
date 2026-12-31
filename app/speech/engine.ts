import type { Transcription } from "../native/cloud-stt-provider";
import { phoneLanguage, phoneSpeechLanguages } from "../native/phone-languages";
import { CONNECTION_LOST_STATUS } from "../native/reconnecting-stt";
import type { VoiceControlState } from "../native/voice-control";
import { isVoiceProviderSetUp, onAnySettingChanged, voiceProviderSetting, type VoiceProvider } from "../ui/dashboard-settings";
import type { TranscriptionChoice } from "../ui/layers";
import { formatSpokenRequest, isSpokenLanguage, SPOKEN_LANGUAGES, type SpokenLanguage, type SpokenRequest } from "./languages";

/**
 * The transcription providers that know every language, best at speech that
 * switches between them first: Soniox and OpenAI are told which to expect,
 * ElevenLabs has to find out, and Whisper hears one per phrase.
 */
export const MULTILINGUAL_PROVIDERS = ["soniox", "whisper", "elevenlabs", "whisper-server"] as const satisfies readonly VoiceProvider[];
export type MultilingualProvider = (typeof MULTILINGUAL_PROVIDERS)[number];

export function isMultilingual(provider: VoiceProvider): provider is MultilingualProvider {
  return (MULTILINGUAL_PROVIDERS as readonly VoiceProvider[]).includes(provider);
}

/** The multilingual provider to use: the Transcription Provider setting's when it is one, else the best one set up. */
export function multilingualProvider(): MultilingualProvider | null {
  const main = voiceProviderSetting.get();
  if (isMultilingual(main) && isVoiceProviderSetUp(main)) return main;
  return MULTILINGUAL_PROVIDERS.find(isVoiceProviderSetUp) ?? null;
}

/** The phone's own engine for a request, or null when it doesn't know a language spoken in it. */
export function phoneEngine(request: SpokenRequest): TranscriptionChoice | null {
  const spoken = request.mixed ? request.languages.slice(0, 1) : request.languages;
  const known = phoneSpeechLanguages();
  if (!spoken.length || !spoken.every((language) => known.includes(language))) return null;
  // Android has two on-device engines, and only English ones.
  const main = voiceProviderSetting.get();
  return { provider: main === "onboard-whisper" ? main : "onboard", language: formatSpokenRequest(request) };
}

/**
 * What transcribes a request: the wearer's Transcription Provider if it knows
 * the languages, else the phone, else any provider set up that does. Null when
 * nothing here can.
 */
export function chooseEngine(request: SpokenRequest): TranscriptionChoice | null {
  const provider = multilingualProvider();
  const other = provider && { provider, language: formatSpokenRequest(request) };
  if (provider === voiceProviderSetting.get()) return other;
  return phoneEngine(request) ?? other;
}

/** Whether a capture's service has let it down, so that the phone's own engine should go on. */
export function serviceFailed(choice: TranscriptionChoice, state: VoiceControlState): boolean {
  return isMultilingual(choice.provider) && (state.notListening === "failed" || state.status.startsWith(CONNECTION_LOST_STATUS));
}

/** The language the phone is set to, when it is one that can be chosen. */
export function defaultLanguage(): SpokenLanguage {
  const language = phoneLanguage();
  return isSpokenLanguage(language) ? language : "en";
}

const SERVICE_NAMES: Record<MultilingualProvider, string> = {
  soniox: "Soniox", elevenlabs: "ElevenLabs", whisper: "OpenAI", "whisper-server": "Whisper server",
};

/**
 * What a listening view's header says: `name` for the languages it asked for,
 * and whose service hears them if the audio leaves the phone. That goes by the
 * capture that runs, which another window may share or a missing key change;
 * one that listens for something else keeps its own status.
 */
export function listeningStatus(status: string, name: string, language: string, running: Transcription | null): string {
  if (running?.language !== language || !/^Listening\b/.test(status)) return status;
  return isMultilingual(running.provider) ? `${name} via ${SERVICE_NAMES[running.provider]}` : name;
}

/** Why a language can't be transcribed, and what would change that. */
export function cannotHear(languages: readonly SpokenLanguage[]): string {
  const names = languages.map((language) => SPOKEN_LANGUAGES[language].name).join(" and ");
  return `This phone can't understand ${names || "every language"} by itself.\n\n` +
    "Add a Soniox, ElevenLabs or OpenAI key in Settings > API Keys, or your own Whisper server in Settings > Voice.";
}

/** Long enough to type the next letter of an API key. */
const SETTINGS_SETTLE_MS = 1000;

/** Calls back when settings have changed and then stay as they are, so that a key being typed isn't tried letter by letter. */
export function onSettingsSettled(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = onAnySettingChanged(() => {
    clearTimeout(timer);
    timer = setTimeout(listener, SETTINGS_SETTLE_MS);
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}
