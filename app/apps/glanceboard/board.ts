import { GrayImage } from "../../graphics/image";
import type { GlanceBoardAction } from "../app-definition";
import { onAnySettingChanged } from "../../ui/dashboard-settings";
import { glanceLayout, glanceShowLinesSetting, glanceSlotSettings } from "./glanceboard-settings";
import type { InputEvent } from "../../ui/gestures";
import { HOME_LAYOUT, resolveGlanceRegions, slotDividers, type GlanceLayout, type GlanceRegion } from "./layout";
import { type GlanceWidget } from "./widget";
import { findGlanceWidget, glanceWidgetSpans } from "./widgets";
import { ShortcutsWidget } from "./widgets/shortcuts-widget";

/** Brightness of the hairlines between regions: the dimmest shade that survives 4bpp quantization. */
const DIVIDER_VALUE = 20;

type LiveRegion = { region: GlanceRegion; key: string; widget: GlanceWidget | null; onlyWhileShowing: boolean };

/** Identity of a region for diffing: which widget, in which slots. */
function regionKey(region: GlanceRegion): string {
  return `${region.choice}@${region.slots.join(",")}`;
}

/**
 * A board: the layout's slots filled with the widgets the settings choose,
 * painted as one image. A widget chosen for two vertically adjacent slots
 * (when it supports that) gets one double-height region with no divider
 * between the slots. Widgets are created and started when the board starts
 * and stopped when it stops (those that run only while showing, when it goes
 * into standby too); a settings change meanwhile restarts only the regions
 * that changed.
 */
export class GlanceBoard {
  private regions: LiveRegion[] = [];
  private started = false;
  private standby = false;
  private unsubscribeSettings: (() => void) | null = null;
  private currentLayout: GlanceLayout;

  constructor(
    private readonly requestRender: () => void,
    private readonly fixedLayout?: GlanceLayout,
  ) {
    this.currentLayout = fixedLayout ?? glanceLayout();
  }

  get layout(): GlanceLayout {
    return this.currentLayout;
  }

  get width(): number {
    return this.layout.width;
  }

  get height(): number {
    return this.layout.height;
  }

  start(standby = false): void {
    if (this.started) return;
    this.started = true;
    this.standby = standby;
    this.applySlotSettings();
    this.unsubscribeSettings = onAnySettingChanged(() => this.applySlotSettings());
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    for (const live of this.regions) live.widget?.stop();
    this.regions = [];
  }

  /** Input while the board shows: what it did with it, an app to open, or null when the input isn't for the board. */
  handleInput(event: InputEvent): GlanceBoardAction | null {
    const shortcuts = this.shortcuts();
    if (!shortcuts) return null;
    switch (event.type) {
      case "scroll-down":
      case "swipe-down":
      case "swipe-right":
        return shortcuts.move(1) ? "handled" : null;
      case "scroll-up":
      case "swipe-up":
      case "swipe-left":
        return shortcuts.move(-1) ? "handled" : null;
      case "click": {
        const appId = shortcuts.selectedApp();
        return appId === null ? null : { launch: appId };
      }
      default:
        return null;
    }
  }

  private shortcuts(): ShortcutsWidget | null {
    for (const { widget } of this.regions) if (widget instanceof ShortcutsWidget) return widget;
    return null;
  }

  setStandby(standby: boolean): void {
    if (!this.started || standby === this.standby) return;
    this.standby = standby;
    if (standby) this.shortcuts()?.clearSelection();
    for (const live of this.regions) {
      if (!live.onlyWhileShowing) continue;
      if (standby) live.widget?.stop();
      else live.widget?.start(this.requestRender);
    }
  }

  private currentRegions(): GlanceRegion[] {
    const choices = glanceSlotSettings(this.layout).map((setting) => setting.get());
    return resolveGlanceRegions(this.layout, choices, glanceWidgetSpans);
  }

  /** Rebuild the live regions from the settings, keeping widgets whose region is unchanged. */
  private applySlotSettings(): void {
    if (!this.started) return;
    const layout = this.fixedLayout ?? glanceLayout();
    const layoutChanged = layout !== this.currentLayout;
    this.currentLayout = layout;
    const previous = new Map(this.regions.map((live) => [live.key, live]));
    const next: LiveRegion[] = [];
    let changed = layoutChanged;
    for (const region of this.currentRegions()) {
      const key = regionKey(region);
      const kept = previous.get(key);
      if (kept) {
        previous.delete(key);
        next.push(kept);
        continue;
      }
      const definition = findGlanceWidget(region.choice);
      const widget = definition?.create() ?? null;
      const onlyWhileShowing = definition?.onlyWhileShowing ?? false;
      if (!(this.standby && onlyWhileShowing)) widget?.start(this.requestRender);
      next.push({ region, key, widget, onlyWhileShowing });
      changed = true;
    }
    for (const removed of previous.values()) {
      removed.widget?.stop();
      changed = true;
    }
    this.regions = next;
    if (changed) this.requestRender();
  }

  /** Paint the whole board (layout-sized). Widgets each get a fresh canvas of their region's size. */
  paint(): GrayImage {
    const image = new GrayImage(this.layout.width, this.layout.height, 0);
    for (const live of this.regions) {
      if (!live.widget) continue;
      const { rect } = live.region;
      const canvas = new GrayImage(rect.width, rect.height, 0);
      try {
        live.widget.paint(canvas);
      } catch (error) {
        console.warn(`glanceboard widget ${live.region.choice} paint failed`, error);
      }
      canvas.composeInto(image, rect.x, rect.y);
    }
    // The look-up screen is set apart by its spacing.
    if (glanceShowLinesSetting.get() && this.layout !== HOME_LAYOUT) {
      drawDividers(image, this.layout, this.regions.map((live) => live.region));
    }
    return image;
  }
}

function drawDividers(image: GrayImage, layout: GlanceLayout, regions: readonly GlanceRegion[]): void {
  for (const line of slotDividers(layout, regions)) {
    image.drawLine(line.x0, line.y0, line.x1, line.y1, DIVIDER_VALUE);
  }
}
