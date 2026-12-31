import type { AndroidNotification } from "../native/notification-types";

/**
 * What kind of notification one is, and which belong together. Categories are
 * ANCS CategoryIDs as text on iPhone (see app/g2/ancs-client.ts) and
 * Notification.CATEGORY_* on Android.
 */
const ANCS_INCOMING_CALL = "1";
const MISSED_CALL_CATEGORIES: ReadonlySet<string> = new Set(["2", "missed_call"]);

/** Categories whose title names a person or a chat: calls, voicemail, social, email, business; Android's messages. */
const CHAT_CATEGORIES: ReadonlySet<string> = new Set([ANCS_INCOMING_CALL, "2", "3", "4", "6", "9",
  "call", "missed_call", "msg", "email", "social"]);

/** Chat apps whose title names the chat, whatever category they come in (lower case). */
const CHAT_APPS: ReadonlySet<string> = new Set([
  "com.apple.mobilesms", "net.whatsapp.whatsapp", "ph.telegra.telegraph", "com.facebook.messenger",
  "com.burbn.instagram", "com.hammerandchisel.discord", "com.tinyspeck.chatlyio", "org.whispersystems.signal",
]);

/** Names of the iPhone's own calling apps, for a call that arrives before the iPhone has said them. */
const CALL_APP_NAMES: Readonly<Record<string, string>> = {
  "com.apple.mobilephone": "Phone",
  "com.apple.facetime": "FaceTime",
};

/** A call ringing now. Android's "call" category also covers calls in progress, so those stay ordinary pages. */
export function isRingingCall(notification: AndroidNotification): boolean {
  return notification.category === ANCS_INCOMING_CALL;
}

/** One that only goes into the list: it neither pops up nor wakes the display. */
export function isQuietNotification(notification: AndroidNotification): boolean {
  return MISSED_CALL_CATEGORIES.has(notification.category);
}

export function callAppName(notification: AndroidNotification): string {
  return CALL_APP_NAMES[notification.packageName.toLowerCase()] ?? (notification.appName || notification.packageName);
}

/** Whether its title names who or what chat it is from; otherwise its app stands for all of its notifications. */
export function isFromChat(notification: AndroidNotification): boolean {
  return Boolean(notification.title) && (!notification.category
    || CHAT_CATEGORIES.has(notification.category) || CHAT_APPS.has(notification.packageName.toLowerCase()));
}

/** Notifications with the same ID are shown as one: a chat's, or an app's. */
export function groupIdOf(notification: AndroidNotification): string {
  return isFromChat(notification) ? `${notification.packageName}\n${notification.title}` : notification.packageName;
}

export type NotificationGroup = {
  id: string;
  /** Newest first; never empty. */
  notifications: AndroidNotification[];
};

/** Groups in the order of their newest notification, given notifications newest first. */
export function groupNotifications(notifications: readonly AndroidNotification[]): NotificationGroup[] {
  const groups = new Map<string, NotificationGroup>();
  for (const notification of notifications) {
    const id = groupIdOf(notification);
    const group = groups.get(id);
    if (group) group.notifications.push(notification);
    else groups.set(id, { id, notifications: [notification] });
  }
  return [...groups.values()];
}

/** What a notification says, apart from its title. */
export function notificationBody(notification: AndroidNotification): string {
  return notification.bigText || notification.text || notification.lines.join("\n");
}

export function notificationTitle(notification: AndroidNotification): string {
  return notification.title || notification.text || notification.customText?.join(" ") || notification.summaryText
    || notification.appName || notification.packageName || "(untitled)";
}
