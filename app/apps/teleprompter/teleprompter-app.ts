import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { truncateText } from "../../graphics/textwrap";
import { scaledUi } from "../../graphics/ui-scale";
import { readTextFile, type DirectoryEntry } from "../../native/file-access";
import { chooseEngine } from "../../speech/engine";
import { voiceProviderSetting } from "../../ui/dashboard-settings";
import { type InputEvent } from "../../ui/gestures";
import { type ContinuousCaptureOptions, type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { LIST_ROW_TEXT_INSET } from "../../ui/metrics";
import {
  createInProcessWindow,
  YieldAtRootLayer,
  type InProcessAppOptions,
  type InProcessWindow,
} from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { FileBrowserLayer } from "../files/file-browser";
import { AgentScripts, plainText } from "./agent-scripts";
import { TeleprompterReaderLayer } from "./reader";
import { readingTimeLabel } from "./reading-time";
import { addRecentFile, clearRecentFiles, getRecentFiles, removeRecentFile } from "./recent-files";
import { scriptLanguage } from "./script-language";
import { placeOf, resumePosition, savePlace } from "./script-places";
import { ScriptSync, scriptComputers } from "./script-sync";
import { tokenizeScript } from "./script-tracker";
import { scrollSpeed } from "./teleprompter-settings";

export const TELEPROMPTER_WINDOW_ID = "teleprompter";
export const TELEPROMPTER_SURFACE_ID = "window:teleprompter";

const SCRIPT_FILE = /\.(txt|md|markdown|text|log)$/i;

const LIST_WIDTH = 460;
const DETAIL_GAP = 12;
const TITLE_VALUE = 200;
const SELECTED_VALUE = 255;
const DETAIL_VALUE = 90;
/** How soon the scripts start and stop being fetched as the display comes on and goes off. */
const SYNC_CHECK_MS = 2_000;
/** A list that isn't being used stops fetching after this long: a display may stay on for hours. */
const SYNC_FOR_MS = 10 * 60_000;

export type TeleprompterAppOptions = InProcessAppOptions & {
  /** Hold continuous mic capture while a script follows the voice. */
  startContinuousVoiceCapture: (capture?: ContinuousCaptureOptions) => void;
  stopContinuousVoiceCapture: () => void;
  appendLog: (message: string) => void;
};

/** A script in the list, from an agent or from the phone's files. */
type Script = {
  title: string;
  /** What its place is remembered by. */
  key: string;
  /** Unknown for a file that hasn't been opened since places kept it. */
  words: number | null;
  sinceMs: number;
  read: () => string | null;
  /** It is being read now. */
  opened: () => void;
  /** It couldn't be read. */
  forget: () => void;
};

/**
 * The Teleprompter: the scripts agents put on the user's computers and the
 * phone files opened before, newest first, and the reader over them
 * (TeleprompterReaderLayer), which gets the whole panel.
 */
export function createTeleprompterAppWindow(options: TeleprompterAppOptions): InProcessWindow {
  const agentScripts = new AgentScripts();
  const sync = new ScriptSync(agentScripts, () => {
    refreshHome();
    created.requestRender();
  }, options.appendLog);
  let syncTimer: ReturnType<typeof setInterval> | null = null;
  /** When the list was last come to or used. */
  let usedMs = 0;
  /** The scripts of the rows, to keep the selection on its script as others arrive. */
  let rows: Script[] = [];

  /** The script being read, also under the context menu. */
  let openReader: TeleprompterReaderLayer | null = null;

  /** The list, which every gesture made on it keeps up to date. */
  class ScriptList extends MenuLayer {
    override handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
      listUsed();
      return super.handleInput(event, ctx);
    }
  }
  const home = new ScriptList("Teleprompter", [], {
    page: true,
    width: scaledUi(LIST_WIDTH),
    footer: () => (sync.offline ? "Offline" : ""),
  });

  const topLayer = (): Layer => {
    let top: Layer = home;
    created.stack.topMatches((layer) => {
      top = layer;
      return true;
    });
    return top;
  };

  function listScripts(): Script[] {
    const fromAgents = agentScripts.list().map(({ title, sum, words, modifiedMs }): Script => ({
      title, key: `agent:${title}`, words, sinceMs: modifiedMs, read: () => agentScripts.read(sum), opened: () => {}, forget: () => {},
    }));
    const fromPhone = getRecentFiles().map(({ path, name, openedMs }): Script => ({
      title: fileTitle(path, name), key: `file:${path}`, words: placeOf(`file:${path}`)?.words ?? null, sinceMs: openedMs,
      read: () => {
        const text = readTextFile(path);
        return text === null ? null : plainText(text);
      },
      opened: () => addRecentFile(path, name),
      forget: () => removeRecentFile(path),
    }));
    return [...fromAgents, ...fromPhone].sort((a, b) => b.sinceMs - a.sinceMs);
  }

  /** A file's name without its extension; all of it, and its folder's, where that would leave two the same. */
  function fileTitle(path: string, name: string): string {
    const title = name.replace(SCRIPT_FILE, "");
    const same = getRecentFiles().filter((file) => file.name.replace(SCRIPT_FILE, "") === title);
    return same.length < 2 ? title : path.split("/").slice(-2).join("/");
  }

  /** How far it was read, else how long it takes. */
  function detail(script: Script): string {
    if (!script.words) return "";
    const position = resumePosition(script.key, script.words);
    return position > 0 ? `${Math.round((100 * position) / script.words)}%` : readingTimeLabel(script.words, scrollSpeed());
  }

  function scriptItem(script: Script): MenuItem {
    const info = detail(script);
    return {
      label: script.title,
      onSelect: (ctx) => openScript(ctx, script),
      render: ({ image, x, y, width, selected, text }) => {
        const font = getDefaultSmallFont();
        const infoWidth = font.measureText(info);
        image.drawText(font, x, y + LIST_ROW_TEXT_INSET, truncateText(font, text, width - infoWidth - DETAIL_GAP), selected ? SELECTED_VALUE : TITLE_VALUE);
        image.drawText(font, x + width - infoWidth, y + LIST_ROW_TEXT_INSET, info, DETAIL_VALUE);
      },
    };
  }

  function refreshHome(): void {
    const selected = home.selectedIndex === null ? undefined : rows[home.selectedIndex];
    const onOpenFile = rows.length > 0 && home.selectedIndex === rows.length;
    rows = listScripts();
    const items = rows.map(scriptItem);
    if (items.length === 0) {
      const hint = scriptComputers().length > 0 ? "Ask Claude to add a script" : "Add your computer in Terminal to get scripts";
      items.push({ label: hint, disabled: true, onSelect: () => {} });
    }
    items.push({ label: "Open a file", onSelect: openBrowser });
    const kept = selected ? rows.findIndex((script) => script.key === selected.key) : -1;
    home.setItems(items, rows.length === 0 || onOpenFile ? items.length - 1 : Math.max(0, kept));
  }

  function openScript(ctx: LayerContext, script: Script): void {
    const text = script.read();
    if (text === null) {
      script.forget();
      refreshHome();
      options.appendLog("teleprompter: could not read a script");
      shell.showAlert(`Can't read ${script.title}`, "Teleprompter");
      return;
    }
    script.opened();
    const tokenized = tokenizeScript(text);
    const reader = new TeleprompterReaderLayer(tokenized, resumePosition(script.key, tokenized.words.length), {
      requestRender: () => created.requestRender(),
      startCapture: () => options.startContinuousVoiceCapture(captureFor(text)),
      stopCapture: options.stopContinuousVoiceCapture,
      savePlace: (position, count) => savePlace(script.key, { position, words: count }),
      onClosed: () => {
        openReader = null;
        listUsed();
        created.setImmersive(false);
        refreshHome();
      },
    });
    openReader = reader;
    ctx.stack.push(reader);
    created.setImmersive(true);
    syncIfShown();
    reader.start();
  }

  function openBrowser(ctx: LayerContext): void {
    const { stack } = ctx;
    stack.push(new FileBrowserLayer({
      isSupportedFile: (name) => SCRIPT_FILE.test(name),
      onLeave: () => stack.pop(),
      onFilePicked: (entry: DirectoryEntry, pickCtx) => {
        if (!SCRIPT_FILE.test(entry.name)) {
          shell.showAlert("Pick a text file (.txt, .md)", "Teleprompter");
          return;
        }
        pickCtx.stack.pop();
        addRecentFile(entry.path, entry.name);
        refreshHome();
        openScript(pickCtx, rows.find((script) => script.key === `file:${entry.path}`)!);
      },
    }));
  }

  /** Scripts are fetched only while their list is on the glasses. */
  function syncIfShown(): void {
    const shown = syncTimer !== null && shell.isWindowVisible(TELEPROMPTER_WINDOW_ID) && !(topLayer() instanceof TeleprompterReaderLayer);
    if (shown && Date.now() - usedMs < SYNC_FOR_MS) sync.start();
    else sync.stop();
  }

  function listUsed(): void {
    usedMs = Date.now();
    syncIfShown();
  }

  function watchVisibility(foreground: boolean): void {
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = foreground ? setInterval(syncIfShown, SYNC_CHECK_MS) : null;
    listUsed();
  }

  const created = createInProcessWindow({
    appId: "teleprompter",
    windowId: TELEPROMPTER_WINDOW_ID,
    title: "Teleprompter",
    iconLetter: "Tp",
    icon: "scroll-text",
    closeable: true,
    actions: options.actions,
    menuItems: () => {
      const top = topLayer();
      if (top instanceof TeleprompterReaderLayer) return top.menuItems();
      if (top instanceof FileBrowserLayer) return top.buildMenuItems();
      if (top !== home || getRecentFiles().length === 0) return [];
      return [
        {
          label: "Clear opened files",
          onSelect: (ctx) => {
            clearRecentFiles();
            refreshHome();
            ctx.stack.pop();
          },
        },
      ];
    },
    onFocus: (lastInput) => {
      const top = topLayer();
      if (top instanceof FileBrowserLayer) top.onFocus(lastInput);
    },
    onForegroundChanged: (foreground) => {
      if (!foreground) openReader?.pause();
      watchVisibility(foreground);
    },
    setScreenOn: (on) => {
      if (on) listUsed();
      else openReader?.pause();
    },
    keepsScreenOn: () => topLayer() instanceof TeleprompterReaderLayer,
    baseLayer: new YieldAtRootLayer(home),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    reconfigureSurface: options.reconfigureSurface,
    onClosed: () => {
      watchVisibility(false);
      options.onClosed();
    },
  });
  refreshHome();
  return created;
}

/**
 * Which recognizer to follow a script with: the one chosen in Settings, told
 * the script's language where its letters give it away, or a multilingual one
 * where the phone's own wouldn't know them.
 */
function captureFor(text: string): ContinuousCaptureOptions | undefined {
  const language = scriptLanguage(text);
  if (!language) return undefined;
  return { transcription: chooseEngine({ languages: [language], mixed: false }) ?? { provider: voiceProviderSetting.get(), language } };
}
