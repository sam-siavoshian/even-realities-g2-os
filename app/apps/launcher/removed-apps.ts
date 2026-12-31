/**
 * Built-in apps the wearer removed from the launcher. They leave the grid and
 * what mirrors it (the watch remote, the apps.launch tool) until restored from
 * the launcher's menu. Stored as a JSON array of app ids in the settings
 * store, so it persists and its changes broadcast to every isolate.
 */
import { getStringSetting, setStringSetting } from "../../native/settings-store";

export const REMOVED_APPS_STORAGE_KEY = "launcher.removedApps";

/** Malformed stored JSON reads as "none removed". */
export function getRemovedApps(): Set<string> {
  try {
    const parsed = JSON.parse(getStringSetting(REMOVED_APPS_STORAGE_KEY, "[]"));
    return new Set(Array.isArray(parsed) ? parsed.filter((appId) => typeof appId === "string") : []);
  } catch {
    return new Set();
  }
}

export function isAppRemoved(appId: string): boolean {
  return getRemovedApps().has(appId);
}

export function setAppRemoved(appId: string, removed: boolean): void {
  const apps = getRemovedApps();
  if (removed) apps.add(appId);
  else apps.delete(appId);
  setStringSetting(REMOVED_APPS_STORAGE_KEY, JSON.stringify(Array.from(apps)));
}
