import { GrayImage } from "../../graphics/image";
import { lineLeft } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { lineStep } from "../../ui/metrics";
import { MicLevelMeter, paintListeningHeader, RECORDING_FAILED_NOTICE } from "../../ui/listening-header";
import { writeTextToDownloads } from "../../native/file-access";
import { type Transcription } from "../../native/cloud-stt-provider";
import { voiceControlBridge } from "../../native/voice-control";
import { Layer, type LayerContext, type TranscriptionChoice } from "../../ui/layers";
import { type InputEvent } from "../../ui/gestures";
import { detectLanguage } from "../../native/phone-languages";
import { listeningStatus } from "../../speech/engine";
import { languageByScript } from "../../speech/languages";
import { type LlmStreamHandle } from "../../assistant/llm-protocol";
import { TranscriptScroll, transcriptLayout, wrapTranscribeText } from "../transcribe/transcript-model";
import { TranslationModel, type Route, type TranslationJob, type TranslationLine } from "./translation-model";
import { translatorFailed, translatorsFor, type Translator } from "./translators";
import { directionLabel, spokenPairs, translateShowOriginalSetting, type Direction } from "./translate-settings";

const NO_TRANSLATOR_NOTICE = "Nothing here can translate this.";
/** Lines a scroll moves by. */
const SCROLL_LINES = 3;
const LINE_GAP = 2;
/** Between one thing said and the next. */
const BLOCK_GAP = 6;
const TEXT_GRAY = 230;
const SCROLLBAR_TRACK_GRAY = 45;
const SCROLLBAR_THUMB_GRAY = 140;
const SCROLLBAR_MIN_THUMB = 8;

/** Whether two captures hear the same: what was said in one can go on in the other. */
function isAlike(a: Transcription, b: Transcription | null | undefined): boolean {
  return a.provider === b?.provider && a.language === b.language;
}

export type TranslateControls = {
  /** Translate the other way around, or both ways (a tap). */
  nextDirection: () => void;
  /** A translator may have become available. */
  translatorsChanged: () => void;
};

/**
 * Live translation view. Continuous mic capture is owned by the app wrapper
 * (createTranslateAppWindow); this layer feeds speech to a translator
 * (translators.ts) one block at a time (provisionally while a block is still
 * being spoken), shows the translation as it streams in, large, under what was
 * said, and saves the session to Downloads from the app menu. In a
 * conversation, what is said in either language is put into the other; a tap
 * changes direction.
 */
export class TranslateLayer implements Layer {
  private status = "Starting microphone...";
  private listening = false;
  private detail = "";
  private saveNotice = "";
  private translationError = "";
  // Why the app can't run (nothing hears or translates the languages); shown in
  // place of the transcript.
  private problem: string | null = null;
  private direction: Direction = "both";
  // The languages spoken in that direction, each with what it is translated into.
  private routes: readonly Route[] = [];
  // While the capture changes with the direction, what still comes from the
  // one before: its routes, and what it transcribes with.
  private leaving: { routes: readonly Route[]; transcription: Transcription | null } | null = null;
  /** What the capture was asked to listen for (TranscriptionChoice.language). */
  private language = "";
  private readonly model = new TranslationModel((text, language) => this.route(text, language));
  private readonly scroll = new TranscriptScroll();
  private readonly meter = new MicLevelMeter();
  // The request in flight (the model tracks which job it is).
  private activeHandle: LlmStreamHandle | null = null;
  private requestRender: () => void = () => {};
  private removed = false;
  private unsubscribeTranscript: (() => void) | null = null;
  private unsubscribeStatus: (() => void) | null = null;

  /** `stamp` names the saved transcript. */
  constructor(private readonly stamp: string, private readonly controls: TranslateControls) {}

  private readonly onTranslatorsChanged = () => {
    if (this.removed) return;
    this.controls.translatorsChanged();
    this.pump();
  };

  /** Which way something said goes: by the language it was heard as, else by its letters, else by what the phone makes of it. */
  private route(text: string, language?: string): Route {
    const pairs = this.leaving?.routes ?? this.routes;
    if (pairs.length < 2) return pairs[0]!;
    const languages = pairs.map(({ from }) => from);
    const spoken = language ?? languageByScript(text, languages) ?? detectLanguage(text, languages);
    return pairs.find(({ from }) => from === spoken) ?? pairs[0]!;
  }

  /** `isVisible` says whether the window is on screen (the level meter repaints only then). */
  start(requestRender: () => void, isVisible: () => boolean): void {
    this.requestRender = requestRender;
    this.meter.start(requestRender, isVisible);
    this.unsubscribeTranscript = voiceControlBridge.onTranscript((event) => {
      this.checkLeaving();
      if (this.model.accept(event, this.leaving !== null)) this.cancelRequest();
      this.pump();
      requestRender();
    });
    this.unsubscribeStatus = voiceControlBridge.onStatus((state) => {
      this.status = state.status;
      this.listening = state.listening;
      this.detail = state.detail;
      this.saveNotice = "";
      requestRender();
    });
  }

  /** Translate in a direction from here on, listening with `engine`, or show why that can't be done. */
  setDirection(direction: Direction, engine: TranscriptionChoice | null, problem: string | null): void {
    const running = this.checkLeaving();
    // The capture is about to be replaced: what is being said ends here, in
    // the direction it was said in. Its last words may still come.
    if (this.routes.length && (!engine || !isAlike(engine, running))) {
      this.leaving ??= { routes: this.routes, transcription: running };
      if (this.model.endBlock()) this.cancelRequest();
    }
    this.routes = spokenPairs(direction);
    this.direction = direction;
    this.problem = problem;
    this.translationError = "";
    this.saveNotice = "";
    this.pump();
    this.requestRender();
  }

  /** Forget the capture before once another transcribes (none does while it drains). Returns what does. */
  private checkLeaving(): Transcription | null {
    const running = voiceControlBridge.transcription;
    if (running && !isAlike(running, this.leaving?.transcription)) this.leaving = null;
    return running;
  }

  /** The request in flight translates text the transcript has replaced. */
  private cancelRequest(): void {
    this.activeHandle?.cancel();
    this.activeHandle = null;
  }

  setLanguage(language: string): void {
    this.language = language;
  }

  /** Say something in the header until the next change. */
  setNotice(notice: string): void {
    this.saveNotice = notice;
    this.requestRender();
  }

  paint(ctx: LayerContext): GrayImage {
    const font = getDefaultSmallFont();
    const viewport = ctx.stack.getBaseSize();
    const image = new GrayImage(viewport.width, viewport.height, 0);
    const translationFont = getDefaultLargeFont();
    const direction = directionLabel(this.direction);

    const status = this.problem
      ? direction
      : voiceControlBridge.recordingFailed ? RECORDING_FAILED_NOTICE
      : this.translationError || listeningStatus(this.status, direction, this.language, voiceControlBridge.transcription);
    const meter = this.listening && !this.problem ? this.meter : null;
    const bodyTop = paintListeningHeader(
      image, font, "Translate", this.saveNotice || status, meter, viewport.padding, voiceControlBridge.recording,
    );
    const step = (line: TranslationLine) => lineStep(line.original ? font : translationFont) + LINE_GAP;
    const layout = transcriptLayout(viewport, bodyTop, font.lineHeight, lineStep(font) + LINE_GAP);
    const maxWidth = layout.textWidth;

    const measure = { original: (line: string) => font.measureText(line), translation: (line: string) => translationFont.measureText(line) };
    let lines = this.problem ? [] : this.model.lines(measure, maxWidth, translateShowOriginalSetting.get());
    if (!lines.length) {
      const text = this.problem ?? (this.listening ? "Listening..." : this.detail);
      lines = wrapTranscribeText(measure.original, text, maxWidth).map((line) => ({ text: line, gray: TEXT_GRAY, original: true, firstOfBlock: false }));
    }

    // The last page: as many lines from the end as fit.
    let pageLines = 0;
    for (let height = 0; pageLines < lines.length; pageLines++) {
      const line = lines[lines.length - 1 - pageLines]!;
      height += step(line);
      if (height - LINE_GAP > layout.scrollbar.height && pageLines) break;
      if (line.firstOfBlock) height += BLOCK_GAP;
    }
    const firstLine = this.scroll.layout(lines.length, pageLines);
    let y = bodyTop;
    for (const [index, line] of lines.slice(firstLine).entries()) {
      if (index && line.firstOfBlock) y += BLOCK_GAP;
      const lineFont = line.original ? font : translationFont;
      if (y + lineFont.lineHeight > viewport.height) break;
      image.drawText(lineFont, lineLeft(lineFont, line.text, layout.textX, maxWidth), y, line.text, line.gray);
      y += step(line);
    }

    if (lines.length > pageLines) {
      const track = layout.scrollbar;
      const thumbHeight = Math.max(SCROLLBAR_MIN_THUMB, Math.round(track.height * pageLines / lines.length));
      const thumbY = track.y + Math.round((track.height - thumbHeight) * firstLine / (lines.length - pageLines));
      image.fillRect(track.x, track.y, track.width, track.height, SCROLLBAR_TRACK_GRAY);
      image.fillRect(track.x, thumbY, track.width, thumbHeight, SCROLLBAR_THUMB_GRAY);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "scroll-up" || event.type === "scroll-down") {
      this.scroll.scroll(event.type === "scroll-up" ? -SCROLL_LINES : SCROLL_LINES);
      ctx.actions.requestRender();
      return;
    }
    if (event.type === "click") {
      this.controls.nextDirection();
      return;
    }
    if (event.type === "double-click") {
      ctx.stack.pop();
    }
  }

  onRemoved(): void {
    this.removed = true;
    this.meter.stop();
    this.activeHandle?.cancel();
    this.activeHandle = null;
    this.unsubscribeTranscript?.();
    this.unsubscribeTranscript = null;
    this.unsubscribeStatus?.();
    this.unsubscribeStatus = null;
  }

  saveTranscript(): void {
    const text = this.model.savedText().trim();
    if (!text) {
      this.saveNotice = "Nothing to save yet.";
      return;
    }
    const filename = `translation-${this.stamp}.txt`;
    const path = writeTextToDownloads(filename, `${text}\n`);
    this.saveNotice = path ? `Saved ${filename}` : "Save failed (check file access).";
  }

  /**
   * Start the next translation request (a final block, else the live block's
   * provisional one), unless one is in flight.
   */
  private pump(): void {
    if (this.removed) return;
    const translators = ({ from, to }: Route) => translatorsFor(from, to, this.onTranslatorsChanged);
    // Provisional text only goes to what can be asked freely; without any translator, the job fails with the reason.
    const job = this.model.nextJob((segment) => {
      if (segment.final) return true;
      const [first] = translators(segment.route);
      return Boolean(first && !first.metered);
    });
    if (job) this.translate(job, translators(job.segment.route));
  }

  /** Ask the first translator, and the ones after it when it fails. */
  private translate(job: TranslationJob, [translator, ...others]: Translator[]): void {
    if (!translator) {
      this.settle(job, () => {
        this.model.fail(job);
        this.translationError ||= NO_TRANSLATOR_NOTICE;
      });
      return;
    }
    let settled = false;
    const handle = translator.translate({
      speech: job.source,
      context: job.context,
      onProgress: (textSoFar) => {
        if (this.model.progress(job, textSoFar)) this.requestRender();
      },
      onDone: (translation) => {
        settled = true;
        this.settle(job, () => {
          this.model.complete(job, translation);
          this.translationError = "";
        });
      },
      onError: (message, declined) => {
        settled = true;
        if (!this.model.isActive(job)) return;
        if (!declined) translatorFailed(translator);
        this.translationError = `Translation failed: ${message}`;
        this.translate(job, others);
      },
    });
    // One that fails synchronously has already handed over.
    if (!settled && this.model.isActive(job)) this.activeHandle = handle;
  }

  private settle(job: TranslationJob, apply: () => void): void {
    if (!this.model.isActive(job)) return;
    this.activeHandle = null;
    apply();
    this.pump();
    this.requestRender();
  }
}
