import { getTerminusFont } from "../../graphics/bdffont";
import { GrayImage, type UiFont } from "../../graphics/image";
import { installedFontPath } from "../../graphics/installed-fonts";
import { TtfFont } from "../../graphics/ttf-font";
import { getDefaultLargeFont, getDefaultMediumFont, getUiFontSelection } from "../../graphics/ui-fonts";
import { clampLines, truncateText, wrapText } from "../../graphics/textwrap";
import { scaledUi } from "../../graphics/ui-scale";
import { invokeNotificationAction, readNotificationIconByKey, type AndroidNotification } from "../../native/notification-icons";
import { renderPassAllowsStaleData } from "../../util/render-freshness";
import { buttonRowHeight, drawButtonRow, type RowButton } from "../button-row";
import type { InputEvent } from "../gestures";
import type { Layer, LayerContext, PaintBelow } from "../layers";
import { callAppName } from "../notification-groups";
import { SHELL_OPAQUE_BLACK } from "./geometry";
import { maxSurfaceHeight } from "./surface-size";

/** Input this soon was on its way to whatever the call came up over, so it chooses nothing. */
export const CALL_SETTLE_MS = 1000;
/** How long "Answered" stays, should the iPhone keep the call's notification. */
const ANSWERED_MS = 2000;
const NAME_LINES = 2;
/** The caller's name is the largest text there is: in the UI's font at this size, or in Terminus at its largest. */
const NAME_FONT_SIZE = 38;
const NAME_TERMINUS_SIZE = 32;
const MARGIN = 20;
const PADDING = 16;
const LINE_GAP = 8;
const ICON_GAP = 10;
const RADIUS = 14;
const BORDER = 150;
const NAME_GRAY = 255;
const LABEL_GRAY = 190;
const NOTE_GRAY = 160;
/** How bright what is under a call stays. */
const DIM_BELOW = 0.3;

/** ANCS ActionIDs, as in notification.actions: what answers a call, and what declines it. */
const ANSWER = 0;
const DECLINE = 1;
type Answer = typeof ANSWER | typeof DECLINE;

type Choice = RowButton & { action: Answer };
type Report = { action: Answer; state: "sending" | "sent" | "failed" };

/**
 * A ringing call. Nothing is chosen at first, so a stray tap does nothing: a
 * swipe chooses Decline or Answer, and only then a tap does it. Going back
 * hides the page and lets the iPhone ring on.
 */
export class CallLayer implements Layer {
  readonly acceptsDirectional = true;
  readonly dimUnderneath = DIM_BELOW;
  private readonly shownAtMs = Date.now();
  private chosen: Answer | null = null;
  private report: Report | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: {
    /** The call as it is now; undefined once it stopped ringing. */
    call: () => AndroidNotification | undefined;
    /** Where the page goes: the window band. */
    area: () => { x: number; y: number; width: number; height: number };
    close: () => void;
  }) {}

  paint(_ctx: LayerContext, paintBelow: PaintBelow): GrayImage {
    const image = paintBelow();
    const call = this.host.call();
    if (!call) return image;
    const medium = getDefaultMediumFont(), large = getDefaultLargeFont();
    const area = this.host.area(), margin = scaledUi(MARGIN), padding = scaledUi(PADDING), gap = scaledUi(LINE_GAP);
    const x = area.x + margin, width = area.width - 2 * margin, textWidth = width - 2 * padding;
    let font = nameFont(), name = wrapText(font, callerName(call), textWidth);
    if (name.length > NAME_LINES) {
      font = large;
      name = clampLines(large, wrapText(large, callerName(call), textWidth), NAME_LINES, textWidth);
    }
    const icon = readNotificationIconByKey(call.key, renderPassAllowsStaleData()).icon;
    const labelHeight = Math.max(icon?.height ?? 0, medium.lineHeight);
    const wanted = padding + labelHeight + gap + name.length * font.lineHeight + gap + medium.lineHeight
      + 2 * gap + buttonRowHeight(medium) + padding;
    const height = Math.min(wanted, area.height, maxSurfaceHeight(width));
    let y = area.y + Math.round((area.height - height) / 2);
    image.fillRoundedRect(x, y, width, height, SHELL_OPAQUE_BLACK, RADIUS);
    image.drawRoundedRect(x, y, width, height, BORDER, RADIUS);
    const bottom = y + height;
    const centered = (textFont: UiFont, text: string, top: number, value: number) =>
      image.drawText(textFont, x + Math.round((width - textFont.measureText(text)) / 2), top, text, value);

    y += padding;
    const label = truncateText(medium, "Incoming call", textWidth);
    const iconSpace = icon ? icon.width + scaledUi(ICON_GAP) : 0;
    const labelX = x + Math.round((width - iconSpace - medium.measureText(label)) / 2);
    if (icon) image.bitBlt(icon, labelX, y + ((labelHeight - icon.height) >> 1), { transparentZero: true });
    image.drawText(medium, labelX + iconSpace, y + ((labelHeight - medium.lineHeight) >> 1), label, LABEL_GRAY);
    y += labelHeight + gap;
    for (const line of name) {
      centered(font, line, y, NAME_GRAY);
      y += font.lineHeight;
    }
    centered(medium, truncateText(medium, this.note(call), textWidth), y + gap, NOTE_GRAY);

    const choices = this.report && this.report.state !== "failed" ? [] : choicesOf(call);
    drawButtonRow(image, medium, choices, choices.findIndex((choice) => choice.action === this.chosen),
      { x: x + padding, y: bottom - padding - buttonRowHeight(medium), width: textWidth });
    return image;
  }

  handleInput(event: InputEvent): void {
    if (event.type === "double-click" || event.type === "swipe-left") {
      this.host.close();
      return;
    }
    const call = this.host.call();
    if (!call || Date.now() - this.shownAtMs < CALL_SETTLE_MS || (this.report && this.report.state !== "failed")) return;
    const choices = choicesOf(call);
    if (event.type === "scroll-up" || event.type === "swipe-up") this.chosen = choices[0]?.action ?? null;
    else if (event.type === "scroll-down" || event.type === "swipe-down" || event.type === "swipe-right") {
      this.chosen = choices[choices.length - 1]?.action ?? null;
    } else if (event.type === "click" && choices.some((choice) => choice.action === this.chosen)) this.act(call, this.chosen!);
  }

  onRemoved(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.report = null;
  }

  private act(call: AndroidNotification, action: Answer): void {
    const report: Report = { action, state: "sending" };
    this.report = report;
    invokeNotificationAction(call.key, action, (sent) => {
      // The call may have ended, or been hidden, meanwhile.
      if (this.report !== report) return;
      report.state = sent ? "sent" : "failed";
      if (sent && action === DECLINE) this.host.close();
      else if (sent) this.timer = setTimeout(() => this.host.close(), ANSWERED_MS);
    });
  }

  /** The line under the name: what is happening, or else the app that is calling. */
  private note(call: AndroidNotification): string {
    const { report } = this;
    if (report?.state === "sending") return report.action === ANSWER ? "Answering..." : "Declining...";
    if (report?.state === "sent") return "Answered. Talk on your iPhone.";
    if (report?.state === "failed") return "That did not work. Use your iPhone.";
    if (this.chosen === ANSWER) return "You will talk on your iPhone";
    return callAppName(call);
  }
}

function nameFont(): UiFont {
  const selection = getUiFontSelection();
  // The large font has to be loaded first: it installs the bundled fonts.
  const large = getDefaultLargeFont();
  return (selection.kind === "ttf"
    ? TtfFont.load(installedFontPath(selection.file), scaledUi(NAME_FONT_SIZE))
    : getTerminusFont(NAME_TERMINUS_SIZE, false)) ?? large;
}

function callerName(call: AndroidNotification): string {
  return call.title || call.text || "Unknown caller";
}

/** Decline on the left and up, Answer on the right and down, as far as the iPhone offers them. */
function choicesOf(call: AndroidNotification): Choice[] {
  const offered = (action: Answer) => call.actions.find(({ index, enabled }) => index === action && enabled)?.title;
  const decline = offered(DECLINE), answer = offered(ANSWER);
  return [
    ...(decline ? [{ action: DECLINE, label: decline, mark: "up" } as const] : []),
    ...(answer ? [{ action: ANSWER, label: answer, mark: "down" } as const] : []),
  ];
}
