import { GrayImage } from "../../graphics/image";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { errorMessage } from "../../native/spotify-player";
import type { SpotifyService } from "../../native/spotify-service";
import { ConfigSettingString } from "../../ui/dashboard-settings";
import { GESTURE_CLICK, GESTURE_DOUBLE_CLICK, gestureHints, type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerActions, type LayerContext, type PaintBelow } from "../../ui/layers";
import { lineStep } from "../../ui/metrics";
import { SpotifyListLayer, type SpotifyListSource, type SpotifyRow } from "./list-layer";
import type { SpotifyPages } from "./pages";
import { drawIcon } from "./tinted-icon";

const RESULTS_PER_KIND = 5;
const ICON_SIZE = 48;
const GAP = 12;
const STATUS_VALUE = 150;
const QUERY_VALUE = 255;
const HINT_VALUE = 110;
const QUERY_MAX_LINES = 3;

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
 * Search Spotify by typing on the phone, which opens for it at once. What it
 * finds becomes a list with a way to search again at its end.
 */
export class SpotifySearchLayer implements Layer {
  private phase: "idle" | "searching" | "results" = "idle";
  private query = "";
  private error = "";
  private results: SpotifyRow[] = [];
  private list: SpotifyListLayer | null = null;
  /** Only the latest search's answer counts. */
  private searchSerial = 0;
  private typing = false;

  constructor(
    private readonly service: SpotifyService,
    private readonly pages: SpotifyPages,
    private readonly actions: LayerActions,
  ) {}

  onRemoved(): void {
    this.closeEditor();
    this.searchSerial++;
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
    const isSearching = this.phase === "searching";
    const lines = isSearching ? wrapText(medium, this.query, textWidth).slice(0, QUERY_MAX_LINES) : [];
    const status = isSearching ? "Searching..." : "Type on your phone.";
    const hintY = height - padding.bottom - small.lineHeight;
    const contentHeight = ICON_SIZE + GAP + lineStep(small) + lines.length * lineStep(medium);
    let y = padding.top + Math.max(0, Math.round((hintY - padding.top - contentHeight) / 2));
    const center = (textWide: number) => Math.round((width - textWide) / 2);
    drawIcon(image, isSearching ? "search" : "type", ICON_SIZE, center(ICON_SIZE), y, QUERY_VALUE);
    y += ICON_SIZE + GAP;
    const statusLine = truncateText(small, status, textWidth);
    image.drawText(small, center(small.measureText(statusLine)), y, statusLine, STATUS_VALUE);
    y += lineStep(small);
    for (const line of lines) {
      image.drawText(medium, center(medium.measureText(line)), y, line, QUERY_VALUE);
      y += lineStep(medium);
    }
    const hint = gestureHints([...(isSearching ? [] : [[GESTURE_CLICK, "type on phone"] as [string, string]]), [GESTURE_DOUBLE_CLICK, "back"]]);
    image.drawText(small, center(small.measureText(hint)), hintY, hint, HINT_VALUE);
    return image;
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    if (this.phase === "results" && this.list) {
      await this.list.handleInput(event, ctx);
      return;
    }
    if (event.type === "double-click") {
      this.searchSerial++;
      // Changing one's mind about searching again keeps the results.
      if (this.list) this.phase = "results";
      else ctx.stack.pop();
    } else if (event.type === "click" && this.phase === "idle") {
      this.type();
    }
  }

  /** Open the search field on the phone. */
  type(): void {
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
    const query = text.trim();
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
      { key: "type", title: "Search again", icon: "type", onSelect: () => this.type() },
    ];
    return { title, empty: "", rows: () => rows, error: () => "", load: () => {} };
  }
}
