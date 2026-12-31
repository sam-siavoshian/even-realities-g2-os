import type { RingInput } from "../g2/ring-input";

/**
 * Where an input came from. The ring and the glasses' arms are the stock
 * sources; "watch" is the watch remote (Wear OS or Apple Watch), which
 * components may treat with a richer scheme (see isWatchInput) — the ring's
 * semantics are never changed by it.
 */
export type InputSource = "ring" | "left-arm" | "right-arm" | "watch";

/** Fields shared by every input event, whatever its type. */
export type BaseInputEvent = {
  /**
   * When the event was received from the device (or synthesized), as a
   * Date.now() epoch-ms value. This remains separate from the original
   * ring clock so app timers can continue comparing against Date.now().
   */
  timestampMs: number;
  /** Present for unfiltered ring reports forwarded by Faceclaw/19. */
  ringInput?: RingInput;
};

/** The per-type part of InputEvent; makeInputEvent adds the BaseInputEvent fields. */
export type InputEventPayload =
  /**
   * Raw touch-down at the start of a touch gesture, before it is known
   * whether it becomes a tap, scroll, double tap or hold; a later interpreted
   * gesture may follow. Sent by the ring and by the watch's touchpad (and the
   * phone's stand-ins for both). Sources without a touch-down (the glasses'
   * arms, the watch crown or finger-pinch taps) never send one.
   */
  | { type: "ring-press"; source: "ring" | "watch" }
  | { type: "click"; source: InputSource }
  | { type: "double-click"; source: InputSource }
  /** Ring scroll (or a watch crown turn, then tagged source "watch"). */
  | { type: "scroll-up"; source?: InputSource }
  | { type: "scroll-down"; source?: InputSource }
  | { type: "long-press"; source: InputSource }
  | { type: "long-press-release"; source: InputSource }
  /** G2 2.2.9 tap-then-hold gesture: the app context-menu gesture (long-press is the system menu's). */
  | { type: "short-then-long-press"; source: InputSource }
  /**
   * Not a gesture: a shell -> foreground-window notification that the shell
   * opened its system context menu over the window. An app with its own
   * context menu up closes it in response, so the two menus never stack.
   * Everything else ignores it.
   */
  | { type: "system-menu-opened" }
  /**
   * Spatial (four-way) input, which only a watch can produce: the ring's
   * scroll is a one-dimensional cursor, these are directions. Components with
   * a spatial meaning for them opt in with Layer.acceptsDirectional /
   * ShellWindow.acceptsDirectional and must then handle all four; for the
   * rest, directionalFallback turns up/down into scroll, right into "select"
   * (click) and left into "back" (double-click), so a swipe always does
   * something sensible.
   *
   * `tilted` is set when the hand wearing the watch was tilted in the air
   * instead. That also happens by accident, so it may move or enter, but must
   * never select: check it wherever a swipe-right would do what a click does.
   */
  | { type: "swipe-up"; source: "watch" }
  | { type: "swipe-down"; source: "watch" }
  | { type: "swipe-left"; source: "watch" }
  | { type: "swipe-right"; source: "watch"; tilted?: boolean }
  /**
   * The stock display lifecycle woke while no EvenHub page was running. This
   * is wake-only, unlike a normal double-click (which turns an on screen off).
   */
  | { type: "display-wake" }
  /**
   * The on-glasses "Hey Even" wakeword fired. Delivered on sid 0x07 by the
   * stock firmware regardless of CFW; the CFW additionally suppresses the stock
   * Even AI app so this is ours to handle. Its configured action may be applied
   * while the screen is off, unlike ordinary input events.
   */
  | { type: "wakeword" }
  | { type: "unknown"; kind: string; eventSource: number; eventType: number };

export type InputEvent = BaseInputEvent & InputEventPayload;

/** Stamp an event payload into a full InputEvent, timestamped now. */
export function makeInputEvent(payload: InputEventPayload): InputEvent {
  return { ...payload, timestampMs: Date.now() };
}

/** True for input from the watch remote (any type that carries a source). */
export function isWatchInput(event: InputEvent): boolean {
  return "source" in event && event.source === "watch";
}

/** True for a touch on the glasses' own arms. */
export function isArmInput(event: InputEvent): boolean {
  return "source" in event && (event.source === "left-arm" || event.source === "right-arm");
}

/** A third tap reaches the app as a tap this soon after the double tap the first two made; one meant for what came up takes longer. */
const THIRD_TAP_MS = 900;
/** Double taps closer together than this are one run of taps. */
const DOUBLE_TAP_RUN_MS = 1500;
/** Two in a row may well be going back twice. */
const DOUBLE_TAPS_IN_A_RUN = 3;

/** Tells taps on the glasses' arms that keep coming, to be rid of the display, from the ones that go back. */
export class ArmTaps {
  private lastDoubleAtMs = Number.NEGATIVE_INFINITY;
  private doubles = 0;

  /** Whether this input makes it three taps at once, or double taps again and again. */
  keepComing(event: InputEvent): boolean {
    if (event.type === "ring-press") return false;
    const sinceDouble = event.timestampMs - this.lastDoubleAtMs;
    const isArmTap = isArmInput(event) && (event.type === "click" || event.type === "double-click");
    if (!isArmTap) {
      this.forget();
      return false;
    }
    if (event.type === "click") {
      this.forget();
      return sinceDouble <= THIRD_TAP_MS;
    }
    this.doubles = sinceDouble <= DOUBLE_TAP_RUN_MS ? this.doubles + 1 : 1;
    this.lastDoubleAtMs = event.timestampMs;
    if (this.doubles < DOUBLE_TAPS_IN_A_RUN) return false;
    this.forget();
    return true;
  }

  private forget(): void {
    this.lastDoubleAtMs = Number.NEGATIVE_INFINITY;
    this.doubles = 0;
  }
}

/**
 * True for the raw finger-down and finger-up reports that surround a gesture.
 * Few layers give them a meaning (see Layer.handleInput).
 */
export function isTouchReport(event: InputEvent): boolean {
  return event.type === "ring-press" || event.type === "long-press-release";
}

/** True for a move up or down a list, from any source. */
export function isScroll(event: InputEvent): boolean {
  return event.type === "scroll-up" || event.type === "scroll-down" || event.type === "swipe-up" || event.type === "swipe-down";
}

/**
 * Pairs each gesture with the ring-press that began it, for components that
 * act on touch-down (a flap, a flip) and must not act a second time on the
 * gesture that follows. Feed it every input event. Input with no touch-down
 * of its own (the arms, the watch crown or finger-pinch taps, an older watch
 * app) never follows a press, so it still acts.
 */
export class PressTracker {
  private pressedSource: InputSource | null = null;

  /** True when `event` is the gesture a ring-press from the same source already announced. */
  followsPress(event: InputEvent): boolean {
    if (event.type === "ring-press") {
      this.pressedSource = event.source;
      return false;
    }
    const pressed = this.pressedSource;
    this.pressedSource = null;
    if (pressed === null) return false;
    // Stock ring scroll notifications usually omit their source.
    const scroll = event.type === "scroll-up" || event.type === "scroll-down";
    const source = ("source" in event ? event.source : undefined) ?? (scroll ? "ring" : null);
    return source === pressed;
  }
}

export type DirectionalInputEvent = Extract<
  InputEvent,
  { type: "swipe-up" | "swipe-down" | "swipe-left" | "swipe-right" }
>;

export function isDirectionalInput(event: InputEvent): event is DirectionalInputEvent {
  return (
    event.type === "swipe-up" ||
    event.type === "swipe-down" ||
    event.type === "swipe-left" ||
    event.type === "swipe-right"
  );
}

/**
 * The ring-vocabulary equivalent of a directional swipe: up/down scroll,
 * right selects (a tilted hand never does: that stays as it is, and means
 * nothing here), left backs out.
 */
export function directionalFallback(event: InputEvent): InputEvent {
  const base = { timestampMs: event.timestampMs };
  switch (event.type) {
    case "swipe-up":
      return { ...base, type: "scroll-up" };
    case "swipe-down":
      return { ...base, type: "scroll-down" };
    case "swipe-right":
      if (event.tilted) return event;
      return { ...base, type: "click", source: "ring" };
    case "swipe-left":
      return { ...base, type: "double-click", source: "ring" };
    default:
      return event;
  }
}

/**
 * Compact glyphs for the ring gestures, used in on-glasses hint text instead
 * of spelling the gesture out. All codepoints exist in terminus12/16.
 *
 *   click        ● (U+00B7 middle dot)
 *   double-click ●● (twice)
 *   scroll       ▲▼ (U+25B2 / U+25BC)
 *   long-press   — (em dash)
 *   tap-then-hold ●— (click then long-press)
 */
export const GESTURE_CLICK = "\u25cf";
export const GESTURE_DOUBLE_CLICK = GESTURE_CLICK+GESTURE_CLICK;
export const GESTURE_SCROLL_UP = "▲";
export const GESTURE_SCROLL_DOWN = "▼";
export const GESTURE_SCROLL = "▲▼";
export const GESTURE_LONG_PRESS = "—";
/** The 2.2.9 tap-then-hold gesture (short-then-long-press): a click glyph then a hold. */
export const GESTURE_SHORT_THEN_LONG_PRESS = GESTURE_CLICK + GESTURE_LONG_PRESS;

/**
 * Join "glyph action" hint pairs into a single line, e.g.
 *   gestureHints([[GESTURE_CLICK, "save"], [GESTURE_DOUBLE_CLICK, "back"]])
 *   => "● save   ●● back"
 */
export function gestureHints(pairs: Array<[string, string]>): string {
  return pairs.map(([glyph, action]) => `${glyph} ${action}`).join("   ");
}
