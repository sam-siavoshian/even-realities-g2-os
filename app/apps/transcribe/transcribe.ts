import { GrayImage } from "../../graphics/image";
import { lineLeft } from "../../graphics/textwrap";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { lineStep } from "../../ui/metrics";
import { MicLevelMeter, paintListeningHeader, RECORDING_FAILED_NOTICE } from "../../ui/listening-header";
import { writeTextToDownloads } from "../../native/file-access";
import { voiceControlBridge, type VoiceControlState, type VoiceEventSource, type VoiceReplay } from "../../native/voice-control";
import { listeningStatus } from "../../speech/engine";
import { Layer, type LayerContext } from "../../ui/layers";
import { GESTURE_CLICK, gestureHints, type InputEvent } from "../../ui/gestures";
import { formatReplayTime } from "./replay-time";
import { TranscriptModel, TranscriptScroll, transcriptLayout, wrapTranscribeText } from "./transcript-model";

/** Starts and stops the live view's microphone capture. */
export type TranscribeCapture = {
  start: () => void;
  stop: () => void;
  /** A tap while the language chosen can't be transcribed (setLanguage): go back to one that can. */
  leaveProblem?: () => void;
};

/**
 * Live transcription view. Continuous mic capture is owned by the app wrapper
 * (createTranscribeAppWindow); this layer accumulates the transcript, shows
 * it, and saves it to Downloads from the app menu. A tap stops listening, or
 * starts it when it isn't running, whatever the reason.
 *
 * Given a replay, it transcribes that recording instead of the microphone:
 * the header shows the position in the recording, a tap pauses and resumes,
 * and each jump leaves its time as a line in the transcript.
 */
export class TranscribeLayer implements Layer {
  private status = "Starting microphone...";
  private listening = false;
  private detail = "";
  private notListening: VoiceControlState["notListening"];
  /** The user stopped it here. Another window may still be listening. */
  private stopped = false;
  /** What to call what is listened for, how the capture was asked for it, and why it can't be if it can't. */
  private languageName = "";
  private language = "";
  private languageProblem = "";
  private readonly transcript = new TranscriptModel();
  private readonly scroll = new TranscriptScroll();
  private readonly meter = new MicLevelMeter();
  private saveNotice = "";
  private unsubscribeTranscript: (() => void) | null = null;
  private unsubscribePause: (() => void) | null = null;
  private unsubscribeStatus: (() => void) | null = null;
  private unsubscribeReplay: (() => void) | null = null;
  private readonly source: VoiceEventSource;

  /**
   * `stamp` names the saved transcript, matching the session's audio
   * recording. `replay` is the recording to transcribe in place of the
   * microphone; `replayName` is what to call it. `capture` turns the
   * microphone on and off.
   */
  constructor(
    private readonly stamp: string = transcriptTimestamp(),
    private readonly replay: VoiceReplay | null = null,
    private readonly replayName = "",
    private readonly capture: TranscribeCapture | null = null,
  ) {
    this.source = replay ? replay.events : voiceControlBridge;
    if (replay) this.status = "Opening the recording...";
  }

  /** `isVisible` says whether the window is on screen (the level meter and replay clock repaint only then). */
  start(requestRender: () => void, isVisible: () => boolean): void {
    this.meter.start(requestRender, isVisible, this.source);
    this.unsubscribeTranscript = this.source.onTranscript((event) => {
      // Once stopped, only the last words of this window's own capture still count.
      if (this.stopped && this.notListening !== "finishing") return;
      this.transcript.accept(event);
      requestRender();
    });
    this.unsubscribePause = this.source.onSpeechPause(() => this.transcript.pause());
    // The current status arrives while subscribing, before the window has a
    // surface to render to; the window paints it when it is first shown.
    let subscribing = true;
    this.unsubscribeStatus = this.source.onStatus((state) => {
      this.status = state.status;
      this.listening = state.listening;
      this.detail = state.detail;
      this.notListening = state.notListening;
      this.saveNotice = "";
      if (this.capture && !this.isUnderWay()) this.keepLiveText();
      if (!subscribing) requestRender();
    });
    subscribing = false;
    const replay = this.replay;
    if (replay) {
      let shownSecond = -1;
      let shownState = replay.state;
      this.unsubscribeReplay = replay.onChange((jumpedToMs) => {
        if (jumpedToMs !== undefined) this.transcript.mark(`[${formatReplayTime(jumpedToMs)}]`);
        // The clock ticks in whole seconds; repaint when what it shows changed.
        const second = Math.floor(replay.positionMs / 1000);
        if (jumpedToMs === undefined && second === shownSecond && replay.state === shownState) return;
        shownSecond = second;
        shownState = replay.state;
        if (isVisible()) requestRender();
      });
    }
  }

  /** Turn the microphone on (again), for a tap or the app being opened. */
  startListening(): void {
    this.stopped = false;
    this.capture?.start();
  }

  /** Name what is listened for (TranscriptionChoice.language) in the header, or say in `problem` why that can't be done. */
  setLanguage(name: string, language: string, problem: string): void {
    this.languageName = name;
    this.language = language;
    this.languageProblem = problem;
  }

  /** What is said from here on starts a line of its own. */
  startParagraph(): void {
    this.transcript.pause();
  }

  private stopListening(): void {
    this.stopped = true;
    this.capture?.stop();
    if (this.notListening !== "finishing") this.keepLiveText();
  }

  /** Listening, about to, or transcribing the last audio. */
  private isUnderWay(): boolean {
    return this.listening || this.notListening === "starting" || this.notListening === "finishing" || /(\.\.\.|…)$/.test(this.status);
  }

  /** The capture ended without settling its last words: the next one mustn't replace them. */
  private keepLiveText(): void {
    this.transcript.accept({ text: "", isFinal: true });
  }

  /** The header's status for the microphone, and what a tap does about it. */
  private liveStatus(): string {
    if (this.languageProblem) return this.languageName;
    const canStart = this.stopped || !this.isUnderWay();
    const status = canStart ? "Stopped"
      : this.languageName ? listeningStatus(this.status, this.languageName, this.language, this.source.transcription) : this.status;
    if (!this.capture || (!canStart && !this.listening)) return status;
    return `${status} · ${gestureHints([[GESTURE_CLICK, canStart ? "start" : "stop"]])}`;
  }

  /** Why nothing is being heard, when that isn't the user's doing. */
  private problem(): string {
    if (this.languageProblem) return this.languageProblem;
    return this.replay || this.stopped || this.isUnderWay() ? "" : this.detail || this.status;
  }

  /** The header's status for a replay: where it is in the recording, and anything worth saying beside that. */
  private replayStatus(replay: VoiceReplay): string {
    if (replay.state === "failed" || (replay.state === "opening" && replay.durationMs === 0)) return this.status;
    const withHours = replay.durationMs >= 3_600_000;
    const clock = `${formatReplayTime(replay.positionMs, withHours)} / ${formatReplayTime(replay.durationMs, withHours)}`;
    if (replay.state === "paused") return `${clock} · Paused`;
    if (replay.state === "ended") return `${clock} · Finished`;
    // Anything but plain listening is worth showing: the model loading, a provider reconnecting.
    return this.listening ? clock : `${clock} · ${this.status}`;
  }

  paint(ctx: LayerContext): GrayImage {
    const font = getDefaultSmallFont();
    const viewport = ctx.stack.getBaseSize();
    const image = new GrayImage(viewport.width, viewport.height, 0);

    const replay = this.replay;
    const status = replay
      ? this.replayStatus(replay)
      : this.source.recordingFailed ? RECORDING_FAILED_NOTICE : this.liveStatus();
    const playing = replay ? replay.state === "playing" : !this.stopped;
    const bodyTop = paintListeningHeader(
      image, font, "Transcribe", this.saveNotice || status, this.listening && playing ? this.meter : null, viewport.padding,
      this.source.recording,
    );
    const step = lineStep(font) + 2;
    const layout = transcriptLayout(viewport, bodyTop, font.lineHeight, step);
    const placeholder = replay ? `Replaying ${this.replayName}` : "Listening...";
    const text = [this.transcript.text, this.problem()].filter(Boolean).join("\n") ||
      (this.listening && !this.stopped ? placeholder : this.stopped ? "" : this.detail);
    const wrapped = wrapTranscribeText((line) => font.measureText(line), text, layout.textWidth);

    const firstLine = this.scroll.layout(wrapped.length, layout.pageLines);
    for (let index = firstLine; index < Math.min(wrapped.length, firstLine + layout.drawnLines); index++) {
      const y = bodyTop + (index - firstLine) * step;
      image.drawText(font, lineLeft(font, wrapped[index]!, layout.textX, layout.textWidth), y, wrapped[index]!, 230);
    }

    if (wrapped.length > layout.pageLines) {
      const track = layout.scrollbar;
      const thumbHeight = Math.max(8, Math.round(track.height * layout.pageLines / wrapped.length));
      const thumbY = track.y + Math.round((track.height - thumbHeight) * firstLine / (wrapped.length - layout.pageLines));
      image.fillRect(track.x, track.y, track.width, track.height, 45);
      image.fillRect(track.x, thumbY, track.width, thumbHeight, 140);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "scroll-up" || event.type === "scroll-down") {
      this.scroll.scroll(event.type === "scroll-up" ? -3 : 3);
      ctx.actions.requestRender();
      return;
    }
    if (event.type === "click" && this.replay) {
      this.replay.setPaused(this.replay.state === "playing");
      ctx.actions.requestRender();
      return;
    }
    if (event.type === "click" && this.languageProblem && this.capture?.leaveProblem) {
      this.capture.leaveProblem();
      return;
    }
    if (event.type === "click" && this.capture) {
      if (this.listening && !this.stopped) this.stopListening();
      else this.startListening();
      ctx.actions.requestRender();
      return;
    }
    if (event.type === "double-click") {
      ctx.stack.pop();
    }
  }

  onRemoved(): void {
    this.meter.stop();
    this.unsubscribeReplay?.();
    this.unsubscribeReplay = null;
    this.unsubscribePause?.();
    this.unsubscribePause = null;
    this.unsubscribeTranscript?.();
    this.unsubscribeTranscript = null;
    this.unsubscribeStatus?.();
    this.unsubscribeStatus = null;
  }

  saveTranscript(): void {
    const text = this.transcript.text.trim();
    if (!text) {
      this.saveNotice = "Nothing to save yet.";
      return;
    }
    const filename = `transcript-${this.stamp}.txt`;
    const path = writeTextToDownloads(filename, `${text}\n`);
    this.saveNotice = path ? `Saved ${filename}` : "Save failed (check file access).";
  }
}

export function transcriptTimestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}
