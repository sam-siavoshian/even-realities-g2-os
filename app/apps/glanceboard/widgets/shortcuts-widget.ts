import type { GrayImage } from "../../../graphics/image";
import { truncateText } from "../../../graphics/textwrap";
import { onAnySettingChanged } from "../../../ui/dashboard-settings";
import { drawSelectionHighlight } from "../../../ui/menu";
import { renderAppIcon } from "../../launcher/launcher-icons";
import { glanceFont } from "../glance-font";
import { getShortcuts, SHORTCUT_COUNT } from "../shortcuts";
import type { GlanceWidget } from "../widget";

const ICON_SIZE = 44;
const LABEL_GAP = 6;
const TILE_INSET = 6;
const RADIUS = 10;

/** Where a place of the row is, within the widget. */
export function shortcutRect(width: number, height: number, index: number): { x: number; y: number; width: number; height: number } {
  const tile = width / SHORTCUT_COUNT;
  return { x: Math.round(index * tile) + TILE_INSET, y: 0, width: Math.round(tile) - 2 * TILE_INSET, height };
}

/** The row of apps to open from the look-up screen: scroll picks one, a tap opens it. */
export class ShortcutsWidget implements GlanceWidget {
  private selected: number | null = null;
  private requestRender: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;

  start(requestRender: () => void): void {
    this.stop();
    this.requestRender = requestRender;
    this.unsubscribe = onAnySettingChanged(requestRender);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.requestRender = null;
    this.selected = null;
  }

  /** Move to the next app that way; false without any. */
  move(step: 1 | -1): boolean {
    const shortcuts = getShortcuts();
    if (!shortcuts.some(Boolean)) return false;
    let index = this.selected ?? (step > 0 ? -1 : SHORTCUT_COUNT);
    do index = (index + step + SHORTCUT_COUNT) % SHORTCUT_COUNT; while (!shortcuts[index]);
    this.selected = index;
    this.requestRender?.();
    return true;
  }

  selectedApp(): string | null {
    return this.selected === null ? null : getShortcuts()[this.selected]?.appId ?? null;
  }

  clearSelection(): void {
    if (this.selected === null) return;
    this.selected = null;
    this.requestRender?.();
  }

  paint(image: GrayImage): void {
    const font = glanceFont.small();
    getShortcuts().forEach((app, index) => {
      if (!app) return;
      const tile = shortcutRect(image.width, image.height, index);
      const selected = index === this.selected;
      if (selected) drawSelectionHighlight(image, tile.x, tile.y, tile.width, tile.height, true, RADIUS);
      const top = tile.y + Math.round((tile.height - ICON_SIZE - LABEL_GAP - font.lineHeight) / 2);
      const icon = renderAppIcon(app, ICON_SIZE);
      if (icon) image.drawImage(icon, tile.x + Math.round((tile.width - icon.width) / 2), top);
      const label = truncateText(font, app.label, tile.width - TILE_INSET);
      image.drawText(font, tile.x + Math.round((tile.width - font.measureText(label)) / 2), top + ICON_SIZE + LABEL_GAP, label, selected ? 255 : 215);
    });
  }
}
