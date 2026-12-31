import type { SpotifyService } from "../../native/spotify-service";
import { spotifyService } from "../../native/spotify";
import { type LayerContext } from "../../ui/layers";
import type { MenuItem } from "../../ui/menu";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow, YieldAtRootLayer } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { WindowMenuLayer } from "../../ui/window-menu";
import { spotifyMenuItem } from "../music/spotify-menu";
import { SpotifyListLayer } from "./list-layer";
import { openMorePage } from "./more-page";
import { NowPlayingLayer } from "./now-playing";
import { menuRow, SpotifyPages } from "./pages";
import { PlayOn } from "./play-on";
import { SpotifySearchLayer } from "./search-layer";
import { SeekModalLayer } from "./seek-modal";
import { isPlayRequest } from "./spoken-request";

export const SPOTIFY_WINDOW_ID = "spotify";
export const SPOTIFY_SURFACE_ID = "window:spotify";

const PROGRESS_INTERVAL_MS = 1_000;
/** A pick Spotify hasn't reported by now was the song already playing. */
const STARTING_MAX_MS = 4_000;

/** Spotify's own app: what is playing, the library, search, the queue and devices, over the Web API. */
export function createSpotifyAppWindow(options: InProcessAppOptions, service: SpotifyService = spotifyService()!): InProcessWindow {
  const player = service.player;
  let unsubscribePlayer: (() => void) | null = null;
  let progressTimer: ReturnType<typeof setInterval> | null = null;
  let startingTimer: ReturnType<typeof setTimeout> | null = null;
  let foreground = false;
  let screenOn = true;
  let accountId = service.account()?.userId;

  const stopProgressTimer = () => {
    if (progressTimer !== null) clearInterval(progressTimer);
    progressTimer = null;
  };
  const stopStartingTimer = () => {
    if (startingTimer !== null) clearTimeout(startingTimer);
    startingTimer = null;
  };

  const playOn = new PlayOn(service, {
    onStarting: (starting, done) => {
      nowPlaying.showStarting(starting, done, () => app.requestRender());
      stopStartingTimer();
      startingTimer = setTimeout(() => {
        startingTimer = null;
        nowPlaying.startingSettled();
        app.requestRender();
      }, STARTING_MAX_MS);
      app.requestRender();
    },
    requestRender: () => app.requestRender(),
  });
  const pages = new SpotifyPages(service, playOn);

  const openSearch = (ctx: LayerContext): SpotifySearchLayer => {
    const layer = new SpotifySearchLayer(service, pages, ctx.actions, (text) => void playOn.playSpoken(ctx, text));
    ctx.stack.push(layer);
    return layer;
  };

  /** What to do with the song playing. */
  const songItems = (): MenuItem[] => {
    const playing = player.currentItem();
    return playing ? [
      menuRow("Jump to", (ctx) => ctx.stack.push(new SeekModalLayer(player))),
      ...pages.itemMenu(playing, true),
    ] : [];
  };

  /** The menu for the song in hand: the selected row's on a list, else the one playing. */
  const menuItems = (): MenuItem[] => {
    const top = app.stack.top;
    const isPage = top instanceof SpotifyListLayer || top instanceof SpotifySearchLayer;
    // None over a panel or a text, which a menu may have led to: menus would pile up.
    if (!isPage && !app.stack.isAtBase() && !(top instanceof WindowMenuLayer)) return [];
    const account = spotifyMenuItem(service, "Account", true);
    if (!service.account()) return [account];
    const row = isPage ? top.selectedRow : null;
    if (row?.item) return pages.itemMenu(row.item, false);
    return [...songItems(), account];
  };

  const nowPlaying = new NowPlayingLayer(service, {
    playPause: (ctx) => playOn.playPause(ctx),
    openMore: (ctx) => openMorePage(ctx, service, {
      search: (moreCtx) => openSearch(moreCtx).listen(),
      library: (moreCtx) => pages.openLibrary(moreCtx),
      queue: (moreCtx) => pages.openQueue(moreCtx),
      devices: (moreCtx) => playOn.openDevices(moreCtx, null),
      song: (moreCtx) => moreCtx.stack.push(new WindowMenuLayer("Spotify", songItems())),
    }),
    leave: () => shell.yieldFocusToSidebar(),
    deviceStart: () => playOn.starter.status(),
    openSetup: (ctx) => ctx.stack.push(new WindowMenuLayer("Spotify", [spotifyMenuItem(service, "Account", true)])),
  });

  /** Follow Spotify only while the wearer can see it: each look costs a request and a repaint. */
  const updateWatching = () => {
    const watching = foreground && screenOn;
    if (!watching) {
      // Leaving is enough to be done with a device that wouldn't start.
      if (!foreground && playOn.starter.status()?.failed) playOn.starter.cancel();
      unsubscribePlayer?.();
      unsubscribePlayer = null;
      stopProgressTimer();
      if (app.stack.top instanceof SpotifySearchLayer) app.stack.top.suspend();
      return;
    }
    if (unsubscribePlayer) return;
    if (service.account()) pages.warm();
    unsubscribePlayer = player.onStateChange((state) => {
      nowPlaying.playerChanged();
      // Kept read, so that Next can name the song it leads to at once.
      player.getQueue();
      // Music that came on another way makes up for a device that wouldn't start.
      if (state.playbackState === "playing" && playOn.starter.status()?.failed) playOn.cancel();
      if (state.playbackState === "playing") progressTimer ??= setInterval(() => app.requestRender(), PROGRESS_INTERVAL_MS);
      else stopProgressTimer();
      app.requestRender();
    });
  };

  const app = createInProcessWindow({
    appId: "spotify",
    windowId: SPOTIFY_WINDOW_ID,
    title: "Spotify",
    iconLetter: "S",
    icon: "spotify",
    closeable: true,
    menuItems,
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(nowPlaying),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    reconfigureSurface: options.reconfigureSurface,
    // Text spoken to the app is something to play ("play ... on Mac mini") or a search.
    receiveTextInput: (text) => {
      if (!service.account()) return;
      const ctx: LayerContext = { stack: app.stack, actions: { ...options.actions, requestRender: app.requestRender } };
      if (isPlayRequest(text)) {
        void playOn.playSpoken(ctx, text);
        return;
      }
      if (!(app.stack.top instanceof SpotifySearchLayer)) app.stack.clearToBase();
      const top = app.stack.top;
      (top instanceof SpotifySearchLayer ? top : openSearch(ctx)).receiveTextInput(text);
    },
    onForegroundChanged: (now) => {
      foreground = now;
      updateWatching();
    },
    setScreenOn: (on) => {
      screenOn = on;
      updateWatching();
    },
    onClosed: () => {
      foreground = false;
      updateWatching();
      stopStartingTimer();
      playOn.cancel();
      unsubscribeService();
      app.stack.clearToBase();
      options.onClosed();
    },
  });

  // Hold to talk, except where a hold has a use already: the menu, and a search that is listening.
  app.window.longPressVoice = () => {
    const top = app.stack.top;
    const isTaken = top instanceof WindowMenuLayer || (top instanceof SpotifySearchLayer && top.isListening);
    return service.account() && !isTaken ? "send" : null;
  };

  const unsubscribeService = service.onChange(() => {
    const nextId = service.account()?.userId;
    if (nextId !== accountId) {
      accountId = nextId;
      pages.forget();
      playOn.cancel();
      app.stack.clearToBase();
      if (nextId && unsubscribePlayer) pages.warm();
    }
    app.requestRender();
  });
  return app;
}
