import type { SpotifySearchType } from "../../native/spotify-web-api";
import { comparable } from "./startable-devices";

export type SpokenRequest = {
  /** What to look for; "" to go on with what played last. */
  query: string;
  /** Said as "the album ...", or null. */
  kind: SpotifySearchType | null;
  /** Said as "... on <device>", if a device goes by that name. */
  deviceKey: string | null;
};

export type SpokenDevice = { key: string; names: readonly string[] };

const PLAY = /^(?:please\s+)?play(?:\s+(.+))?$/i;
const KIND = /^(?:(?:the|my)\s+)?(album|artist|playlist)\s+(.+)$/i;
const BY_ARTIST = /^(?:some\s+|the\s+)?(?:songs?|music|something)\s+(?:by|from)\s+(.+)$/i;
/** "Play something" asks for nothing in particular. */
const ANYTHING = /^(?:some\s+|my\s+)?(?:music|something|anything|spotify|songs?)$/i;
const ON_DEVICE = /^on\s+(?:(?:my|the)\s+)?(.+)$/i;
/** Shorter than this, part of a device's name says too little. */
const PART_MIN_LENGTH = 3;

/** Whether the words ask to play something, rather than to search for it. */
export function isPlayRequest(text: string): boolean {
  return PLAY.test(tidy(text));
}

/** "Play Daft Punk on Mac mini", taken apart; null when it doesn't ask to play. */
export function parsePlayRequest(text: string, devices: readonly SpokenDevice[]): SpokenRequest | null {
  const match = PLAY.exec(tidy(text));
  if (!match) return null;
  const { rest, deviceKey } = splitDevice(match[1] ?? "", devices);
  if (!rest || ANYTHING.test(rest)) return { query: "", kind: null, deviceKey };
  const byArtist = BY_ARTIST.exec(rest);
  if (byArtist) return { query: byArtist[1]!, kind: "artist", deviceKey };
  const named = KIND.exec(rest);
  if (named) return { query: named[2]!, kind: named[1]!.toLowerCase() as SpotifySearchType, deviceKey };
  return { query: rest, kind: null, deviceKey };
}

/** Take "on <device>" off the end. "On" is in many a title, so only words that name a device count. */
function splitDevice(text: string, devices: readonly SpokenDevice[]): { rest: string; deviceKey: string | null } {
  const words = text.split(" ");
  for (let from = words.length - 2; from >= 0; from--) {
    const match = ON_DEVICE.exec(words.slice(from).join(" "));
    const deviceKey = match && findDevice(match[1]!, devices);
    if (deviceKey) return { rest: words.slice(0, from).join(" "), deviceKey };
  }
  return { rest: text, deviceKey: null };
}

function findDevice(spoken: string, devices: readonly SpokenDevice[]): string | null {
  const heard = comparable(spoken);
  const goesBy = (test: (name: string) => boolean) => devices.find((device) => device.names.some((name) => test(comparable(name))))?.key;
  return goesBy((name) => name === heard)
    ?? (heard.length >= PART_MIN_LENGTH ? goesBy((name) => name.includes(heard)) : undefined)
    ?? null;
}

function tidy(text: string): string {
  return text.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
}
