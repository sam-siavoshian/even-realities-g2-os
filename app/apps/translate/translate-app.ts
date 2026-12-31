import { TranslateLayer } from "./translate";
import { cannotTranslate, translatorsFor } from "./translators";
import {
  ANY_LANGUAGE,
  canHearAnyLanguage,
  directionLabel,
  directions,
  setTranslateLanguages,
  spokenPairs,
  translateDirectionSetting,
  translateEngine,
  translateFirstSetting,
  translateProviderSetting,
  translateRequest,
  translateSecondSetting,
  translateShowOriginalSetting,
  type Direction,
  type FirstLanguage,
} from "./translate-settings";
import { downloadPhoneTranslation, phoneTranslationStatus } from "../../native/phone-languages";
import { cannotHear, chooseEngine, onSettingsSettled, phoneEngine, serviceFailed } from "../../speech/engine";
import { languageMenuItem } from "../../speech/language-menu";
import { READABLE_LANGUAGE_CODES, SPOKEN_LANGUAGE_CODES, type SpokenLanguage } from "../../speech/languages";
import { GESTURE_CLICK, gestureHints } from "../../ui/gestures";
import type { MenuItem } from "../../ui/menu";
import { micTrayIcon } from "../transcribe/transcribe-app";
import { transcriptTimestamp } from "../transcribe/transcribe";
import { voiceControlBridge } from "../../native/voice-control";
import { type ContinuousCaptureOptions, type TranscriptionChoice } from "../../ui/layers";
import { openSettingsSubMenu } from "../../ui/dashboard/settings-panel";
import { enumSettingMenuItem, saveRecordingSetting, toggleSettingMenuItem } from "../../ui/dashboard-settings";
import {
  createInProcessWindow,
  YieldAtRootLayer,
  type InProcessAppOptions,
  type InProcessWindow,
} from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { voiceActivity } from "../../ui/shell/voice-activity";

export const TRANSLATE_WINDOW_ID = "translate";
export const TRANSLATE_SURFACE_ID = "window:translate";

const TRAY_ICON_ID = "translate";

export type TranslateAppOptions = InProcessAppOptions & {
  /** Begin (or retarget) continuous mic capture, kept on while the window is open. */
  startContinuousVoiceCapture: (options: ContinuousCaptureOptions) => void;
  stopContinuousVoiceCapture: () => void;
};

/**
 * The Translate app: live speech in one language put into another, or a
 * conversation between the two put into both, in its own window. Like
 * Transcribe it holds continuous mic capture while open, with whatever hears
 * the languages (speech/engine.ts), which a shared capture switches to.
 */
export function createTranslateAppWindow(options: TranslateAppOptions): InProcessWindow {
  // One timestamp per session names both the audio recording and a saved transcript.
  const stamp = transcriptTimestamp();
  // The capture asked for, and with it the mic tray icon; null while there is a problem.
  let transcription: TranscriptionChoice | null = null;
  // What it was set up for, so that it's only set up again for something else.
  let current = "";
  // While both languages are being set, one after the other.
  let choosing = false;
  // The direction last tapped to; until then one that works.
  let tapped: Direction | null = null;
  const syncTrayIcon = () => shell.setTrayIcon(TRAY_ICON_ID, transcription ? micTrayIcon(voiceControlBridge.recording) : null);
  // Languages the phone's translation can do are looked up as they are asked for.
  const recheck = () => setUp();

  /** Why a direction doesn't work, or "". */
  const problemWith = (direction: Direction): string => {
    const pairs = spokenPairs(direction);
    if (!translateEngine(direction)) return cannotHear(pairs.flatMap(({ from }) => from || []));
    const missing = pairs.find(({ from, to }) => !translatorsFor(from, to, recheck).length);
    return missing ? cannotTranslate(missing.from, missing.to, recheck) : "";
  };

  /** Start, or change over when the settings, keys or languages on the phone make for something else. */
  const setUp = () => {
    if (choosing) return;
    const possible = directions();
    const wanted = [tapped ?? translateDirectionSetting.get(), possible[0]!].find((direction) => possible.includes(direction))!;
    const direction = tapped === wanted || !problemWith(wanted) ? wanted : possible.find((other) => !problemWith(other)) ?? wanted;
    const problem = problemWith(direction);
    const engine = problem ? null : translateEngine(direction);
    const next = JSON.stringify([directionLabel(direction), problem, engine]);
    if (next === current) return;
    current = next;
    shown = direction;
    const other = nextOf(direction);
    layer.setDirection(direction, engine, problem && other !== direction
      ? `${problem}\n\n${gestureHints([[GESTURE_CLICK, directionLabel(other)]])}` : problem || null);
    capture(engine);
  };
  let shown: Direction = translateDirectionSetting.get();
  const nextOf = (direction: Direction): Direction => {
    const possible = directions();
    return possible[(possible.indexOf(direction) + 1) % possible.length]!;
  };

  const capture = (engine: TranscriptionChoice | null) => {
    transcription = engine;
    layer.setLanguage(engine?.language ?? "");
    if (engine) options.startContinuousVoiceCapture({ recordAs: `translate-${stamp}`, transcription: engine });
    else options.stopContinuousVoiceCapture();
    syncTrayIcon();
  };

  const layer = new TranslateLayer(stamp, {
    nextDirection: () => {
      tapped = nextOf(shown);
      translateDirectionSetting.set(tapped);
      setUp();
    },
    translatorsChanged: recheck,
  });

  const pickLanguages = (first: FirstLanguage, second: SpokenLanguage) => {
    tapped = null;
    choosing = true;
    setTranslateLanguages(first, second);
    choosing = false;
    setUp();
  };
  const wearersLanguages = (): SpokenLanguage[] => {
    const first = translateFirstSetting.get();
    return [...(first === ANY_LANGUAGE ? [] : [first]), translateSecondSetting.get(), "en", "fa"];
  };
  const understood = (language: SpokenLanguage) => chooseEngine({ languages: [language], mixed: false }) !== null;

  /** The languages the phone could translate between once it has them. */
  const downloadable = () => {
    const first = translateFirstSetting.get(), second = translateSecondSetting.get();
    return first !== ANY_LANGUAGE && phoneTranslationStatus(first, second, recheck) === "supported" ? { first, second } : null;
  };
  const downloadItem = (): MenuItem[] => {
    const pair = downloadable();
    return !pair ? [] : [{
      label: `Download ${directionLabel("both")}`,
      onSelect: (ctx) => {
        ctx.stack.pop();
        layer.setNotice("Downloading: confirm on the phone");
        downloadPhoneTranslation(pair.first, pair.second, (problem) => {
          layer.setNotice(problem && `Not downloaded: ${problem}`);
          setUp();
        });
      },
    }];
  };

  const app = createInProcessWindow({
    appId: "translate",
    windowId: TRANSLATE_WINDOW_ID,
    title: "Translate",
    iconLetter: "Tl",
    icon: "languages",
    closeable: true,
    actions: options.actions,
    // Read hands-free while it listens.
    keepsScreenOn: () => voiceActivity.isActive(),
    baseLayer: new YieldAtRootLayer(layer),
    menuItems: () => [
      languageMenuItem<typeof ANY_LANGUAGE>({
        label: translateFirstSetting.label,
        languages: SPOKEN_LANGUAGE_CODES,
        current: () => translateFirstSetting.get(),
        first: wearersLanguages,
        other: () => (canHearAnyLanguage() ? { value: ANY_LANGUAGE, label: translateFirstSetting.displayValue(ANY_LANGUAGE) } : null),
        understood,
        onPick: (first) => pickLanguages(first, translateSecondSetting.get()),
      }),
      languageMenuItem({
        label: translateSecondSetting.label,
        languages: READABLE_LANGUAGE_CODES,
        current: () => translateSecondSetting.get(),
        first: wearersLanguages,
        understood,
        onPick: (second) => pickLanguages(translateFirstSetting.get(), second),
      }),
      ...downloadItem(),
      {
        label: "Save",
        onSelect: (ctx) => {
          ctx.stack.pop();
          layer.saveTranscript();
        },
      },
      // The controller starts and stops the recording as the setting changes.
      toggleSettingMenuItem(saveRecordingSetting),
      {
        label: "Translate settings",
        onSelect: (ctx) => {
          ctx.stack.pop();
          openSettingsSubMenu(ctx, "Translate settings", [
            enumSettingMenuItem(translateProviderSetting, { onChange: setUp }),
            toggleSettingMenuItem(translateShowOriginalSetting),
          ]);
        },
      },
    ],
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      layer.onRemoved();
      unsubscribeRecording();
      unsubscribeStatus();
      unsubscribeSettings();
      transcription = null;
      options.stopContinuousVoiceCapture();
      shell.setTrayIcon(TRAY_ICON_ID, null);
      options.onClosed();
    },
  });
  // Wire async state changes to this window's renderer, rather than the
  // controller action from which the window-specific actions were derived.
  layer.start(app.requestRender, () => shell.isWindowVisible(TRANSLATE_WINDOW_ID));
  const unsubscribeRecording = voiceControlBridge.onRecordingChange(() => {
    syncTrayIcon();
    app.requestRender();
  });
  // No network, or a key that is refused: go on with the phone's own engine where it knows the languages.
  const unsubscribeStatus = voiceControlBridge.onStatus((state) => {
    const failed = transcription;
    const phone = !global.isAndroid && failed && serviceFailed(failed, state) ? phoneEngine(translateRequest(shown)) : null;
    // Not while the capture is still telling everyone.
    if (phone) setTimeout(() => { if (transcription === failed) capture(phone); }, 0);
  });
  const unsubscribeSettings = onSettingsSettled(setUp);
  setUp();
  return app;
}
