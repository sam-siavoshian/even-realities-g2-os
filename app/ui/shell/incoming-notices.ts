import type { Plane } from "../../graphics/plane";
import { scaledUi } from "../../graphics/ui-scale";
import { ALL_NOTIFICATIONS, onAndroidNotificationsChanged, readActiveNotifications, type AndroidNotification } from "../../native/notification-icons";
import { newNotificationDisplaySetting, newNotificationDisplayTimeoutMs } from "../dashboard-settings";
import { isTouchReport, type InputEvent } from "../gestures";
import { LayerStack } from "../layers";
import { groupIdOf, isQuietNotification, isRingingCall } from "../notification-groups";
import { CallLayer } from "./call-layer";
import { bannerReadMs, drawBanner } from "./notification-banner";
import { NotificationModalQueue } from "./notification-modal-queue";
import { NotificationPopupTimeout } from "./notification-popup-timeout";
import { blackScreenPlanes } from "./silent-notice";

/** The wearer has to have left what is under a banner alone this long for a tap to be the banner's. */
export const BANNER_SETTLE_MS = 1000;
/** Chats that wait for their turn behind a banner; of more, the earliest only go into the list. */
const MAX_WAITING = 3;
const BANNER_MARGIN = 8;
const BANNER_MAX_WIDTH = 600;

type Rect = { x: number; y: number; width: number; height: number };

export type IncomingNoticesHost = {
  push: (layer: CallLayer) => void;
  remove: (layer: CallLayer) => void;
  /** The foreground window's content area, which a banner goes at the top of. */
  windowArea: () => Rect;
  /** The window band, which a call goes in the middle of. */
  band: () => Rect;
  /** Whether what the notification says is on screen already. */
  isShown: (notification: AndroidNotification) => boolean;
  /** Open the notification's own page. */
  open: (notificationKey: string, wokeScreen: boolean) => void;
  /** A hold on its way to an app won't have its release: let go for it. */
  endHold: () => void;
  isScreenOn: () => boolean;
  sleep: () => void;
  requestRender: () => void;
};

/** A chat with new messages; `keys` newest first. */
type Banner = { groupId: string; keys: string[] };

/**
 * What the phone's notifications put on the display by themselves: a page
 * for a ringing call, and for anything else a banner over whatever is there.
 * A banner takes neither focus nor input meant for what is under it: only
 * once that has been left alone for a moment do a tap (opens it) and a double
 * tap or left (hides it) go to the banner, and scrolling never does. If they
 * woke the display, nothing but them is on it, and it goes dark again after.
 */
export class IncomingNotices {
  private readonly calls: NotificationModalQueue<{ layer: CallLayer; key: string }>;
  private call: { layer: CallLayer; key: string } | null = null;
  private banner: Banner | null = null;
  private waiting: Banner[] = [];
  private timeout: NotificationPopupTimeout | null = null;
  /** When the banner showed up, or input last went past it. */
  private busyAtMs = 0;
  /** The display was dark, and shows only this. */
  private alone = false;
  private unsubscribe: (() => void) | null = null;
  private readonly bannerKey = LayerStack.allocateShellKey();

  constructor(private readonly host: IncomingNoticesHost) {
    this.calls = new NotificationModalQueue({
      open: (key) => this.showCall(key),
      isAvailable: (key) => find(key) !== undefined,
      sleep: () => { if (!this.banner && !this.waiting.length) this.host.sleep(); },
    });
  }

  /** Shows a notification that just arrived. False if it is not one for this: it opens its page itself. */
  post(key: string, wokeScreen: boolean): boolean {
    const notification = find(key);
    if (!notification) return false;
    if (isRingingCall(notification)) {
      const fromDark = wokeScreen || this.alone;
      this.alone = fromDark;
      this.calls.post(key, fromDark);
      this.watch();
      return true;
    }
    if (notification.category === "call") return false;
    if (isQuietNotification(notification) || this.host.isShown(notification)) return true;
    const groupId = groupIdOf(notification);
    const known = this.banner?.groupId === groupId ? this.banner : this.waiting.find((banner) => banner.groupId === groupId);
    if (known) {
      known.keys = [key, ...known.keys.filter((other) => other !== key)];
      if (known === this.banner) this.restartTimeout();
      return true;
    }
    if (wokeScreen) this.alone = true;
    this.waiting.push({ groupId, keys: [key] });
    if (this.waiting.length > MAX_WAITING) this.waiting.shift();
    this.showNext();
    return true;
  }

  /** Whether a call or a banner is up. */
  isShowing(): boolean {
    return this.call !== null || this.banner !== null;
  }

  /** The shell's planes with the banner over them; only what woke the display, on black, if something did. */
  over(planes: Plane[]): Plane[] {
    const shown = this.alone ? [...blackScreenPlanes(), ...(this.call ? planes.slice(-1) : [])] : planes;
    const messages = this.call ? [] : this.bannerMessages();
    if (!messages.length) return shown;
    const area = this.host.windowArea(), margin = scaledUi(BANNER_MARGIN);
    const width = Math.min(area.width - 2 * margin, scaledUi(BANNER_MAX_WIDTH));
    return [...shown, { image: drawBanner(messages, width), x: area.x + Math.round((area.width - width) / 2), y: area.y + margin, shellKey: this.bannerKey }];
  }

  /** Whether the banner took this input. */
  takeInput(event: InputEvent): boolean {
    if (!this.banner || this.call || isTouchReport(event)) return false;
    const opens = event.type === "click";
    const hides = event.type === "double-click" || event.type === "swipe-left";
    const isSettled = Date.now() - this.busyAtMs >= BANNER_SETTLE_MS;
    if ((opens || hides) && isSettled) {
      if (opens) this.openBanner(this.banner);
      else this.endBanner(true);
      return true;
    }
    this.busyAtMs = Date.now();
    if (!this.alone) return false;
    // From dark there is nothing under it to use: a tap was early, anything else asks for the display.
    if (!opens) this.alone = false;
    return true;
  }

  /** The display went dark, or silent. */
  clear(): void {
    this.waiting = [];
    this.banner = null;
    this.timeout?.stop();
    this.alone = false;
    this.watch();
  }

  private showCall(key: string): { layer: CallLayer; key: string } {
    this.host.endHold();
    const layer: CallLayer = new CallLayer({ call: () => find(key), area: this.host.band, close: () => this.endCall(call) });
    const call = { layer, key };
    this.call = call;
    this.timeout?.stop();
    const onRemoved = layer.onRemoved.bind(layer);
    layer.onRemoved = () => {
      onRemoved();
      this.calls.removed(call, this.host.isScreenOn());
      this.callEnded(call);
    };
    this.host.push(layer);
    return call;
  }

  private endCall(call: { layer: CallLayer; key: string }): void {
    this.calls.closed(call);
    this.host.remove(call.layer);
    this.host.requestRender();
  }

  private callEnded(call: { layer: CallLayer; key: string }): void {
    if (this.call === call) this.call = null;
    if (this.call) return;
    if (this.banner) this.restartTimeout();
    else {
      if (!this.waiting.length) this.alone = false;
      this.showNext();
    }
    this.watch();
  }

  private showNext(): void {
    while (!this.banner && !this.call && this.waiting.length) {
      const next = this.waiting.shift()!;
      if (!next.keys.some(find)) continue;
      this.banner = next;
      this.busyAtMs = Date.now();
      this.restartTimeout();
    }
    this.watch();
  }

  private bannerMessages(): AndroidNotification[] {
    const { banner } = this;
    return banner ? banner.keys.map(find).filter((notification) => notification !== undefined) : [];
  }

  private restartTimeout(): void {
    this.timeout?.stop();
    if (this.call || !this.banner) return;
    // The setting is the least a banner stays; one with more to read stays longer.
    const least = newNotificationDisplayTimeoutMs(newNotificationDisplaySetting.get());
    this.timeout = new NotificationPopupTimeout(least === null ? null : Math.max(least, bannerReadMs(this.bannerMessages())),
      () => this.endBanner(false));
    this.timeout.restart();
  }

  private openBanner(banner: Banner): void {
    this.banner = null;
    this.waiting = [];
    this.timeout?.stop();
    const { alone } = this;
    this.alone = false;
    this.host.open(banner.keys.find(find) ?? banner.keys[0]!, alone);
    this.watch();
  }

  /** Hidden by hand, the ones waiting behind it don't follow either: they are all in the list. */
  private endBanner(byHand: boolean): void {
    if (!this.banner) return;
    this.banner = null;
    this.timeout?.stop();
    if (byHand) this.waiting = [];
    this.showNext();
    if (!this.banner && this.alone) {
      this.alone = false;
      this.host.sleep();
    }
    this.host.requestRender();
  }

  /** Follow the phone's notifications while any of them is up, so that one that goes away there goes here. */
  private watch(): void {
    const needed = this.isShowing();
    if (needed) this.unsubscribe ??= onAndroidNotificationsChanged(() => this.notificationsChanged());
    else {
      this.unsubscribe?.();
      this.unsubscribe = null;
    }
  }

  private notificationsChanged(): void {
    if (this.call && !find(this.call.key)) this.endCall(this.call);
    if (this.banner && !this.bannerMessages().length) this.endBanner(false);
    this.host.requestRender();
  }
}

function find(key: string): AndroidNotification | undefined {
  return readActiveNotifications(ALL_NOTIFICATIONS).find((notification) => notification.key === key);
}
