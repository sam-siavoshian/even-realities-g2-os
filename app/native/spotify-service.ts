import type { GrayImage } from "../graphics/image";
import { onSettingsStoreChanged } from "./settings-store";
import {
  readSpotifyAccount,
  saveSpotifyAccount,
  signInToSpotify,
  SPOTIFY_ACCOUNT_KEY,
  SPOTIFY_CLIENT_ID_KEY,
  SpotifySession,
  type SpotifyAccount,
  type WebSignIn,
} from "./spotify-auth";
import { SpotifyLibrary } from "./spotify-library";
import { errorMessage, SpotifyPlayer } from "./spotify-player";
import { SpotifyClient, type SpotifyFetch, type SpotifyPlayRequest, type SpotifySearchResults, type SpotifySearchType } from "./spotify-web-api";

/** Search results read to play the best of. */
const MATCHES_READ = 3;
/** Give up on a sign-in nobody finished on the phone. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** Opens the Spotify app on this phone. */
export type SpotifyOpener = {
  /**
   * Resolves to whether Spotify came up. Where only the app in front may open
   * another and Faceclaw isn't, calls `waiting` and opens it once it is.
   */
  open(waiting: () => void): Promise<boolean>;
  /** Stop waiting. */
  cancel(): void;
};

/** Something to play, and what to call it meanwhile. */
export type SpotifyPick = { request: SpotifyPlayRequest; title: string; subtitle: string; shuffle?: boolean };

/** What the platform supplies (spotify.ios.ts, spotify.ts). */
export type SpotifyPlatform = {
  /** Spotify's app id on this platform (SPOTIFY_IOS_BUNDLE_ID / SPOTIFY_ANDROID_PACKAGE). */
  packageName: string;
  fetch: SpotifyFetch;
  webSignIn: WebSignIn;
  download(url: string): Promise<Uint8Array | null>;
  decodeArt(bytes: Uint8Array, maxSize: number): GrayImage | null;
  systemVolume: { get(): number; set(percent: number): void };
  /** Left out where Spotify can't be opened from here. */
  opener?: SpotifyOpener;
};

export type SpotifySignInState =
  | { phase: "idle"; error: string }
  /** The sign-in sheet is open on the phone, or waiting for Faceclaw to come to the foreground. */
  | { phase: "waiting"; error: "" };

/**
 * Spotify for the Music and Spotify apps, the media bridges and the assistant: the
 * account and its sign-in, the Web API client, the player and the library.
 */
export class SpotifyService {
  readonly client: SpotifyClient;
  readonly player: SpotifyPlayer;
  readonly library: SpotifyLibrary;
  private signInState: SpotifySignInState = { phase: "idle", error: "" };
  private readonly listeners = new Set<() => void>();
  private accountKey: string;

  constructor(private readonly platform: SpotifyPlatform) {
    const isSignedIn = () => readSpotifyAccount() !== null;
    this.client = new SpotifyClient(platform.fetch, new SpotifySession(platform.fetch));
    this.player = new SpotifyPlayer({
      client: this.client,
      packageName: platform.packageName,
      isSignedIn,
      download: (url) => platform.download(url),
      decodeArt: (bytes, maxSize) => platform.decodeArt(bytes, maxSize),
      systemVolume: platform.systemVolume,
    });
    this.library = new SpotifyLibrary({
      client: this.client,
      packageName: platform.packageName,
      player: this.player,
      isSignedIn,
      userId: () => readSpotifyAccount()?.userId ?? "",
    });
    this.accountKey = accountIdentity(readSpotifyAccount());
    onSettingsStoreChanged((key) => {
      if (key !== SPOTIFY_ACCOUNT_KEY && key !== SPOTIFY_CLIENT_ID_KEY) return;
      // Token refreshes rewrite the account too; only a different sign-in resets the player.
      const identity = accountIdentity(readSpotifyAccount());
      if (identity !== this.accountKey) {
        this.accountKey = identity;
        this.player.accountChanged();
      }
      this.emit();
    });
  }

  /** Opens Spotify on this phone; null where that can't be done. */
  get opener(): SpotifyOpener | null {
    return this.platform.opener ?? null;
  }

  account(): SpotifyAccount | null {
    return readSpotifyAccount();
  }

  signInStatus(): SpotifySignInState {
    return this.signInState;
  }

  /** Repaint hook for the sign-in menu: account or sign-in progress changed. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Open Spotify's sign-in page on the phone (it waits for Faceclaw to be in
   * the foreground); the outcome lands in signInStatus().
   */
  async signIn(): Promise<void> {
    if (this.signInState.phase === "waiting") return;
    this.signInState = { phase: "waiting", error: "" };
    this.emit();
    const timer = setTimeout(() => this.platform.webSignIn.cancel(), SIGN_IN_TIMEOUT_MS);
    try {
      await signInToSpotify(this.platform.fetch, this.platform.webSignIn);
      this.signInState = { phase: "idle", error: "" };
    } catch (error) {
      const message = errorMessage(error);
      this.signInState = { phase: "idle", error: message === "cancelled" ? "" : message };
    } finally {
      clearTimeout(timer);
      this.emit();
    }
  }

  cancelSignIn(): void {
    this.platform.webSignIn.cancel();
  }

  signOut(): void {
    saveSpotifyAccount(null);
    this.signInState = { phase: "idle", error: "" };
    this.emit();
  }

  /**
   * Search Spotify and play the best match: a track, or the album, artist or
   * playlist when the request names that kind. Resolves to what started, or
   * rejects with why not.
   */
  async playSearch(query: string, kind: SpotifySearchType = "track"): Promise<string> {
    if (!readSpotifyAccount()) throw new Error("Not signed in to Spotify. Open Spotify on the glasses to sign in.");
    const pick = bestMatch(await this.client.search(query, [kind], MATCHES_READ), kind);
    if (!pick) throw notFound(query, kind);
    if (!(await this.player.startPlayback(pick.request))) {
      throw new Error(this.player.snapshot().notice || "Spotify didn't start playback.");
    }
    const by = pick.subtitle ? ` by ${pick.subtitle}` : "";
    return kind === "album" || kind === "playlist" ? `the ${kind} ${pick.title}${by}` : `${pick.title}${by}`;
  }

  /** What someone asking to hear `query` means: with no kind said, the artist of that name, else the best matching song. */
  async findPick(query: string, kind: SpotifySearchType | null): Promise<SpotifyPick> {
    const results = await this.client.search(query, kind ? [kind] : ["track", "artist"], MATCHES_READ);
    const named = kind === null && results.artists[0]?.name.toLowerCase() === query.toLowerCase();
    const pick = bestMatch(results, kind ?? (named ? "artist" : "track"));
    if (!pick) throw notFound(query, kind ?? "song");
    return pick;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

function notFound(query: string, kind: string): Error {
  return new Error(`Spotify found no ${kind} matching "${query}".`);
}

function bestMatch(results: SpotifySearchResults, kind: SpotifySearchType): SpotifyPick | null {
  const track = results.tracks[0], album = results.albums[0], artist = results.artists[0], playlist = results.playlists[0];
  switch (kind) {
    case "track":
      return track ? { request: { uris: [track.uri] }, title: track.name, subtitle: track.artists } : null;
    case "album":
      return album ? { request: { contextUri: album.uri }, title: album.name, subtitle: album.artists } : null;
    case "artist":
      return artist ? { request: { contextUri: artist.uri }, title: artist.name, subtitle: "" } : null;
    case "playlist":
      return playlist ? { request: { contextUri: playlist.uri }, title: playlist.name, subtitle: "" } : null;
  }
}

function accountIdentity(account: SpotifyAccount | null): string {
  return account ? `${account.clientId}/${account.userId}` : "";
}
