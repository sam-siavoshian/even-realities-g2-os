import { LiveHeadPitch, glassesHeadUpTrigger } from "../../g2/head-angle";
import { GLANCE_LOW_TILT_TRIGGER_DEGREES } from "../../g2/glance-state";
import { renderIcon } from "../../graphics/icons";
import { GrayImage } from "../../graphics/image";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { GESTURE_CLICK, GESTURE_SCROLL, gestureHints, type InputEvent } from "../../ui/gestures";
import type { Layer, LayerContext } from "../../ui/layers";
import { drawRightValueMenuItem, type MenuItem } from "../../ui/menu";
import { shell } from "../../ui/shell/shell";
import { clamp } from "../../util/numeric-util";
import { bigNumberFont } from "./glance-font";
import { glanceAngleSetting, glanceTapTimeoutMs } from "./glanceboard-settings";

/** The dial: an arc around the wearer's eye, from level up. */
const DIAL_DEGREES = 60;
const DIAL_THICKNESS = 16;
/** Of the window's height, for the arc's radius. */
const DIAL_RADIUS_SHARE = 0.92;
const EYE_SIZE = 32;
const SIGHT_START = 30;
const SIGHT_THICKNESS = 2.5;
const DOT_RADIUS = 7;
const DOT_GAP = 7;
/** The sight follows the head this far below level and past the top. */
const SIGHT_OVERSHOOT_DEGREES = 8;
const TEXT_LEFT = 20;
const STATUS_GAP = 4;

const TRACK_VALUE = 45;
const FILL_VALUE = 255;
const SIGHT_VALUE = 130;
const TITLE_VALUE = 170;
const NOTE_VALUE = 130;

type Point = { x: number; y: number };
function along(from: Point, degrees: number, distance: number): Point {
  const radians = (degrees * Math.PI) / 180;
  return { x: from.x + distance * Math.cos(radians), y: from.y - distance * Math.sin(radians) };
}

/** Share of a pixel inside an edge `distance` away. */
function coverage(distance: number): number {
  return clamp(distance + 0.5, 0, 1);
}

function lighten(image: GrayImage, x: number, y: number, value: number): void {
  if (x >= 0 && y >= 0 && x < image.width && y < image.height && value > image.getPixel(x, y)) image.setPixel(x, y, value);
}

function drawDot(image: GrayImage, center: Point, radius: number, value: number): void {
  for (let y = Math.floor(center.y - radius); y <= center.y + radius; y++) {
    for (let x = Math.floor(center.x - radius); x <= center.x + radius; x++) {
      const distance = Math.sqrt((x + 0.5 - center.x) ** 2 + (y + 0.5 - center.y) ** 2);
      lighten(image, x, y, Math.round(value * coverage(radius - distance)));
    }
  }
}

/** A smooth line of the sight's thickness; walks its longer axis, so it costs its length and not its box. */
function drawSight(image: GrayImage, from: Point, to: Point, value: number): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.sqrt(dx * dx + dy * dy);
  const steep = Math.abs(dy) > Math.abs(dx);
  const [start, end] = steep ? [from.y, to.y] : [from.x, to.x];
  for (let major = Math.floor(Math.min(start, end)); major <= Math.max(start, end); major++) {
    const share = (major + 0.5 - start) / (end - start);
    const minor = steep ? from.x + share * dx : from.y + share * dy;
    for (let offset = -SIGHT_THICKNESS; offset <= SIGHT_THICKNESS; offset++) {
      const [x, y] = steep ? [Math.floor(minor + offset), major] : [major, Math.floor(minor + offset)];
      const distance = Math.abs((x + 0.5 - from.x) * dy - (y + 0.5 - from.y) * dx) / length;
      lighten(image, x, y, Math.round(value * coverage(SIGHT_THICKNESS / 2 - distance)));
    }
  }
}

let dial: { key: string; image: GrayImage } | null = null;

/** The arc, bright up to `target`; its eye is at the image's left edge, half the thickness above the bottom. */
function dialImage(radius: number, target: number | null): GrayImage {
  const key = `${radius}:${target}`;
  if (dial?.key === key) return dial.image;
  const cap = DIAL_THICKNESS / 2;
  const image = new GrayImage(radius + DIAL_THICKNESS, Math.ceil(along({ x: 0, y: 0 }, -DIAL_DEGREES, radius).y) + DIAL_THICKNESS, 0);
  const eye: Point = { x: 0, y: image.height - cap };
  const ends = [0, target ?? 0, DIAL_DEGREES].map((degrees) => along(eye, degrees, radius));
  for (let y = 0; y < image.height; y++) {
    for (let x = Math.floor(ends[2]!.x - cap); x < image.width; x++) {
      const dx = x + 0.5 - eye.x;
      const dy = eye.y - (y + 0.5);
      const body = coverage(cap - Math.abs(Math.sqrt(dx * dx + dy * dy) - radius));
      const [level, knob, top] = ends.map((end) => coverage(cap - Math.sqrt((x + 0.5 - end.x) ** 2 + (y + 0.5 - end.y) ** 2)));
      const degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
      const track = degrees >= 0 && degrees <= DIAL_DEGREES ? body : Math.max(level!, top!);
      if (track === 0) continue;
      const fill = target === null ? 0 : Math.max(degrees >= 0 && degrees <= target ? body : 0, level!, knob!);
      image.setPixel(x, y, Math.round(Math.max(TRACK_VALUE * track, FILL_VALUE * fill)));
    }
  }
  dial = { key, image };
  return image;
}

/**
 * How far to look up before the look-up screen shows: the angle as a big
 * number and as a dial, with a sight that follows the wearer's head, so they
 * can look where they want it and set the dial there. Saves as it changes.
 */
export class LookUpAngleLayer implements Layer {
  readonly acceptsDirectional = true;
  private readonly live: LiveHeadPitch;

  constructor(windowId: string, requestRender: () => void) {
    this.live = new LiveHeadPitch(() => shell.isWindowVisible(windowId), requestRender);
  }

  onRemoved(): void {
    this.live.stop();
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    switch (event.type) {
      // Up raises the line.
      case "scroll-up":
      case "swipe-up":
        this.step(1);
        return;
      case "scroll-down":
      case "swipe-down":
        this.step(-1);
        return;
      case "click":
      case "double-click":
      case "swipe-left":
      case "swipe-right":
        ctx.stack.pop();
        return;
      default:
        return;
    }
  }

  private step(by: number): void {
    const values = glanceAngleSetting.values;
    const next = values[values.indexOf(glanceAngleSetting.get()) + by];
    if (next !== undefined) glanceAngleSetting.set(next);
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const choice = glanceAngleSetting.get();
    const target = choice === "glasses" ? glassesHeadUpTrigger() || null : Number(choice);
    const live = this.live.degrees();
    const reached = target !== null && live !== null && live >= target;
    const top = padding.top;
    const bottom = height - padding.bottom;
    this.paintDial(image, width - padding.right, top, bottom, target, live, reached);

    const small = getDefaultSmallFont();
    const status = getDefaultLargeFont();
    const number = bigNumberFont();
    const x = padding.left + TEXT_LEFT;
    image.drawText(getDefaultMediumFont(), x, top + TEXT_LEFT / 2, choice === "glasses" ? "Look up, glasses default" : "Look up", TITLE_VALUE);
    const numberY = Math.round((top + bottom - number.lineHeight - status.lineHeight - small.lineHeight) / 2) - STATUS_GAP;
    image.drawText(number, x, numberY, target === null ? "Auto" : `${target}°`, FILL_VALUE);
    let y = numberY + number.lineHeight + STATUS_GAP;
    const state = this.live.state();
    image.drawText(status, x, y, reached ? "Shows now" : state === "live" ? `You: ${live}°` : state === "missing" ? "No head reading" : "", reached ? FILL_VALUE : TITLE_VALUE);
    y += status.lineHeight + STATUS_GAP;
    if (target !== null && target < GLANCE_LOW_TILT_TRIGGER_DEGREES) {
      image.drawText(small, x, y, `Closes after ${glanceTapTimeoutMs() / 1000} s`, NOTE_VALUE);
    }
    const hints = gestureHints([[GESTURE_SCROLL, "change"], [GESTURE_CLICK, "done"]]);
    image.drawText(small, x, bottom - small.lineHeight - STATUS_GAP, hints, NOTE_VALUE);
    return image;
  }

  private paintDial(image: GrayImage, right: number, top: number, bottom: number, target: number | null, live: number | null, reached: boolean): void {
    const arc = dialImage(Math.round((bottom - top) * DIAL_RADIUS_SHARE), target);
    const radius = arc.width - DIAL_THICKNESS;
    const left = right - arc.width - TEXT_LEFT;
    const arcTop = Math.round((top + bottom - arc.height) / 2);
    const eye: Point = { x: left, y: arcTop + arc.height - DIAL_THICKNESS / 2 };
    image.bitBlt(arc, left, arcTop, { transparentZero: true });
    const icon = renderIcon("eye", EYE_SIZE);
    if (icon) image.drawImage(icon, Math.round(eye.x - icon.width / 2), Math.round(eye.y - icon.height / 2));
    if (live === null) return;
    const pitch = clamp(live, -SIGHT_OVERSHOOT_DEGREES, DIAL_DEGREES + SIGHT_OVERSHOOT_DEGREES);
    const dot = along(eye, pitch, radius - DIAL_THICKNESS / 2 - DOT_GAP - DOT_RADIUS);
    const value = reached ? FILL_VALUE : SIGHT_VALUE;
    drawSight(image, along(eye, pitch, SIGHT_START), dot, value);
    drawDot(image, dot, DOT_RADIUS, FILL_VALUE);
  }
}

/** The settings row, with the angle set now. */
export function lookUpAngleMenuItem(windowId: string): MenuItem {
  return {
    label: glanceAngleSetting.label,
    description: glanceAngleSetting.description,
    onSelect: (ctx) => ctx.stack.push(new LookUpAngleLayer(windowId, () => ctx.actions.requestRender())),
    render: ({ image, x, y, width }) => {
      drawRightValueMenuItem(image, getDefaultSmallFont(), x, y, width, glanceAngleSetting.label, glanceAngleSetting.displayValue(glanceAngleSetting.get()));
    },
  };
}
