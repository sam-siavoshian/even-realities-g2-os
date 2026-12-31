import { type AppContext, type AppDefinition } from "../app-definition";
import {
  createTranscribeAppWindow,
  createTranscribeReplayWindow,
  type TranscribeAppWindow,
  TRANSCRIBE_SURFACE_ID,
  TRANSCRIBE_WINDOW_ID,
} from "./transcribe-app";

// Replay windows are closeable and non-singleton; the serial keeps their windowIds unique.
let nextReplaySerial = 1;

/**
 * Open a recording (.mka) in Transcribe's replay mode, as a window of its
 * own. Returns false where recordings can't be replayed.
 */
export function openRecordingInTranscribe(ctx: AppContext, path: string, name: string): boolean {
  if (!ctx.actions.openVoiceReplay) return false;
  const windowId = `transcribe:replay:${nextReplaySerial++}`;
  void ctx
    .launchInProcessApp(windowId, `window:${windowId}`, (options) => {
      const window = createTranscribeReplayWindow(windowId, path, name, options);
      if (!window) throw new Error("recordings can't be replayed here");
      return window;
    })
    .catch((error) => {
      ctx.appendLog(`transcribe replay window failed: ${error}`);
    });
  return true;
}

let openWindow: TranscribeAppWindow | null = null;

const transcribeApp: AppDefinition = {
  appId: "transcribe",
  title: "Transcribe",
  icon: "mic",
  launch: async (ctx) => {
    // Opening it means listening, also when its window is still open but had stopped.
    openWindow?.startListening();
    await ctx.launchInProcessApp(TRANSCRIBE_WINDOW_ID, TRANSCRIBE_SURFACE_ID, (options) =>
      (openWindow = createTranscribeAppWindow({
        ...options,
        startContinuousVoiceCapture: (capture) => void options.actions.startContinuousVoiceCapture("transcribe", capture),
        stopContinuousVoiceCapture: () => void options.actions.stopContinuousVoiceCapture("transcribe"),
        onClosed: () => {
          openWindow = null;
          options.onClosed();
        },
      })),
    );
  },
};

export default transcribeApp;
