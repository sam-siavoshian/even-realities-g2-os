import { clamp } from "~/util/numeric-util";
import { formatRelativeTime } from "~/util/date-util";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../graphics/ui-fonts";
import { clampLines, lineLeft, truncateText, wrapText } from "../graphics/textwrap";
import { scaledUi } from "../graphics/ui-scale";
import { GrayImage, type UiFont } from "../graphics/image";
import { centeredTextY, lineStep } from "./metrics";
import {
  ALL_NOTIFICATIONS,
  clearAllNotifications,
  clearNotifications,
  invokeNotificationAction,
  readActiveNotifications,
  readNotificationCustomView,
  readNotificationIconByKey,
  readNotificationLargeIcon,
  readNotificationPicture,
  type AndroidNotification,
  type AndroidNotificationAction,
  type NotificationImageResult,
} from "../native/notification-icons";
import { shell } from "./shell/shell";
import { NOTIFICATION_ICON_SIZE } from "../native/notification-types";
import { notificationEmptyMessage } from "../native/notification-access";
import { noteStaleDataUsed, renderPassAllowsStaleData } from "../util/render-freshness";
import { buttonRowHeight, drawButtonRow } from "./button-row";
import { type InputEvent } from "./gestures";
import { type Layer, type LayerContext, type PaintBelow } from "./layers";
import { Menu, type MenuBox } from "./menu-core";
import { groupIdOf, groupNotifications, isFromChat, notificationBody, notificationTitle, type NotificationGroup } from "./notification-groups";
import { paddedRect, type Viewport } from "./viewport";

const LIST_TITLE = "Notifications";
const CLEAR_ALL = "Clear all";
/** Between the list's parts: its title row and cards, and from one card to the next. */
const LIST_GAP = 8;
/** The empty-list message stands this far under the title. */
const EMPTY_MESSAGE_GAP = 40;
const ICON_SIZE = NOTIFICATION_ICON_SIZE;
const ICON_TEXT_GAP = 8;
const CARD_PADDING_X = 12;
const CARD_PADDING_Y = 9;
const CARD_ICON_GAP = 12;
const CARD_RADIUS = 10;
/** Lines of the newest message a card shows; its page has the rest. */
const CARD_BODY_LINES = 2;

// A notification's page.
const PAGE_ICON_GAP = 12;
/** Between its title, its text and its buttons. */
const PAGE_GAP = 8;
const PAGE_TITLE_LINES = 2;
/** A long title goes down a size, and then gets this many lines. */
const PAGE_LONG_TITLE_LINES = 4;
/** Between two messages of a group. */
const MESSAGE_GAP = 10;
const PAGE_BUTTON_MAX_WIDTH = 170;

const TITLE_GRAY = 255;
const BODY_GRAY = 225;
const UNSELECTED_BODY_GRAY = 175;
const NOTE_GRAY = 150;
// Right-hand action menu of the detail view.
const DETAIL_MENU_WIDTH = 148;
/** Gap between the content column and the action menu's row boxes. */
const DETAIL_MENU_GAP = 12;
const DETAIL_MENU_ROW_GAP = 3;
/** Row text inset from the row box: horizontal, then vertical. */
const DETAIL_MENU_TEXT_X = 8;
const DETAIL_MENU_TEXT_Y = 4;
/** Gaps below the title's line box and below the icon/app-name header row. */
const DETAIL_HEADER_GAP = 3;
const DETAIL_BODY_GAP = 4;
/** An attached picture with less height than this to fit in (a large UI font) is left out. */
const DETAIL_PICTURE_MIN_HEIGHT = 32;
/** A large icon (sender's avatar, site's logo): in place of the app's icon. */
const LARGE_ICON_SIZE = 32;

/** Icon for a paint pass: allow-stale, reporting staleness to the render loop. */
function iconForNotification(key: string): GrayImage | null {
  const { icon, stale } = readNotificationIconByKey(key, renderPassAllowsStaleData());
  if (stale) {
    noteStaleDataUsed();
  }
  return icon;
}

/** A notification image read for a paint pass (allow-stale like iconForNotification). */
function imageForPaint(
  read: (allowStale: boolean) => NotificationImageResult,
): NotificationImageResult {
  const result = read(renderPassAllowsStaleData());
  if (result.stale) {
    noteStaleDataUsed();
  }
  return result;
}

/** Attached picture for a paint pass, fitting maxWidth x maxHeight. */
function pictureForNotification(notification: AndroidNotification, maxWidth: number, maxHeight: number): GrayImage | null {
  if (!notification.hasPicture || maxHeight < DETAIL_PICTURE_MIN_HEIGHT) return null;
  return imageForPaint((allowStale) => readNotificationPicture(notification, maxWidth, maxHeight, allowStale)).image;
}

/** Large icon for a paint pass, LARGE_ICON_SIZE square at most. */
function largeIconForNotification(notification: AndroidNotification): GrayImage | null {
  if (!notification.hasLargeIcon) return null;
  return imageForPaint((allowStale) => readNotificationLargeIcon(notification, LARGE_ICON_SIZE, allowStale)).image;
}

type PageButton =
  | { kind: "back"; label: string }
  | { kind: "action"; label: string; action: AndroidNotificationAction }
  | { kind: "clear"; label: string };

/** A piece of a page's text that isn't split: a line, a picture, or a gap (dropped at the top of a page). */
type Block = { height: number; draw?: (image: GrayImage, x: number, y: number) => void };

/** A quick action the wearer picked, and what became of it. */
type ActionReport = { title: string; state: "sending" | "sent" | "failed"; settledAtMs: number };

/** How long after its result a quick action still counts as why the notification went away. */
const ACTION_REPORT_FRESH_MS = 3000;

export type SingleNotificationLayerOrigin = "notifications-list" | "new-notification-modal" | "notification-tray";

type SingleNotificationLayerOptions = {
  origin: SingleNotificationLayerOrigin;
  /**
   * Close hook for hosts that take the layer down themselves instead of
   * popping it: the modal (the layer is the modal stack's base, so pop()
   * cannot close it), and the app switcher's tray selection, which keeps
   * the layer up until the selection moves on. `gone` says the notification
   * itself went away (dismissed, or removed by one of its actions).
   */
  onClose?: (ctx: LayerContext, gone: boolean) => void;
};

/**
 * What is waiting on the phone, newest first, with each chat's messages (or
 * else each app's notifications) on one card. A tap opens a card. "Clear all"
 * is above the first card and comes after the last.
 */
export class NotificationsListLayer implements Layer {
  /** A group's ID, or CLEAR_ALL; "" until there is something to select. */
  private selectedId = "";
  /** Where the selection was, for when its group goes away: the one that took its place is next. */
  private lastSelectedIndex = 0;

  paint(ctx: LayerContext): GrayImage {
    const viewport = ctx.stack.getBaseSize();
    const { height } = viewport;
    const area = paddedRect(viewport);
    const image = new GrayImage(viewport.width, height, 0);
    const small = getDefaultSmallFont(), medium = getDefaultMediumFont(), large = getDefaultLargeFont();
    const groups = groupNotifications(readActiveNotifications(ALL_NOTIFICATIONS));
    const titleX = area.x + scaledUi(CARD_PADDING_X);
    const headHeight = Math.max(large.lineHeight, buttonRowHeight(small));

    if (!groups.length) {
      image.drawText(large, titleX, centeredTextY(large, area.y, headHeight), LIST_TITLE, TITLE_GRAY);
      wrapText(medium, notificationEmptyMessage(), area.x + area.width - titleX).forEach((line, index) =>
        image.drawText(medium, titleX, area.y + headHeight + EMPTY_MESSAGE_GAP + index * medium.lineHeight, line, UNSELECTED_BODY_GRAY));
      return image;
    }

    const selectedIndex = this.resolveSelectedIndex(groups);
    const focused = ctx.stack.isFocused();
    const gap = scaledUi(LIST_GAP);
    const cardHeight = groupCardHeight();
    // The whole window scrolls, title and all, the selected card in the middle where it can be.
    const listTop = area.y + headHeight + gap;
    const contentHeight = listTop + groups.length * (cardHeight + gap) - gap + viewport.padding.bottom;
    const selectedTop = selectedIndex < 0 ? 0 : listTop + selectedIndex * (cardHeight + gap);
    const scrollY = clamp(Math.round(selectedTop - (height - cardHeight) / 2), 0, Math.max(0, contentHeight - height));

    if (area.y + headHeight > scrollY) {
      const y = area.y - scrollY;
      image.drawText(large, titleX, centeredTextY(large, y, headHeight), LIST_TITLE, TITLE_GRAY);
      const clearWidth = Math.ceil(small.measureText(CLEAR_ALL)) + 2 * scaledUi(CARD_PADDING_X) + scaledUi(LIST_GAP);
      drawButtonRow(image, small, [{ label: CLEAR_ALL }], selectedIndex < 0 ? 0 : -1,
        { x: area.x + area.width - clearWidth, y: y + ((headHeight - buttonRowHeight(small)) >> 1), width: clearWidth }, focused);
    }
    groups.forEach((group, index) => {
      const y = listTop + index * (cardHeight + gap) - scrollY;
      // Icons are only read for cards actually drawn.
      if (y + cardHeight > 0 && y < height) {
        drawGroupCard(image, group, { x: area.x, y, width: area.width, height: cardHeight }, index === selectedIndex, focused);
      }
    });
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "double-click") {
      // At the app's root this is intercepted by the yield wrapper; reached
      // only if hosted somewhere deeper, where popping is right.
      ctx.stack.pop();
      return;
    }
    const groups = groupNotifications(readActiveNotifications(ALL_NOTIFICATIONS));
    if (!groups.length) return;
    const selectedIndex = this.resolveSelectedIndex(groups);
    if (event.type === "scroll-up") {
      this.selectedId = selectedIndex > 0 ? groups[selectedIndex - 1]!.id : CLEAR_ALL;
    } else if (event.type === "scroll-down") {
      this.selectedId = groups[selectedIndex + 1]?.id ?? CLEAR_ALL;
    } else if (event.type === "click") {
      if (selectedIndex < 0) {
        clearAllNotifications();
        this.selectedId = "";
      } else {
        ctx.stack.push(new SingleNotificationLayer(groups[selectedIndex]!.notifications[0]!.key, { origin: "notifications-list" }));
      }
    }
  }

  /** -1 for "Clear all". */
  private resolveSelectedIndex(groups: readonly NotificationGroup[]): number {
    if (this.selectedId === CLEAR_ALL) return -1;
    let index = groups.findIndex((group) => group.id === this.selectedId);
    if (index < 0) index = this.selectedId ? Math.min(this.lastSelectedIndex, groups.length - 1) : 0;
    this.selectedId = groups[index]!.id;
    this.lastSelectedIndex = index;
    return index;
  }
}

/**
 * One notification in full, with the others of its chat or app under it,
 * newest first, and buttons for what can be done. What doesn't fit goes on
 * further pages: down goes through them and then along the buttons. Sized to
 * its hosting stack: the Notifications app's window, or the interior of the
 * shell's new-notification modal.
 */
export class SingleNotificationLayer implements Layer {
  /** What the page shows, once a paint or an input has found the notification. */
  private groupId: string | null = null;
  private pageIndex = 0;
  /** 0 until the first paint has laid the text out; until then there is nowhere to go. */
  private pageCount = 0;
  private selectedButton = 0;
  /** Shown in place of the app's name until the next input. */
  private actionReport: ActionReport | null = null;
  /** The page is off the screen: an action's result has to be told elsewhere. */
  private gone = false;
  // The last paint, which a tray-hosted layer repeats once its notification
  // is gone, until the tray swaps in a neighbour's (see closeUnavailableNotification).
  private lastImage: GrayImage | null = null;

  constructor(
    private readonly notificationKey: string,
    private readonly options: SingleNotificationLayerOptions,
  ) {}

  paint(ctx: LayerContext, paintBelow: PaintBelow): GrayImage {
    const notifications = this.readNotifications();
    const newest = notifications[0];
    if (!newest) return this.closeUnavailableNotification(ctx, paintBelow);

    const viewport = ctx.stack.getBaseSize();
    const image = new GrayImage(viewport.width, viewport.height, 0);
    const area = paddedRect(viewport);
    const small = getDefaultSmallFont(), medium = getDefaultMediumFont();
    const gap = scaledUi(PAGE_GAP);
    const buttonsY = area.y + area.height - buttonRowHeight(medium);
    const report = this.actionReport;
    const textTop = drawPageHead(image, notifications, area,
      report ? `${report.title}: ${report.state === "sending" ? "sending..." : report.state}` : null) + gap;
    const textHeight = buttonsY - gap - textTop;
    const pages = paginate(pageBlocks(notifications, area.width, textHeight), textHeight);
    this.pageCount = pages.length;
    this.pageIndex = Math.min(this.pageIndex, pages.length - 1);
    let y = textTop;
    for (const block of pages[this.pageIndex]!) {
      block.draw?.(image, area.x, y);
      y += block.height;
    }

    const buttons = pageButtons(newest);
    this.selectedButton = Math.min(this.selectedButton, buttons.length - 1);
    const count = pages.length > 1 ? `${this.pageIndex + 1}/${pages.length}` : "";
    const countWidth = count ? Math.ceil(small.measureText(count)) + gap : 0;
    drawButtonRow(image, medium, buttons, this.selectedButton,
      { x: area.x, y: buttonsY, width: area.width - countWidth, maxButtonWidth: scaledUi(PAGE_BUTTON_MAX_WIDTH) }, ctx.stack.isFocused());
    if (count) {
      image.drawText(small, area.x + area.width - Math.ceil(small.measureText(count)), centeredTextY(small, buttonsY, buttonRowHeight(medium)), count, NOTE_GRAY);
    }
    this.lastImage = image;
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    const notifications = this.readNotifications();
    const newest = notifications[0];
    if (!newest) {
      this.closeUnavailableNotification(ctx);
      return;
    }
    if (this.actionReport?.state !== "sending") this.actionReport = null;
    const buttons = pageButtons(newest);
    this.selectedButton = Math.min(this.selectedButton, buttons.length - 1);

    if (event.type === "double-click") {
      this.close(ctx);
    } else if (event.type === "scroll-down") {
      if (this.pageIndex < this.pageCount - 1) this.pageIndex++;
      else if (this.pageCount) this.selectedButton = Math.min(this.selectedButton + 1, buttons.length - 1);
    } else if (event.type === "scroll-up") {
      if (this.selectedButton > 0) this.selectedButton--;
      else this.pageIndex = Math.max(0, this.pageIndex - 1);
    } else if (event.type === "click") {
      // "(unavailable)" actions stay clickable: Android decides whether they do anything.
      const button = buttons[this.selectedButton]!;
      if (button.kind === "back") {
        this.close(ctx);
      } else if (button.kind === "action") {
        this.runAction(newest.key, button.action, ctx);
        if (!this.readNotifications().length) this.closeUnavailableNotification(ctx);
      } else {
        clearNotifications(notifications.map((notification) => notification.key));
        this.closeUnavailableNotification(ctx);
      }
    }
  }

  /** What the page shows, newest first. The switcher's tray goes through notifications one by one; elsewhere they come as their group. */
  private readNotifications(): AndroidNotification[] {
    const all = readActiveNotifications(ALL_NOTIFICATIONS);
    const own = all.find((notification) => notification.key === this.notificationKey);
    if (this.options.origin === "notification-tray") return own ? [own] : [];
    if (own) this.groupId = groupIdOf(own);
    return all.filter((notification) => groupIdOf(notification) === this.groupId);
  }

  /** Send a quick action, one at a time, and show how it goes. */
  private runAction(key: string, action: AndroidNotificationAction, ctx: LayerContext): void {
    if (this.actionReport) return;
    const report: ActionReport = { title: action.title, state: "sending", settledAtMs: 0 };
    this.actionReport = report;
    invokeNotificationAction(key, action.index, (sent) => {
      report.state = sent ? "sent" : "failed";
      report.settledAtMs = Date.now();
      if (this.gone) this.announceAction();
      else ctx.actions.requestRender();
    });
  }

  /** Tell the result of an action whose page is no longer there to show it. */
  private announceAction(): void {
    const report = this.actionReport;
    if (!report || report.state === "sending") return;
    this.actionReport = null;
    // Pages also close from inside their paint, and the alert goes over what follows them.
    setTimeout(() => shell.showAlert(report.state === "sent" ? "Sent." : "Could not be sent.", report.title), 0);
  }

  /** The host took the page down, whichever way. */
  onRemoved(): void {
    this.gone = true;
  }

  /** Leave the detail view, whatever hosts it. */
  private close(ctx: LayerContext, gone = false): void {
    if (gone) {
      this.gone = true;
      if (Date.now() - (this.actionReport?.settledAtMs ?? 0) < ACTION_REPORT_FRESH_MS) this.announceAction();
    }
    if (this.options.onClose) {
      this.options.onClose(ctx, gone);
    } else {
      ctx.stack.pop();
    }
  }

  private closeUnavailableNotification(ctx: LayerContext, paintBelow?: PaintBelow): GrayImage {
    this.close(ctx, true);
    const { width, height } = ctx.stack.getBaseSize();
    // The tray replaces this layer only after the paint (swapping layers
    // mid-paint would render re-entrantly); meanwhile the screen keeps what
    // it showed rather than flashing the list beneath.
    if (this.options.origin === "notification-tray" && this.lastImage) {
      return this.lastImage.clone();
    }
    return paintBelow ? paintBelow() : new GrayImage(width, height, 0);
  }
}

/** Every card is as high as the fullest one, so that nothing moves as the selection does. */
function groupCardHeight(): number {
  return 2 * scaledUi(CARD_PADDING_Y) + Math.max(getDefaultLargeFont().lineHeight, ICON_SIZE)
    + CARD_BODY_LINES * getDefaultMediumFont().lineHeight;
}

function drawGroupCard(image: GrayImage, group: NotificationGroup, card: { x: number; y: number; width: number; height: number },
    selected: boolean, focused: boolean): void {
  const small = getDefaultSmallFont(), medium = getDefaultMediumFont(), large = getDefaultLargeFont();
  const newest = group.notifications[0]!, count = group.notifications.length;
  // As the shared menu highlight: a faint border, bright when selected, and
  // filled only while the app also has focus.
  image.fillRoundedRect(card.x, card.y, card.width, card.height, selected && focused ? 15 : 1, CARD_RADIUS);
  image.drawRoundedRect(card.x, card.y, card.width, card.height, selected ? 150 : 38, CARD_RADIUS);

  const paddingX = scaledUi(CARD_PADDING_X), top = card.y + scaledUi(CARD_PADDING_Y);
  const headHeight = Math.max(large.lineHeight, ICON_SIZE);
  const x = card.x + paddingX, right = card.x + card.width - paddingX;
  const textX = x + drawSourceIcon(image, newest, x, top, headHeight) + scaledUi(CARD_ICON_GAP);
  const titleY = top + ((headHeight - large.lineHeight) >> 1);
  const note = [count > 1 ? `${count} new` : "", formatRelativeTime(newest.postTime)].filter(Boolean).join("  ");
  const noteX = right - Math.ceil(small.measureText(note));
  // On the title's baseline.
  image.drawText(small, noteX, titleY + large.ascent - small.ascent, note, NOTE_GRAY);
  const title = notificationTitle(newest);
  image.drawText(large, textX, titleY, truncateText(large, title, noteX - scaledUi(CARD_ICON_GAP) - textX), selected ? TITLE_GRAY : BODY_GRAY);
  const body = notificationBody(newest) || newest.summaryText;
  const lines = body && body !== title ? clampLines(medium, wrapText(medium, body, right - textX), CARD_BODY_LINES, right - textX) : [];
  lines.forEach((line, index) => image.drawText(medium, lineLeft(medium, line, textX, right - textX), top + headHeight + index * medium.lineHeight, line, selected ? BODY_GRAY : UNSELECTED_BODY_GRAY));
}

/** The sender's picture if there is one, else the app's icon, centered in a row. Returns its width. */
function drawSourceIcon(image: GrayImage, notification: AndroidNotification, x: number, top: number, height: number): number {
  const large = largeIconForNotification(notification);
  const icon = large ?? iconForNotification(notification.key);
  if (icon) image.bitBlt(icon, x, top + ((height - icon.height) >> 1), { transparentZero: !large });
  return Math.max(ICON_SIZE, icon?.width ?? 0);
}

/** Who or what it is from, large, and the app and how long ago (or `note`) under that. Returns the y under it. */
function drawPageHead(image: GrayImage, notifications: readonly AndroidNotification[], area: { x: number; y: number; width: number },
    note: string | null): number {
  const newest = notifications[0]!;
  const small = getDefaultSmallFont(), medium = getDefaultMediumFont(), large = getDefaultLargeFont();
  const appName = newest.appName || newest.packageName;
  // Several of one app each have a title of their own, in the text.
  const title = notifications.length > 1 && !isFromChat(newest) ? appName : notificationTitle(newest);
  const textX = area.x + drawSourceIcon(image, newest, area.x, area.y, Math.max(large.lineHeight, ICON_SIZE)) + scaledUi(PAGE_ICON_GAP);
  const width = area.x + area.width - textX;
  let font = large, lines = wrapText(large, title, width);
  if (lines.length > PAGE_TITLE_LINES) {
    font = medium;
    lines = clampLines(medium, wrapText(medium, title, width), PAGE_LONG_TITLE_LINES, width);
  }
  let y = area.y;
  for (const line of lines) {
    image.drawText(font, textX, y, line, TITLE_GRAY);
    y += font.lineHeight;
  }
  const source = [appName === title ? "" : appName, formatRelativeTime(newest.postTime)].filter(Boolean).join("  ");
  image.drawText(small, textX, y, truncateText(small, note ?? source, width), note ? BODY_GRAY : NOTE_GRAY);
  return Math.max(y + small.lineHeight, area.y + ICON_SIZE);
}

/** What the notifications say, one after the other. Pictures are at most `pageHeight` high. */
function pageBlocks(notifications: readonly AndroidNotification[], width: number, pageHeight: number): Block[] {
  const small = getDefaultSmallFont(), medium = getDefaultMediumFont();
  const isSeveral = notifications.length > 1;
  const blocks: Block[] = [];
  const addText = (font: UiFont, text: string, value: number) => {
    if (!text) return;
    for (const line of wrapText(font, text, width)) {
      blocks.push({ height: font.lineHeight, draw: line ? (image, x, y) => image.drawText(font, lineLeft(font, line, x, width), y, line, value) : undefined });
    }
  };
  const addPicture = (picture: GrayImage | null) => {
    if (picture) blocks.push({ height: picture.height, draw: (image, x, y) => image.bitBlt(picture, x, y) }, { height: scaledUi(MESSAGE_GAP) });
  };
  // Under the page's own time only times that differ are said again.
  let time = formatRelativeTime(notifications[0]!.postTime);
  notifications.forEach((notification, index) => {
    if (index) blocks.push({ height: scaledUi(MESSAGE_GAP) });
    const heading = isFromChat(notification) ? "" : notification.title;
    const ownTime = formatRelativeTime(notification.postTime);
    if (ownTime !== time) addText(small, ownTime, NOTE_GRAY);
    time = ownTime;
    if (isSeveral) addText(medium, heading, TITLE_GRAY);
    const body = notificationBody(notification);
    if (body !== notificationTitle(notification) || (isSeveral && !heading)) addText(medium, body, BODY_GRAY);
    addText(small, [notification.subText, notification.infoText, notification.summaryText].filter(Boolean).join("  "), NOTE_GRAY);
    if (notification.hasCustomView) {
      const { image, stale } = imageForPaint((allowStale) => readNotificationCustomView(notification, width, pageHeight, allowStale));
      addPicture(image);
      // It couldn't be drawn: its text is better than nothing.
      if (!image && !stale) addText(medium, notification.customText?.join(" ") ?? "", BODY_GRAY);
    }
    addPicture(pictureForNotification(notification, width, pageHeight));
  });
  return blocks;
}

/** Whole blocks to a page, and at least one page. */
function paginate(blocks: readonly Block[], height: number): Block[][] {
  const pages: Block[][] = [[]];
  let used = 0;
  for (const block of blocks) {
    if (used + block.height > height && used > 0) {
      // A gap ends a page as well as anything; it isn't carried over.
      if (!block.draw) continue;
      pages.push([]);
      used = 0;
    }
    if (!block.draw && used === 0) continue;
    pages[pages.length - 1]!.push(block);
    used += block.height;
  }
  return pages;
}

function pageButtons(notification: AndroidNotification): PageButton[] {
  return [
    { kind: "back", label: "Back" },
    ...notification.actions.map((action): PageButton => ({
      kind: "action",
      label: action.enabled ? action.title : `${action.title} (unavailable)`,
      action,
    })),
    { kind: "clear", label: notification.dismissLabel || "Clear" },
  ];
}

/**
 * Where a notification detail view's parts go in its viewport: a content
 * column from the padding suggested for the left edge, and an action column
 * of DETAIL_MENU_WIDTH ending at the right edge's. The content keeps inside
 * the top and bottom padding (`top`, `bottom`). The action menu scrolls, so
 * its box runs to the top and bottom edges with their padding inside it.
 */
export type NotificationDetailLayout = {
  contentX: number;
  contentWidth: number;
  top: number;
  bottom: number;
  menuBox: MenuBox;
};

export function notificationDetailLayout(viewport: Viewport): NotificationDetailLayout {
  const { width, height, padding } = viewport;
  const menuX = width - padding.right - DETAIL_MENU_WIDTH;
  return {
    contentX: padding.left,
    contentWidth: menuX - DETAIL_MENU_GAP - padding.left,
    top: padding.top,
    bottom: height - padding.bottom,
    menuBox: { x: menuX, y: 0, width: DETAIL_MENU_WIDTH, height, padTop: padding.top, padBottom: padding.bottom },
  };
}

/**
 * The top of a notification detail view: its title, then the
 * source's icon and label. Returns the y where the body starts.
 */
export function drawNotificationHeader(image: GrayImage, font: UiFont, icon: GrayImage | null, sourceLabel: string,
    layout: NotificationDetailLayout, pageTitle = "Notification"): number {
  const { contentX, contentWidth, top } = layout;
  image.drawText(font, contentX, top, truncateText(font, pageTitle, contentWidth), 220);
  // The header row (icon + app name) and the body stack below the title's
  // line box, so a large UI font pushes them down instead of overlapping.
  const headerTop = top + font.lineHeight + DETAIL_HEADER_GAP;
  const headerHeight = Math.max(ICON_SIZE, font.lineHeight);
  let sourceX = contentX;
  if (icon) {
    image.bitBlt(icon, contentX, headerTop + ((headerHeight - ICON_SIZE) >> 1), { transparentZero: true });
    sourceX = contentX + ICON_SIZE + ICON_TEXT_GAP;
  }
  image.drawText(font, sourceX, centeredTextY(font, headerTop, headerHeight), sourceLabel, 150);
  return headerTop + headerHeight + DETAIL_BODY_GAP;
}

/** A notification detail view's right-hand action column. */
export function createNotificationActionMenu<T extends { label: string }>(): Menu<T> {
  return new Menu<T>({
    wrap: false,
    rowGap: DETAIL_MENU_ROW_GAP,
    highlight: { radius: 6 },
    getHeight: () => lineStep(getDefaultSmallFont()) + 2 * DETAIL_MENU_TEXT_Y,
    draw: ({ image, item, x, y, width, selected }) => {
      const font = getDefaultSmallFont();
      const label = truncateText(font, item.label, width - 2 * DETAIL_MENU_TEXT_X);
      image.drawText(font, x + DETAIL_MENU_TEXT_X, y + DETAIL_MENU_TEXT_Y, label, selected ? 255 : 185);
    },
  });
}
