import { getStringSetting, setStringSetting } from "../../native/settings-store";
import type { IconSource } from "../launcher/launcher-icons";

export type ShortcutApp = IconSource & { label: string };

export const SHORTCUT_COUNT = 5;
const DEFAULT_SHORTCUTS: readonly string[] = ["terminal", "spotify", "navigate", "notifications", "timer"];
const EMPTY = "none";

let listApps: () => readonly ShortcutApp[] = () => [];
let openEditor: () => void = () => {};
/** The apps a shortcut can open, and how to open the Glanceboard app itself (index.ts, at startup). */
export function connectShortcuts(options: { listApps: () => readonly ShortcutApp[]; openEditor: () => void }): void {
  listApps = options.listApps;
  openEditor = options.openEditor;
}

/** Open the app that edits the look-up screen, from Settings. */
export function openGlanceboardApp(): void {
  openEditor();
}

export function shortcutApps(): readonly ShortcutApp[] {
  return listApps();
}

const storageKey = (index: number): string => `glanceboard.shortcut.${index}`;

/** The app in each place, null for an empty one or an app that is gone. */
export function getShortcuts(): (ShortcutApp | null)[] {
  const apps = new Map(listApps().map((app) => [app.appId, app]));
  return Array.from({ length: SHORTCUT_COUNT }, (_, index) =>
    apps.get(getStringSetting(storageKey(index), DEFAULT_SHORTCUTS[index] ?? EMPTY)) ?? null);
}

/** Put an app in a place, or empty it. An app already in another place changes places with it. */
export function setShortcut(index: number, appId: string | null): void {
  const current = getShortcuts();
  const other = appId === null ? -1 : current.findIndex((app) => app?.appId === appId);
  if (other >= 0 && other !== index) setStringSetting(storageKey(other), current[index]?.appId ?? EMPTY);
  setStringSetting(storageKey(index), appId ?? EMPTY);
}
