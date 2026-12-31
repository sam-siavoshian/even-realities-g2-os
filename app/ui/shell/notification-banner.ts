import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { GrayImage } from "../../graphics/image";
import { clampLines, lineLeft, truncateText, wrapText } from "../../graphics/textwrap";
import { scaledUi } from "../../graphics/ui-scale";
import { readNotificationIconByKey, type AndroidNotification } from "../../native/notification-icons";
import { NOTIFICATION_ICON_SIZE } from "../../native/notification-types";
import { renderPassAllowsStaleData } from "../../util/render-freshness";
import { notificationBody, notificationTitle } from "../notification-groups";
import { SHELL_OPAQUE_BLACK } from "./geometry";

const BODY_LINES = 3;
/** Of BODY_LINES, those the newest message may take when there is an earlier one to show above it. */
const NEWEST_LINES_OF_SEVERAL = 2;
const PADDING_X = 14;
const PADDING_Y = 10;
const ICON_GAP = 12;
const SOURCE_GAP = 12;
/** The app's name takes at most this much of the title's row; how many are new comes on top. */
const SOURCE_WIDTH_SHARE = 0.35;
const RADIUS = 12;
const BORDER = 110;
const TITLE_GRAY = 255;
const NEWEST_GRAY = 225;
const EARLIER_GRAY = 140;
const SOURCE_GRAY = 140;

/** Reading time: noticing it, and then a character at a time (about 200 words a minute), up to a limit. */
const NOTICE_MS = 2500;
const READ_MS_PER_CHAR = 55;
const MAX_READ_MS = 12_000;
/** About what BODY_LINES hold; the rest isn't there to be read. */
const SHOWN_CHARS = 160;

/** How long a banner with these messages (newest first) takes to read. */
export function bannerReadMs(notifications: readonly AndroidNotification[]): number {
  const shown = notifications.slice(0, BODY_LINES)
    .reduce((chars, notification) => chars + notificationBody(notification).length, notifications[0] ? notificationTitle(notifications[0]).length : 0);
  return Math.min(MAX_READ_MS, NOTICE_MS + READ_MS_PER_CHAR * Math.min(shown, SHOWN_CHARS));
}

/** A new message, or the last few of one chat (newest first): who it is from, large, and its first lines. */
export function drawBanner(notifications: readonly AndroidNotification[], width: number): GrayImage {
  const newest = notifications[0]!;
  const large = getDefaultLargeFont(), medium = getDefaultMediumFont(), small = getDefaultSmallFont();
  const paddingX = scaledUi(PADDING_X), paddingY = scaledUi(PADDING_Y);
  const textX = paddingX + NOTIFICATION_ICON_SIZE + scaledUi(ICON_GAP), textWidth = width - textX - paddingX;
  const lines = bodyLines(notifications, textWidth);
  const headHeight = Math.max(large.lineHeight, NOTIFICATION_ICON_SIZE);
  const image = new GrayImage(width, 2 * paddingY + headHeight + lines.length * medium.lineHeight, 0);
  image.fillRoundedRect(0, 0, width, image.height, SHELL_OPAQUE_BLACK, RADIUS);
  image.drawRoundedRect(0, 0, width, image.height, BORDER, RADIUS);

  const { icon } = readNotificationIconByKey(newest.key, renderPassAllowsStaleData());
  if (icon) image.bitBlt(icon, paddingX, paddingY + ((headHeight - icon.height) >> 1), { transparentZero: true });
  const title = notificationTitle(newest);
  const app = newest.appName === title ? "" : newest.appName;
  const count = notifications.length > 1 ? `${notifications.length} new` : "";
  // A long app name is cut, never the count after it.
  const source = [app && truncateText(small, app, textWidth * SOURCE_WIDTH_SHARE), count].filter(Boolean).join("  ");
  const sourceWidth = Math.ceil(small.measureText(source));
  const titleY = paddingY + ((headHeight - large.lineHeight) >> 1);
  image.drawText(large, textX, titleY, truncateText(large, title, textWidth - (source ? sourceWidth + scaledUi(SOURCE_GAP) : 0)), TITLE_GRAY);
  // On the title's baseline.
  image.drawText(small, width - paddingX - sourceWidth, titleY + large.ascent - small.ascent, source, SOURCE_GRAY);
  lines.forEach(({ text, value }, index) => image.drawText(medium, lineLeft(medium, text, textX, textWidth), paddingY + headHeight + index * medium.lineHeight, text, value));
  return image;
}

/** The newest message, with what fits of the ones before it above, as in the chat itself. */
function bodyLines(notifications: readonly AndroidNotification[], width: number): { text: string; value: number }[] {
  const font = getDefaultMediumFont();
  const earlier = notifications.slice(1).map(oneLine).filter(Boolean);
  const body = oneLine(notifications[0]!);
  const newest = body ? clampLines(font, wrapText(font, body, width), earlier.length ? NEWEST_LINES_OF_SEVERAL : BODY_LINES, width) : [];
  return [
    ...earlier.slice(0, BODY_LINES - newest.length).reverse().map((text) => ({ text: truncateText(font, text, width), value: EARLIER_GRAY })),
    ...newest.map((text) => ({ text, value: NEWEST_GRAY })),
  ];
}

function oneLine(notification: AndroidNotification): string {
  const body = notificationBody(notification).replace(/\s+/g, " ").trim();
  return body === notificationTitle(notification) ? "" : body;
}
