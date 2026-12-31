import { GrayImage } from "../../graphics/image";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { errorMessage } from "../../native/spotify-player";
import type { SpotifyService } from "../../native/spotify-service";
import { voiceControlBridge } from "../../native/voice-control";
import { ConfigSettingString } from "../../ui/dashboard-settings";
import { GESTURE_CLICK, GESTURE_DOUBLE_CLICK, gestureHints, type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerActions, type LayerContext, type PaintBelow } from "../../ui/layers";
import { lineStep } from "../../ui/metrics";
import { voiceActivity } from "../../ui/shell/voice-activity";
import { SpotifyListLayer, type SpotifyListSource, type SpotifyRow } from "./list-layer";
import type { SpotifyPages } from "./pages";
import { isPlayRequest } from "./spoken-request";
import { drawIcon } from "./tinted-icon";

const MIC_HOLDER = "spotify-search";
const RESULTS_PER_KIND = 5;
const MIC_ICON_SIZE = 48;
const GAP = 12;
const STATUS_VALUE = 150;
const HEARD_VALUE = 255;
const HINT_VALUE = 110;
/** The newest words matter most: this many lines of what was heard are shown, from its end. */
const HEARD_MAX_LINES = 3;

/** What was last typed on the phone, so a mistyped search can be corrected there. */
export const spotifySearchSetting = new ConfigSettingString({
  id: "spotify-search-query",
  label: "Search",
  storageKey: "music.spotify.searchQuery",
  defaultValue: "",
  editorTitle: "Search Spotify",
  glassesEditTitle: "Search Spotify",
  normalize: (value) => (value ?? "").replace(/\s+/g, " ").trim(),
});

/**
 * Search Spotify by voice, listening as soon as it opens, or by typing on the
 * phone. What it finds becomes a list with the two ways to search again at its end.
 */
export class SpotifySearchLayer implements Layer {
  private phase: "idle" | "listening" | "searching" | "results" = "idle";
  private query = "";
  private heard = "";
  private micStatus = "";
  private error = "";
  private results: SpotifyRow[] = [];
  private list: SpotifyListLayer | null = null;
  /** Only the latest search's answer counts. */
  private searchSerial = 0;
  private typing = false;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly service: SpotifyService,
    private readonly pages: SpotifyPages,
    private readonly actions: LayerActions,
    /** Do what was said, when it asks to play something rather than to look for it. */
    private readonly playSpoken: (text: string) => void,
  ) {}

  get isListening(): boolean {
    return this.phase === "listening";
  }

  /** Start listening, for a new search. */
  listen(): void {
    if (this.phase === "listening") return;
    this.closeEditor();
    this.searchSerial++;
    this.phase = "listening";
    this.heard = "";
    this.micStatus = "";
    this.unsubscribe = this.subscribeVoice();
    voiceActivity.setActive(true, MIC_HOLDER);
    void this.actions.startVoiceCapture(true);
    this.actions.requestRender();
  }

  /** The screen went off or another app came up: a microphone left open there would go unnoticed. */
  suspend(): void {
    if (this.phase !== "listening") return;
    this.stopListening();
    this.actions.requestRender();
  }

  onRemoved(): void {
    this.stopListening();
    this.closeEditor();
    this.searchSerial++;
  }

  receiveTextInput(text: string): void {
    this.stopListening();
    void this.search(text);
  }

  get clickOnlyOpens(): boolean {
    return this.phase === "results" && this.list?.clickOnlyOpens === true;
  }

  get selectedRow(): SpotifyRow | null {
    return this.phase === "results" ? this.list?.selectedRow ?? null : null;
  }

  paint(ctx: LayerContext, _paintBelow: PaintBelow): GrayImage {
    if (this.phase === "results" && this.list) return this.list.paint(ctx);
    const small = getDefaultSmallFont();
    const medium = getDefaultMediumFont();
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const textWidth = width - padding.left - padding.right;
    const text = this.phase === "searching" ? this.query : this.heard;
    const lines = text ? wrapText(medium, text, textWidth).slice(-HEARD_MAX_LINES) : [];
    const status = this.phase === "searching" ? "Searching..."
      : this.phase === "listening" ? (this.heard ? "Listening..." : this.micStatus || "Starting microphone...")
        : "Search by voice, or type on your phone.";
    const hintY = height - padding.bottom - small.lineHeight;
    const contentHeight = MIC_ICON_SIZE + GAP + lineStep(small) + lines.length * lineStep(medium);
    let y = padding.top + Math.max(0, Math.round((hintY - padding.top - contentHeight) / 2));
    const center = (textWide: number) => Math.round((width - textWide) / 2);
    drawIcon(image, this.phase === "searching" ? "search" : "mic", MIC_ICON_SIZE, center(MIC_ICON_SIZE), y, HEARD_VALUE);
    y += MIC_ICON_SIZE + GAP;
    const statusLine = truncateText(small, status, textWidth);
    image.drawText(small, center(small.measureText(statusLine)), y, statusLine, STATUS_VALUE);
    y += lineStep(small);
    for (const line of lines) {
      image.drawText(medium, center(medium.measureText(line)), y, line, HEARD_VALUE);
      y += lineStep(medium);
    }
    const click = this.phase === "searching" ? null : this.phase === "idle" ? "speak" : this.heard ? "search" : "type on phone";
    const hint = gestureHints([...(click ? [[GESTURE_CLICK, click] as [string, string]] : []), [GESTURE_DOUBLE_CLICK, "back"]]);
    image.drawText(small, center(small.measureText(hint)), hintY, hint, HINT_VALUE);
    return image;
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    if (this.phase === "results" && this.list) {
      await this.list.handleInput(event, ctx);
      return;
    }
    if (event.type === "double-click") {
      this.stopListening();
      this.searchSerial++;
      // Changing one's mind about searching again keeps the results.
      if (this.list) this.phase = "results";
      else ctx.stack.pop();
    } else if (event.type === "click") {
      if (this.phase === "idle") {
        this.listen();
      } else if (this.phase === "listening") {
        const heard = this.heard;
        this.stopListening();
        if (heard) this.answer(heard);
        else this.type();
      }
    }
  }

  private subscribeVoice(): () => void {
    const subscriptions = [
      voiceControlBridge.onStatus((state) => {
        this.micStatus = state.status;
        this.actions.requestRender();
      }),
      voiceControlBridge.onTranscript((event) => {
        const text = event.text.trim();
        if (!text) return;
        this.heard = text;
        if (event.isFinal) {
          this.stopListening();
          this.answer(text);
        } else {
          this.actions.requestRender();
        }
      }),
    ];
    return () => subscriptions.forEach((unsubscribe) => unsubscribe());
  }

  private stopListening(): void {
    if (this.phase !== "listening") return;
    this.phase = "idle";
    this.unsubscribe?.();
    this.unsubscribe = null;
    void this.actions.stopVoiceCapture();
    voiceActivity.setActive(false, MIC_HOLDER);
  }

  private answer(heard: string): void {
    if (isPlayRequest(heard)) this.playSpoken(heard);
    else void this.search(heard);
  }

  private type(): void {
    this.stopListening();
    this.typing = true;
    void this.actions.startTextSettingsEdit([spotifySearchSetting], "Search Spotify", () => {
      if (!this.typing) return;
      this.typing = false;
      void this.search(spotifySearchSetting.get());
    }, undefined, () => { this.typing = false; });
    this.actions.requestRender();
  }

  private closeEditor(): void {
    if (!this.typing) return;
    this.typing = false;
    void this.actions.endTextSettingEdit();
  }

  private async search(text: string): Promise<void> {
    // Dictation ends a sentence; a search has none.
    const query = text.trim().replace(/[.!?]+$/, "");
    if (!query) return;
    const serial = ++this.searchSerial;
    this.query = query;
    this.error = "";
    this.phase = "searching";
    this.actions.requestRender();
    let rows: SpotifyRow[] = [];
    let error = "";
    try {
      rows = await this.find(query);
    } catch (reason) {
      error = errorMessage(reason);
    }
    if (serial !== this.searchSerial) return;
    this.results = rows;
    this.error = error;
    // A new list, so the selection starts at the best match.
    this.list = new SpotifyListLayer(this.source(), () => this.service.player.snapshot().notice ?? "");
    this.phase = "results";
    this.actions.requestRender();
  }

  private async find(query: string): Promise<SpotifyRow[]> {
    const found = await this.service.client.search(query, ["track", "artist", "album", "playlist"], RESULTS_PER_KIND);
    const page = (mediaId: string, title: string, subtitle: string) =>
      this.pages.libraryRow({ mediaId, title, subtitle, browsable: true, playable: true });
    return [
      ...this.pages.songRows(found.tracks),
      ...found.artists.map((artist) => page(`artist:${artist.id}`, artist.name, "Artist")),
      ...found.albums.map((album) => page(`album:${album.id}`, album.name, `Album, ${album.artists}`)),
      // Spotify lists a playlist's songs only to its owner; any can be played whole.
      ...found.playlists.map((playlist) => this.pages.playableRow(playlist.uri, playlist.name, "Playlist")),
    ];
  }

  private source(): SpotifyListSource {
    const title = this.error || (this.results.length ? this.query : `Nothing found for "${this.query}"`);
    const rows: SpotifyRow[] = [
      ...this.results,
      { key: "speak", title: "Speak again", icon: "mic", onSelect: () => this.listen() },
      { key: "type", title: "Type on phone", icon: "type", onSelect: () => this.type() },
    ];
    return { title, empty: "", rows: () => rows, error: () => "", load: () => {} };
  }
}
