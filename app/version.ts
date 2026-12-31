/**
 * What this app calls itself wherever a person reads it. Keep in sync with
 * CFBundleDisplayName (App_Resources/iOS/Info.plist, apple-watch/Faceclaw.xcodeproj),
 * FaceclawAppName.h, AppName.kt and the app_name strings (App_Resources/Android, wear/).
 * Ids, storage keys, wire formats and the firmware's "Faceclaw/<n>" keep the upstream name.
 * FACECLAW_VERSION is the upstream release this is based on.
 */
export const APP_NAME = "SamOS";
export const FACECLAW_VERSION = "0.9.1";
export const USER_AGENT = `${APP_NAME}/${FACECLAW_VERSION}`;
